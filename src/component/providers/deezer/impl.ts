/**
 * Deezer adapter — a no-auth, full music provider (previews + ISRC). Requests
 * carry no bearer token. Ids are numbers (→ string external ids); the album/
 * playlist endpoints inline their track list; artist albums fan out to per-album
 * track fetches (bounded concurrency), like Spotify.
 */

import {
  DEFAULT_RETRY_CONFIG,
  defaultFetchDeps,
  type FetchDeps,
  fetchJson,
  mapWithConcurrency,
  type QueryPairs,
  type RetryConfig,
} from "../fetch.js";
import type {
  ArtistAlbumsResult,
  MusicProvider,
  ProviderAlbum,
  ProviderArtist,
  ProviderPlaylist,
  ProviderSearchResult,
  ProviderTrack,
} from "../types.js";

import {
  mapDeezerAlbum,
  mapDeezerArtist,
  mapDeezerPlaylist,
  mapDeezerTrack,
} from "./mappers.js";
import type {
  DeezerAlbum,
  DeezerArtist,
  DeezerError,
  DeezerList,
  DeezerPlaylist,
  DeezerTrack,
} from "./types.js";

/** Tunable Deezer settings. */
export type DeezerConfig = {
  albumConcurrency: number;
  baseUrl: string;
  maxAlbumsPerArtist: number;
  retry: RetryConfig;
  searchLimit: number;
  topLimit: number;
};

/** Default Deezer settings. */
export const DEFAULT_DEEZER_CONFIG: DeezerConfig = {
  albumConcurrency: 5,
  baseUrl: "https://api.deezer.com",
  maxAlbumsPerArtist: 30,
  retry: DEFAULT_RETRY_CONFIG,
  searchLimit: 10,
  topLimit: 25,
};

export class DeezerProvider implements MusicProvider {
  readonly id = "deezer" as const;

  constructor(
    private readonly cfg: DeezerConfig = DEFAULT_DEEZER_CONFIG,
    private readonly deps: FetchDeps = defaultFetchDeps,
  ) {}

  private async api<T>(path: string, parameters: QueryPairs = []): Promise<T> {
    const url = new URL(this.cfg.baseUrl + path);
    for (const [key, value] of parameters) {
      url.searchParams.set(key, value);
    }
    return fetchJson<T>("deezer", url.toString(), {
      deps: this.deps,
      init: {},
      retry: this.cfg.retry,
    });
  }

  /**
   * Fetch one artist, track, album or playlist by id. Deezer answers an unknown
   * id with HTTP 200 and the error body `{ error: { code: 800, message: "no data" } }`,
   * so that answer throws `deezer: <kind> "<id>" not found` (a refresh then
   * marks the row `failed`, like a 404 from another provider).
   */
  private async entity<T>(
    kind: "album" | "artist" | "playlist" | "track",
    externalId: string,
  ): Promise<T> {
    const raw = await this.api<DeezerError | T>(
      `/${kind}/${encodeURIComponent(externalId)}`,
    );
    if (isNoData(raw)) {
      throw new DeezerNotFoundError(
        `deezer: ${kind} "${externalId}" not found`,
      );
    }
    return raw;
  }

  private toTrack(raw: DeezerTrack): ProviderTrack {
    return { externalId: String(raw.id), value: mapDeezerTrack(raw) };
  }

  private toAlbum(raw: DeezerAlbum): ProviderAlbum {
    return {
      externalId: String(raw.id),
      isPartial: raw.tracks?.next !== undefined,
      tracks: (raw.tracks?.data ?? []).map((track) => this.toTrack(track)),
      value: mapDeezerAlbum(raw),
    };
  }

  async getArtist(externalId: string): Promise<ProviderArtist> {
    const raw = await this.entity<DeezerArtist>("artist", externalId);
    return { externalId: String(raw.id), value: mapDeezerArtist(raw) };
  }

  async getTrack(externalId: string): Promise<ProviderTrack> {
    return this.toTrack(await this.entity<DeezerTrack>("track", externalId));
  }

  async getAlbum(externalId: string): Promise<ProviderAlbum> {
    return this.toAlbum(await this.entity<DeezerAlbum>("album", externalId));
  }

  async getPlaylist(externalId: string): Promise<ProviderPlaylist> {
    const raw = await this.entity<DeezerPlaylist>("playlist", externalId);
    return {
      externalId: String(raw.id),
      isPartial: raw.tracks?.next !== undefined,
      tracks: (raw.tracks?.data ?? []).map((track) => this.toTrack(track)),
      value: mapDeezerPlaylist(raw),
    };
  }

  async getArtistTopTracks(externalId: string): Promise<ProviderTrack[]> {
    const response = await this.api<DeezerList<DeezerTrack>>(
      `/artist/${encodeURIComponent(externalId)}/top`,
      [["limit", String(this.cfg.topLimit)]],
    );
    return response.data.map((track) => this.toTrack(track));
  }

  async getArtistAlbums(externalId: string): Promise<ArtistAlbumsResult> {
    const response = await this.api<
      DeezerList<DeezerAlbum> & { next?: string }
    >(`/artist/${encodeURIComponent(externalId)}/albums`, [
      ["limit", String(this.cfg.maxAlbumsPerArtist)],
    ]);
    const isPartial = response.next !== undefined;
    const slice = response.data.slice(0, this.cfg.maxAlbumsPerArtist);
    // A listed album Deezer no longer has is skipped (it would add no tracks);
    // any other error still fails the call.
    const albums = await mapWithConcurrency(
      slice,
      this.cfg.albumConcurrency,
      async (album) => {
        try {
          return await this.getAlbum(String(album.id));
        } catch (error) {
          if (error instanceof DeezerNotFoundError) return null;
          throw error;
        }
      },
    );
    return { albums: albums.filter((album) => album !== null), isPartial };
  }

  async search(
    query: string,
    type: "artist" | "track",
  ): Promise<ProviderSearchResult[]> {
    if (type === "artist") {
      const response = await this.api<DeezerList<DeezerArtist>>(
        "/search/artist",
        [
          ["q", query],
          ["limit", String(this.cfg.searchLimit)],
        ],
      );
      return response.data.map((artist): ProviderSearchResult => ({
        data: { externalId: String(artist.id), value: mapDeezerArtist(artist) },
        type: "artist",
      }));
    }
    const response = await this.api<DeezerList<DeezerTrack>>("/search/track", [
      ["q", query],
      ["limit", String(this.cfg.searchLimit)],
    ]);
    return response.data.map((track): ProviderSearchResult => ({
      data: this.toTrack(track),
      type: "track",
    }));
  }

  async searchByIsrc(isrc: string): Promise<ProviderTrack[]> {
    const raw = await this.api<DeezerTrack & { error?: unknown }>(
      `/track/isrc:${encodeURIComponent(isrc)}`,
    );
    return raw.error === undefined && raw.id !== undefined
      ? [this.toTrack(raw)]
      : [];
  }
}

/** Thrown for Deezer's "no data" answer; `String(err)` stays `Error: deezer: <kind> "<id>" not found`. */
class DeezerNotFoundError extends Error {}

/** Deezer's "no data" error code: the id does not exist (or is no longer available). */
const DEEZER_NO_DATA = 800;

function isNoData(raw: unknown): raw is DeezerError {
  return (raw as null | Partial<DeezerError>)?.error?.code === DEEZER_NO_DATA;
}
