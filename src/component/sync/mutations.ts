import { ConvexError, v } from "convex/values";

import type { Provider } from "../../shared.js";
import { api } from "../_generated/api.js";
import type { Doc } from "../_generated/dataModel.js";
import {
  internalMutation,
  mutation,
  type MutationCtx,
} from "../_generated/server.js";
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
 * sooner). Returns the count of newly marked rows. The refresh sweep re-syncs
 * stale rows; this is the detection half. Idempotent + bounded; mount-safe.
 * A no-op returning `0` until the host opts in with `setRefreshEnabled(true)`.
 */
export const markStale = mutation({
  args: {
    kind: v.union(v.literal("artist"), v.literal("track")),
    limit: v.optional(v.number()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const at = args.now ?? Date.now();
    const take = args.limit ?? DEFAULT_LIMIT;
    assertMarkLimit(take);
    // Opt-in: without `setRefreshEnabled(true)` nothing is ever flagged stale.
    if (!(await readRefreshEnabled(ctx))) return 0;
    // The refresh only claims stale rows that are due (`nextSyncAt` <= now), so
    // a row marked stale by a future `now` is made due now.
    const dueBy = Date.now();
    const rows = await dueSyncedRows(ctx, args.kind, { at, take });
    await Promise.all(
      rows.map((synced) =>
        patchSync(ctx, synced, {
          nextSyncAt: Math.min(synced.row.nextSyncAt, dueBy),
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
  returns: v.number(),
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
 * a `lastSyncError` instead of being claimed, so the sweep stops retrying it;
 * after `MAX_UNREFRESHABLE_PER_CLAIM` such rows in one call it returns
 * `{ status: "capped" }` (more rows may still be stale) so the caller can claim
 * again. The re-import's upsert returns a claimed row to `synced`;
 * `recoverStuckSyncs` salvages a lease whose holder crashed. Replaces a blind
 * patch-by-id, which had no compare-and-set and could double-claim across
 * action/mutation boundaries.
 */
export const claimNextStale = internalMutation({
  args: { kind: v.union(v.literal("artist"), v.literal("track")) },
  handler: async (ctx, args) => {
    return await claimWithin(ctx, args.kind, {
      left: MAX_UNREFRESHABLE_PER_CLAIM,
      now: Date.now(),
    });
  },
  returns: v.union(
    v.null(),
    v.object({
      id: v.string(),
      providers: v.array(v.object({ provider, providerId: v.string() })),
      status: v.literal("claimed"),
    }),
    v.object({ status: v.literal("capped") }),
  ),
});

/** Waits before a row whose refresh failed for a temporary reason is tried again. */
const REFRESH_BACKOFF_MS = {
  first: 60 * 60 * 1000,
  later: 24 * 60 * 60 * 1000,
  second: 6 * 60 * 60 * 1000,
};

/** The wait before try number `retries + 1`: 1 h, then 6 h, then 24 h. */
function refreshBackoffMs(retries: number): number {
  if (retries === 1) return REFRESH_BACKOFF_MS.first;
  if (retries === 2) return REFRESH_BACKOFF_MS.second;
  return REFRESH_BACKOFF_MS.later;
}

/**
 * An import error that a retry cannot fix: the provider no longer has the
 * entity (HTTP 404 / 410, or the Apple / Wikidata "not found" answer).
 */
const PERMANENT_REFRESH_ERROR = /API error (?:404|410)\b|" not found$/;

/**
 * End a claimed refresh whose imports all failed, so the row is not left
 * `running` (the recover cron would put it back first in line, and a small set of rows
 * that always fail would take every sweep). When every import failed because
 * the provider no longer has the entity (404 / 410, "not found"), the row is
 * marked `failed` and the sweep stops picking it. Any other failure (timeout,
 * 5xx, 429, credentials) puts it back to `stale` with `nextSyncAt` pushed out
 * by 1 h, 6 h, then 24 h (`syncRetryCount` counts the tries); `claimNextStale`
 * only takes due rows, so the row waits until then. Both record
 * `lastSyncError: "refresh failed: <errors>"`. A row that is no longer
 * `running` is left alone; a later successful import sets it back to `synced`.
 */
export const recordRefreshFailure = internalMutation({
  args: {
    /** The row `claimNextStale` claimed. */
    id: v.string(),
    kind: v.union(v.literal("artist"), v.literal("track")),
    /** The failed import requests; their `errorSummary` values decide the outcome. */
    requestIds: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    const errors = await Promise.all(
      args.requestIds.map(async (value) => {
        const requestId = ctx.db.normalizeId("importRequests", value);
        const request =
          requestId === null
            ? null
            : await ctx.db.get("importRequests", requestId);
        return request?.errorSummary ?? "import request not found";
      }),
    );
    const fields = (row: { syncRetryCount?: number }) =>
      refreshFailureFields(row, errors, Date.now());
    if (args.kind === "artist") {
      const id = ctx.db.normalizeId("artists", args.id);
      const row = id === null ? null : await ctx.db.get("artists", id);
      if (row?.syncStatus === "running")
        await ctx.db.patch("artists", row._id, fields(row));
      return null;
    }
    const id = ctx.db.normalizeId("tracks", args.id);
    const row = id === null ? null : await ctx.db.get("tracks", id);
    if (row?.syncStatus === "running")
      await ctx.db.patch("tracks", row._id, fields(row));
    return null;
  },
  returns: v.null(),
});

/**
 * End a claimed refresh whose imports did not all fail but left the claimed row
 * `running`: the provider answered, but the import wrote another row (for
 * example Spotify relinked the track to a new id with a new ISRC). The row is set
 * back to `synced` with its next refresh one staleness window away (by
 * popularity), as a successful refresh would. Without this the recover cron put
 * it back to `stale` with its old `nextSyncAt`, so the sweep claimed it first on every
 * sweep and could starve the other stale rows. A row that is no longer `running`
 * (its own import already set it `synced`) is left alone.
 */
export const endRefreshClaim = internalMutation({
  args: {
    /** The row `claimNextStale` claimed. */
    id: v.string(),
    kind: v.union(v.literal("artist"), v.literal("track")),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const fields = (row: { popularity?: number }) => ({
      lastSyncError: undefined,
      nextSyncAt: now + stalenessWindowMs(row.popularity),
      syncRetryCount: undefined,
      syncStatus: "synced" as const,
      updatedAt: now,
    });
    if (args.kind === "artist") {
      const id = ctx.db.normalizeId("artists", args.id);
      const row = id === null ? null : await ctx.db.get("artists", id);
      if (row?.syncStatus === "running")
        await ctx.db.patch("artists", row._id, fields(row));
      return null;
    }
    const id = ctx.db.normalizeId("tracks", args.id);
    const row = id === null ? null : await ctx.db.get("tracks", id);
    if (row?.syncStatus === "running")
      await ctx.db.patch("tracks", row._id, fields(row));
    return null;
  },
  returns: v.null(),
});

/** Sync fields `recordRefreshFailure` writes. */
type RefreshFailureFields = {
  lastSyncError: string;
  nextSyncAt?: number;
  syncRetryCount?: number;
  syncStatus: "failed" | "stale";
  updatedAt: number;
};

/** The sync fields for a row whose refresh imports all failed with `errors`. */
function refreshFailureFields(
  row: { syncRetryCount?: number },
  errors: readonly string[],
  now: number,
): RefreshFailureFields {
  const lastSyncError = `refresh failed: ${errors.join("; ")}`;
  if (errors.every((error) => PERMANENT_REFRESH_ERROR.test(error))) {
    return { lastSyncError, syncStatus: "failed", updatedAt: now };
  }
  const retries = (row.syncRetryCount ?? 0) + 1;
  return {
    lastSyncError,
    nextSyncAt: now + refreshBackoffMs(retries),
    syncRetryCount: retries,
    syncStatus: "stale",
    updatedAt: now,
  };
}

/**
 * Most rows `claimNextStale` marks `failed` (no callable provider) in one call,
 * keeping the mutation bounded; the next sweep continues past them.
 */
const MAX_UNREFRESHABLE_PER_CLAIM = 25;

type SyncRow =
  | { row: Doc<"artists">; table: "artists" }
  | { row: Doc<"tracks">; table: "tracks" };

/**
 * The oldest due `stale` row of a kind (by the `by_sync` index: `nextSyncAt` at
 * or before `now`), or `null`. A row backed off after a failed refresh is not
 * due until its `nextSyncAt`.
 */
async function nextStale(
  ctx: MutationCtx,
  kind: "artist" | "track",
  now: number,
): Promise<null | SyncRow> {
  if (kind === "artist") {
    const row = await ctx.db
      .query("artists")
      .withIndex("by_sync", (q) =>
        q.eq("syncStatus", "stale").lte("nextSyncAt", now),
      )
      .first();
    return row === null ? null : { row, table: "artists" };
  }
  const row = await ctx.db
    .query("tracks")
    .withIndex("by_sync", (q) =>
      q.eq("syncStatus", "stale").lte("nextSyncAt", now),
    )
    .first();
  return row === null ? null : { row, table: "tracks" };
}

/** Patch a row's sync columns in its own table. */
async function patchSync(
  ctx: MutationCtx,
  stale: SyncRow,
  fields: {
    lastSyncError?: string;
    nextSyncAt?: number;
    syncStatus: "failed" | "running" | "stale";
    updatedAt: number;
  },
): Promise<void> {
  await (stale.table === "artists"
    ? ctx.db.patch("artists", stale.row._id, fields)
    : ctx.db.patch("tracks", stale.row._id, fields));
}

/** Reject a `markStale` limit that is not an integer in `1..MAX_LIMIT`. */
function assertMarkLimit(take: number): void {
  if (!Number.isInteger(take) || take < 1 || take > MAX_LIMIT) {
    throw new ConvexError({
      code: "INVALID_LIMIT",
      message: `limit must be an integer between 1 and ${MAX_LIMIT}`,
    });
  }
}

/** Up to `take` `synced` rows of a kind whose `nextSyncAt` is at or before `at`. */
async function dueSyncedRows(
  ctx: MutationCtx,
  kind: "artist" | "track",
  window: { at: number; take: number },
): Promise<SyncRow[]> {
  if (kind === "artist") {
    const rows = await ctx.db
      .query("artists")
      .withIndex("by_sync", (q) =>
        q.eq("syncStatus", "synced").lte("nextSyncAt", window.at),
      )
      .take(window.take);
    return rows.map((row) => ({ row, table: "artists" }));
  }
  const rows = await ctx.db
    .query("tracks")
    .withIndex("by_sync", (q) =>
      q.eq("syncStatus", "synced").lte("nextSyncAt", window.at),
    )
    .take(window.take);
  return rows.map((row) => ({ row, table: "tracks" }));
}

/** Up to `take` `running` rows of a kind, by the `by_sync` index. */
async function runningRows(
  ctx: MutationCtx,
  kind: "artist" | "track",
  take: number,
): Promise<SyncRow[]> {
  if (kind === "artist") {
    const rows = await ctx.db
      .query("artists")
      .withIndex("by_sync", (q) => q.eq("syncStatus", "running"))
      .take(take);
    return rows.map((row) => ({ row, table: "artists" }));
  }
  const rows = await ctx.db
    .query("tracks")
    .withIndex("by_sync", (q) => q.eq("syncStatus", "running"))
    .take(take);
  return rows.map((row) => ({ row, table: "tracks" }));
}

/** The providers on a row that are configured and callable now. */
async function readyProviders(
  ctx: MutationCtx,
  entries: readonly { provider: Provider; providerId: string }[],
): Promise<{ provider: Provider; providerId: string }[]> {
  const ready: { provider: Provider; providerId: string }[] = [];
  for (const entry of entries) {
    if (await isProviderReady(ctx, entry.provider)) {
      ready.push({ provider: entry.provider, providerId: entry.providerId });
    }
  }
  return ready;
}

/** Why a row with no callable provider cannot be refreshed. */
function unrefreshableError(
  entries: readonly { provider: Provider }[],
): string {
  if (entries.length === 0) {
    return "row has no provider to refresh from; import it from a provider to link one";
  }
  const names = entries.map((entry) => entry.provider).join(", ");
  return `no configured provider to refresh from (${names}); call configure() for one of them, then re-import the row`;
}

/**
 * Claim the next due stale row with a callable provider, marking up to `left`
 * rows without one `failed` on the way: retrying those cannot succeed until the
 * host configures a provider, so they leave the sweep with a clear error.
 */
async function claimWithin(
  ctx: MutationCtx,
  kind: "artist" | "track",
  budget: { left: number; now: number },
): Promise<
  | null
  | {
      id: string;
      providers: { provider: Provider; providerId: string }[];
      status: "claimed";
    }
  | { status: "capped" }
> {
  if (budget.left === 0) return { status: "capped" };
  const stale = await nextStale(ctx, kind, budget.now);
  if (stale === null) return null;
  const ready = await readyProviders(ctx, stale.row.providers);
  if (ready.length === 0) {
    await patchSync(ctx, stale, {
      lastSyncError: unrefreshableError(stale.row.providers),
      syncStatus: "failed",
      updatedAt: budget.now,
    });
    return await claimWithin(ctx, kind, { ...budget, left: budget.left - 1 });
  }
  await patchSync(ctx, stale, { syncStatus: "running", updatedAt: budget.now });
  // The refresh uses the callable providers alone, so an unconfigured one never
  // records a failed import each sweep.
  return { id: stale.row._id, providers: ready, status: "claimed" };
}

/**
 * Recover rows stuck in `running` past the lease (a re-sync that crashed before
 * completing) by salvaging them back to `stale` for re-pickup. Bounded +
 * idempotent; returns the count of recovered rows.
 *
 * Stuck = `updatedAt` older than `leaseMs` (default 10 min). A refresh re-syncs a
 * single row (one provider fetch + a handful of upserts) in seconds, so the lease is far
 * longer than a healthy run; only a genuinely crashed run is reclaimed. If a
 * deployment runs much slower single-row refreshes, raise `leaseMs` above that
 * duration so a still-running sync is never false-positive reclaimed.
 */
export const recoverStuckSyncs = mutation({
  args: {
    kind: v.union(v.literal("artist"), v.literal("track")),
    leaseMs: v.optional(v.number()),
    limit: v.optional(v.number()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const at = args.now ?? Date.now();
    const cutoff = at - (args.leaseMs ?? DEFAULT_SYNC_LEASE_MS);
    assertLimit(args.limit, "limit", 0);
    const rows = await runningRows(ctx, args.kind, args.limit ?? DEFAULT_LIMIT);
    const stuck = rows.filter((running) => running.row.updatedAt < cutoff);
    await Promise.all(
      stuck.map((running) =>
        patchSync(ctx, running, { syncStatus: "stale", updatedAt: at }),
      ),
    );
    return stuck.length;
  },
  returns: v.number(),
});
