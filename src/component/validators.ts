import { v } from "convex/values";

/** A supported music provider. */
export const provider = v.union(
  v.literal("spotify"),
  v.literal("apple"),
  v.literal("musicbrainz"),
  v.literal("wikidata"),
  v.literal("deezer"),
);

/** A cached entity kind. */
export const entityKind = v.union(
  v.literal("track"),
  v.literal("artist"),
  v.literal("album"),
);

/** A credited artist reference inside a track/album value. */
const artistRef = v.object({
  externalId: v.optional(v.string()),
  name: v.string(),
});

/** Normalized, provider-sourced track facts. */
export const trackValue = v.object({
  /** The track's album provider id, for `importTrack({ withAlbum })`. */
  albumId: v.optional(v.string()),
  artists: v.array(artistRef),
  coverUrl: v.optional(v.string()),
  durationMs: v.optional(v.number()),
  genres: v.array(v.string()),
  isrc: v.optional(v.string()),
  popularity: v.optional(v.number()),
  previewUrl: v.optional(v.string()),
  title: v.string(),
  url: v.optional(v.string()),
});

/** Normalized, provider-sourced artist facts (fields vary by provider). */
export const artistValue = v.object({
  country: v.optional(v.string()),
  debutYear: v.optional(v.number()),
  gender: v.optional(v.string()),
  genres: v.array(v.string()),
  imageUrl: v.optional(v.string()),
  members: v.optional(v.union(v.literal("solo"), v.literal("group"))),
  name: v.string(),
  popularity: v.optional(v.number()),
  url: v.optional(v.string()),
});

/** Normalized, provider-sourced album facts. */
export const albumValue = v.object({
  artists: v.array(artistRef),
  coverUrl: v.optional(v.string()),
  releaseDate: v.optional(v.string()),
  title: v.string(),
  trackCount: v.optional(v.number()),
  url: v.optional(v.string()),
});

/** The normalized payload for any cached entity, by kind. */
export const cacheValue = v.union(trackValue, artistValue, albumValue);

/**
 * Column validators for a stored cache entry (excluding system fields). Shared
 * between the schema and the query return validators.
 */
export const cacheEntryFields = {
  expiresAt: v.number(),
  externalId: v.string(),
  fetchedAt: v.number(),
  isrc: v.optional(v.string()),
  kind: entityKind,
  provider,
  value: cacheValue,
};

/** Public shape of a cache entry returned by queries. */
export const cacheEntryDocument = v.object({
  _creationTime: v.number(),
  _id: v.id("cacheEntries"),
  ...cacheEntryFields,
});

/** Lifecycle of a catalog row's freshness sync. */
export const syncStatus = v.union(
  v.literal("pending"),
  v.literal("running"),
  v.literal("synced"),
  v.literal("failed"),
  v.literal("stale"),
);

/** Lifecycle of a catalog row's data-quality repair. */
export const repairStatus = v.union(
  v.literal("clean"),
  v.literal("needs_repair"),
  v.literal("repairing"),
  v.literal("failed_repair"),
);

/** Running totals for the raw cache. */
export const cacheStatsFields = {
  key: v.literal("all"),
  total: v.number(),
};

/** Sync-status columns shared by every catalog entity. */
const syncFields = {
  lastSyncedAt: v.optional(v.number()),
  lastSyncError: v.optional(v.string()),
  nextSyncAt: v.number(),
  syncRetryCount: v.optional(v.number()),
  syncStatus: v.optional(syncStatus),
};

/** Repair-status columns shared by every catalog entity. */
const repairFields = {
  lastRepairAt: v.optional(v.number()),
  repairAttempts: v.optional(v.number()),
  repairError: v.optional(v.string()),
  repairStartedAt: v.optional(v.number()),
  repairStatus: v.optional(repairStatus),
};

/** One provider's contribution to a unified artist (provenance). */
export const artistProviderEntry = v.object({
  genres: v.optional(v.array(v.string())),
  imageUrl: v.optional(v.string()),
  popularity: v.optional(v.number()),
  provider,
  providerId: v.string(),
  url: v.optional(v.string()),
});

/** One provider's contribution to a unified track (provenance). */
export const trackProviderEntry = v.object({
  coverUrl: v.optional(v.string()),
  previewUrl: v.optional(v.string()),
  provider,
  providerId: v.string(),
  url: v.optional(v.string()),
});

/** Columns of a unified artist row. */
export const artistFields = {
  country: v.optional(v.string()),
  debutYear: v.optional(v.number()),
  gender: v.optional(v.string()),
  genres: v.array(v.string()),
  imageUrl: v.optional(v.string()),
  members: v.optional(v.union(v.literal("solo"), v.literal("group"))),
  name: v.string(),
  nameKey: v.string(),
  popularity: v.optional(v.number()),
  providers: v.array(artistProviderEntry),
  updatedAt: v.number(),
  ...syncFields,
  ...repairFields,
};

/** Columns of a unified track row. */
export const trackFields = {
  artistIds: v.array(v.id("artists")),
  durationMs: v.optional(v.number()),
  genres: v.array(v.string()),
  isrc: v.string(),
  popularity: v.optional(v.number()),
  providers: v.array(trackProviderEntry),
  title: v.string(),
  updatedAt: v.number(),
  ...syncFields,
  ...repairFields,
};

/** Columns of a playlist row (source-provider identity + ordered membership). */
export const playlistFields = {
  coverUrl: v.optional(v.string()),
  description: v.optional(v.string()),
  membershipComplete: v.optional(v.boolean()),
  owner: v.optional(v.string()),
  provider,
  providerId: v.string(),
  snapshotVersion: v.optional(v.string()),
  title: v.string(),
  trackIds: v.array(v.id("tracks")),
  updatedAt: v.number(),
  url: v.optional(v.string()),
  ...syncFields,
  ...repairFields,
};

/**
 * Columns of an album row. Provider-keyed like a playlist (cross-provider
 * unification by (artist+title+year) is a later identity step); carries the
 * album-specific facts + its track membership.
 */
export const albumFields = {
  artistIds: v.array(v.id("artists")),
  coverUrl: v.optional(v.string()),
  membershipComplete: v.optional(v.boolean()),
  provider,
  providerId: v.string(),
  releaseDate: v.optional(v.string()),
  title: v.string(),
  trackCount: v.optional(v.number()),
  trackIds: v.array(v.id("tracks")),
  updatedAt: v.number(),
  url: v.optional(v.string()),
  ...syncFields,
  ...repairFields,
};

/** Reverse index: `(provider, providerId)` → artist (arrays aren't indexable). */
export const artistProviderLinkFields = {
  artistId: v.id("artists"),
  provider,
  providerId: v.string(),
};

/** Reverse index: `(provider, providerId)` → track. */
export const trackProviderLinkFields = {
  provider,
  providerId: v.string(),
  trackId: v.id("tracks"),
};

/** A concurrency claim on a track sync (token + lease). */
export const trackClaimFields = {
  acquiredAt: v.number(),
  claimToken: v.string(),
  isrc: v.string(),
  leaseUntil: v.number(),
};

/** Public shape of a unified artist returned by queries. */
export const artistDocument = v.object({
  _creationTime: v.number(),
  _id: v.id("artists"),
  ...artistFields,
});

/** Public shape of a unified track returned by queries. */
export const trackDocument = v.object({
  _creationTime: v.number(),
  _id: v.id("tracks"),
  ...trackFields,
});

/** Public shape of a playlist returned by queries. */
export const playlistDocument = v.object({
  _creationTime: v.number(),
  _id: v.id("playlists"),
  ...playlistFields,
});

/** Public shape of an album returned by queries. */
export const albumDocument = v.object({
  _creationTime: v.number(),
  _id: v.id("albums"),
  ...albumFields,
});

/**
 * Provider credentials, as a string map (`clientId`/`clientSecret` for Spotify;
 * `issuer`/`keyId`/`privateKeyPem` for Apple). A Convex component is sandboxed
 * from the host deployment's env vars, so the host reads its own env and passes
 * credentials in via `configure`; the component stores them in its own
 * sandboxed table (never readable by the host or sibling components).
 */
export const providerSecrets = v.record(v.string(), v.string());

/** Columns of a stored provider-credentials row. */
export const providerConfigFields = {
  provider,
  revision: v.optional(v.number()),
  secrets: providerSecrets,
};

/**
 * Columns of the singleton component-settings row. `refreshEnabled` gates the
 * scheduled freshness refresh (mark-stale + refresh sweeps); absent row = off.
 */
export const settingsFields = {
  refreshEnabled: v.boolean(),
};

/** What an import targets. */
export const importEntityType = v.union(
  v.literal("artist"),
  v.literal("track"),
  v.literal("playlist"),
  v.literal("album"),
);

/** The kind of import work. */
export const importMode = v.union(
  v.literal("import"),
  v.literal("refresh"),
  v.literal("reimport"),
  v.literal("repair"),
);

/**
 * Artist-import track traversal depth: `none` (artist only), `top` (the
 * provider's top tracks), or `all` (every track across the artist's albums).
 */
export const artistTracksMode = v.union(
  v.literal("none"),
  v.literal("top"),
  v.literal("all"),
);

/** Queue ordering hint. */
export const importPriority = v.union(
  v.literal("high"),
  v.literal("normal"),
  v.literal("low"),
);

/** How the target is identified. */
export const importTargetMode = v.union(
  v.literal("name"),
  v.literal("url"),
  v.literal("isrc"),
  v.literal("providerId"),
  v.literal("entityId"),
);

/** The 8 lifecycle states of an import request. */
export const importStatus = v.union(
  v.literal("queued"),
  v.literal("claimed"),
  v.literal("running"),
  v.literal("retry_waiting"),
  v.literal("completed"),
  v.literal("failed"),
  v.literal("canceled"),
  v.literal("stale"),
);

/** Per-call import options (provider select + traversal depth + mode). */
export const importOptions = v.object({
  mode: v.optional(importMode),
  priority: v.optional(importPriority),
  providers: v.optional(v.array(provider)),
  withTracks: v.optional(v.boolean()),
});

/** Columns of an import-request row. */
export const importRequestFields = {
  dedupeKey: v.string(),
  entityId: v.optional(v.string()),
  entityType: importEntityType,
  errorSummary: v.optional(v.string()),
  finishedAt: v.optional(v.number()),
  isrc: v.optional(v.string()),
  name: v.optional(v.string()),
  nextAttemptAt: v.optional(v.number()),
  priority: importPriority,
  provider: v.optional(provider),
  providerId: v.optional(v.string()),
  providerScope: v.string(),
  requestedAt: v.number(),
  requestType: importMode,
  resolvedAlbumId: v.optional(v.id("albums")),
  resolvedArtistId: v.optional(v.id("artists")),
  resolvedPlaylistId: v.optional(v.id("playlists")),
  resolvedTrackId: v.optional(v.id("tracks")),
  resultSummary: v.optional(v.string()),
  retryCount: v.number(),
  startedAt: v.optional(v.number()),
  status: importStatus,
  targetMode: importTargetMode,
  updatedAt: v.number(),
  url: v.optional(v.string()),
  withTracks: v.optional(v.boolean()),
};

/** Public shape of an import request returned by queries. */
export const importRequestDocument = v.object({
  _creationTime: v.number(),
  _id: v.id("importRequests"),
  ...importRequestFields,
});

/**
 * A registered import source — the generic, host-managed "keep this synced"
 * input (artist by name, playlist by url/id, track by ISRC, …). The host's
 * curated/categorized definitions stay host-side and reconcile INTO this
 * registry; the auto-import sweep imports enabled sources.
 */
export const sourceFields = {
  by: importTargetMode,
  cadenceMs: v.optional(v.number()),
  createdAt: v.number(),
  enabled: v.boolean(),
  kind: importEntityType,
  lastImportedAt: v.optional(v.number()),
  provider: v.optional(provider),
  updatedAt: v.number(),
  value: v.string(),
  withTracks: v.optional(v.boolean()),
};

/** Public shape of a registered source returned by queries. */
export const sourceDocument = v.object({
  _creationTime: v.number(),
  _id: v.id("sources"),
  ...sourceFields,
});
