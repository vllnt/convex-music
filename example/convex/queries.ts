import { v } from "convex/values";

import {
  entityKind,
  importStatus,
  provider,
} from "../../src/component/validators.js";

import { components } from "./_generated/api.js";
import { query } from "./_generated/server.js";
import { music } from "./music.js";
import { componentDocument } from "./validators.js";

export const get = query({
  args: { externalId: v.string(), kind: entityKind, provider },
  handler: (ctx, args) => music.get(ctx, args),
  returns: componentDocument,
});

export const getByIsrc = query({
  args: { isrc: v.string() },
  handler: (ctx, args) => music.getByIsrc(ctx, args.isrc),
  returns: v.array(componentDocument),
});

export const stats = query({
  args: {},
  handler: (ctx) => music.stats(ctx),
  returns: v.object({ total: v.number() }),
});

export const getAlbum = query({
  args: { id: v.string() },
  handler: (ctx, args) => music.getAlbum(ctx, args.id),
  returns: componentDocument,
});

export const getAlbumByProvider = query({
  args: { provider, providerId: v.string() },
  handler: (ctx, args) =>
    music.getAlbumByProvider(ctx, args.provider, args.providerId),
  returns: componentDocument,
});

export const getArtist = query({
  args: { id: v.string() },
  handler: (ctx, args) => music.getArtist(ctx, args.id),
  returns: componentDocument,
});

export const getTrack = query({
  args: { id: v.string() },
  handler: (ctx, args) => music.getTrack(ctx, args.id),
  returns: componentDocument,
});

export const getPlaylist = query({
  args: { id: v.string() },
  handler: (ctx, args) => music.getPlaylist(ctx, args.id),
  returns: componentDocument,
});

export const getTrackByIsrc = query({
  args: { isrc: v.string() },
  handler: (ctx, args) => music.getTrackByIsrc(ctx, args.isrc),
  returns: componentDocument,
});

export const getArtistImage = query({
  args: {
    policy: v.optional(
      v.union(
        v.object({ from: provider }),
        v.object({ prefer: v.array(provider) }),
      ),
    ),
    provider,
    providerId: v.string(),
  },
  handler: (ctx, args) =>
    ctx.runQuery(components.music.catalog.queries.getArtistImage, args),
  returns: v.union(v.null(), v.string()),
});

export const getTrackPreview = query({
  args: {
    policy: v.optional(
      v.union(
        v.object({ from: provider }),
        v.object({ prefer: v.array(provider) }),
      ),
    ),
    provider,
    providerId: v.string(),
  },
  handler: (ctx, args) =>
    ctx.runQuery(components.music.catalog.queries.getTrackPreview, args),
  returns: v.union(v.null(), v.string()),
});

export const searchArtists = query({
  args: { limit: v.optional(v.number()), query: v.string() },
  handler: (ctx, args) => music.searchArtists(ctx, args.query, args.limit),
  returns: v.array(componentDocument),
});

export const searchTracks = query({
  args: { limit: v.optional(v.number()), query: v.string() },
  handler: (ctx, args) => music.searchTracks(ctx, args.query, args.limit),
  returns: v.array(componentDocument),
});

export const selectEligible = query({
  args: {
    excludeIds: v.optional(v.array(v.string())),
    kind: v.union(v.literal("artist"), v.literal("track")),
    limit: v.number(),
    salt: v.optional(v.string()),
    scanLimit: v.optional(v.number()),
  },
  handler: (ctx, args) => music.selectEligible(ctx, args),
  returns: v.array(componentDocument),
});

export const getImportRequest = query({
  args: { requestId: v.string() },
  handler: (ctx, args) =>
    ctx.runQuery(components.music.imports.queries.getRequest, {
      requestId: args.requestId,
    }),
  returns: componentDocument,
});

export const listImportRequests = query({
  args: { limit: v.optional(v.number()), status: importStatus },
  handler: (ctx, args) =>
    ctx.runQuery(components.music.imports.queries.listRequests, args),
  returns: v.array(componentDocument),
});

export const listSources = query({
  args: { enabledOnly: v.optional(v.boolean()), limit: v.optional(v.number()) },
  handler: (ctx, args) =>
    ctx.runQuery(components.music.sources.queries.listSources, args),
  returns: v.array(componentDocument),
});

export const listStale = query({
  args: {
    kind: v.union(v.literal("artist"), v.literal("track")),
    limit: v.optional(v.number()),
  },
  handler: (ctx, args) =>
    ctx.runQuery(components.music.sync.queries.listStale, args),
  returns: v.array(componentDocument),
});
