import { v } from "convex/values";

import {
  importMode,
  importPriority,
  provider,
} from "../../src/component/validators.js";

import { api, components } from "./_generated/api.js";
import { action } from "./_generated/server.js";
import { music } from "./music.js";
import { componentDocument, searchResult } from "./validators.js";

/** Convex exposes the host deployment's env vars on `process.env`. */
declare const process: { env: Record<string, string | undefined> };

export const fetchArtist = action({
  args: { externalId: v.string(), force: v.optional(v.boolean()), provider },
  handler: (ctx, args) => music.fetchArtist(ctx, args),
  returns: componentDocument,
});

export const fetchTrack = action({
  args: { externalId: v.string(), force: v.optional(v.boolean()), provider },
  handler: (ctx, args) => music.fetchTrack(ctx, args),
  returns: componentDocument,
});

export const search = action({
  args: {
    provider,
    query: v.string(),
    type: v.union(v.literal("artist"), v.literal("track")),
  },
  handler: (ctx, args) => music.search(ctx, args),
  returns: v.array(searchResult),
});

export const resolveByIsrc = action({
  args: { isrc: v.string(), provider },
  handler: (ctx, args) => music.resolveByIsrc(ctx, args.isrc, args.provider),
  returns: componentDocument,
});

export const importArtist = action({
  args: {
    mode: v.optional(importMode),
    name: v.optional(v.string()),
    priority: v.optional(importPriority),
    provider,
    providerId: v.optional(v.string()),
    targetMode: v.union(v.literal("name"), v.literal("providerId")),
    tracks: v.optional(
      v.union(v.literal("none"), v.literal("top"), v.literal("all")),
    ),
    withTracks: v.optional(v.boolean()),
  },
  handler: (ctx, args) => music.importArtist(ctx, args),
  returns: v.object({ requestId: v.string(), status: v.string() }),
});

export const importTrack = action({
  args: {
    mode: v.optional(importMode),
    priority: v.optional(importPriority),
    provider,
    providerId: v.string(),
    withAlbum: v.optional(v.boolean()),
  },
  handler: (ctx, args) => music.importTrack(ctx, args),
  returns: v.object({ requestId: v.string(), status: v.string() }),
});

export const importPlaylist = action({
  args: {
    limit: v.optional(v.number()),
    mode: v.optional(importMode),
    priority: v.optional(importPriority),
    provider,
    providerId: v.string(),
  },
  handler: (ctx, args) => music.importPlaylist(ctx, args),
  returns: v.object({ requestId: v.string(), status: v.string() }),
});

export const importAlbum = action({
  args: {
    limit: v.optional(v.number()),
    mode: v.optional(importMode),
    priority: v.optional(importPriority),
    provider,
    providerId: v.string(),
  },
  handler: (ctx, args) => music.importAlbum(ctx, args),
  returns: v.object({ requestId: v.string(), status: v.string() }),
});

export const runAutoImport = action({
  args: { limit: v.optional(v.number()), now: v.optional(v.number()) },
  handler: (ctx, args) =>
    ctx.runAction(components.music.sources.actions.runAutoImport, args),
  returns: v.object({ imported: v.number(), skipped: v.number() }),
});

export const runRefresh = action({
  args: {
    kind: v.union(v.literal("artist"), v.literal("track")),
    limit: v.optional(v.number()),
  },
  handler: (ctx, args) =>
    ctx.runAction(components.music.sources.actions.runRefresh, args),
  returns: v.object({ refreshed: v.number() }),
});

export const consumeBudget = action({
  args: {
    budget: v.union(v.literal("autoImport"), v.literal("refresh")),
    count: v.number(),
  },
  handler: (ctx, args) =>
    ctx.runAction(components.music.sources.actions.consumeBudget, args),
  returns: v.boolean(),
});

/** Host setup: read deployment env vars and configure the component once. */
export const configureFromEnvironment = action({
  args: {},
  handler: async (ctx) => {
    const environment = process.env;
    await ctx.runMutation(api.mutations.configure, {
      provider: "spotify",
      secrets: {
        clientId: environment.SPOTIFY_CLIENT_ID ?? "",
        clientSecret: environment.SPOTIFY_CLIENT_SECRET ?? "",
      },
    });
    await ctx.runMutation(api.mutations.configure, {
      provider: "apple",
      secrets: {
        issuer: environment.APPLE_MUSIC_ISSUER ?? "",
        keyId: environment.APPLE_MUSIC_KID ?? "",
        privateKeyPem: environment.APPLE_MUSIC_PRIVATE_KEY ?? "",
      },
    });
    return null;
  },
  returns: v.null(),
});
