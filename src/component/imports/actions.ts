/**
 * Import entry points + traversal. An entry point creates a control-plane request
 * (dedup-aware) then runs the traversal, which resolves the target (by provider
 * id or by name-search), fetches it via the adapter, promotes it into the
 * catalog, and drives the request through `running → completed | failed`. The
 * traversal reuses the tested token + adapter + catalog-upsert layers.
 */

import type { FunctionArgs } from "convex/server";
import { type ObjectType, v } from "convex/values";

import type { Provider } from "../../shared.js";
import { definedProps } from "../../shared.js";
import { api, internal } from "../_generated/api.js";
import type { Id } from "../_generated/dataModel.js";
import {
  action,
  type ActionCtx,
  internalAction,
} from "../_generated/server.js";
import {
  IMPORT_CONCURRENCY,
  upsertCreditedArtists,
  upsertTracksBatched,
} from "../catalog/promote.js";
import { assertLimit } from "../guards.js";
import { adapterFor } from "../providers/actions.js";
import { mapWithConcurrency } from "../providers/fetch.js";
import type {
  MusicProvider,
  ProviderAlbum,
  ProviderPlaylist,
  ProviderTrack,
} from "../providers/types.js";
import {
  artistTracksMode,
  importMode,
  importPriority,
  importStatus,
  provider,
} from "../validators.js";

import type { ImportStatus } from "./state.js";

async function heartbeat(
  ctx: ActionCtx,
  requestId: Id<"importRequests">,
): Promise<void> {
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
  const { deduped, requestId, status } = await ctx.runMutation(
    api.imports.mutations.createRequest,
    createArgs,
  );
  if (deduped) {
    return { requestId, status };
  }
  const result = await run(requestId);
  return { requestId, status: result.status };
}

/** Every track of every album of an artist, album by album. */
async function albumTracks(
  adapter: MusicProvider,
  externalId: string,
): Promise<ProviderTrack[]> {
  const { albums } = await adapter.getArtistAlbums(externalId);
  return albums.flatMap((album) => album.tracks);
}

/** What `promoteTracks` stores tracks for. */
type PromoteJob = {
  adapter: MusicProvider;
  /** Listed first on every track (artist imports pass their artist). */
  leadArtistId?: Id<"artists">;
  /**
   * Receives a failed ISRC lookup; the tracks that already have an ISRC are
   * still stored (artist imports). Without it the lookup error is thrown
   * (album and playlist imports).
   */
  onLookupError?: (error: unknown) => void;
  provider: Provider;
};

/**
 * The ISRC-bearing tracks, plus the ISRC-less ones the adapter's batch fetch
 * recovers (when it has one); the others are dropped.
 */
async function tracksWithIsrc(
  job: PromoteJob,
  tracks: ProviderTrack[],
): Promise<ProviderTrack[]> {
  const promotable = tracks.filter((track) => track.value.isrc !== undefined);
  const needsEnrich = tracks.filter((track) => track.value.isrc === undefined);
  if (needsEnrich.length === 0 || job.adapter.getSeveralTracks === undefined) {
    return promotable;
  }
  try {
    const severalTracks = await job.adapter.getSeveralTracks(
      needsEnrich.map((track) => track.externalId),
    );
    return [
      ...promotable,
      ...severalTracks.filter((track) => track.value.isrc !== undefined),
    ];
  } catch (error) {
    if (job.onLookupError === undefined) throw error;
    job.onLookupError(error);
    return promotable;
  }
}

/**
 * Promote a list of provider tracks into the catalog: keep the ISRC-bearing
 * ones (recovering ISRC-less ones when the adapter can) and upsert each track
 * + its credited artists. Returns the unified track ids. Shared by the artist,
 * playlist + album import traversals.
 */
async function promoteTracks(
  ctx: ActionCtx,
  job: PromoteJob,
  tracks: ProviderTrack[],
): Promise<Id<"tracks">[]> {
  const withArtists = await mapWithConcurrency(
    await tracksWithIsrc(job, tracks),
    IMPORT_CONCURRENCY,
    async (track) => ({
      artistIds: withLead(
        job.leadArtistId,
        await upsertCreditedArtists(ctx, job.provider, track.value.artists),
      ),
      externalId: track.externalId,
      value: track.value,
    }),
  );
  return await upsertTracksBatched(ctx, job.provider, withArtists);
}

/** What a finished traversal records on its request. */
type CompletedFields = Omit<
  FunctionArgs<typeof internal.imports.mutations.markCompleted>,
  "requestId"
>;

/** The adapter for an import by provider id; throws when the id is empty. */
async function adapterForId(
  ctx: ActionCtx,
  args: { provider: Provider; providerId: string },
  kind: "album" | "playlist" | "track",
): Promise<MusicProvider> {
  if (args.providerId === "") {
    throw new Error(`${kind} import requires a providerId`);
  }
  return await adapterFor(ctx, args.provider);
}

/**
 * Mark a request started, run its traversal, then mark it completed with the
 * fields the traversal returns, or failed with the error it throws.
 */
async function runRequest(
  ctx: ActionCtx,
  requestId: Id<"importRequests">,
  traverse: () => Promise<CompletedFields>,
): Promise<{ status: "completed" | "failed" }> {
  await ctx.runMutation(internal.imports.mutations.markStarted, { requestId });
  try {
    const completed = await traverse();
    await ctx.runMutation(internal.imports.mutations.markCompleted, {
      requestId,
      ...completed,
    });
    return { status: "completed" };
  } catch (error) {
    await ctx.runMutation(internal.imports.mutations.markFailed, {
      errorSummary: String(error),
      requestId,
      status: "failed",
    });
    return { status: "failed" };
  }
}

/** The first `limit` tracks, or every track without a limit. */
function firstTracks(
  tracks: ProviderTrack[],
  limit: number | undefined,
): ProviderTrack[] {
  return limit === undefined ? tracks : tracks.slice(0, limit);
}

/** Put `lead` first in `ids`, once. */
function withLead(
  lead: Id<"artists"> | undefined,
  ids: Id<"artists">[],
): Id<"artists">[] {
  return lead === undefined ? ids : [lead, ...ids.filter((id) => id !== lead)];
}

/**
 * Run an artist import: resolve the artist's provider id (directly or via
 * name-search), fetch + promote it into the catalog, and complete (or fail) the
 * request. Returns the terminal status.
 */
const runArtistImportArgs = {
  name: v.string(),
  provider,
  providerId: v.string(),
  requestId: v.id("importRequests"),
  targetMode: artistTargetMode,
  tracks: v.optional(artistTracksMode),
  withTracks: v.optional(v.boolean()),
};

/** Find an artist by name with the provider's search; throws when none matches. */
async function searchArtist(
  ctx: ActionCtx,
  args: { name: string; provider: Provider },
): Promise<{ adapter: MusicProvider; externalId: string }> {
  const adapter = await adapterFor(ctx, args.provider);
  const [first] = await adapter.search(args.name, "artist");
  if (first === undefined) {
    throw new Error(`no artist found for "${args.name}"`);
  }
  return { adapter, externalId: first.data.externalId };
}

/** The adapter and provider id of the artist an import names (by name or id). */
async function resolveArtist(
  ctx: ActionCtx,
  args: ObjectType<typeof runArtistImportArgs>,
): Promise<{ adapter: MusicProvider; externalId: string }> {
  const found =
    args.targetMode === "name" ? await searchArtist(ctx, args) : null;
  const externalId = found?.externalId ?? args.providerId;
  if (externalId === "") {
    throw new Error("import by providerId requires a providerId");
  }
  return {
    adapter: found?.adapter ?? (await adapterFor(ctx, args.provider)),
    externalId,
  };
}

/**
 * Store an imported artist's tracks: none, its top tracks, or every album
 * track (`all`). Partial-failure tolerance: a failed tracks sub-step (e.g. a
 * provider 403 on top-tracks, or a facts-only provider rejecting albums) must
 * NOT fail the whole artist import, since the artist is already promoted; the
 * error is returned (not swallowed) and the import completes partial.
 * Album tracks carry no ISRC on some providers (Spotify), so they are looked
 * up like album and playlist tracks before they can be stored; if that lookup
 * fails, the tracks that have an ISRC are still stored.
 */
async function importArtistTracks(
  ctx: ActionCtx,
  job: PromoteJob & { externalId: string; requestId: Id<"importRequests"> },
  mode: "all" | "none" | "top",
): Promise<{ count: number; error?: string }> {
  if (mode === "none") return { count: 0 };
  let error: string | undefined;
  try {
    const fetched =
      mode === "all"
        ? await albumTracks(job.adapter, job.externalId)
        : await job.adapter.getArtistTopTracks(job.externalId);
    await heartbeat(ctx, job.requestId);
    const trackIds = await promoteTracks(
      ctx,
      {
        ...job,
        onLookupError: (lookupError) => {
          error = String(lookupError);
        },
      },
      fetched,
    );
    return { count: trackIds.length, ...definedProps({ error }) };
  } catch (error_) {
    return { count: 0, error: String(error_) };
  }
}

async function traverseArtist(
  ctx: ActionCtx,
  args: ObjectType<typeof runArtistImportArgs>,
): Promise<CompletedFields> {
  const { adapter, externalId } = await resolveArtist(ctx, args);
  const result = await adapter.getArtist(externalId);
  await heartbeat(ctx, args.requestId);
  const artistId = await ctx.runMutation(api.catalog.mutations.upsertArtist, {
    externalId: result.externalId,
    provider: args.provider,
    value: result.value,
  });
  const tracks = await importArtistTracks(
    ctx,
    {
      adapter,
      externalId,
      leadArtistId: artistId,
      provider: args.provider,
      requestId: args.requestId,
    },
    // `tracks` is the typed depth; `withTracks: true` stays a back-compat
    // alias for `top`.
    args.tracks ?? (args.withTracks === true ? "top" : "none"),
  );
  const partial =
    tracks.error === undefined ? "" : `, tracks partial: ${tracks.error}`;
  return {
    resolvedArtistId: artistId,
    resultSummary: `imported artist ${result.value.name} (+${tracks.count} tracks${partial})`,
  };
}

async function runArtistImportFlow(
  ctx: ActionCtx,
  args: ObjectType<typeof runArtistImportArgs>,
): Promise<{ status: "completed" | "failed" }> {
  return await runRequest(ctx, args.requestId, () => traverseArtist(ctx, args));
}

export const runArtistImport = internalAction({
  args: runArtistImportArgs,
  handler: runArtistImportFlow,
  returns: v.object({ status: importStatus }),
});

/**
 * Import an artist by name or provider id, promoting it into the catalog. Creates
 * a dedup-aware control-plane request, runs the traversal, and returns the
 * request id + terminal status.
 */
const importArtistArgs = {
  mode: v.optional(importMode),
  name: v.optional(v.string()),
  priority: v.optional(importPriority),
  provider,
  providerId: v.optional(v.string()),
  targetMode: artistTargetMode,
  tracks: v.optional(artistTracksMode),
  withTracks: v.optional(v.boolean()),
};

export async function importArtistFlow(
  ctx: ActionCtx,
  args: ObjectType<typeof importArtistArgs>,
): Promise<ImportOutcome> {
  // The validator leaves out the optional args a caller did not pass.
  const { mode, ...given } = args;
  return runOrDedupe(
    ctx,
    {
      ...given,
      entityType: "artist",
      providerScope: args.provider,
      requestType: mode ?? "import",
    },
    (requestId) =>
      runArtistImportFlow(ctx, {
        name: args.name ?? "",
        provider: args.provider,
        providerId: args.providerId ?? "",
        requestId,
        targetMode: args.targetMode,
        ...definedProps({ tracks: args.tracks, withTracks: args.withTracks }),
      }),
  );
}

export const importArtist = action({
  args: importArtistArgs,
  handler: importArtistFlow,
  returns: v.object({ requestId: v.string(), status: importStatus }),
});

/**
 * Run a track import: fetch the track by provider id, resolve + promote its
 * credited artists, and complete (or fail) the request. Returns the terminal
 * status.
 */
const runTrackImportArgs = {
  provider,
  providerId: v.string(),
  requestId: v.id("importRequests"),
  withAlbum: v.optional(v.boolean()),
};

async function traverseTrack(
  ctx: ActionCtx,
  args: ObjectType<typeof runTrackImportArgs>,
): Promise<CompletedFields> {
  const adapter = await adapterForId(ctx, args, "track");
  const result = await adapter.getTrack(args.providerId);
  await heartbeat(ctx, args.requestId);
  const trackId = await ctx.runMutation(api.catalog.mutations.upsertTrack, {
    artistIds: await upsertCreditedArtists(
      ctx,
      args.provider,
      result.value.artists,
    ),
    externalId: result.externalId,
    provider: args.provider,
    value: result.value,
  });
  // Optionally pull the track's album too (its own nested import request).
  if (args.withAlbum === true && result.value.albumId !== undefined) {
    await importAlbumFlow(ctx, {
      provider: args.provider,
      providerId: result.value.albumId,
    });
  }
  return {
    resolvedTrackId: trackId,
    resultSummary: `imported track ${result.value.title}`,
  };
}

async function runTrackImportFlow(
  ctx: ActionCtx,
  args: ObjectType<typeof runTrackImportArgs>,
): Promise<{ status: "completed" | "failed" }> {
  return await runRequest(ctx, args.requestId, () => traverseTrack(ctx, args));
}

export const runTrackImport = internalAction({
  args: runTrackImportArgs,
  handler: runTrackImportFlow,
  returns: v.object({ status: importStatus }),
});

/**
 * Import a track by provider id, promoting it + its credited artists into the
 * catalog. Returns the request id + terminal status.
 */
const importTrackArgs = {
  mode: v.optional(importMode),
  priority: v.optional(importPriority),
  provider,
  providerId: v.string(),
  withAlbum: v.optional(v.boolean()),
};

export async function importTrackFlow(
  ctx: ActionCtx,
  args: ObjectType<typeof importTrackArgs>,
): Promise<ImportOutcome> {
  return runOrDedupe(
    ctx,
    {
      entityType: "track",
      provider: args.provider,
      providerId: args.providerId,
      providerScope: args.provider,
      requestType: args.mode ?? "import",
      targetMode: "providerId",
      ...definedProps({ priority: args.priority, withAlbum: args.withAlbum }),
    },
    (requestId) =>
      runTrackImportFlow(ctx, {
        provider: args.provider,
        providerId: args.providerId,
        requestId,
        ...definedProps({ withAlbum: args.withAlbum }),
      }),
  );
}

export const importTrack = action({
  args: importTrackArgs,
  handler: importTrackFlow,
  returns: v.object({ requestId: v.string(), status: importStatus }),
});

/**
 * Run a playlist import: fetch the playlist, promote its ISRC-bearing tracks (+
 * their credited artists) into the catalog, store the playlist with its resolved
 * membership, and complete (or fail) the request. ISRC-less tracks are skipped
 * (they can't be unified).
 */
const runPlaylistImportArgs = {
  limit: v.optional(v.number()),
  provider,
  providerId: v.string(),
  requestId: v.id("importRequests"),
};

/** Store an imported playlist with the ids of the tracks that were stored. */
async function storePlaylist(
  ctx: ActionCtx,
  args: ObjectType<typeof runPlaylistImportArgs>,
  imported: { playlist: ProviderPlaylist; trackIds: Id<"tracks">[] },
): Promise<Id<"playlists">> {
  const { playlist, trackIds } = imported;
  return await ctx.runMutation(api.catalog.mutations.upsertPlaylist, {
    provider: args.provider,
    providerId: playlist.externalId,
    title: playlist.value.title,
    ...definedProps({
      coverUrl: playlist.value.coverUrl,
      description: playlist.value.description,
      owner: playlist.value.owner,
      url: playlist.value.url,
    }),
    membershipComplete: args.limit === undefined && playlist.isPartial !== true,
    trackIds,
  });
}

async function traversePlaylist(
  ctx: ActionCtx,
  args: ObjectType<typeof runPlaylistImportArgs>,
): Promise<CompletedFields> {
  const adapter = await adapterForId(ctx, args, "playlist");
  const playlist = await adapter.getPlaylist(args.providerId);
  await heartbeat(ctx, args.requestId);
  // `limit` caps the number of playlist tracks to import.
  const trackIds = await promoteTracks(
    ctx,
    { adapter, provider: args.provider },
    firstTracks(playlist.tracks, args.limit),
  );
  await heartbeat(ctx, args.requestId);
  return {
    resolvedPlaylistId: await storePlaylist(ctx, args, { playlist, trackIds }),
    resultSummary: `imported playlist ${playlist.value.title} (${trackIds.length} tracks)`,
  };
}

async function runPlaylistImportFlow(
  ctx: ActionCtx,
  args: ObjectType<typeof runPlaylistImportArgs>,
): Promise<{ status: "completed" | "failed" }> {
  return await runRequest(ctx, args.requestId, () =>
    traversePlaylist(ctx, args),
  );
}

export const runPlaylistImport = internalAction({
  args: runPlaylistImportArgs,
  handler: runPlaylistImportFlow,
  returns: v.object({ status: importStatus }),
});

/**
 * Import a playlist by provider id, promoting its tracks + storing membership.
 * Returns the request id + terminal status.
 */
const importPlaylistArgs = {
  limit: v.optional(v.number()),
  mode: v.optional(importMode),
  priority: v.optional(importPriority),
  provider,
  providerId: v.string(),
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
      provider: args.provider,
      providerId: args.providerId,
      providerScope: args.provider,
      requestType: args.mode ?? "import",
      targetMode: "providerId",
      ...definedProps({ priority: args.priority }),
    },
    (requestId) =>
      runPlaylistImportFlow(ctx, {
        provider: args.provider,
        providerId: args.providerId,
        requestId,
        ...definedProps({ limit: args.limit }),
      }),
  );
}

export const importPlaylist = action({
  args: importPlaylistArgs,
  handler: importPlaylistFlow,
  returns: v.object({ requestId: v.string(), status: importStatus }),
});

/**
 * Run an album import: fetch the album by provider id, promote its ISRC tracks
 * (with enrichment) + its credited artists, store the album row, and complete
 * (or fail) the request. Returns the terminal status.
 */
const runAlbumImportArgs = {
  limit: v.optional(v.number()),
  provider,
  providerId: v.string(),
  requestId: v.id("importRequests"),
};

/** Store an imported album with its credited artists and stored tracks. */
async function storeAlbum(
  ctx: ActionCtx,
  args: ObjectType<typeof runAlbumImportArgs>,
  imported: { album: ProviderAlbum; trackIds: Id<"tracks">[] },
): Promise<Id<"albums">> {
  const { album, trackIds } = imported;
  return await ctx.runMutation(api.catalog.mutations.upsertAlbum, {
    artistIds: await upsertCreditedArtists(
      ctx,
      args.provider,
      album.value.artists,
    ),
    provider: args.provider,
    providerId: album.externalId,
    title: album.value.title,
    ...definedProps({
      coverUrl: album.value.coverUrl,
      releaseDate: album.value.releaseDate,
      trackCount: album.value.trackCount,
      url: album.value.url,
    }),
    membershipComplete: args.limit === undefined && album.isPartial !== true,
    trackIds,
  });
}

async function traverseAlbum(
  ctx: ActionCtx,
  args: ObjectType<typeof runAlbumImportArgs>,
): Promise<CompletedFields> {
  const adapter = await adapterForId(ctx, args, "album");
  const album = await adapter.getAlbum(args.providerId);
  await heartbeat(ctx, args.requestId);
  const trackIds = await promoteTracks(
    ctx,
    { adapter, provider: args.provider },
    firstTracks(album.tracks, args.limit),
  );
  await heartbeat(ctx, args.requestId);
  return {
    resolvedAlbumId: await storeAlbum(ctx, args, { album, trackIds }),
    resultSummary: `imported album ${album.value.title} (${trackIds.length} tracks)`,
  };
}

async function runAlbumImportFlow(
  ctx: ActionCtx,
  args: ObjectType<typeof runAlbumImportArgs>,
): Promise<{ status: "completed" | "failed" }> {
  return await runRequest(ctx, args.requestId, () => traverseAlbum(ctx, args));
}

export const runAlbumImport = internalAction({
  args: runAlbumImportArgs,
  handler: runAlbumImportFlow,
  returns: v.object({ status: importStatus }),
});

/**
 * Import an album by provider id, promoting its tracks + artists + storing the
 * album row. Returns the request id + terminal status.
 */
const importAlbumArgs = {
  limit: v.optional(v.number()),
  mode: v.optional(importMode),
  priority: v.optional(importPriority),
  provider,
  providerId: v.string(),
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
      provider: args.provider,
      providerId: args.providerId,
      providerScope: args.provider,
      requestType: args.mode ?? "import",
      targetMode: "providerId",
      ...definedProps({ priority: args.priority }),
    },
    (requestId) =>
      runAlbumImportFlow(ctx, {
        provider: args.provider,
        providerId: args.providerId,
        requestId,
        ...definedProps({ limit: args.limit }),
      }),
  );
}

export const importAlbum = action({
  args: importAlbumArgs,
  handler: importAlbumFlow,
  returns: v.object({ requestId: v.string(), status: importStatus }),
});
