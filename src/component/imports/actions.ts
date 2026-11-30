/**
 * Import entry points + traversal. An entry point creates a control-plane request
 * (dedup-aware) then runs the traversal, which resolves the target (by provider
 * id or by name-search), fetches it via the adapter, promotes it into the
 * catalog, and drives the request through `running → completed | failed`. The
 * traversal reuses the tested token + adapter + catalog-upsert layers.
 */

import type { FunctionArgs } from "convex/server";
import { type ObjectType, v } from "convex/values";
import { api, internal } from "../_generated/api.js";
import type { Id } from "../_generated/dataModel.js";
import {
  type ActionCtx,
  action,
  internalAction,
} from "../_generated/server.js";
import type { Provider } from "../../shared.js";
import {
  IMPORT_CONCURRENCY,
  upsertCreditedArtists,
  upsertTracksBatched,
} from "../catalog/promote.js";
import { adapterFor } from "../providers/actions.js";
import { mapWithConcurrency } from "../providers/fetch.js";
import type { MusicProvider, ProviderTrack } from "../providers/types.js";
import {
  artistTracksMode,
  importMode,
  importPriority,
  importStatus,
  provider,
} from "../validators.js";
import type { ImportStatus } from "./state.js";
import { assertLimit } from "../guards.js";

async function heartbeat(ctx: ActionCtx, requestId: Id<"importRequests">): Promise<void> {
  await ctx.runMutation(internal.imports.mutations.heartbeat, { requestId });
}

/** How an import artist is targeted. */
const artistTargetMode = v.union(v.literal("name"), v.literal("providerId"));

/** The request id + the request's terminal (or, when deduped, current) status. */
export type ImportOutcome = { requestId: string; status: ImportStatus };

/**
 * Create the control-plane request, then EITHER attach to an existing in-flight
 * request (dedup collapse — return its current status WITHOUT re-running the
 * traversal, so a duplicate import doesn't double-fetch/double-write) OR run the
 * traversal for the freshly-queued request. Shared by every entry point.
 */
async function runOrDedupe(
  ctx: ActionCtx,
  createArgs: FunctionArgs<typeof api.imports.mutations.createRequest>,
  run: (requestId: Id<"importRequests">) => Promise<{ status: ImportStatus }>,
): Promise<ImportOutcome> {
  const { requestId, deduped, status } = await ctx.runMutation(
    api.imports.mutations.createRequest,
    createArgs,
  );
  if (deduped) {
    return { requestId, status };
  }
  const result = await run(requestId);
  return { requestId, status: result.status };
}

/**
 * Promote a list of provider tracks into the catalog: keep the ISRC-bearing
 * ones, recover ISRC-less ones via the adapter's batch fetch when supported
 * (else drop them), and upsert each track + its credited artists. Returns the
 * unified track ids. Shared by the artist, playlist + album import traversals;
 * an artist import passes its artist as `leadArtistId`, which every track then
 * lists first. When `onLookupError` is given, a failed ISRC lookup is passed to
 * it and the tracks that already have an ISRC are still stored (artist
 * imports); without it the lookup error is thrown (album and playlist imports).
 */
async function promoteTracks(
  ctx: ActionCtx,
  prov: Provider,
  adapter: MusicProvider,
  tracks: ProviderTrack[],
  leadArtistId?: Id<"artists">,
  onLookupError?: (error: unknown) => void,
): Promise<Array<Id<"tracks">>> {
  const promotable = tracks.filter((track) => track.value.isrc !== undefined);
  const needsEnrich = tracks.filter((track) => track.value.isrc === undefined);
  let enriched: ProviderTrack[] = [];
  if (needsEnrich.length > 0 && adapter.getSeveralTracks !== undefined) {
    try {
      enriched = (
        await adapter.getSeveralTracks(needsEnrich.map((track) => track.externalId))
      ).filter((track) => track.value.isrc !== undefined);
    } catch (err) {
      if (onLookupError === undefined) throw err;
      onLookupError(err);
    }
  }
  const withArtists = await mapWithConcurrency(
    [...promotable, ...enriched],
    IMPORT_CONCURRENCY,
    async (track) => ({
      externalId: track.externalId,
      value: track.value,
      artistIds: withLead(
        leadArtistId,
        await upsertCreditedArtists(ctx, prov, track.value.artists),
      ),
    }),
  );
  return await upsertTracksBatched(ctx, prov, withArtists);
}

/** Put `lead` first in `ids`, once. */
function withLead(
  lead: Id<"artists"> | undefined,
  ids: Array<Id<"artists">>,
): Array<Id<"artists">> {
  return lead === undefined ? ids : [lead, ...ids.filter((id) => id !== lead)];
}

/**
 * Run an artist import: resolve the artist's provider id (directly or via
 * name-search), fetch + promote it into the catalog, and complete (or fail) the
 * request. Returns the terminal status.
 */
const runArtistImportArgs = {
  requestId: v.id("importRequests"),
  provider,
  targetMode: artistTargetMode,
  name: v.string(),
  providerId: v.string(),
  withTracks: v.optional(v.boolean()),
  tracks: v.optional(artistTracksMode),
};

async function runArtistImportFlow(
  ctx: ActionCtx,
  args: ObjectType<typeof runArtistImportArgs>,
): Promise<{ status: "completed" | "failed" }> {
  await ctx.runMutation(internal.imports.mutations.markStarted, {
    requestId: args.requestId,
  });
  try {
    let externalId = args.providerId;
    let searchAdapter: MusicProvider | undefined;
    if (args.targetMode === "name") {
      searchAdapter = await adapterFor(ctx, args.provider);
      const hits = await searchAdapter.search(args.name, "artist");
      const first = hits[0];
      if (first === undefined) {
        throw new Error(`no artist found for "${args.name}"`);
      }
      externalId = first.data.externalId;
    }
    if (externalId === "") {
      throw new Error("import by providerId requires a providerId");
    }
    const adapter = searchAdapter ?? (await adapterFor(ctx, args.provider));
    const result = await adapter.getArtist(externalId);
    await heartbeat(ctx, args.requestId);
    const artistId = await ctx.runMutation(
      api.catalog.mutations.upsertArtist,
      {
        provider: args.provider,
        externalId: result.externalId,
        value: result.value,
      },
    );
    let trackCount = 0;
    let tracksError: string | undefined;
    // `tracks` is the typed depth; `withTracks: true` stays a back-compat alias
    // for `top`. none = artist only, top = top tracks, all = via albums.
    const tracksMode =
      args.tracks ?? (args.withTracks === true ? "top" : "none");
    if (tracksMode !== "none") {
      // Partial-failure tolerance: a failed tracks sub-step (e.g. a provider
      // 403 on top-tracks, or a facts-only provider rejecting albums) must NOT
      // fail the whole artist import — the artist is already promoted; record
      // the error (not silently swallow it) and complete partial.
      try {
        const fetched =
          tracksMode === "all"
            ? (await adapter.getArtistAlbums(externalId)).albums.flatMap(
                (album) => album.tracks,
              )
            : await adapter.getArtistTopTracks(externalId);
        await heartbeat(ctx, args.requestId);
        // Album tracks carry no ISRC on some providers (Spotify), so they are
        // looked up like album and playlist tracks before they can be stored.
        // If that lookup fails, the tracks that have an ISRC are still stored
        // and the import is reported as tracks partial.
        const trackIds = await promoteTracks(
          ctx,
          args.provider,
          adapter,
          fetched,
          artistId,
          (err) => {
            tracksError = String(err);
          },
        );
        trackCount = trackIds.length;
      } catch (err) {
        tracksError = String(err);
      }
    }
    await ctx.runMutation(internal.imports.mutations.markCompleted, {
      requestId: args.requestId,
      resolvedArtistId: artistId,
      resultSummary: `imported artist ${result.value.name} (+${trackCount} tracks${
        tracksError !== undefined ? `, tracks partial: ${tracksError}` : ""
      })`,
    });
    return { status: "completed" };
  } catch (err) {
    await ctx.runMutation(internal.imports.mutations.markFailed, {
      requestId: args.requestId,
      status: "failed",
      errorSummary: String(err),
    });
    return { status: "failed" };
  }
}

export const runArtistImport = internalAction({
  args: runArtistImportArgs,
  returns: v.object({ status: importStatus }),
  handler: runArtistImportFlow,
});

/**
 * Import an artist by name or provider id, promoting it into the catalog. Creates
 * a dedup-aware control-plane request, runs the traversal, and returns the
 * request id + terminal status.
 */
const importArtistArgs = {
  provider,
  targetMode: artistTargetMode,
  name: v.optional(v.string()),
  providerId: v.optional(v.string()),
  withTracks: v.optional(v.boolean()),
  tracks: v.optional(artistTracksMode),
  mode: v.optional(importMode),
  priority: v.optional(importPriority),
};

export async function importArtistFlow(
  ctx: ActionCtx,
  args: ObjectType<typeof importArtistArgs>,
): Promise<ImportOutcome> {
  return runOrDedupe(
    ctx,
    {
      entityType: "artist",
      requestType: args.mode ?? "import",
      targetMode: args.targetMode,
      providerScope: args.provider,
      provider: args.provider,
      providerId: args.providerId,
      name: args.name,
      withTracks: args.withTracks,
      tracks: args.tracks,
      priority: args.priority,
    },
    (requestId) =>
      runArtistImportFlow(ctx, {
        requestId,
        provider: args.provider,
        targetMode: args.targetMode,
        name: args.name ?? "",
        providerId: args.providerId ?? "",
        withTracks: args.withTracks,
        tracks: args.tracks,
      }),
  );
}

export const importArtist = action({
  args: importArtistArgs,
  returns: v.object({ requestId: v.string(), status: importStatus }),
  handler: importArtistFlow,
});

/**
 * Run a track import: fetch the track by provider id, resolve + promote its
 * credited artists, and complete (or fail) the request. Returns the terminal
 * status.
 */
const runTrackImportArgs = {
  requestId: v.id("importRequests"),
  provider,
  providerId: v.string(),
  withAlbum: v.optional(v.boolean()),
};

async function runTrackImportFlow(
  ctx: ActionCtx,
  args: ObjectType<typeof runTrackImportArgs>,
): Promise<{ status: "completed" | "failed" }> {
  await ctx.runMutation(internal.imports.mutations.markStarted, {
    requestId: args.requestId,
  });
  try {
    if (args.providerId === "") {
      throw new Error("track import requires a providerId");
    }
    const adapter = await adapterFor(ctx, args.provider);
    const result = await adapter.getTrack(args.providerId);
    await heartbeat(ctx, args.requestId);
    const artistIds = await upsertCreditedArtists(
      ctx,
      args.provider,
      result.value.artists,
    );
    const trackId = await ctx.runMutation(api.catalog.mutations.upsertTrack, {
      provider: args.provider,
      externalId: result.externalId,
      value: result.value,
      artistIds,
    });
    // Optionally pull the track's album too (its own nested import request).
    if (args.withAlbum === true && result.value.albumId !== undefined) {
      await importAlbumFlow(ctx, {
        provider: args.provider,
        providerId: result.value.albumId,
      });
    }
    await ctx.runMutation(internal.imports.mutations.markCompleted, {
      requestId: args.requestId,
      resolvedTrackId: trackId,
      resultSummary: `imported track ${result.value.title}`,
    });
    return { status: "completed" };
  } catch (err) {
    await ctx.runMutation(internal.imports.mutations.markFailed, {
      requestId: args.requestId,
      status: "failed",
      errorSummary: String(err),
    });
    return { status: "failed" };
  }
}

export const runTrackImport = internalAction({
  args: runTrackImportArgs,
  returns: v.object({ status: importStatus }),
  handler: runTrackImportFlow,
});

/**
 * Import a track by provider id, promoting it + its credited artists into the
 * catalog. Returns the request id + terminal status.
 */
const importTrackArgs = {
  provider,
  providerId: v.string(),
  withAlbum: v.optional(v.boolean()),
  mode: v.optional(importMode),
  priority: v.optional(importPriority),
};

export async function importTrackFlow(
  ctx: ActionCtx,
  args: ObjectType<typeof importTrackArgs>,
): Promise<ImportOutcome> {
  return runOrDedupe(
    ctx,
    {
      entityType: "track",
      requestType: args.mode ?? "import",
      targetMode: "providerId",
      providerScope: args.provider,
      provider: args.provider,
      providerId: args.providerId,
      withAlbum: args.withAlbum,
      priority: args.priority,
    },
    (requestId) =>
      runTrackImportFlow(ctx, {
        requestId,
        provider: args.provider,
        providerId: args.providerId,
        withAlbum: args.withAlbum,
      }),
  );
}

export const importTrack = action({
  args: importTrackArgs,
  returns: v.object({ requestId: v.string(), status: importStatus }),
  handler: importTrackFlow,
});

/**
 * Run a playlist import: fetch the playlist, promote its ISRC-bearing tracks (+
 * their credited artists) into the catalog, store the playlist with its resolved
 * membership, and complete (or fail) the request. ISRC-less tracks are skipped
 * (they can't be unified).
 */
const runPlaylistImportArgs = {
  requestId: v.id("importRequests"),
  provider,
  providerId: v.string(),
  limit: v.optional(v.number()),
};

async function runPlaylistImportFlow(
  ctx: ActionCtx,
  args: ObjectType<typeof runPlaylistImportArgs>,
): Promise<{ status: "completed" | "failed" }> {
  await ctx.runMutation(internal.imports.mutations.markStarted, {
    requestId: args.requestId,
  });
  try {
    if (args.providerId === "") {
      throw new Error("playlist import requires a providerId");
    }
    const adapter = await adapterFor(ctx, args.provider);
    const playlist = await adapter.getPlaylist(args.providerId);
    await heartbeat(ctx, args.requestId);
    // Optional cap on how many of the playlist's tracks to import.
    const tracks =
      args.limit === undefined
        ? playlist.tracks
        : playlist.tracks.slice(0, args.limit);
    const trackIds = await promoteTracks(
      ctx,
      args.provider,
      adapter,
      tracks,
    );
    await heartbeat(ctx, args.requestId);
    const playlistId = await ctx.runMutation(
      api.catalog.mutations.upsertPlaylist,
      {
        provider: args.provider,
        providerId: playlist.externalId,
        title: playlist.value.title,
        description: playlist.value.description,
        coverUrl: playlist.value.coverUrl,
        url: playlist.value.url,
        owner: playlist.value.owner,
        trackIds,
        membershipComplete: args.limit === undefined && playlist.isPartial !== true,
      },
    );
    await ctx.runMutation(internal.imports.mutations.markCompleted, {
      requestId: args.requestId,
      resolvedPlaylistId: playlistId,
      resultSummary: `imported playlist ${playlist.value.title} (${trackIds.length} tracks)`,
    });
    return { status: "completed" };
  } catch (err) {
    await ctx.runMutation(internal.imports.mutations.markFailed, {
      requestId: args.requestId,
      status: "failed",
      errorSummary: String(err),
    });
    return { status: "failed" };
  }
}

export const runPlaylistImport = internalAction({
  args: runPlaylistImportArgs,
  returns: v.object({ status: importStatus }),
  handler: runPlaylistImportFlow,
});

/**
 * Import a playlist by provider id, promoting its tracks + storing membership.
 * Returns the request id + terminal status.
 */
const importPlaylistArgs = {
  provider,
  providerId: v.string(),
  limit: v.optional(v.number()),
  mode: v.optional(importMode),
  priority: v.optional(importPriority),
};

export async function importPlaylistFlow(
  ctx: ActionCtx,
  args: ObjectType<typeof importPlaylistArgs>,
): Promise<ImportOutcome> {
  assertLimit(args.limit);
  return runOrDedupe(
    ctx,
    {
      entityType: "playlist",
      requestType: args.mode ?? "import",
      targetMode: "providerId",
      providerScope: args.provider,
      provider: args.provider,
      providerId: args.providerId,
      priority: args.priority,
    },
    (requestId) =>
      runPlaylistImportFlow(ctx, {
        requestId,
        provider: args.provider,
        providerId: args.providerId,
        limit: args.limit,
      }),
  );
}

export const importPlaylist = action({
  args: importPlaylistArgs,
  returns: v.object({ requestId: v.string(), status: importStatus }),
  handler: importPlaylistFlow,
});

/**
 * Run an album import: fetch the album by provider id, promote its ISRC tracks
 * (with enrichment) + its credited artists, store the album row, and complete
 * (or fail) the request. Returns the terminal status.
 */
const runAlbumImportArgs = {
  requestId: v.id("importRequests"),
  provider,
  providerId: v.string(),
  limit: v.optional(v.number()),
};

async function runAlbumImportFlow(
  ctx: ActionCtx,
  args: ObjectType<typeof runAlbumImportArgs>,
): Promise<{ status: "completed" | "failed" }> {
  await ctx.runMutation(internal.imports.mutations.markStarted, {
    requestId: args.requestId,
  });
  try {
    if (args.providerId === "") {
      throw new Error("album import requires a providerId");
    }
    const adapter = await adapterFor(ctx, args.provider);
    const album = await adapter.getAlbum(args.providerId);
    await heartbeat(ctx, args.requestId);
    const tracks =
      args.limit === undefined
        ? album.tracks
        : album.tracks.slice(0, args.limit);
    const trackIds = await promoteTracks(
      ctx,
      args.provider,
      adapter,
      tracks,
    );
    await heartbeat(ctx, args.requestId);
    const albumArtistIds = await upsertCreditedArtists(
      ctx,
      args.provider,
      album.value.artists,
    );
    const albumId = await ctx.runMutation(
      api.catalog.mutations.upsertAlbum,
      {
        provider: args.provider,
        providerId: album.externalId,
        title: album.value.title,
        artistIds: albumArtistIds,
        releaseDate: album.value.releaseDate,
        coverUrl: album.value.coverUrl,
        url: album.value.url,
        trackCount: album.value.trackCount,
        trackIds,
        membershipComplete: args.limit === undefined && album.isPartial !== true,
      },
    );
    await ctx.runMutation(internal.imports.mutations.markCompleted, {
      requestId: args.requestId,
      resolvedAlbumId: albumId,
      resultSummary: `imported album ${album.value.title} (${trackIds.length} tracks)`,
    });
    return { status: "completed" };
  } catch (err) {
    await ctx.runMutation(internal.imports.mutations.markFailed, {
      requestId: args.requestId,
      status: "failed",
      errorSummary: String(err),
    });
    return { status: "failed" };
  }
}

export const runAlbumImport = internalAction({
  args: runAlbumImportArgs,
  returns: v.object({ status: importStatus }),
  handler: runAlbumImportFlow,
});

/**
 * Import an album by provider id, promoting its tracks + artists + storing the
 * album row. Returns the request id + terminal status.
 */
const importAlbumArgs = {
  provider,
  providerId: v.string(),
  limit: v.optional(v.number()),
  mode: v.optional(importMode),
  priority: v.optional(importPriority),
};

export async function importAlbumFlow(
  ctx: ActionCtx,
  args: ObjectType<typeof importAlbumArgs>,
): Promise<ImportOutcome> {
  assertLimit(args.limit);
  return runOrDedupe(
    ctx,
    {
      entityType: "album",
      requestType: args.mode ?? "import",
      targetMode: "providerId",
      providerScope: args.provider,
      provider: args.provider,
      providerId: args.providerId,
      priority: args.priority,
    },
    (requestId) =>
      runAlbumImportFlow(ctx, {
        requestId,
        provider: args.provider,
        providerId: args.providerId,
        limit: args.limit,
      }),
  );
}

export const importAlbum = action({
  args: importAlbumArgs,
  returns: v.object({ requestId: v.string(), status: importStatus }),
  handler: importAlbumFlow,
});
