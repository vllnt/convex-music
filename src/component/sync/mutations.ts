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
import { stalenessWindowMs } from "./lifecycle.js";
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
    // The refresh only claims stale rows that are due (`nextSyncAt` <= now), so
    // a row marked stale by a future `now` is made due now.
    const dueBy = Date.now();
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
            nextSyncAt: Math.min(row.nextSyncAt, dueBy),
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
          nextSyncAt: Math.min(row.nextSyncAt, dueBy),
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
 * Atomically claim the next due `stale` catalog row of a kind (`nextSyncAt` at or
 * before now) for re-sync: find one stale row via the index and flip it to `running` in the SAME transaction. The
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
      const stale = await nextStale(ctx, args.kind, now);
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

/** Waits before a row whose refresh failed for a temporary reason is tried again. */
const REFRESH_BACKOFF_MS = {
  first: 60 * 60 * 1000,
  second: 6 * 60 * 60 * 1000,
  later: 24 * 60 * 60 * 1000,
};

/**
 * An import error that a retry cannot fix: the provider no longer has the
 * entity (HTTP 404 / 410, or the Apple / Wikidata "not found" answer).
 */
const PERMANENT_REFRESH_ERROR = /API error (?:404|410)\b|" not found$/;

/**
 * End a claimed refresh whose imports all failed, so the row is not left
 * `running` (the recover cron would put it back first in line, and a few rows
 * that always fail would take every sweep). When every import failed because
 * the provider no longer has the entity (404 / 410, "not found"), the row is
 * marked `failed` and the sweep stops picking it. Any other failure (timeout,
 * 5xx, 429, credentials) puts it back to `stale` with `nextSyncAt` pushed out
 * by 1 h, 6 h, then 24 h (`syncRetryCount` counts the tries); `claimNextStale`
 * only takes due rows, so it is not tried again before then. Both record
 * `lastSyncError: "refresh failed: <errors>"`. A row that is no longer
 * `running` is left alone; a later successful import sets it back to `synced`.
 */
export const recordRefreshFailure = internalMutation({
  args: {
    kind: v.union(v.literal("artist"), v.literal("track")),
    /** The row `claimNextStale` claimed. */
    id: v.string(),
    /** The failed import requests; their `errorSummary` values decide the outcome. */
    requestIds: v.array(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const errors = await Promise.all(
      args.requestIds.map(async (value) => {
        const requestId = ctx.db.normalizeId("importRequests", value);
        const request = requestId === null ? null : await ctx.db.get("importRequests", requestId);
        return request?.errorSummary ?? "import request not found";
      }),
    );
    const fields = (row: { syncRetryCount?: number }) =>
      refreshFailureFields(row, errors, Date.now());
    if (args.kind === "artist") {
      const id = ctx.db.normalizeId("artists", args.id);
      const row = id === null ? null : await ctx.db.get("artists", id);
      if (row?.syncStatus === "running") await ctx.db.patch("artists", row._id, fields(row));
      return null;
    }
    const id = ctx.db.normalizeId("tracks", args.id);
    const row = id === null ? null : await ctx.db.get("tracks", id);
    if (row?.syncStatus === "running") await ctx.db.patch("tracks", row._id, fields(row));
    return null;
  },
});

/**
 * End a claimed refresh whose imports did not all fail but left the claimed row
 * `running`: the provider answered, but the import wrote another row (for
 * example Spotify relinked the track to a new id with a new ISRC). The row is set
 * back to `synced` with its next refresh one staleness window away (by
 * popularity), as a successful refresh would. Without this the recover cron put
 * it back to `stale` with its old `nextSyncAt`, so it was claimed first on every
 * sweep and could starve the other stale rows. A row that is no longer `running`
 * (its own import already set it `synced`) is left alone.
 */
export const endRefreshClaim = internalMutation({
  args: {
    kind: v.union(v.literal("artist"), v.literal("track")),
    /** The row `claimNextStale` claimed. */
    id: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const fields = (row: { popularity?: number }) => ({
      syncStatus: "synced" as const,
      lastSyncError: undefined,
      syncRetryCount: undefined,
      nextSyncAt: now + stalenessWindowMs(row.popularity),
      updatedAt: now,
    });
    if (args.kind === "artist") {
      const id = ctx.db.normalizeId("artists", args.id);
      const row = id === null ? null : await ctx.db.get("artists", id);
      if (row?.syncStatus === "running") await ctx.db.patch("artists", row._id, fields(row));
      return null;
    }
    const id = ctx.db.normalizeId("tracks", args.id);
    const row = id === null ? null : await ctx.db.get("tracks", id);
    if (row?.syncStatus === "running") await ctx.db.patch("tracks", row._id, fields(row));
    return null;
  },
});

/** Sync fields `recordRefreshFailure` writes. */
interface RefreshFailureFields {
  syncStatus: "failed" | "stale";
  lastSyncError: string;
  updatedAt: number;
  syncRetryCount?: number;
  nextSyncAt?: number;
}

/** The sync fields for a row whose refresh imports all failed with `errors`. */
function refreshFailureFields(
  row: { syncRetryCount?: number },
  errors: readonly string[],
  now: number,
): RefreshFailureFields {
  const lastSyncError = `refresh failed: ${errors.join("; ")}`;
  if (errors.every((error) => PERMANENT_REFRESH_ERROR.test(error))) {
    return { syncStatus: "failed", lastSyncError, updatedAt: now };
  }
  const retries = (row.syncRetryCount ?? 0) + 1;
  const waitMs =
    retries === 1
      ? REFRESH_BACKOFF_MS.first
      : retries === 2
        ? REFRESH_BACKOFF_MS.second
        : REFRESH_BACKOFF_MS.later;
  return {
    syncStatus: "stale",
    lastSyncError,
    syncRetryCount: retries,
    nextSyncAt: now + waitMs,
    updatedAt: now,
  };
}

/**
 * Most rows `claimNextStale` marks `failed` (no callable provider) in one call,
 * keeping the mutation bounded; the next sweep continues past them.
 */
const MAX_UNREFRESHABLE_PER_CLAIM = 25;

type StaleRow =
  | { table: "artists"; row: Doc<"artists"> }
  | { table: "tracks"; row: Doc<"tracks"> };

/**
 * The oldest due `stale` row of a kind (by the `by_sync` index: `nextSyncAt` at
 * or before `now`), or `null`. A row backed off after a failed refresh is not
 * due until its `nextSyncAt`.
 */
async function nextStale(
  ctx: MutationCtx,
  kind: "artist" | "track",
  now: number,
): Promise<StaleRow | null> {
  if (kind === "artist") {
    const row = await ctx.db
      .query("artists")
      .withIndex("by_sync", (q) => q.eq("syncStatus", "stale").lte("nextSyncAt", now))
      .first();
    return row === null ? null : { table: "artists", row };
  }
  const row = await ctx.db
    .query("tracks")
    .withIndex("by_sync", (q) => q.eq("syncStatus", "stale").lte("nextSyncAt", now))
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
