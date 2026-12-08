import { v } from "convex/values";

import {
  artistValue,
  cacheValue,
  entityKind,
  importEntityType,
  importStatus,
  importTargetMode,
  provider,
  providerSecrets,
  trackValue,
} from "../../src/component/validators.js";

import { components } from "./_generated/api.js";
import { mutation } from "./_generated/server.js";
import { music } from "./music.js";
import { importRequestArgs } from "./validators.js";

export const put = mutation({
  args: {
    externalId: v.string(),
    isrc: v.optional(v.string()),
    kind: entityKind,
    provider,
    ttlMs: v.optional(v.number()),
    value: cacheValue,
  },
  handler: (ctx, args) => music.put(ctx, args),
  returns: v.string(),
});

export const invalidate = mutation({
  args: { externalId: v.string(), kind: entityKind, provider },
  handler: (ctx, args) => music.invalidate(ctx, args),
  returns: v.boolean(),
});

export const reconcileCacheStats = mutation({
  args: {},
  handler: (ctx) => music.reconcileCacheStats(ctx),
  returns: v.number(),
});

export const pruneExpired = mutation({
  args: {},
  handler: (ctx) => music.pruneExpired(ctx),
  returns: v.number(),
});

export const upsertArtist = mutation({
  args: { externalId: v.string(), provider, value: artistValue },
  handler: (ctx, args) => music.upsertArtist(ctx, args),
  returns: v.string(),
});

export const upsertTrack = mutation({
  args: {
    artistIds: v.optional(v.array(v.string())),
    externalId: v.string(),
    provider,
    value: trackValue,
  },
  handler: (ctx, args) => music.upsertTrack(ctx, args),
  returns: v.string(),
});

export const upsertPlaylist = mutation({
  args: {
    coverUrl: v.optional(v.string()),
    description: v.optional(v.string()),
    membershipComplete: v.optional(v.boolean()),
    owner: v.optional(v.string()),
    provider,
    providerId: v.string(),
    title: v.string(),
    trackIds: v.array(v.string()),
    url: v.optional(v.string()),
  },
  handler: (ctx, args) => music.upsertPlaylist(ctx, args),
  returns: v.string(),
});

export const upsertAlbum = mutation({
  args: {
    artistIds: v.array(v.string()),
    coverUrl: v.optional(v.string()),
    membershipComplete: v.optional(v.boolean()),
    provider,
    providerId: v.string(),
    releaseDate: v.optional(v.string()),
    title: v.string(),
    trackCount: v.optional(v.number()),
    trackIds: v.array(v.string()),
    url: v.optional(v.string()),
  },
  handler: (ctx, args) => music.upsertAlbum(ctx, args),
  returns: v.string(),
});

export const configure = mutation({
  args: { provider, secrets: providerSecrets },
  handler: (ctx, args) => music.configure(ctx, args.provider, args.secrets),
  returns: v.null(),
});

export const setRefreshEnabled = mutation({
  args: { enabled: v.boolean() },
  handler: (ctx, args) => music.setRefreshEnabled(ctx, args.enabled),
  returns: v.null(),
});

export const createImportRequest = mutation({
  args: importRequestArgs,
  handler: (ctx, args) =>
    ctx.runMutation(components.music.imports.mutations.createRequest, args),
  returns: v.object({
    deduped: v.boolean(),
    requestId: v.string(),
    status: importStatus,
  }),
});

export const recoverAbandonedImports = mutation({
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
  handler: (ctx, args) =>
    ctx.runMutation(components.music.imports.mutations.recoverAbandoned, args),
  returns: v.number(),
});

export const pruneTerminalImports = mutation({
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
  handler: (ctx, args) =>
    ctx.runMutation(components.music.imports.mutations.pruneTerminal, args),
  returns: v.number(),
});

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
  handler: (ctx, args) =>
    ctx.runMutation(components.music.sources.mutations.addSource, args),
  returns: v.string(),
});

export const removeSource = mutation({
  args: { sourceId: v.string() },
  handler: (ctx, args) =>
    ctx.runMutation(components.music.sources.mutations.removeSource, {
      sourceId: args.sourceId,
    }),
  returns: v.null(),
});

export const setSourceEnabled = mutation({
  args: { enabled: v.boolean(), sourceId: v.string() },
  handler: (ctx, args) =>
    ctx.runMutation(components.music.sources.mutations.setSourceEnabled, {
      enabled: args.enabled,
      sourceId: args.sourceId,
    }),
  returns: v.null(),
});

export const markStale = mutation({
  args: {
    kind: v.union(v.literal("artist"), v.literal("track")),
    limit: v.optional(v.number()),
    now: v.optional(v.number()),
  },
  handler: (ctx, args) =>
    ctx.runMutation(components.music.sync.mutations.markStale, args),
  returns: v.number(),
});

export const recoverStuckSyncs = mutation({
  args: {
    kind: v.union(v.literal("artist"), v.literal("track")),
    leaseMs: v.optional(v.number()),
    limit: v.optional(v.number()),
    now: v.optional(v.number()),
  },
  handler: (ctx, args) =>
    ctx.runMutation(components.music.sync.mutations.recoverStuckSyncs, args),
  returns: v.number(),
});
