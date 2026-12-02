import { v } from "convex/values";
import type { Doc } from "../_generated/dataModel.js";
import { type DatabaseReader, internalQuery, query } from "../_generated/server.js";
import { assertLimit } from "../guards.js";
import { sourceDoc } from "../validators.js";

/** Default page size for a source listing. */
const DEFAULT_LIMIT = 100;

/** List registered sources — all, or only enabled ones. */
export const listSources = query({
  args: { enabledOnly: v.optional(v.boolean()), limit: v.optional(v.number()) },
  returns: v.array(sourceDoc),
  handler: async (ctx, args) => {
    assertLimit(args.limit, "limit", 0);
    if (args.enabledOnly === true) {
      return await ctx.db
        .query("sources")
        .withIndex("by_enabled", (q) => q.eq("enabled", true))
        .take(args.limit ?? DEFAULT_LIMIT);
    }
    return await ctx.db.query("sources").take(args.limit ?? DEFAULT_LIMIT);
  },
});

/** Most sources one {@link dueSources} call returns, and its read budget for recurring ones. */
const DUE_WINDOW = 100;

/**
 * Up to `limit` (at most {@link DUE_WINDOW}) due enabled sources, in sweep
 * order: never-imported sources first (oldest created first), then imported
 * sources whose `cadenceMs` has passed, oldest `lastImportedAt` first. An
 * imported source without `cadenceMs` is never due and is never read, so any
 * number of them cannot push a recurring source out. Bounded: at most
 * {@link DUE_WINDOW} never-imported rows, then about {@link DUE_WINDOW} rows for
 * recurring ones (one row per distinct `cadenceMs` to find the group, plus that
 * group's oldest due rows). With many distinct cadences, the read stops after
 * the groups it reached (smallest `cadenceMs` first).
 */
export async function dueSources(
  db: DatabaseReader,
  now: number,
  limit: number,
): Promise<Doc<"sources">[]> {
  // At most DUE_WINDOW sources, as the earlier 100-row window allowed.
  const want = Math.min(limit, DUE_WINDOW);
  const fresh = await db
    .query("sources")
    .withIndex("by_enabled", (q) => q.eq("enabled", true).eq("lastImportedAt", undefined))
    .take(want);
  const recurring: Doc<"sources">[] = [];
  let read = 0;
  let after = Number.NEGATIVE_INFINITY;
  while (fresh.length < want && read < DUE_WINDOW) {
    // The next `cadenceMs` group; the range leaves out sources without one.
    const head = await db
      .query("sources")
      .withIndex("by_enabled_cadence", (q) => q.eq("enabled", true).gt("cadenceMs", after))
      .first();
    read += 1;
    const cadence = head?.cadenceMs;
    if (cadence === undefined) break;
    // Imported (the range leaves out never-imported rows) and due.
    const due = await db
      .query("sources")
      .withIndex("by_enabled_cadence", (q) =>
        q
          .eq("enabled", true)
          .eq("cadenceMs", cadence)
          .gte("lastImportedAt", Number.NEGATIVE_INFINITY)
          .lt("lastImportedAt", now - cadence),
      )
      .take(Math.max(1, Math.min(want - fresh.length, DUE_WINDOW - read)));
    read += due.length;
    recurring.push(...due);
    after = cadence;
  }
  // Every recurring row read has a `lastImportedAt` (the range requires one).
  recurring.sort((a, b) => Number(a.lastImportedAt) - Number(b.lastImportedAt));
  return [...fresh, ...recurring].slice(0, want);
}

/** The sweep's due sources: see {@link dueSources}. */
export const listDueSources = internalQuery({
  args: { now: v.number(), limit: v.number() },
  returns: v.array(sourceDoc),
  handler: (ctx, args) => dueSources(ctx.db, args.now, args.limit),
});
