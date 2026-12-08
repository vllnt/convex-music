import { ConvexError, v } from "convex/values";

import { definedProps } from "../../shared.js";
import { api } from "../_generated/api.js";
import type { Doc } from "../_generated/dataModel.js";
import { internalMutation, mutation } from "../_generated/server.js";
import { assertCadence, assertNonEmpty } from "../guards.js";
import { importEntityType, importTargetMode, provider } from "../validators.js";

import { dueSources } from "./queries.js";

/**
 * The `kind:by` source targets the auto-import sweep can import. The sweep's
 * dispatch table is keyed by `SourceTarget`, so TypeScript keeps this list and
 * the importers in sync; `addSource` rejects any other pair.
 */
export const SOURCE_TARGETS = [
  "artist:name",
  "artist:providerId",
  "track:providerId",
  "playlist:providerId",
  "album:providerId",
] as const;

/** A source target the sweep can import. */
export type SourceTarget = (typeof SOURCE_TARGETS)[number];

/** The supported target for a source's `kind` + `by`, or `null` if unsupported. */
export function sourceTarget(
  kind: Doc<"sources">["kind"],
  by: Doc<"sources">["by"],
): null | SourceTarget {
  const key = `${kind}:${by}`;
  return SOURCE_TARGETS.find((target) => target === key) ?? null;
}

/**
 * Register an import source the engine keeps synced. Enabled by default.
 * Throws `UNSUPPORTED_SOURCE_TARGET` for a `kind` + `by` pair the sweep cannot
 * import (see `SOURCE_TARGETS`).
 */
export const addSource = mutation({
  args: {
    by: importTargetMode,
    cadenceMs: v.optional(v.number()),
    enabled: v.optional(v.boolean()),
    kind: importEntityType,
    provider: v.optional(provider),
    value: v.string(),
    withTracks: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    assertNonEmpty(args.value, "value");
    assertCadence(args.cadenceMs);
    if (sourceTarget(args.kind, args.by) === null) {
      throw new ConvexError({
        by: args.by,
        code: "UNSUPPORTED_SOURCE_TARGET",
        kind: args.kind,
        message: `unsupported source target: ${args.kind} by ${args.by} (supported: ${SOURCE_TARGETS.join(", ")})`,
      });
    }
    const now = Date.now();
    return await ctx.db.insert("sources", {
      by: args.by,
      kind: args.kind,
      value: args.value,
      ...definedProps({
        cadenceMs: args.cadenceMs,
        provider: args.provider,
        withTracks: args.withTracks,
      }),
      createdAt: now,
      enabled: args.enabled ?? true,
      updatedAt: now,
    });
  },
  returns: v.id("sources"),
});

/** Remove a registered source. */
export const removeSource = mutation({
  args: { sourceId: v.id("sources") },
  handler: async (ctx, args) => {
    await ctx.db.delete("sources", args.sourceId);
    return null;
  },
  returns: v.null(),
});

/** Enable or disable a source (disabled sources are skipped by the sweep). */
export const setSourceEnabled = mutation({
  args: { enabled: v.boolean(), sourceId: v.id("sources") },
  handler: async (ctx, args) => {
    await ctx.db.patch("sources", args.sourceId, {
      enabled: args.enabled,
      updatedAt: Date.now(),
    });
    return null;
  },
  returns: v.null(),
});

/** Stamp a source's `lastImportedAt` after the sweep imports it. */
export const touchSource = internalMutation({
  args: { now: v.number(), sourceId: v.id("sources") },
  handler: async (ctx, args) => {
    await ctx.db.patch("sources", args.sourceId, {
      lastImportedAt: args.now,
      updatedAt: args.now,
    });
    return null;
  },
  returns: v.null(),
});

export const kickAutoImport = internalMutation({
  args: {},
  handler: async (ctx) => {
    const db2 = await dueSources(ctx.db, Date.now(), 1);
    if (db2.length === 0) {
      return false;
    }
    await ctx.scheduler.runAfter(0, api.sources.actions.runAutoImport, {});
    return true;
  },
  returns: v.boolean(),
});
