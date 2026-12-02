/**
 * Auto-import sweep. Imports the **due** enabled sources (never imported, or past
 * their cadence) via the matching import entry point, bounded per run, stamping
 * each source's `lastImportedAt`. Opt-in by construction: no enabled sources →
 * no-op. (The rate-limiter throughput budget + stale-row refresh are follow-ups;
 * this is the new-source pull.)
 */

import { HOUR, RateLimiter } from "@convex-dev/rate-limiter";
import { v } from "convex/values";
import { api, components, internal } from "../_generated/api.js";
import type { Doc } from "../_generated/dataModel.js";
import { type ActionCtx, action } from "../_generated/server.js";
import type { Provider } from "../../shared.js";
import {
  type ImportOutcome,
  importAlbumFlow,
  importArtistFlow,
  importPlaylistFlow,
  importTrackFlow,
} from "../imports/actions.js";
import { assertCount, assertLimit } from "../guards.js";
import { type SourceTarget, isDue, sourceTarget } from "./mutations.js";

/**
 * Auto-import throughput budgets — token buckets decoupled from cron frequency,
 * separate for new-source import vs stale-row refresh. Default 60/hour each.
 */
export const AUTO_IMPORT_RATE_PER_HOUR = 60;
const BUDGETS = {
  autoImport: { kind: "token bucket", rate: AUTO_IMPORT_RATE_PER_HOUR, period: HOUR },
  refresh: { kind: "token bucket", rate: AUTO_IMPORT_RATE_PER_HOUR, period: HOUR },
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
  "artist:name": (ctx, source, prov) =>
    importArtistFlow(ctx, {
      provider: prov,
      targetMode: "name",
      name: source.value,
      withTracks: source.withTracks,
    }),
  "artist:providerId": (ctx, source, prov) =>
    importArtistFlow(ctx, {
      provider: prov,
      targetMode: "providerId",
      providerId: source.value,
      withTracks: source.withTracks,
    }),
  "track:providerId": (ctx, source, prov) =>
    importTrackFlow(ctx, { provider: prov, providerId: source.value }),
  "playlist:providerId": (ctx, source, prov) =>
    importPlaylistFlow(ctx, { provider: prov, providerId: source.value }),
  "album:providerId": (ctx, source, prov) =>
    importAlbumFlow(ctx, { provider: prov, providerId: source.value }),
};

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
 * 24 h, and only due rows are claimed, so it is not tried again before then;
 * when the provider no longer has the entity (404 / 410), the row is
 * marked `failed` and not retried. `recoverStuckSyncs` only salvages a claim
 * whose sweep crashed.
 */
export const runRefresh = action({
  args: {
    kind: v.union(v.literal("artist"), v.literal("track")),
    limit: v.optional(v.number()),
  },
  returns: v.object({ refreshed: v.number() }),
  handler: async (ctx, args): Promise<{ refreshed: number }> => {
    assertLimit(args.limit);
    if (!(await ctx.runQuery(internal.config.queries.isRefreshEnabled, {}))) {
      return { refreshed: 0 };
    }
    const limit = args.limit ?? 10;
    let refreshed = 0;
    for (let i = 0; i < limit; i++) {
      // Separate refresh budget (distinct from the new-source import budget).
      const { ok } = await rateLimiter.limit(ctx, "refresh");
      if (!ok) break;
      // Atomically claim the next stale row as `running` in one mutation, so two
      // overlapping sweeps can't both refresh it. `null` => nothing left stale;
      // `capped` => the claim marked its maximum of unrefreshable rows `failed`
      // and more may be stale, so claim again (still bounded by `limit`).
      // The re-import's upsert returns it to `synced`; `recoverStuckSyncs`
      // salvages a lease whose holder crashed.
      const row = await ctx.runMutation(internal.sync.mutations.claimNextStale, {
        kind: args.kind,
      });
      if (row === null) break;
      if (row.status === "capped") continue;
      const providers: ReadonlyArray<{ provider: Provider; providerId: string }> =
        row.providers;
      const outcomes = await Promise.all(
        providers.map((prov) =>
          args.kind === "artist"
            ? importArtistFlow(ctx, {
                provider: prov.provider,
                targetMode: "providerId",
                providerId: prov.providerId,
                mode: "refresh",
              })
            : importTrackFlow(ctx, {
                provider: prov.provider,
                providerId: prov.providerId,
                mode: "refresh",
              }),
        ),
      );
      // Every import failed: record it now (back off, or `failed` when the
      // provider no longer has the entity) instead of leaving the row `running`.
      // An import completed: end the claim, in case it wrote another row (a
      // relinked id). An import still in flight (attached to another request)
      // keeps the lease; that request's upsert ends it.
      if (outcomes.every((outcome) => outcome.status === "failed")) {
        await ctx.runMutation(internal.sync.mutations.recordRefreshFailure, {
          kind: args.kind,
          id: row.id,
          requestIds: outcomes.map((outcome) => outcome.requestId),
        });
      } else if (outcomes.some((outcome) => outcome.status === "completed")) {
        await ctx.runMutation(internal.sync.mutations.endRefreshClaim, {
          kind: args.kind,
          id: row.id,
        });
      }
      refreshed += 1;
    }
    return { refreshed };
  },
});

/**
 * Run the auto-import sweep: import up to `limit` due enabled sources, stamping
 * each. Sources with no provider are skipped. Returns `{ imported, skipped }`.
 */
export const runAutoImport = action({
  args: { limit: v.optional(v.number()), now: v.optional(v.number()) },
  returns: v.object({ imported: v.number(), skipped: v.number() }),
  handler: async (ctx, args): Promise<{ imported: number; skipped: number }> => {
    assertLimit(args.limit);
    const now = args.now ?? Date.now();
    const limit = args.limit ?? 10;
    const sources = await ctx.runQuery(api.sources.queries.listSources, {
      enabledOnly: true,
      limit: 100,
    });
    const due = sources.filter((source) => isDue(source, now)).slice(0, limit);
    let imported = 0;
    let skipped = 0;
    for (const source of due) {
      // `addSource` rejects unsupported targets; a row stored before that check
      // is skipped rather than aborting the whole sweep.
      const target = sourceTarget(source.kind, source.by);
      if (source.provider === undefined || target === null) {
        skipped += 1;
        continue;
      }
      // Throughput budget: stop the sweep when the token bucket is drained
      // (decoupled from how often the cron fires).
      const { ok } = await rateLimiter.limit(ctx, "autoImport");
      if (!ok) break;
      const outcome = await SOURCE_IMPORTERS[target](ctx, source, source.provider);
      if (outcome.status === "completed") {
        await ctx.runMutation(internal.sources.mutations.touchSource, {
          sourceId: source._id,
          now,
        });
        imported += 1;
      }
    }
    return { imported, skipped };
  },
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
  returns: v.boolean(),
  handler: async (ctx, args): Promise<boolean> => {
    assertCount(args.count, BUDGETS[args.budget].rate);
    const { ok } = await rateLimiter.limit(ctx, args.budget, {
      count: args.count,
    });
    return ok;
  },
});
