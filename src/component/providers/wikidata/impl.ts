/**
 * Wikidata adapter — a no-auth, facts-only provider (an alternative facts source
 * to MusicBrainz; the field-source policy chooses between them per field). Serves
 * artist facts via `wbgetentities` + artist discovery via `wbsearchentities`; it
 * does not serve tracks/albums/playlists (those methods reject). Requests carry a
 * `User-Agent` per Wikimedia policy.
 */

import {
  DEFAULT_RETRY_CONFIG,
  defaultFetchDeps,
  type FetchDeps,
  fetchJson,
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

import { mapWikidataArtist } from "./mappers.js";
import type {
  WikidataEntitiesResponse,
  WikidataSearchResponse,
} from "./types.js";

/** Tunable Wikidata settings. */
export type WikidataConfig = {
  apiUrl: string;
  retry: RetryConfig;
  searchLimit: number;
  userAgent: string;
};

/** Default Wikidata settings. */
export const DEFAULT_WIKIDATA_CONFIG: WikidataConfig = {
  apiUrl: "https://www.wikidata.org/w/api.php",
  retry: DEFAULT_RETRY_CONFIG,
  searchLimit: 10,
  userAgent: "vllnt-convex-music/0.1 (https://github.com/vllnt/convex-music)",
};

/** A method Wikidata (facts-only) does not serve. */
function unsupported<T>(method: string): Promise<T> {
  return Promise.reject(
    new Error(`wikidata: ${method} not supported (facts-only provider)`),
  );
}

export class WikidataProvider implements MusicProvider {
  readonly id = "wikidata" as const;

  constructor(
    private readonly cfg: WikidataConfig = DEFAULT_WIKIDATA_CONFIG,
    private readonly deps: FetchDeps = defaultFetchDeps,
  ) {}

  private async api<T>(parameters: QueryPairs): Promise<T> {
    const url = new URL(this.cfg.apiUrl);
    url.searchParams.set("format", "json");
    for (const [key, value] of parameters) {
      url.searchParams.set(key, value);
    }
    return fetchJson<T>("wikidata", url.toString(), {
      deps: this.deps,
      init: { headers: { "User-Agent": this.cfg.userAgent } },
      retry: this.cfg.retry,
    });
  }

  async getArtist(externalId: string): Promise<ProviderArtist> {
    const response = await this.api<WikidataEntitiesResponse>([
      ["action", "wbgetentities"],
      ["ids", externalId],
      ["props", "labels|claims"],
      ["languages", "en"],
    ]);
    const entity = response.entities?.[externalId];
    if (entity === undefined) {
      throw new Error(`wikidata: entity "${externalId}" not found`);
    }
    return { externalId, value: mapWikidataArtist(entity) };
  }

  async search(
    query: string,
    type: "artist" | "track",
  ): Promise<ProviderSearchResult[]> {
    if (type === "artist") {
      const response = await this.api<WikidataSearchResponse>([
        ["action", "wbsearchentities"],
        ["search", query],
        ["language", "en"],
        ["type", "item"],
        ["limit", String(this.cfg.searchLimit)],
      ]);
      return (response.search ?? []).map((hit): ProviderSearchResult => ({
        data: {
          externalId: hit.id,
          value: { genres: [], name: hit.label ?? "" },
        },
        type: "artist",
      }));
    }
    return [];
  }

  searchByIsrc(): Promise<ProviderTrack[]> {
    return Promise.resolve([]);
  }

  getTrack(): Promise<ProviderTrack> {
    return unsupported("getTrack");
  }

  getAlbum(): Promise<ProviderAlbum> {
    return unsupported("getAlbum");
  }

  getPlaylist(): Promise<ProviderPlaylist> {
    return unsupported("getPlaylist");
  }

  getArtistTopTracks(): Promise<ProviderTrack[]> {
    return unsupported("getArtistTopTracks");
  }

  getArtistAlbums(): Promise<ArtistAlbumsResult> {
    return unsupported("getArtistAlbums");
  }
}
