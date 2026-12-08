import { v } from "convex/values";

import type { Doc } from "../_generated/dataModel.js";
import {
  type DatabaseReader,
  internalQuery,
  query,
} from "../_generated/server.js";
import { assertLimit } from "../guards.js";
import { sourceDocument as sourceDocument } from "../validators.js";

/** Default page size for a source listing. */
const DEFAULT_LIMIT = 100;

/** List registered sources — all, or only enabled ones. */
export const listSources = query({
  args: { enabledOnly: v.optional(v.boolean()), limit: v.optional(v.number()) },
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
  returns: v.array(sourceDocument),
});

/** Rows of each read in {@link dueSources}, and the most sources it returns. */
const DUE_WINDOW = 100;

/** Whether a source is due at `now`: never imported, or its `cadenceMs` has passed. */
function isDue(source: Doc<"sources">, now: number): boolean {
  if (source.lastImportedAt === undefined) return true;
  return (
    source.cadenceMs !== undefined &&
    now - source.lastImportedAt > source.cadenceMs
  );
}

/** Sweep order: never imported first, then oldest `lastImportedAt`; ties by creation. */
function sweepOrder(a: Doc<"sources">, b: Doc<"sources">): number {
  const at = (source: Doc<"sources">) =>
    source.lastImportedAt ?? Number.NEGATIVE_INFINITY;
  return at(a) === at(b) ? a._creationTime - b._creationTime : at(a) - at(b);
}

/** Up to `take` imported sources of one `cadenceMs` group that are due by `now`. */
async function dueInGroup(
  db: DatabaseReader,
  now: number,
  group: { cadence: number; take: number },
): Promise<Doc<"sources">[]> {
  // The range leaves out never-imported rows.
  return await db
    .query("sources")
    .withIndex("by_enabled_cadence", (q) =>
      q
        .eq("enabled", true)
        .eq("cadenceMs", group.cadence)
        .gte("lastImportedAt", Number.NEGATIVE_INFINITY)
        .lt("lastImportedAt", now - group.cadence),
    )
    .take(group.take);
}

/**
 * Read (2) of {@link dueSources}: the due recurring sources, one `cadenceMs`
 * group at a time (groups after `after`, smallest first), until `read` rows
 * reach {@link DUE_WINDOW}.
 */
async function dueByCadence(
  db: DatabaseReader,
  now: number,
  scan: { after: number; read: number; want: number },
): Promise<Doc<"sources">[]> {
  if (scan.read >= DUE_WINDOW) return [];
  // The next `cadenceMs` group; the range leaves out sources without one.
  const head = await db
    .query("sources")
    .withIndex("by_enabled_cadence", (q) =>
      q.eq("enabled", true).gt("cadenceMs", scan.after),
    )
    .first();
  const cadence = head?.cadenceMs;
  if (cadence === undefined) return [];
  const read = scan.read + 1;
  const due = await dueInGroup(db, now, {
    cadence,
    take: Math.max(1, Math.min(scan.want, DUE_WINDOW - read)),
  });
  const later = await dueByCadence(db, now, {
    after: cadence,
    read: read + due.length,
    want: scan.want,
  });
  return [...due, ...later];
}

/**
 * Up to `limit` (at most {@link DUE_WINDOW}) due enabled sources, in sweep
 * order: never-imported sources first (oldest created first), then imported
 * sources whose `cadenceMs` has passed, oldest `lastImportedAt` first.
 *
 * Two bounded reads are merged. (1) The first {@link DUE_WINDOW} enabled
 * sources in `by_enabled` order, the window earlier versions read, so a run
 * never returns fewer sources than before. (2) Recurring sources through
 * `by_enabled_cadence`: for each `cadenceMs` group, smallest first, one row to
 * find the group plus its oldest due rows, about {@link DUE_WINDOW} rows in
 * all. Read (2) never touches imported sources without `cadenceMs`, so any
 * number of those cannot keep a due recurring source out; read (2) is skipped when
 * (1) read the whole table or already holds `limit` due sources (nothing outside
 * the window sorts before them). Reads stay at about 2 x {@link DUE_WINDOW}
 * rows. With a large number of distinct
 * cadences, read (2) stops at its budget, and the larger-cadence groups are
 * then found only through read (1).
 */
export async function dueSources(
  db: DatabaseReader,
  now: number,
  limit: number,
): Promise<Doc<"sources">[]> {
  const want = Math.min(limit, DUE_WINDOW);
  const window = await db
    .query("sources")
    .withIndex("by_enabled", (q) => q.eq("enabled", true))
    .take(DUE_WINDOW);
  const candidates = window.filter((source) => isDue(source, now));
  // The window holds the first DUE_WINDOW sources in sweep order, so read (2)
  // can change the result only when the window is full and short of due rows.
  const scan = window.length === DUE_WINDOW && candidates.length < want;
  if (scan) {
    candidates.push(
      ...(await dueByCadence(db, now, {
        after: Number.NEGATIVE_INFINITY,
        read: 0,
        want,
      })),
    );
  }
  // A source can come from both reads: keep one copy.
  const unique = new Map(candidates.map((source) => [source._id, source]));
  return [...unique.values()].sort(sweepOrder).slice(0, want);
}

/** The sweep's due sources: see {@link dueSources}. */
export const listDueSources = internalQuery({
  args: { limit: v.number(), now: v.number() },
  handler: (ctx, args) => dueSources(ctx.db, args.now, args.limit),
  returns: v.array(sourceDocument),
});
