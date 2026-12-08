/**
 * Auto-import sweep. Imports the **due** enabled sources (never imported, or past
 * their cadence) via the matching import entry point, bounded per run, stamping
 * each source's `lastImportedAt`. Opt-in by construction: no enabled sources →
 * no-op. (The rate-limiter throughput budget + stale-row refresh are follow-ups;
 * this is the new-source pull.)
 */

import { HOUR, RateLimiter } from "@convex-dev/rate-limiter";
import { v } from "convex/values";

import type { Provider } from "../../shared.js";
import { definedProps } from "../../shared.js";
import { components, internal } from "../_generated/api.js";
import type { Doc } from "../_generated/dataModel.js";
import { action, type ActionCtx } from "../_generated/server.js";
import { assertCount, assertLimit } from "../guards.js";
import {
  importAlbumFlow,
  importArtistFlow,
  type ImportOutcome,
  importPlaylistFlow,
  importTrackFlow,
} from "../imports/actions.js";

import { type SourceTarget, sourceTarget } from "./mutations.js";

/**
 * Auto-import throughput budgets — token buckets decoupled from cron frequency,
 * separate for new-source import vs stale-row refresh. Default 60/hour each.
 */
export const AUTO_IMPORT_RATE_PER_HOUR = 60;
const BUDGETS = {
  autoImport: {
    kind: "token bucket",
    period: HOUR,
    rate: AUTO_IMPORT_RATE_PER_HOUR,
  },
  refresh: {
    kind: "token bucket",
    period: HOUR,
    rate: AUTO_IMPORT_RATE_PER_HOUR,
  },
} as const;
const rateLimiter = new RateLimiter(components.rateLimiter, BUDGETS);

type SourceImporter = (
  ctx: ActionCtx,
  source: Doc<"sources">,
  prov: Provider,
) => Promise<ImportOutcome>;

/**
 * Each supported source target's import entry point. Keyed by `SourceTarget`,
 * so a target added to `SOURCE_TARGETS` without an importer (or an importer
 * without a target) is a compile error.
 */
const SOURCE_IMPORTERS: Record<SourceTarget, SourceImporter> = {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- source target key (kind:by); it needs quotes, but the preset exempts quoted keys only for properties
  "album:providerId": (ctx, source, prov) =>
    importAlbumFlow(ctx, { provider: prov, providerId: source.value }),
  // eslint-disable-next-line @typescript-eslint/naming-convention -- source target key (kind:by); it needs quotes, but the preset exempts quoted keys only for properties
  "artist:name": (ctx, source, prov) =>
    importArtistFlow(ctx, {
      name: source.value,
      provider: prov,
      targetMode: "name",
      ...definedProps({ withTracks: source.withTracks }),
    }),
  // eslint-disable-next-line @typescript-eslint/naming-convention -- source target key (kind:by); it needs quotes, but the preset exempts quoted keys only for properties
  "artist:providerId": (ctx, source, prov) =>
    importArtistFlow(ctx, {
      provider: prov,
      providerId: source.value,
      targetMode: "providerId",
      ...definedProps({ withTracks: source.withTracks }),
    }),
  // eslint-disable-next-line @typescript-eslint/naming-convention -- source target key (kind:by); it needs quotes, but the preset exempts quoted keys only for properties
  "playlist:providerId": (ctx, source, prov) =>
    importPlaylistFlow(ctx, { provider: prov, providerId: source.value }),
  // eslint-disable-next-line @typescript-eslint/naming-convention -- source target key (kind:by); it needs quotes, but the preset exempts quoted keys only for properties
  "track:providerId": (ctx, source, prov) =>
    importTrackFlow(ctx, { provider: prov, providerId: source.value }),
};

type RefreshKind = "artist" | "track";

/** Import every provider of a claimed row again, in parallel. */
async function reimportProviders(
  ctx: ActionCtx,
  kind: RefreshKind,
  providers: readonly { provider: Provider; providerId: string }[],
): Promise<ImportOutcome[]> {
  return await Promise.all(
    providers.map((entry) =>
      kind === "artist"
        ? importArtistFlow(ctx, {
            mode: "refresh",
            provider: entry.provider,
            providerId: entry.providerId,
            targetMode: "providerId",
          })
        : importTrackFlow(ctx, {
            mode: "refresh",
            provider: entry.provider,
            providerId: entry.providerId,
          }),
    ),
  );
}

/**
 * Every import failed: record it now (back off, or `failed` when the provider
 * no longer has the entity) instead of leaving the row `running`. An import
 * completed: end the claim, in case it wrote another row (a relinked id). An
 * import still in flight (attached to another request) keeps the lease; that
 * request's upsert ends it.
 */
async function settleRefreshClaim(
  ctx: ActionCtx,
  claim: { id: string; kind: RefreshKind },
  outcomes: ImportOutcome[],
): Promise<void> {
  if (outcomes.every((outcome) => outcome.status === "failed")) {
    await ctx.runMutation(internal.sync.mutations.recordRefreshFailure, {
      id: claim.id,
      kind: claim.kind,
      requestIds: outcomes.map((outcome) => outcome.requestId),
    });
  } else if (outcomes.some((outcome) => outcome.status === "completed")) {
    await ctx.runMutation(internal.sync.mutations.endRefreshClaim, {
      id: claim.id,
      kind: claim.kind,
    });
  }
}

/**
 * Claim the next stale row and re-import it. `stop` when the refresh budget is
 * drained or nothing is stale; `next` when the claim only marked unrefreshable
 * rows `failed` (more may be stale).
 */
async function refreshNext(
  ctx: ActionCtx,
  kind: RefreshKind,
): Promise<"next" | "refreshed" | "stop"> {
  // Separate refresh budget (distinct from the new-source import budget).
  const { ok } = await rateLimiter.limit(ctx, "refresh");
  if (!ok) return "stop";
  // Atomically claim the next stale row as `running` in one mutation, so two
  // overlapping sweeps can't both refresh it. The re-import's upsert returns
  // it to `synced`; `recoverStuckSyncs` salvages a lease whose holder crashed.
  const row = await ctx.runMutation(internal.sync.mutations.claimNextStale, {
    kind,
  });
  if (row === null) return "stop";
  if (row.status === "capped") return "next";
  const outcomes = await reimportProviders(ctx, kind, row.providers);
  await settleRefreshClaim(ctx, { id: row.id, kind }, outcomes);
  return "refreshed";
}

/** Refresh up to `remaining` stale rows, one after another; returns the count. */
async function refreshUpTo(
  ctx: ActionCtx,
  kind: RefreshKind,
  remaining: number,
): Promise<number> {
  if (remaining <= 0) return 0;
  const step = await refreshNext(ctx, kind);
  if (step === "stop") return 0;
  const counted = step === "refreshed" ? 1 : 0;
  return counted + (await refreshUpTo(ctx, kind, remaining - 1));
}

/**
 * Import one due source and stamp it. `skipped` for a source with no provider
 * or a target `addSource` no longer accepts (a row stored before that check);
 * `stop` when the auto-import budget is drained.
 */
async function autoImportSource(
  ctx: ActionCtx,
  source: Doc<"sources">,
  now: number,
): Promise<"imported" | "next" | "skipped" | "stop"> {
  const target = sourceTarget(source.kind, source.by);
  if (source.provider === undefined || target === null) return "skipped";
  // Throughput budget, decoupled from how often the cron fires.
  const { ok } = await rateLimiter.limit(ctx, "autoImport");
  if (!ok) return "stop";
  const outcome = await SOURCE_IMPORTERS[target](ctx, source, source.provider);
  if (outcome.status !== "completed") return "next";
  await ctx.runMutation(internal.sources.mutations.touchSource, {
    now,
    sourceId: source._id,
  });
  return "imported";
}

/**
 * Run the refresh sweep: re-import up to `limit` stale catalog rows of a kind
 * from each callable provider on their record (mode `refresh`), bringing them
 * back to `synced`. The freshness mechanism `markStale` flips rows to `stale`;
 * this re-syncs them. Opt-in: a no-op until the host calls
 * `setRefreshEnabled(true)`.
 *
 * A row with no callable provider (every provider on it needs credentials that
 * `configure()` never stored) is marked `failed` with a `lastSyncError` by
 * `claimNextStale` and never retried by the sweep.
 *
 * `refreshed` counts rows claimed + dispatched, not necessarily re-synced. When
 * every import of a claimed row fails, `recordRefreshFailure` ends the claim:
 * the row goes back to `stale` with `nextSyncAt` pushed out by 1 h, 6 h, then
 * 24 h, and only due rows are claimed, so the sweep skips it until then;
 * when the provider no longer has the entity (404 / 410), the row is
 * marked `failed` and not retried. `recoverStuckSyncs` only salvages a claim
 * whose sweep crashed.
 */
export const runRefresh = action({
  args: {
    kind: v.union(v.literal("artist"), v.literal("track")),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<{ refreshed: number }> => {
    assertLimit(args.limit);
    if (!(await ctx.runQuery(internal.config.queries.isRefreshEnabled, {}))) {
      return { refreshed: 0 };
    }
    return { refreshed: await refreshUpTo(ctx, args.kind, args.limit ?? 10) };
  },
  returns: v.object({ refreshed: v.number() }),
});

/**
 * Run the auto-import sweep: import up to `limit` due enabled sources, stamping
 * each. Sources with no provider are skipped. Returns `{ imported, skipped }`.
 */
export const runAutoImport = action({
  args: { limit: v.optional(v.number()), now: v.optional(v.number()) },
  handler: async (
    ctx,
    args,
  ): Promise<{ imported: number; skipped: number }> => {
    assertLimit(args.limit);
    const now = args.now ?? Date.now();
    const limit = args.limit ?? 10;
    const due = await ctx.runQuery(internal.sources.queries.listDueSources, {
      limit,
      now,
    });
    const counts = { imported: 0, skipped: 0 };
    for (const source of due) {
      const step = await autoImportSource(ctx, source, now);
      if (step === "stop") break;
      if (step !== "next") counts[step] += 1;
    }
    return counts;
  },
  returns: v.object({ imported: v.number(), skipped: v.number() }),
});

/**
 * Consume `count` tokens from a named throughput budget (`autoImport` or
 * `refresh`) — for host-side pacing (reserve budget before a manual burst).
 * Returns whether the budget allowed it.
 */
export const consumeBudget = action({
  args: {
    budget: v.union(v.literal("autoImport"), v.literal("refresh")),
    count: v.number(),
  },
  handler: async (ctx, args): Promise<boolean> => {
    assertCount(args.count, BUDGETS[args.budget].rate);
    const { ok } = await rateLimiter.limit(ctx, args.budget, {
      count: args.count,
    });
    return ok;
  },
  returns: v.boolean(),
});
