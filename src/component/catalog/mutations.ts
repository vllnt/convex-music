import type { WithoutSystemFields } from "convex/server";
import { type ObjectType, v } from "convex/values";

import type { Provider } from "../../shared.js";
import { definedProps } from "../../shared.js";
import type { Doc, Id } from "../_generated/dataModel.js";
import {
  internalMutation,
  mutation,
  type MutationCtx,
} from "../_generated/server.js";
import { assertNonEmpty } from "../guards.js";
import { stalenessWindowMs } from "../sync/lifecycle.js";
import { artistValue, provider, trackValue } from "../validators.js";

import {
  type ArtistMergeState,
  mergeArtist,
  mergeTrack,
  type ProviderRef,
  type TrackMergeState,
} from "./merge.js";

/** Lowercased, trimmed name — the case-insensitive artist identity key. */
function nameKeyOf(name: string): string {
  return name.trim().toLowerCase();
}

/** Set-union two id lists. */
function unionIds<T extends string>(a: readonly T[], b: readonly T[]): T[] {
  return [...new Set([...a, ...b])];
}

function artistMergeState(document: Doc<"artists">): ArtistMergeState {
  return {
    genres: document.genres,
    ...definedProps({
      country: document.country,
      debutYear: document.debutYear,
      gender: document.gender,
      imageUrl: document.imageUrl,
      members: document.members,
      popularity: document.popularity,
    }),
    providers: document.providers,
  };
}

function trackMergeState(document: Doc<"tracks">): TrackMergeState {
  return {
    genres: document.genres,
    ...definedProps({
      durationMs: document.durationMs,
      popularity: document.popularity,
    }),
    providers: document.providers,
  };
}

/** Find the artist a provider id already resolves to, via the reverse index. */
async function findArtistByProvider(
  ctx: MutationCtx,
  prov: Provider,
  providerId: string,
): Promise<Id<"artists"> | null> {
  const link = await ctx.db
    .query("artistProviders")
    .withIndex("by_provider_id", (q) =>
      q.eq("provider", prov).eq("providerId", providerId),
    )
    .first();
  return link?.artistId ?? null;
}

/** Leave one `(artistId, provider)` link, pointing at `providerId`. */
async function linkArtistProvider(
  ctx: MutationCtx,
  artistId: Id<"artists">,
  source: ProviderRef,
): Promise<void> {
  const { provider: prov, providerId } = source;
  const links = await ctx.db
    .query("artistProviders")
    .withIndex("by_artist", (q) => q.eq("artistId", artistId))
    .collect();
  const sameProvider = links.filter((link) => link.provider === prov);
  await Promise.all(
    sameProvider
      .filter((link) => link.providerId !== providerId)
      .map((link) => ctx.db.delete("artistProviders", link._id)),
  );
  if (!sameProvider.some((link) => link.providerId === providerId)) {
    await ctx.db.insert("artistProviders", {
      artistId,
      provider: prov,
      providerId,
    });
  }
}

/** Find the track a provider id already resolves to, via the reverse index. */
async function findTrackByProvider(
  ctx: MutationCtx,
  prov: Provider,
  providerId: string,
): Promise<Id<"tracks"> | null> {
  const link = await ctx.db
    .query("trackProviders")
    .withIndex("by_provider_id", (q) =>
      q.eq("provider", prov).eq("providerId", providerId),
    )
    .first();
  return link?.trackId ?? null;
}

/** Leave one `(trackId, provider)` link, pointing at `providerId`. */
async function linkTrackProvider(
  ctx: MutationCtx,
  trackId: Id<"tracks">,
  source: ProviderRef,
): Promise<void> {
  const { provider: prov, providerId } = source;
  const links = await ctx.db
    .query("trackProviders")
    .withIndex("by_track", (q) => q.eq("trackId", trackId))
    .collect();
  const sameProvider = links.filter((link) => link.provider === prov);
  await Promise.all(
    sameProvider
      .filter((link) => link.providerId !== providerId)
      .map((link) => ctx.db.delete("trackProviders", link._id)),
  );
  if (!sameProvider.some((link) => link.providerId === providerId)) {
    await ctx.db.insert("trackProviders", {
      provider: prov,
      providerId,
      trackId,
    });
  }
}

const upsertArtistArgs = {
  externalId: v.string(),
  provider,
  value: artistValue,
};

/** Sync columns of a row that a provider import wrote now. */
function syncedFields(now: number, popularity?: number) {
  return {
    lastSyncedAt: now,
    nextSyncAt: now + stalenessWindowMs(popularity),
    syncStatus: "synced" as const,
    updatedAt: now,
  };
}

/** A successful sync clears the error state of an existing row. */
const CLEARED_SYNC_ERROR = {
  lastSyncError: undefined,
  syncRetryCount: undefined,
};

/** The artist a provider artist resolves to: its provider link, else its `nameKey`. */
async function findArtistFor(
  ctx: MutationCtx,
  source: ProviderRef,
  nameKey: string,
): Promise<Doc<"artists"> | null> {
  const linked = await findArtistByProvider(
    ctx,
    source.provider,
    source.providerId,
  );
  if (linked) return await ctx.db.get("artists", linked);
  return await ctx.db
    .query("artists")
    .withIndex("by_name_key", (q) => q.eq("nameKey", nameKey))
    .first();
}

/** Insert the artist, or patch the existing row. Returns the artist id. */
async function saveArtist(
  ctx: MutationCtx,
  existing: Doc<"artists"> | null,
  fields: WithoutSystemFields<Doc<"artists">>,
): Promise<Id<"artists">> {
  if (!existing) return await ctx.db.insert("artists", fields);
  await ctx.db.patch("artists", existing._id, {
    ...fields,
    ...CLEARED_SYNC_ERROR,
  });
  return existing._id;
}

async function upsertArtistRecord(
  ctx: MutationCtx,
  args: ObjectType<typeof upsertArtistArgs>,
): Promise<Id<"artists">> {
  assertNonEmpty(args.externalId, "externalId");
  assertNonEmpty(args.value.name.trim(), "name");
  const now = Date.now();
  const nameKey = nameKeyOf(args.value.name);
  const source = { provider: args.provider, providerId: args.externalId };
  const existing = await findArtistFor(ctx, source, nameKey);
  const merged = mergeArtist(
    existing ? artistMergeState(existing) : null,
    source,
    args.value,
  );
  const artistId = await saveArtist(ctx, existing, {
    name: args.value.name,
    nameKey,
    ...merged,
    ...syncedFields(now, merged.popularity),
  });
  await linkArtistProvider(ctx, artistId, source);
  return artistId;
}

/**
 * Upsert one provider's artist into the unified catalog. Identity resolves by the
 * existing provider link first, else by case-normalized name (`nameKey`). Merged
 * across providers via `providers[]`. Returns the artist id.
 *
 * Limitation: name-only fallback is lossy — a rename can split one artist across
 * providers, and two distinct same-named artists collapse into one. A stable
 * cross-provider id (MusicBrainz MBID) keyed ahead of name is the planned
 * hardening; until then keep one provider authoritative per artist where exact.
 */
export const upsertArtist = mutation({
  args: upsertArtistArgs,
  handler: upsertArtistRecord,
  returns: v.id("artists"),
});

/**
 * Give a same-named artist this provider's entry and link, only when it has
 * none for the provider yet; a credit never replaces what an import stored.
 */
async function addCreditedProvider(
  ctx: MutationCtx,
  existing: Doc<"artists">,
  source: ProviderRef,
): Promise<void> {
  if (existing.providers.some((entry) => entry.provider === source.provider)) {
    return;
  }
  await ctx.db.patch("artists", existing._id, {
    providers: [
      ...existing.providers,
      { genres: [], provider: source.provider, providerId: source.providerId },
    ],
    updatedAt: Date.now(),
  });
  await linkArtistProvider(ctx, existing._id, source);
}

/**
 * Resolve an artist credited on a track, album or playlist to its catalog row
 * without overwriting it. A provider id already linked returns its row
 * unchanged. Otherwise a row with the same name gets this provider's entry and
 * link only if it has none for this provider; with no such row, a new one is
 * created (as `upsertArtist` would). Existing provider entries (image, url,
 * popularity, genres) and sync fields are never touched: a credit carries only
 * a name, so it must not replace what a full artist import stored.
 */
export const linkCreditedArtist = internalMutation({
  args: { externalId: v.string(), name: v.string(), provider },
  handler: async (ctx, args): Promise<Id<"artists">> => {
    const linked = await findArtistByProvider(
      ctx,
      args.provider,
      args.externalId,
    );
    if (linked !== null) return linked;
    const existing = await ctx.db
      .query("artists")
      .withIndex("by_name_key", (q) => q.eq("nameKey", nameKeyOf(args.name)))
      .first();
    if (existing === null) {
      return await upsertArtistRecord(ctx, {
        externalId: args.externalId,
        provider: args.provider,
        value: { genres: [], name: args.name },
      });
    }
    await addCreditedProvider(ctx, existing, {
      provider: args.provider,
      providerId: args.externalId,
    });
    return existing._id;
  },
  returns: v.id("artists"),
});

/**
 * Upsert one provider's track into the unified catalog (identity by ISRC; merged
 * across providers). `artistIds` are the resolved catalog artist ids to relate.
 * Throws if the track has no ISRC (the identity guard). Returns the track id.
 */
const upsertTrackArgs = {
  artistIds: v.optional(v.array(v.id("artists"))),
  externalId: v.string(),
  provider,
  value: trackValue,
};

/**
 * ISRC-mismatch guard (catalog-store.1): if this provider id already maps to a
 * track with a DIFFERENT ISRC, the provider disagrees on identity — throw
 * rather than re-point the link with no error (which would orphan provenance).
 */
async function assertSameIsrc(
  ctx: MutationCtx,
  source: ProviderRef,
  isrc: string,
): Promise<void> {
  const priorLink = await findTrackByProvider(
    ctx,
    source.provider,
    source.providerId,
  );
  const priorTrack = priorLink ? await ctx.db.get("tracks", priorLink) : null;
  if (priorTrack && priorTrack.isrc !== isrc) {
    throw new Error(
      `provider ${source.provider} id ${source.providerId} changed ISRC ` +
        `${priorTrack.isrc} -> ${isrc}; refusing to silently re-link`,
    );
  }
}

/** Insert the track, or patch the existing row. Returns the track id. */
async function saveTrack(
  ctx: MutationCtx,
  existing: Doc<"tracks"> | null,
  fields: WithoutSystemFields<Doc<"tracks">>,
): Promise<Id<"tracks">> {
  if (!existing) return await ctx.db.insert("tracks", fields);
  await ctx.db.patch("tracks", existing._id, {
    ...fields,
    ...CLEARED_SYNC_ERROR,
  });
  return existing._id;
}

/** A track's ISRC, its catalog identity: a track without one is rejected. */
function requireIsrc(value: { isrc?: string }): string {
  if (value.isrc === undefined) {
    throw new Error("upsertTrack requires the track to carry an ISRC");
  }
  assertNonEmpty(value.isrc, "isrc");
  return value.isrc;
}

async function upsertTrackRecord(
  ctx: MutationCtx,
  args: ObjectType<typeof upsertTrackArgs>,
): Promise<Id<"tracks">> {
  const isrc = requireIsrc(args.value);
  assertNonEmpty(args.externalId, "externalId");
  const now = Date.now();
  const source = { provider: args.provider, providerId: args.externalId };
  await assertSameIsrc(ctx, source, isrc);
  const existing = await ctx.db
    .query("tracks")
    .withIndex("by_isrc", (q) => q.eq("isrc", isrc))
    .unique();
  const merged = mergeTrack(
    existing ? trackMergeState(existing) : null,
    source,
    args.value,
  );
  const trackId = await saveTrack(ctx, existing, {
    artistIds: unionIds(existing?.artistIds ?? [], args.artistIds ?? []),
    isrc,
    title: args.value.title,
    ...merged,
    ...syncedFields(now, merged.popularity),
  });
  await linkTrackProvider(ctx, trackId, source);
  return trackId;
}

export const upsertTrack = mutation({
  args: upsertTrackArgs,
  handler: upsertTrackRecord,
  returns: v.id("tracks"),
});

export const UPSERT_TRACKS_BATCH = 50;

export const upsertTracks = internalMutation({
  args: {
    provider,
    tracks: v.array(
      v.object({
        artistIds: v.optional(v.array(v.id("artists"))),
        externalId: v.string(),
        value: trackValue,
      }),
    ),
  },
  handler: async (ctx, args) => {
    if (args.tracks.length > UPSERT_TRACKS_BATCH) {
      throw new Error(
        `upsertTracks accepts at most ${String(UPSERT_TRACKS_BATCH)} tracks`,
      );
    }
    const results: ({ error: string } | { trackId: Id<"tracks"> })[] = [];
    for (const track of args.tracks) {
      try {
        results.push({
          trackId: await upsertTrackRecord(ctx, {
            provider: args.provider,
            ...track,
          }),
        });
      } catch (error) {
        results.push({ error: String(error).replace(/^Error: /, "") });
      }
    }
    return results;
  },
  returns: v.array(
    v.union(
      v.object({ trackId: v.id("tracks") }),
      v.object({ error: v.string() }),
    ),
  ),
});

/**
 * Membership after an upsert: `trackIds` replaces the stored list, unless the
 * caller marks it partial (`membershipComplete: false`), which merges it in.
 */
function membershipAfter(
  stored: null | { trackIds: Id<"tracks">[] },
  given: { membershipComplete?: boolean; trackIds: Id<"tracks">[] },
) {
  return {
    membershipComplete: given.membershipComplete ?? true,
    trackIds:
      stored && given.membershipComplete === false
        ? unionIds(stored.trackIds, given.trackIds)
        : given.trackIds,
  };
}

/**
 * Upsert a playlist by its source-provider identity. `trackIds` is the resolved
 * ordered membership (replace semantics; diff-aware membership is `catalog-store.7`).
 */
export const upsertPlaylist = mutation({
  args: {
    coverUrl: v.optional(v.string()),
    description: v.optional(v.string()),
    membershipComplete: v.optional(v.boolean()),
    owner: v.optional(v.string()),
    provider,
    providerId: v.string(),
    title: v.string(),
    trackIds: v.array(v.id("tracks")),
    url: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<Id<"playlists">> => {
    assertNonEmpty(args.providerId, "providerId");
    const existing = await ctx.db
      .query("playlists")
      .withIndex("by_provider", (q) =>
        q.eq("provider", args.provider).eq("providerId", args.providerId),
      )
      .unique();
    // The validator leaves out the optional args a caller did not pass.
    const { membershipComplete, trackIds, ...given } = args;
    const fields = {
      ...given,
      ...membershipAfter(existing, args),
      ...syncedFields(Date.now()),
    };
    if (existing) {
      // Optional fields the caller left out are cleared.
      await ctx.db.patch("playlists", existing._id, {
        coverUrl: undefined,
        description: undefined,
        owner: undefined,
        url: undefined,
        ...fields,
      });
      return existing._id;
    }
    return await ctx.db.insert("playlists", fields);
  },
  returns: v.id("playlists"),
});

/** Upsert an album by source-provider identity (provider + providerId). */
export const upsertAlbum = mutation({
  args: {
    artistIds: v.array(v.id("artists")),
    coverUrl: v.optional(v.string()),
    membershipComplete: v.optional(v.boolean()),
    provider,
    providerId: v.string(),
    releaseDate: v.optional(v.string()),
    title: v.string(),
    trackCount: v.optional(v.number()),
    trackIds: v.array(v.id("tracks")),
    url: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<Id<"albums">> => {
    assertNonEmpty(args.providerId, "providerId");
    const existing = await ctx.db
      .query("albums")
      .withIndex("by_provider", (q) =>
        q.eq("provider", args.provider).eq("providerId", args.providerId),
      )
      .unique();
    // The validator leaves out the optional args a caller did not pass.
    const { membershipComplete, trackIds, ...given } = args;
    const fields = {
      ...given,
      ...membershipAfter(existing, args),
      ...syncedFields(Date.now()),
    };
    if (existing) {
      // Optional fields the caller left out are cleared.
      await ctx.db.patch("albums", existing._id, {
        coverUrl: undefined,
        releaseDate: undefined,
        trackCount: undefined,
        url: undefined,
        ...fields,
      });
      return existing._id;
    }
    return await ctx.db.insert("albums", fields);
  },
  returns: v.id("albums"),
});
