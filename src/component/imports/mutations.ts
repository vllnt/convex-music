import { ConvexError, v } from "convex/values";

import { api } from "../_generated/api.js";
import type { Doc, Id } from "../_generated/dataModel.js";
import {
  internalMutation,
  mutation,
  type MutationCtx,
} from "../_generated/server.js";
import {
  artistTracksMode,
  importEntityType,
  importMode,
  importPriority,
  importStatus,
  importTargetMode,
  provider,
} from "../validators.js";

import { buildDedupeKey } from "./dedupe.js";
import {
  ACTIVE_STATUSES,
  assertTransition,
  type ImportStatus,
} from "./state.js";

const MAINTENANCE_BATCH = 100;
const MAX_MAINTENANCE_BATCH = 500;
const DEFAULT_ACTIVE_LEASE_MS = 10 * 60 * 1000;
const DEFAULT_RUNNING_LEASE_MS = 30 * 60 * 1000;
const DEFAULT_TERMINAL_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

function validateBatch(batch: number): void {
  if (
    !Number.isFinite(batch) ||
    !Number.isInteger(batch) ||
    batch < 1 ||
    batch > MAX_MAINTENANCE_BATCH
  ) {
    throw new ConvexError({
      code: "INVALID_BATCH",
      message: `batch must be an integer between 1 and ${MAX_MAINTENANCE_BATCH}`,
    });
  }
}

/** Find an in-flight request with this dedup key, or null. */
async function findActiveByDedupe(
  ctx: MutationCtx,
  dedupeKey: string,
): Promise<Doc<"importRequests"> | null> {
  const matches = await Promise.all(
    ACTIVE_STATUSES.map((status) =>
      ctx.db
        .query("importRequests")
        .withIndex("by_dedupe_status", (q) =>
          q.eq("dedupeKey", dedupeKey).eq("status", status),
        )
        .first(),
    ),
  );
  return matches.find((m) => m !== null) ?? null;
}

/**
 * Create an import request, collapsing onto an existing **active** request with
 * the same dedup key (so a duplicate in-flight import doesn't double-run). A
 * `refresh` never dedups into an `import`, and a `withTracks` import never
 * collapses into a shallow one (both differ in the key). Returns the collapsed
 * request's current `status` so the caller can attach to it instead of re-running
 * the traversal.
 *
 * Concurrency: two simultaneous creates with the same key are serializable under
 * Convex OCC — `findActiveByDedupe` scans the `by_dedupe_status` ranges, so an
 * insert into one of those (now-)read ranges conflicts the other create, which
 * retries, sees the first row, and dedups. No duplicate active request results.
 */
export const createRequest = mutation({
  args: {
    entityId: v.optional(v.string()),
    entityType: importEntityType,
    isrc: v.optional(v.string()),
    name: v.optional(v.string()),
    priority: v.optional(importPriority),
    provider: v.optional(provider),
    providerId: v.optional(v.string()),
    providerScope: v.string(),
    requestType: importMode,
    targetMode: importTargetMode,
    tracks: v.optional(artistTracksMode),
    url: v.optional(v.string()),
    withAlbum: v.optional(v.boolean()),
    withTracks: v.optional(v.boolean()),
  },
  handler: async (
    ctx,
    args,
  ): Promise<{
    deduped: boolean;
    requestId: Id<"importRequests">;
    status: ImportStatus;
  }> => {
    const dedupeKey = buildDedupeKey(args);
    const active = await findActiveByDedupe(ctx, dedupeKey);
    if (active !== null) {
      return { deduped: true, requestId: active._id, status: active.status };
    }
    const now = Date.now();
    // The validator leaves out the optional args a caller did not pass;
    // `tracks` and `withAlbum` only shape the dedupe key.
    const { priority, tracks, withAlbum, ...stored } = args;
    const requestId = await ctx.db.insert("importRequests", {
      ...stored,
      dedupeKey,
      priority: priority ?? "normal",
      requestedAt: now,
      retryCount: 0,
      status: "queued",
      updatedAt: now,
    });
    return { deduped: false, requestId, status: "queued" };
  },
  returns: v.object({
    deduped: v.boolean(),
    requestId: v.id("importRequests"),
    status: importStatus,
  }),
});

/** Optional columns a transition may also write. */
type TransitionExtra = {
  errorSummary?: string;
  finishedAt?: number;
  resolvedAlbumId?: Id<"albums">;
  resolvedArtistId?: Id<"artists">;
  resolvedPlaylistId?: Id<"playlists">;
  resolvedTrackId?: Id<"tracks">;
  resultSummary?: string;
  startedAt?: number;
};

/**
 * Read-check-set in one transaction: load the request, assert the transition is
 * legal for its CURRENT status (no blind patch-by-id), then apply it. This makes
 * an out-of-order or duplicate drive (e.g. re-running a `completed` request)
 * throw instead of corrupting the row with no error, and rejects a missing request.
 */
async function applyTransition(
  ctx: MutationCtx,
  requestId: Id<"importRequests">,
  transition: TransitionExtra & { to: ImportStatus },
): Promise<void> {
  const { to, ...extra } = transition;
  const request = await ctx.db.get("importRequests", requestId);
  if (request === null) {
    throw new Error(`import request not found: ${requestId}`);
  }
  assertTransition(request.status, to);
  await ctx.db.patch("importRequests", requestId, {
    status: to,
    updatedAt: Date.now(),
    ...extra,
  });
}

/** queued → claimed. */
export const markClaimed = internalMutation({
  args: { requestId: v.id("importRequests") },
  handler: async (ctx, args) => {
    await applyTransition(ctx, args.requestId, { to: "claimed" });
    return null;
  },
  returns: v.null(),
});

export const markStarted = internalMutation({
  args: { requestId: v.id("importRequests") },
  handler: async (ctx, args) => {
    await applyTransition(ctx, args.requestId, { to: "claimed" });
    await applyTransition(ctx, args.requestId, {
      startedAt: Date.now(),
      to: "running",
    });
    return null;
  },
  returns: v.null(),
});

/** claimed → running. */
export const markRunning = internalMutation({
  args: { requestId: v.id("importRequests") },
  handler: async (ctx, args) => {
    await applyTransition(ctx, args.requestId, {
      startedAt: Date.now(),
      to: "running",
    });
    return null;
  },
  returns: v.null(),
});

/** running → completed, recording what was resolved. */
export const markCompleted = internalMutation({
  args: {
    requestId: v.id("importRequests"),
    resolvedAlbumId: v.optional(v.id("albums")),
    resolvedArtistId: v.optional(v.id("artists")),
    resolvedPlaylistId: v.optional(v.id("playlists")),
    resolvedTrackId: v.optional(v.id("tracks")),
    resultSummary: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { requestId, ...resolved } = args;
    await applyTransition(ctx, requestId, {
      finishedAt: Date.now(),
      to: "completed",
      ...resolved,
    });
    return null;
  },
  returns: v.null(),
});

/** Move abandoned active imports to terminal stale so future calls can create fresh work. */
export const heartbeat = internalMutation({
  args: { requestId: v.id("importRequests") },
  handler: async (ctx, args) => {
    const request = await ctx.db.get("importRequests", args.requestId);
    if (request?.status !== "running") {
      throw new ConvexError({
        code: "IMPORT_LEASE_LOST",
        message: "import request is no longer running",
      });
    }
    await ctx.db.patch("importRequests", request._id, {
      updatedAt: Date.now(),
    });
    return null;
  },
  returns: v.null(),
});

/** How long an active request may go without an update before it counts as abandoned. */
function leaseFor(status: ImportStatus): number {
  return status === "running"
    ? DEFAULT_RUNNING_LEASE_MS
    : DEFAULT_ACTIVE_LEASE_MS;
}

export const recoverAbandoned = mutation({
  args: {
    batch: v.optional(v.number()),
    before: v.optional(v.number()),
    status: v.union(
      v.literal("queued"),
      v.literal("claimed"),
      v.literal("running"),
      v.literal("retry_waiting"),
    ),
  },
  handler: async (ctx, args) => {
    const batch = args.batch ?? MAINTENANCE_BATCH;
    validateBatch(batch);
    const leaseMs = leaseFor(args.status);
    const before = args.before ?? Date.now() - leaseMs;
    const abandoned = await ctx.db
      .query("importRequests")
      .withIndex("by_status_updated", (q) =>
        q.eq("status", args.status).lt("updatedAt", before),
      )
      .take(batch);
    const now = Date.now();
    for (const request of abandoned) {
      await ctx.db.patch("importRequests", request._id, {
        errorSummary: "abandoned import recovered by maintenance",
        finishedAt: now,
        status: "stale",
        updatedAt: now,
      });
    }
    if (abandoned.length === batch) {
      await ctx.scheduler.runAfter(0, api.imports.mutations.recoverAbandoned, {
        batch,
        before,
        status: args.status,
      });
    }
    return abandoned.length;
  },
  returns: v.number(),
});

export const pruneTerminal = mutation({
  args: {
    batch: v.optional(v.number()),
    before: v.optional(v.number()),
    status: v.union(
      v.literal("completed"),
      v.literal("failed"),
      v.literal("canceled"),
      v.literal("stale"),
    ),
  },
  handler: async (ctx, args) => {
    const batch = args.batch ?? MAINTENANCE_BATCH;
    validateBatch(batch);
    const before = args.before ?? Date.now() - DEFAULT_TERMINAL_RETENTION_MS;
    const terminal = await ctx.db
      .query("importRequests")
      .withIndex("by_status_updated", (q) =>
        q.eq("status", args.status).lt("updatedAt", before),
      )
      .take(batch);
    for (const request of terminal) {
      await ctx.db.delete("importRequests", request._id);
    }
    if (terminal.length === batch) {
      await ctx.scheduler.runAfter(0, api.imports.mutations.pruneTerminal, {
        batch,
        before,
        status: args.status,
      });
    }
    return terminal.length;
  },
  returns: v.number(),
});

/** running → failed | stale, recording the error. */
export const markFailed = internalMutation({
  args: {
    errorSummary: v.string(),
    requestId: v.id("importRequests"),
    status: v.union(v.literal("failed"), v.literal("stale")),
  },
  handler: async (ctx, args) => {
    await applyTransition(ctx, args.requestId, {
      errorSummary: args.errorSummary,

      finishedAt: Date.now(),
      to: args.status,
    });
    return null;
  },
  returns: v.null(),
});
