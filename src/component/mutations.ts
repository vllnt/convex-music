import { v } from "convex/values";

import { NEVER_EXPIRES } from "../shared.js";

import { api } from "./_generated/api.js";
import type { Doc } from "./_generated/dataModel.js";
import type { MutationCtx } from "./_generated/server.js";
import { mutation } from "./_generated/server.js";
import { assertNonEmpty, assertTtl } from "./guards.js";
import { cacheValue, entityKind, provider } from "./validators.js";

const CACHE_STATS_KEY = "all" as const;
const PRUNE_BATCH_SIZE = 100;
const STATS_BACKFILL_BATCH_SIZE = 100;

async function adjustCacheTotal(
  ctx: MutationCtx,
  delta: number,
): Promise<void> {
  if (delta === 0) return;
  const stats = await ctx.db
    .query("cacheStats")
    .withIndex("by_key", (q) => q.eq("key", CACHE_STATS_KEY))
    .unique();
  if (stats === null) {
    await ctx.db.insert("cacheStats", {
      key: CACHE_STATS_KEY,
      total: Math.max(0, delta),
    });
    return;
  }
  await ctx.db.patch("cacheStats", stats._id, {
    total: Math.max(0, stats.total + delta),
  });
}

async function findEntry(
  ctx: MutationCtx,
  key: Pick<Doc<"cacheEntries">, "externalId" | "kind" | "provider">,
): Promise<Doc<"cacheEntries"> | null> {
  return await ctx.db
    .query("cacheEntries")
    .withIndex("by_lookup", (q) =>
      q
        .eq("kind", key.kind)
        .eq("provider", key.provider)
        .eq("externalId", key.externalId),
    )
    .unique();
}

/**
 * Cache (insert or refresh) one provider's normalized facts for an entity.
 * `ttlMs` omitted means the entry never expires. Returns the entry id.
 */
export const put = mutation({
  args: {
    externalId: v.string(),
    isrc: v.optional(v.string()),
    kind: entityKind,
    provider,
    ttlMs: v.optional(v.number()),
    value: cacheValue,
  },
  handler: async (ctx, args) => {
    assertNonEmpty(args.externalId, "externalId");
    assertTtl(args.ttlMs);
    const now = Date.now();
    // The validator leaves out an `isrc` the caller did not pass.
    const { ttlMs, ...given } = args;
    const fields = {
      ...given,
      expiresAt: ttlMs === undefined ? NEVER_EXPIRES : now + ttlMs,
      fetchedAt: now,
    };
    const existing = await findEntry(ctx, args);
    if (existing !== null) {
      // An omitted isrc clears the cached one.
      await ctx.db.patch("cacheEntries", existing._id, {
        isrc: undefined,
        ...fields,
        countedInStats: true,
      });
      if (existing.countedInStats !== true) {
        await adjustCacheTotal(ctx, 1);
      }
      return existing._id;
    }
    const id = await ctx.db.insert("cacheEntries", {
      ...fields,
      countedInStats: true,
    });
    await adjustCacheTotal(ctx, 1);
    return id;
  },
  returns: v.id("cacheEntries"),
});

/** Drop a single cached entry. Returns whether a row was deleted. */
export const invalidate = mutation({
  args: { externalId: v.string(), kind: entityKind, provider },
  handler: async (ctx, args) => {
    const existing = await findEntry(ctx, {
      externalId: args.externalId,
      kind: args.kind,
      provider: args.provider,
    });
    if (existing === null) {
      return false;
    }
    await ctx.db.delete("cacheEntries", existing._id);
    if (existing.countedInStats === true) {
      await adjustCacheTotal(ctx, -1);
    }
    return true;
  },
  returns: v.boolean(),
});

/** Count pre-upgrade cache rows in bounded, idempotent batches. */
export const reconcileCacheStats = mutation({
  args: {},
  handler: async (ctx) => {
    const uncounted = await ctx.db
      .query("cacheEntries")
      // eslint-disable-next-line unicorn/no-useless-undefined -- Convex eq needs a value; undefined matches rows without the field
      .withIndex("by_counted", (q) => q.eq("countedInStats", undefined))
      .take(STATS_BACKFILL_BATCH_SIZE);
    for (const entry of uncounted) {
      await ctx.db.patch("cacheEntries", entry._id, { countedInStats: true });
    }
    await adjustCacheTotal(ctx, uncounted.length);
    if (uncounted.length === STATS_BACKFILL_BATCH_SIZE) {
      await ctx.scheduler.runAfter(0, api.mutations.reconcileCacheStats, {});
    }
    return uncounted.length;
  },
  returns: v.number(),
});

/**
 * Delete one bounded batch of expired entries. A full batch
 * schedules another pass right away so a backlog drains without one oversized mutation.
 */
export const pruneExpired = mutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const expired = await ctx.db
      .query("cacheEntries")
      .withIndex("by_expiry", (q) => q.lte("expiresAt", now))
      .take(PRUNE_BATCH_SIZE);
    for (const entry of expired) {
      await ctx.db.delete("cacheEntries", entry._id);
    }
    await adjustCacheTotal(
      ctx,
      -expired.filter((entry) => entry.countedInStats === true).length,
    );
    if (expired.length === PRUNE_BATCH_SIZE) {
      await ctx.scheduler.runAfter(0, api.mutations.pruneExpired, {});
    }
    return expired.length;
  },
  returns: v.number(),
});
