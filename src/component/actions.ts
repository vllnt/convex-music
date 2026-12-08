/**
 * Read-through fetch actions. Resolve a cached provider token, build the adapter,
 * fetch on miss, promote the normalized facts into the durable catalog, and
 * return the typed catalog row. Cache-through: an entity already in the catalog
 * is returned without re-fetching unless `force` is set. `search` is discovery —
 * it returns normalized provider hits without promoting them.
 */

import { v } from "convex/values";

import type { NormalizedArtist, NormalizedTrack } from "../client/types.js";

import { api, internal } from "./_generated/api.js";
import type { Doc } from "./_generated/dataModel.js";
import { action } from "./_generated/server.js";
import { upsertCreditedArtists } from "./catalog/promote.js";
import { adapterFor } from "./providers/actions.js";
import {
  artistDocument as artistDocument,
  artistValue,
  provider,
  trackDocument as trackDocument,
  trackValue,
} from "./validators.js";

/** A normalized search hit (provider id + value), discriminated by kind. */
type SearchHit =
  | { externalId: string; type: "artist"; value: NormalizedArtist }
  | { externalId: string; type: "track"; value: NormalizedTrack };

const searchType = v.union(v.literal("artist"), v.literal("track"));

const searchResult = v.union(
  v.object({
    externalId: v.string(),
    type: v.literal("artist"),
    value: artistValue,
  }),
  v.object({
    externalId: v.string(),
    type: v.literal("track"),
    value: trackValue,
  }),
);

/**
 * Fetch an artist by provider id, promoting it into the catalog. Returns the
 * unified artist row (cache-through unless `force`).
 */
export const fetchArtist = action({
  args: { externalId: v.string(), force: v.optional(v.boolean()), provider },
  handler: async (ctx, args): Promise<Doc<"artists"> | null> => {
    if (args.force !== true) {
      const existing = await ctx.runQuery(
        internal.catalog.queries.getArtistByProvider,
        { provider: args.provider, providerId: args.externalId },
      );
      if (existing !== null) return existing;
    }
    const adapter = await adapterFor(ctx, args.provider);
    const result = await adapter.getArtist(args.externalId);
    const artistId = await ctx.runMutation(api.catalog.mutations.upsertArtist, {
      externalId: result.externalId,
      provider: args.provider,
      value: result.value,
    });
    return await ctx.runQuery(api.catalog.queries.getArtist, { id: artistId });
  },
  returns: v.union(v.null(), artistDocument),
});

/**
 * Fetch a track by provider id, resolving + promoting its credited artists and
 * the track into the catalog. Returns the unified track row (cache-through
 * unless `force`).
 */
export const fetchTrack = action({
  args: { externalId: v.string(), force: v.optional(v.boolean()), provider },
  handler: async (ctx, args): Promise<Doc<"tracks"> | null> => {
    if (args.force !== true) {
      const existing = await ctx.runQuery(
        internal.catalog.queries.getTrackByProvider,
        { provider: args.provider, providerId: args.externalId },
      );
      if (existing !== null) return existing;
    }
    const adapter = await adapterFor(ctx, args.provider);
    const result = await adapter.getTrack(args.externalId);
    const artistIds = await upsertCreditedArtists(
      ctx,
      args.provider,
      result.value.artists,
    );
    const trackId = await ctx.runMutation(api.catalog.mutations.upsertTrack, {
      artistIds,
      externalId: result.externalId,
      provider: args.provider,
      value: result.value,
    });
    return await ctx.runQuery(api.catalog.queries.getTrack, { id: trackId });
  },
  returns: v.union(v.null(), trackDocument),
});

/**
 * Search a provider for artists or tracks. Returns normalized hits (provider id +
 * value); does not promote — promotion happens on an explicit fetch/import.
 */
export const search = action({
  args: { provider, query: v.string(), type: searchType },
  handler: async (ctx, args): Promise<SearchHit[]> => {
    const adapter = await adapterFor(ctx, args.provider);
    const results = await adapter.search(args.query, args.type);
    return results.map((hit) =>
      hit.type === "artist"
        ? {
            externalId: hit.data.externalId,
            type: hit.type,
            value: hit.data.value,
          }
        : {
            externalId: hit.data.externalId,
            type: hit.type,
            value: hit.data.value,
          },
    );
  },
  returns: v.array(searchResult),
});

/**
 * Resolve a track by ISRC, cross-provider: return the unified catalog track if
 * present, else search the given provider by ISRC and promote the first hit.
 * Powers "playlist from provider A, track data from provider B" — the host
 * imports a playlist's membership, then resolves each ISRC against its preferred
 * provider. `null` if no provider has the ISRC.
 */
export const resolveByIsrc = action({
  args: { isrc: v.string(), provider },
  handler: async (ctx, args): Promise<Doc<"tracks"> | null> => {
    const existing = await ctx.runQuery(api.catalog.queries.getTrackByIsrc, {
      isrc: args.isrc,
    });
    if (existing !== null) return existing;
    const adapter = await adapterFor(ctx, args.provider);
    const hits = await adapter.searchByIsrc(args.isrc);
    const first = hits[0];
    if (first === undefined) return null;
    const artistIds = await upsertCreditedArtists(
      ctx,
      args.provider,
      first.value.artists,
    );
    await ctx.runMutation(api.catalog.mutations.upsertTrack, {
      artistIds,
      externalId: first.externalId,
      provider: args.provider,
      value: first.value,
    });
    return await ctx.runQuery(api.catalog.queries.getTrackByIsrc, {
      isrc: args.isrc,
    });
  },
  returns: v.union(v.null(), trackDocument),
});
