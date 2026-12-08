import { v } from "convex/values";

import { definedProps } from "../../shared.js";
import type { Doc } from "../_generated/dataModel.js";
import { internalQuery, query } from "../_generated/server.js";
import { assertLimit } from "../guards.js";
import {
  albumDocument as albumDocument,
  artistDocument as artistDocument,
  playlistDocument as playlistDocument,
  provider,
  trackDocument as trackDocument,
} from "../validators.js";

import { orderByDailyRotation, utcDateBucket } from "./browse_order.js";
import { projectField } from "./field_source_policy.js";

/** Single-source field policy: pick one provider's value (`from`) or the first
 * available in preference order (`prefer`). Applies to any per-provider field
 * (artist image, track preview). */
const fieldSourcePolicy = v.union(
  v.object({ from: provider }),
  v.object({ prefer: v.array(provider) }),
);

/** Default rows scanned by `selectEligible` before ordering. */
const DEFAULT_SCAN_LIMIT = 1000;
/** Default search result cap. */
const DEFAULT_SEARCH_LIMIT = 20;

/** Fetch one unified artist by id. */
export const getArtist = query({
  args: { id: v.id("artists") },
  handler: async (ctx, args) => await ctx.db.get("artists", args.id),
  returns: v.union(v.null(), artistDocument),
});

/** Fetch one unified track by id. */
export const getTrack = query({
  args: { id: v.id("tracks") },
  handler: async (ctx, args) => await ctx.db.get("tracks", args.id),
  returns: v.union(v.null(), trackDocument),
});

/** Fetch one playlist by id. */
export const getPlaylist = query({
  args: { id: v.id("playlists") },
  handler: async (ctx, args) => await ctx.db.get("playlists", args.id),
  returns: v.union(v.null(), playlistDocument),
});

/** Fetch one album by id. */
export const getAlbum = query({
  args: { id: v.id("albums") },
  handler: async (ctx, args) => await ctx.db.get("albums", args.id),
  returns: v.union(v.null(), albumDocument),
});

/** Resolve an album by its source-provider identity. */
export const getAlbumByProvider = query({
  args: { provider, providerId: v.string() },
  handler: async (ctx, args) =>
    await ctx.db
      .query("albums")
      .withIndex("by_provider", (q) =>
        q.eq("provider", args.provider).eq("providerId", args.providerId),
      )
      .unique(),
  returns: v.union(v.null(), albumDocument),
});

/** Resolve a track by ISRC (the canonical track identity). */
export const getTrackByIsrc = query({
  args: { isrc: v.string() },
  handler: async (ctx, args) =>
    await ctx.db
      .query("tracks")
      .withIndex("by_isrc", (q) => q.eq("isrc", args.isrc))
      .unique(),
  returns: v.union(v.null(), trackDocument),
});

/** Resolve the unified artist a provider id maps to (via the reverse index). */
export const getArtistByProvider = internalQuery({
  args: { provider, providerId: v.string() },
  handler: async (ctx, args) => {
    const link = await ctx.db
      .query("artistProviders")
      .withIndex("by_provider_id", (q) =>
        q.eq("provider", args.provider).eq("providerId", args.providerId),
      )
      .first();
    return link === null ? null : await ctx.db.get("artists", link.artistId);
  },
  returns: v.union(v.null(), artistDocument),
});

/** Resolve the unified track a provider id maps to (via the reverse index). */
export const getTrackByProvider = internalQuery({
  args: { provider, providerId: v.string() },
  handler: async (ctx, args) => {
    const link = await ctx.db
      .query("trackProviders")
      .withIndex("by_provider_id", (q) =>
        q.eq("provider", args.provider).eq("providerId", args.providerId),
      )
      .first();
    return link === null ? null : await ctx.db.get("tracks", link.trackId);
  },
  returns: v.union(v.null(), trackDocument),
});

/**
 * Resolve an artist's profile image per a source policy (artist-image-auto-sync):
 * the field-source policy applied to `imageUrl`, picking from the artist's
 * per-provider provenance, falling back to the canonical image. Resolved via the
 * provider reverse index; `null` if the provider id is unknown.
 */
export const getArtistImage = query({
  args: {
    policy: v.optional(fieldSourcePolicy),
    provider,
    providerId: v.string(),
  },
  handler: async (ctx, args) => {
    const link = await ctx.db
      .query("artistProviders")
      .withIndex("by_provider_id", (q) =>
        q.eq("provider", args.provider).eq("providerId", args.providerId),
      )
      .first();
    const artist =
      link === null ? null : await ctx.db.get("artists", link.artistId);
    return artist === null
      ? null
      : (projectField(
          { entries: artist.providers, ...definedProps({ spec: args.policy }) },
          (entry) => entry.imageUrl,
          artist.imageUrl,
        ) ?? null);
  },
  returns: v.union(v.null(), v.string()),
});

export const getTrackPreview = query({
  args: {
    policy: v.optional(fieldSourcePolicy),
    provider,
    providerId: v.string(),
  },
  handler: async (ctx, args) => {
    const link = await ctx.db
      .query("trackProviders")
      .withIndex("by_provider_id", (q) =>
        q.eq("provider", args.provider).eq("providerId", args.providerId),
      )
      .first();
    const track =
      link === null ? null : await ctx.db.get("tracks", link.trackId);
    return track === null
      ? null
      : (projectField(
          { entries: track.providers, ...definedProps({ spec: args.policy }) },
          (entry) => entry.previewUrl,
        ) ?? null);
  },
  returns: v.union(v.null(), v.string()),
});

/** Full-text search artists by name. */
export const searchArtists = query({
  args: { limit: v.optional(v.number()), query: v.string() },
  handler: async (ctx, args) => {
    assertLimit(args.limit);
    return await ctx.db
      .query("artists")
      .withSearchIndex("search_name", (q) => q.search("name", args.query))
      .take(args.limit ?? DEFAULT_SEARCH_LIMIT);
  },
  returns: v.array(artistDocument),
});

/** Full-text search tracks by title. */
export const searchTracks = query({
  args: { limit: v.optional(v.number()), query: v.string() },
  handler: async (ctx, args) => {
    assertLimit(args.limit);
    return await ctx.db
      .query("tracks")
      .withSearchIndex("search_title", (q) => q.search("title", args.query))
      .take(args.limit ?? DEFAULT_SEARCH_LIMIT);
  },
  returns: v.array(trackDocument),
});

/**
 * Select up to `limit` catalog rows of a kind, excluding `excludeIds`, ordered by
 * a stable rotation. Default `salt` is the UTC day (rotates daily); pass a custom
 * `salt` for a different deterministic shuffle. The selection primitive for daily
 * pickers — the daily-puzzle assignment (freeze, no-repeat) stays host-side.
 *
 * The eligible universe is the first `scanLimit` rows (creation order); rows past
 * it are not selectable. Keep a catalog under `scanLimit`, or raise it, so the
 * rotation draws from the whole catalog rather than a fixed prefix.
 */
export const selectEligible = query({
  args: {
    excludeIds: v.optional(v.array(v.string())),
    kind: v.union(v.literal("artist"), v.literal("track")),
    limit: v.number(),
    salt: v.optional(v.string()),
    scanLimit: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<(Doc<"artists"> | Doc<"tracks">)[]> => {
    assertLimit(args.limit);
    assertLimit(args.scanLimit, "scanLimit");
    const salt = args.salt ?? utcDateBucket(Date.now());
    const exclude = new Set(args.excludeIds ?? []);
    const scanLimit = args.scanLimit ?? DEFAULT_SCAN_LIMIT;
    const candidates: (Doc<"artists"> | Doc<"tracks">)[] =
      args.kind === "artist"
        ? await ctx.db.query("artists").take(scanLimit)
        : await ctx.db.query("tracks").take(scanLimit);
    const eligible = candidates.filter((row) => !exclude.has(row._id));
    return orderByDailyRotation(eligible, salt).slice(0, args.limit);
  },
  returns: v.array(v.union(artistDocument, trackDocument)),
});
