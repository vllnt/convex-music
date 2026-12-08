import type {
  FunctionArgs,
  FunctionReference,
  FunctionReturnType,
} from "convex/server";

import type { Provider } from "../shared.js";
import { definedProps } from "../shared.js";

import type {
  CacheEntry,
  CatalogAlbum,
  CatalogArtist,
  CatalogPlaylist,
  CatalogTrack,
  EntryKey,
  NormalizedArtist,
  NormalizedTrack,
  PutInput,
  SearchHit,
} from "./types.js";

/** Arguments to fetch a provider entity into the catalog (read-through). */
export type FetchInput = {
  externalId: string;
  force?: boolean;
  provider: Provider;
};

/** Arguments to search a provider for artists or tracks. */
export type SearchInput = {
  provider: Provider;
  query: string;
  type: "artist" | "track";
};

/** Arguments to import an artist into the catalog. */
export type ImportArtistInput = {
  mode?: "import" | "refresh" | "reimport" | "repair";
  name?: string;
  priority?: "high" | "low" | "normal";
  provider: Provider;
  providerId?: string;
  targetMode: "name" | "providerId";
  /** Track traversal depth: artist only / top tracks / every album track. */
  tracks?: "all" | "none" | "top";
  /** Back-compat alias for `tracks: "top"`. */
  withTracks?: boolean;
};

/** Arguments shared by every import of an entity by provider id. */
type ImportByProviderIdInput = {
  mode?: "import" | "refresh" | "reimport" | "repair";
  priority?: "high" | "low" | "normal";
  provider: Provider;
  providerId: string;
};

/** Arguments to import a track into the catalog. */
export type ImportTrackInput = ImportByProviderIdInput & {
  /** Also import the track's album (when the provider exposes an album id). */
  withAlbum?: boolean;
};

/** Arguments to import a playlist (+ its tracks) into the catalog. */
export type ImportPlaylistInput = ImportByProviderIdInput & {
  // eslint-disable-next-line write-good-comments/write-good-comments -- this TSDoc ships in the published dist/client/index.d.ts, so its wording stays
  /** Cap how many of the playlist's tracks to import. */
  limit?: number;
};

/** Arguments to import an album by provider id (+ its tracks + artists). */
export type ImportAlbumInput = ImportByProviderIdInput & {
  // eslint-disable-next-line write-good-comments/write-good-comments -- this TSDoc ships in the published dist/client/index.d.ts, so its wording stays
  /** Cap how many of the album's tracks to import. */
  limit?: number;
};

/** The outcome of an import: the request id + its terminal status. */
export type ImportResult = { requestId: string; status: string };

/** Arguments to upsert a provider's artist into the catalog. */
export type UpsertArtistInput = {
  externalId: string;
  provider: Provider;
  value: NormalizedArtist;
};

/** Arguments to upsert a provider's track (ISRC required) into the catalog. */
export type UpsertTrackInput = {
  artistIds?: string[];
  externalId: string;
  provider: Provider;
  value: NormalizedTrack;
};

/** Arguments to upsert a playlist by source-provider identity. */
export type UpsertPlaylistInput = {
  coverUrl?: string;
  description?: string;
  membershipComplete?: boolean;
  owner?: string;
  provider: Provider;
  providerId: string;
  title: string;
  trackIds: string[];
  url?: string;
};

/** Arguments to upsert an album by source-provider identity. */
export type UpsertAlbumInput = {
  artistIds: string[];
  coverUrl?: string;
  membershipComplete?: boolean;
  provider: Provider;
  providerId: string;
  releaseDate?: string;
  title: string;
  trackCount?: number;
  trackIds: string[];
  url?: string;
};

/** Arguments to select eligible catalog rows for a daily picker. */
export type SelectEligibleInput = {
  excludeIds?: string[];
  kind: "artist" | "track";
  limit: number;
  salt?: string;
  scanLimit?: number;
};

/**
 * The component's function references, as exposed on the host via
 * `components.music`.
 */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- exported from the package root; interface vs type alias is public
export interface MusicComponent {
  actions: {
    fetchArtist: FunctionReference<
      "action",
      "internal",
      FetchInput,
      CatalogArtist | null
    >;
    fetchTrack: FunctionReference<
      "action",
      "internal",
      FetchInput,
      CatalogTrack | null
    >;
    resolveByIsrc: FunctionReference<
      "action",
      "internal",
      { isrc: string; provider: Provider },
      CatalogTrack | null
    >;
    search: FunctionReference<"action", "internal", SearchInput, SearchHit[]>;
  };
  catalog: {
    mutations: {
      upsertAlbum: FunctionReference<
        "mutation",
        "internal",
        UpsertAlbumInput,
        string
      >;
      upsertArtist: FunctionReference<
        "mutation",
        "internal",
        UpsertArtistInput,
        string
      >;
      upsertPlaylist: FunctionReference<
        "mutation",
        "internal",
        UpsertPlaylistInput,
        string
      >;
      upsertTrack: FunctionReference<
        "mutation",
        "internal",
        UpsertTrackInput,
        string
      >;
    };
    queries: {
      getAlbum: FunctionReference<
        "query",
        "internal",
        { id: string },
        CatalogAlbum | null
      >;
      getAlbumByProvider: FunctionReference<
        "query",
        "internal",
        { provider: Provider; providerId: string },
        CatalogAlbum | null
      >;
      getArtist: FunctionReference<
        "query",
        "internal",
        { id: string },
        CatalogArtist | null
      >;
      getPlaylist: FunctionReference<
        "query",
        "internal",
        { id: string },
        CatalogPlaylist | null
      >;
      getTrack: FunctionReference<
        "query",
        "internal",
        { id: string },
        CatalogTrack | null
      >;
      getTrackByIsrc: FunctionReference<
        "query",
        "internal",
        { isrc: string },
        CatalogTrack | null
      >;
      searchArtists: FunctionReference<
        "query",
        "internal",
        { limit?: number; query: string },
        CatalogArtist[]
      >;
      searchTracks: FunctionReference<
        "query",
        "internal",
        { limit?: number; query: string },
        CatalogTrack[]
      >;
      selectEligible: FunctionReference<
        "query",
        "internal",
        SelectEligibleInput,
        (CatalogArtist | CatalogTrack)[]
      >;
    };
  };
  config: {
    mutations: {
      configure: FunctionReference<
        "mutation",
        "internal",
        { provider: Provider; secrets: Record<string, string> },
        null
      >;
      setRefreshEnabled: FunctionReference<
        "mutation",
        "internal",
        { enabled: boolean },
        null
      >;
    };
  };
  imports: {
    actions: {
      importAlbum: FunctionReference<
        "action",
        "internal",
        ImportAlbumInput,
        ImportResult
      >;
      importArtist: FunctionReference<
        "action",
        "internal",
        ImportArtistInput,
        ImportResult
      >;
      importPlaylist: FunctionReference<
        "action",
        "internal",
        ImportPlaylistInput,
        ImportResult
      >;
      importTrack: FunctionReference<
        "action",
        "internal",
        ImportTrackInput,
        ImportResult
      >;
    };
  };
  mutations: {
    invalidate: FunctionReference<"mutation", "internal", EntryKey, boolean>;
    pruneExpired: FunctionReference<
      "mutation",
      "internal",
      Record<string, never>,
      number
    >;
    put: FunctionReference<"mutation", "internal", PutInput, string>;
    reconcileCacheStats: FunctionReference<
      "mutation",
      "internal",
      Record<string, never>,
      number
    >;
  };
  queries: {
    get: FunctionReference<"query", "internal", EntryKey, CacheEntry | null>;
    getByIsrc: FunctionReference<
      "query",
      "internal",
      { isrc: string },
      CacheEntry[]
    >;
    stats: FunctionReference<
      "query",
      "internal",
      Record<string, never>,
      { total: number }
    >;
  };
}

// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- used in public Music method signatures; interface vs type alias is public
interface RunQueryCtx {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- type parameter name ships in dist/client/index.d.ts; this change renames nothing there
  runQuery<Q extends FunctionReference<"query", "internal">>(
    reference: Q,
    args: FunctionArgs<Q>,
  ): Promise<FunctionReturnType<Q>>;
}

// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- used in public Music method signatures; interface vs type alias is public
interface RunMutationCtx {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- type parameter name ships in dist/client/index.d.ts; this change renames nothing there
  runMutation<M extends FunctionReference<"mutation", "internal">>(
    reference: M,
    args: FunctionArgs<M>,
  ): Promise<FunctionReturnType<M>>;
}

// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- used in public Music method signatures; interface vs type alias is public
interface RunActionCtx {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- type parameter name ships in dist/client/index.d.ts; this change renames nothing there
  runAction<A extends FunctionReference<"action", "internal">>(
    reference: A,
    args: FunctionArgs<A>,
  ): Promise<FunctionReturnType<A>>;
}

/**
 * Consumer-facing client for `@vllnt/convex-music`. Construct with the mounted
 * component ref, then call from host queries/mutations/actions.
 *
 * Covers the raw provider cache, the durable catalog (artists / tracks /
 * playlists / albums), read-through fetch, provider search, credentials and
 * imports. The host owns auth and gates write methods behind its own
 * mutations, and keeps gameplay + editorial, referencing catalog rows by id /
 * ISRC.
 *
 * @example
 * ```ts
 * const music = new Music(components.music);
 * const hit = await music.get(ctx, { kind: "track", provider: "spotify", externalId: id });
 * ```
 *
 * @see https://oss.vllnt.com/packages/convex-music
 */
export class Music {
  constructor(private readonly component: MusicComponent) {}

  /** Cache (insert or refresh) a provider's normalized facts for an entity. */
  put(ctx: RunMutationCtx, input: PutInput): Promise<string> {
    return ctx.runMutation(this.component.mutations.put, input);
  }

  /** Fetch one cached entry, or `null` if missing or expired. */
  get(ctx: RunQueryCtx, key: EntryKey): Promise<CacheEntry | null> {
    return ctx.runQuery(this.component.queries.get, key);
  }

  /** Every fresh cached track for an ISRC, across providers. */
  getByIsrc(ctx: RunQueryCtx, isrc: string): Promise<CacheEntry[]> {
    return ctx.runQuery(this.component.queries.getByIsrc, { isrc });
  }

  /** Drop one cached entry. Returns whether a row was deleted. */
  invalidate(ctx: RunMutationCtx, key: EntryKey): Promise<boolean> {
    return ctx.runMutation(this.component.mutations.invalidate, key);
  }

  /** Backfill pre-upgrade cache rows into the maintained count. */
  reconcileCacheStats(ctx: RunMutationCtx): Promise<number> {
    return ctx.runMutation(this.component.mutations.reconcileCacheStats, {});
  }

  /**
   * Delete one batch of up to 100 expired entries; a full batch reschedules
   * another pass. Idempotent; safe to run on a schedule.
   */
  pruneExpired(ctx: RunMutationCtx): Promise<number> {
    return ctx.runMutation(this.component.mutations.pruneExpired, {});
  }

  /** Count of cached entries (fresh + expired). */
  stats(ctx: RunQueryCtx): Promise<{ total: number }> {
    return ctx.runQuery(this.component.queries.stats, {});
  }

  /** Upsert a provider's artist into the catalog; returns the unified artist id. */
  upsertArtist(ctx: RunMutationCtx, input: UpsertArtistInput): Promise<string> {
    return ctx.runMutation(
      this.component.catalog.mutations.upsertArtist,
      input,
    );
  }

  /** Upsert a provider's track (ISRC required); returns the unified track id. */
  upsertTrack(ctx: RunMutationCtx, input: UpsertTrackInput): Promise<string> {
    return ctx.runMutation(this.component.catalog.mutations.upsertTrack, input);
  }

  /** Upsert a playlist by source-provider identity; returns the playlist id. */
  upsertPlaylist(
    ctx: RunMutationCtx,
    input: UpsertPlaylistInput,
  ): Promise<string> {
    return ctx.runMutation(
      this.component.catalog.mutations.upsertPlaylist,
      input,
    );
  }

  /** Upsert an album by source-provider identity; returns the album id. */
  upsertAlbum(ctx: RunMutationCtx, input: UpsertAlbumInput): Promise<string> {
    return ctx.runMutation(this.component.catalog.mutations.upsertAlbum, input);
  }

  /** Fetch one album by id. */
  getAlbum(ctx: RunQueryCtx, id: string): Promise<CatalogAlbum | null> {
    return ctx.runQuery(this.component.catalog.queries.getAlbum, { id });
  }

  /** Resolve an album by its source-provider identity. */
  getAlbumByProvider(
    ctx: RunQueryCtx,
    provider: Provider,
    providerId: string,
  ): Promise<CatalogAlbum | null> {
    return ctx.runQuery(this.component.catalog.queries.getAlbumByProvider, {
      provider,
      providerId,
    });
  }

  /** Fetch one unified artist by id. */
  getArtist(ctx: RunQueryCtx, id: string): Promise<CatalogArtist | null> {
    return ctx.runQuery(this.component.catalog.queries.getArtist, { id });
  }

  /** Fetch one unified track by id. */
  getTrack(ctx: RunQueryCtx, id: string): Promise<CatalogTrack | null> {
    return ctx.runQuery(this.component.catalog.queries.getTrack, { id });
  }

  /** Fetch one playlist by id. */
  getPlaylist(ctx: RunQueryCtx, id: string): Promise<CatalogPlaylist | null> {
    return ctx.runQuery(this.component.catalog.queries.getPlaylist, { id });
  }

  /** Resolve a unified track by ISRC. */
  getTrackByIsrc(ctx: RunQueryCtx, isrc: string): Promise<CatalogTrack | null> {
    return ctx.runQuery(this.component.catalog.queries.getTrackByIsrc, {
      isrc,
    });
  }

  /** Full-text search artists by name. */
  searchArtists(
    ctx: RunQueryCtx,
    query: string,
    limit?: number,
  ): Promise<CatalogArtist[]> {
    return ctx.runQuery(this.component.catalog.queries.searchArtists, {
      query,
      ...definedProps({ limit }),
    });
  }

  /** Full-text search tracks by title. */
  searchTracks(
    ctx: RunQueryCtx,
    query: string,
    limit?: number,
  ): Promise<CatalogTrack[]> {
    return ctx.runQuery(this.component.catalog.queries.searchTracks, {
      query,
      ...definedProps({ limit }),
    });
  }

  /** Select eligible catalog rows for a daily picker (stable rotation). */
  selectEligible(
    ctx: RunQueryCtx,
    input: SelectEligibleInput,
  ): Promise<(CatalogArtist | CatalogTrack)[]> {
    return ctx.runQuery(this.component.catalog.queries.selectEligible, input);
  }

  /**
   * Read-through fetch an artist by provider id, promoting it into the catalog.
   * Cache-through unless `force`. Returns the unified artist row.
   */
  fetchArtist(
    ctx: RunActionCtx,
    input: FetchInput,
  ): Promise<CatalogArtist | null> {
    return ctx.runAction(this.component.actions.fetchArtist, input);
  }

  /**
   * Read-through fetch a track by provider id, promoting it + its artists.
   * Cache-through unless `force`. Returns the unified track row.
   */
  fetchTrack(
    ctx: RunActionCtx,
    input: FetchInput,
  ): Promise<CatalogTrack | null> {
    return ctx.runAction(this.component.actions.fetchTrack, input);
  }

  /** Search a provider for artists or tracks (discovery; no promotion). */
  search(ctx: RunActionCtx, input: SearchInput): Promise<SearchHit[]> {
    return ctx.runAction(this.component.actions.search, input);
  }

  /**
   * Resolve a track by ISRC cross-provider (catalog hit, else search the provider
   * by ISRC and promote). `null` if no provider has it.
   */
  resolveByIsrc(
    ctx: RunActionCtx,
    isrc: string,
    provider: Provider,
  ): Promise<CatalogTrack | null> {
    return ctx.runAction(this.component.actions.resolveByIsrc, {
      isrc,
      provider,
    });
  }

  /**
   * Store a provider's credentials (the host reads its own deployment env vars
   * and passes them in — a component is sandboxed from the deployment's env).
   * Spotify: `{ clientId, clientSecret }`; Apple: `{ issuer, keyId, privateKeyPem }`.
   */
  configure(
    ctx: RunMutationCtx,
    provider: Provider,
    secrets: Record<string, string>,
  ): Promise<null> {
    return ctx.runMutation(this.component.config.mutations.configure, {
      provider,
      secrets,
    });
  }

  /**
   * Opt in to (or out of) the scheduled freshness refresh. Off by default: until
   * this is called with `true`, the component's mark-stale and refresh crons do
   * nothing, so catalog rows are never re-synced from providers on a schedule.
   */
  setRefreshEnabled(ctx: RunMutationCtx, enabled: boolean): Promise<null> {
    return ctx.runMutation(this.component.config.mutations.setRefreshEnabled, {
      enabled,
    });
  }

  /**
   * Import an artist into the catalog (by name or provider id). Creates a
   * dedup-aware control-plane request, runs the traversal, and returns the
   * request id + terminal status.
   */
  importArtist(
    ctx: RunActionCtx,
    input: ImportArtistInput,
  ): Promise<ImportResult> {
    return ctx.runAction(this.component.imports.actions.importArtist, input);
  }

  /** Import a track by provider id into the catalog (+ its credited artists). */
  importTrack(
    ctx: RunActionCtx,
    input: ImportTrackInput,
  ): Promise<ImportResult> {
    return ctx.runAction(this.component.imports.actions.importTrack, input);
  }

  /** Import a playlist by provider id (+ its tracks) into the catalog. */
  importPlaylist(
    ctx: RunActionCtx,
    input: ImportPlaylistInput,
  ): Promise<ImportResult> {
    return ctx.runAction(this.component.imports.actions.importPlaylist, input);
  }

  /** Import an album by provider id (+ its tracks + artists) into the catalog. */
  importAlbum(
    ctx: RunActionCtx,
    input: ImportAlbumInput,
  ): Promise<ImportResult> {
    return ctx.runAction(this.component.imports.actions.importAlbum, input);
  }
}

export type {
  ArtistRef,
  CacheEntry,
  CacheValue,
  CatalogAlbum,
  CatalogArtist,
  CatalogPlaylist,
  CatalogTrack,
  EntryKey,
  NormalizedAlbum,
  NormalizedArtist,
  NormalizedTrack,
  PutInput,
  SearchHit,
} from "./types.js";
