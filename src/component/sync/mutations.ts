import { ConvexError, v } from "convex/values";
import { api } from "../_generated/api.js";
import type { Doc } from "../_generated/dataModel.js";
import {
  type MutationCtx,
  internalMutation,
  mutation,
} from "../_generated/server.js";
import type { Provider } from "../../shared.js";
import { isProviderReady, readRefreshEnabled } from "../config/queries.js";
import { assertLimit } from "../guards.js";
import { provider } from "../validators.js";
/** Default due rows processed per markStale run. */
const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 500;

/**
 * Flip past-freshness-window catalog rows from `synced` to `stale` for a kind.
 * The freshness window scales by popularity (volatile-popular rows go stale
 * sooner). Returns how many were newly marked. The refresh sweep re-syncs
 * stale rows; this is the detection half. Idempotent + bounded; mount-safe.
 * A no-op returning `0` until the host opts in with `setRefreshEnabled(true)`.
 */
export const markStale = mutation({
  args: {
    kind: v.union(v.literal("artist"), v.literal("track")),
    limit: v.optional(v.number()),
    now: v.optional(v.number()),
  },
  returns: v.number(),
  handler: async (ctx, args) => {
    const at = args.now ?? Date.now();
    const take = args.limit ?? DEFAULT_LIMIT;
    if (!Number.isFinite(take) || !Number.isInteger(take) || take < 1 || take > MAX_LIMIT) {
      throw new ConvexError({
        code: "INVALID_LIMIT",
        message: `limit must be an integer between 1 and ${MAX_LIMIT}`,
      });
    }
    // Opt-in: without `setRefreshEnabled(true)` nothing is ever flagged stale.
    if (!(await readRefreshEnabled(ctx))) return 0;
    if (args.kind === "artist") {
      const rows = await ctx.db
        .query("artists")
        .withIndex("by_sync", (q) =>
          q.eq("syncStatus", "synced").lte("nextSyncAt", at),
        )
        .take(take);
      await Promise.all(
        rows.map((row) =>
          ctx.db.patch("artists", row._id, {
            syncStatus: "stale",
            updatedAt: at,
          }),
        ),
      );
      if (rows.length === take) {
        await ctx.scheduler.runAfter(0, api.sync.mutations.markStale, {
          kind: args.kind,
          limit: take,
          now: at,
        });
      }
      return rows.length;
    }
    const rows = await ctx.db
      .query("tracks")
      .withIndex("by_sync", (q) =>
        q.eq("syncStatus", "synced").lte("nextSyncAt", at),
      )
      .take(take);
    await Promise.all(
      rows.map((row) =>
        ctx.db.patch("tracks", row._id, {
          syncStatus: "stale",
          updatedAt: at,
        }),
      ),
    );
    if (rows.length === take) {
      await ctx.scheduler.runAfter(0, api.sync.mutations.markStale, {
        kind: args.kind,
        limit: take,
        now: at,
      });
    }
    return rows.length;
  },
});

/** Default lease before a `running` row is considered stuck (10 min). */
const DEFAULT_SYNC_LEASE_MS = 10 * 60 * 1000;

/**
 * Atomically claim the next `stale` catalog row of a kind for re-sync: find one
 * stale row via the index and flip it to `running` in the SAME transaction. The
 * find + claim are one mutation, so two concurrent refresh sweeps can never both
 * take the same row — Convex serializes the conflicting patch and the loser
 * re-reads (the row is now `running`, no longer `stale`) and moves on. Returns
 * `{ status: "claimed", providers }` with the claimed row's callable providers
 * (needing no credentials, or configured with `configure()`), or `null` when
 * none are stale. A stale row with no callable provider is marked `failed` with
 * a `lastSyncError` instead of being claimed, so it is not retried every sweep;
 * after `MAX_UNREFRESHABLE_PER_CLAIM` such rows in one call it returns
 * `{ status: "capped" }` (more rows may still be stale) so the caller can claim
 * again. The re-import's upsert returns a claimed row to `synced`;
 * `recoverStuckSyncs` salvages a lease whose holder crashed. Replaces a blind
 * patch-by-id, which had no compare-and-set and could double-claim across
 * action/mutation boundaries.
 */
export const claimNextStale = internalMutation({
  args: { kind: v.union(v.literal("artist"), v.literal("track")) },
  returns: v.union(
    v.null(),
    v.object({
      status: v.literal("claimed"),
      id: v.string(),
      providers: v.array(v.object({ provider, providerId: v.string() })),
    }),
    v.object({ status: v.literal("capped") }),
  ),
  handler: async (ctx, args) => {
    const now = Date.now();
    for (let marked = 0; marked < MAX_UNREFRESHABLE_PER_CLAIM; marked++) {
      const stale = await nextStale(ctx, args.kind);
      if (stale === null) return null;
      const ready: Array<{ provider: Provider; providerId: string }> = [];
      for (const entry of stale.row.providers) {
        if (await isProviderReady(ctx, entry.provider)) {
          ready.push({ provider: entry.provider, providerId: entry.providerId });
        }
      }
      if (ready.length === 0) {
        // Terminal: retrying cannot succeed until the host configures a
        // provider, so take the row out of the sweep with a clear error.
        const names = stale.row.providers.map((entry) => entry.provider);
        await patchSync(ctx, stale, {
          syncStatus: "failed",
          lastSyncError:
            names.length === 0
              ? "row has no provider to refresh from; import it from a provider to link one"
              : `no configured provider to refresh from (${names.join(", ")}); call configure() for one of them, then re-import the row`,
          updatedAt: now,
        });
        continue;
      }
      await patchSync(ctx, stale, { syncStatus: "running", updatedAt: now });
      // Only the callable providers are refreshed, so an unconfigured one never
      // records a failed import each sweep.
      return { status: "claimed" as const, id: stale.row._id, providers: ready };
    }
    return { status: "capped" as const };
  },
});

/**
 * End a claimed refresh whose imports all failed: mark the row `failed` with
 * the import's error, so the refresh sweep stops picking it (as for a row with
 * no callable provider). Left `running`, `recoverStuckSyncs` would put it back
 * first in line, and a few rows that always fail (deleted upstream) would take
 * every sweep. A row that is no longer `running` is left alone; a later
 * successful import sets it back to `synced`.
 */
export const failRefresh = internalMutation({
  args: {
    kind: v.union(v.literal("artist"), v.literal("track")),
    /** The row `claimNextStale` claimed. */
    id: v.string(),
    /** The failed import request, whose `errorSummary` becomes `lastSyncError`. */
    requestId: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const requestId = ctx.db.normalizeId("importRequests", args.requestId);
    const request = requestId === null ? null : await ctx.db.get("importRequests", requestId);
    const fields = {
      syncStatus: "failed" as const,
      lastSyncError: `refresh failed: ${request?.errorSummary ?? "import request not found"}`,
      updatedAt: Date.now(),
    };
    if (args.kind === "artist") {
      const id = ctx.db.normalizeId("artists", args.id);
      const row = id === null ? null : await ctx.db.get("artists", id);
      if (row?.syncStatus === "running") await ctx.db.patch("artists", row._id, fields);
      return null;
    }
    const id = ctx.db.normalizeId("tracks", args.id);
    const row = id === null ? null : await ctx.db.get("tracks", id);
    if (row?.syncStatus === "running") await ctx.db.patch("tracks", row._id, fields);
    return null;
  },
});

/**
 * Most rows `claimNextStale` marks `failed` (no callable provider) in one call,
 * keeping the mutation bounded; the next sweep continues past them.
 */
const MAX_UNREFRESHABLE_PER_CLAIM = 25;

type StaleRow =
  | { table: "artists"; row: Doc<"artists"> }
  | { table: "tracks"; row: Doc<"tracks"> };

/** The oldest `stale` row of a kind (by the `by_sync` index), or `null`. */
async function nextStale(
  ctx: MutationCtx,
  kind: "artist" | "track",
): Promise<StaleRow | null> {
  if (kind === "artist") {
    const row = await ctx.db
      .query("artists")
      .withIndex("by_sync", (q) => q.eq("syncStatus", "stale"))
      .first();
    return row === null ? null : { table: "artists", row };
  }
  const row = await ctx.db
    .query("tracks")
    .withIndex("by_sync", (q) => q.eq("syncStatus", "stale"))
    .first();
  return row === null ? null : { table: "tracks", row };
}

/** Patch a claimed row's sync columns in its own table. */
async function patchSync(
  ctx: MutationCtx,
  stale: StaleRow,
  fields: {
    syncStatus: "running" | "failed";
    lastSyncError?: string;
    updatedAt: number;
  },
): Promise<void> {
  if (stale.table === "artists") {
    await ctx.db.patch("artists", stale.row._id, fields);
  } else {
    await ctx.db.patch("tracks", stale.row._id, fields);
  }
}

/**
 * Recover rows stuck in `running` past the lease (a re-sync that crashed before
 * completing) by salvaging them back to `stale` for re-pickup. Bounded +
 * idempotent; returns how many were recovered.
 *
 * Stuck = `updatedAt` older than `leaseMs` (default 10 min). A refresh re-syncs a
 * single row (one provider fetch + a few upserts) in seconds, so the lease is far
 * longer than a healthy run; only a genuinely crashed run is reclaimed. If a
 * deployment runs much slower single-row refreshes, raise `leaseMs` above that
 * duration so a still-running sync is never false-positive reclaimed.
 */
export const recoverStuckSyncs = mutation({
  args: {
    kind: v.union(v.literal("artist"), v.literal("track")),
    leaseMs: v.optional(v.number()),
    now: v.optional(v.number()),
    limit: v.optional(v.number()),
  },
  returns: v.number(),
  handler: async (ctx, args) => {
    const at = args.now ?? Date.now();
    const cutoff = at - (args.leaseMs ?? DEFAULT_SYNC_LEASE_MS);
    assertLimit(args.limit, "limit", 0);
    const take = args.limit ?? DEFAULT_LIMIT;
    if (args.kind === "artist") {
      const rows = await ctx.db
        .query("artists")
        .withIndex("by_sync", (q) => q.eq("syncStatus", "running"))
        .take(take);
      const stuck = rows.filter((row) => row.updatedAt < cutoff);
      await Promise.all(
        stuck.map((row) =>
          ctx.db.patch("artists", row._id, {
            syncStatus: "stale",
            updatedAt: at,
          }),
        ),
      );
      return stuck.length;
    }
    const rows = await ctx.db
      .query("tracks")
      .withIndex("by_sync", (q) => q.eq("syncStatus", "running"))
      .take(take);
    const stuck = rows.filter((row) => row.updatedAt < cutoff);
    await Promise.all(
      stuck.map((row) =>
        ctx.db.patch("tracks", row._id, {
          syncStatus: "stale",
          updatedAt: at,
        }),
      ),
    );
    return stuck.length;
  },
});
