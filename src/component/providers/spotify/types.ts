/**
 * Raw Spotify Web API response shapes — private to the Spotify adapter. Only the
 * fields the mappers consume are modeled; the public contract is the normalized
 * schema, never these.
 */

export type SpotifyImage = {
  height?: null | number;
  url: string;
  width?: null | number;
};

export type SpotifyExternalUrls = {
  spotify?: string;
};

export type SpotifyArtist = {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
  external_urls?: SpotifyExternalUrls;
  genres?: string[];
  id: string;
  images?: SpotifyImage[];
  name: string;
  popularity?: number;
};

/** The reduced artist object embedded in a track/album. */
export type SpotifyArtistRef = {
  id: string;
  name: string;
};

export type SpotifyAlbum = {
  artists?: SpotifyArtistRef[];
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
  external_urls?: SpotifyExternalUrls;
  id: string;
  images?: SpotifyImage[];
  name: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
  release_date?: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
  total_tracks?: number;
};

export type SpotifyTrack = {
  album?: SpotifyAlbum;
  artists: SpotifyArtistRef[];
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
  duration_ms?: number;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
  external_ids?: { isrc?: string };
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
  external_urls?: SpotifyExternalUrls;
  id: string;
  name: string;
  popularity?: number;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
  preview_url?: null | string;
};

export type SpotifyTokenResponse = {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
  access_token: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
  expires_in: number;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
  token_type: string;
};

export type SpotifySearchResponse = {
  artists?: { items: SpotifyArtist[] };
  tracks?: { items: SpotifyTrack[] };
};

export type SpotifySeveralTracksResponse = {
  tracks: (null | SpotifyTrack)[];
};

export type SpotifyTopTracksResponse = {
  tracks: SpotifyTrack[];
};

export type SpotifyPagedAlbums = {
  items: SpotifyAlbum[];
  next?: null | string;
  total: number;
};

export type SpotifyPagedTracks = {
  items: SpotifyTrack[];
  next?: null | string;
  total: number;
};

export type SpotifyAlbumDetail = {
  tracks?: SpotifyPagedTracks;
} & SpotifyAlbum;

/**
 * One playlist entry. Since the February 2026 Web API change the track is under
 * `item`; `track` is the deprecated name, still sent to Extended Quota Mode apps.
 */
export type SpotifyPlaylistItem = {
  item?: null | SpotifyTrack;
  track?: null | SpotifyTrack;
};

export type SpotifyPlaylistItems = {
  items: SpotifyPlaylistItem[];
  next?: null | string;
  total?: number;
};

export type SpotifyPlaylistResponse = {
  description?: null | string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
  external_urls?: SpotifyExternalUrls;
  id: string;
  images?: SpotifyImage[];
  /**
   * The entries (February 2026 name). Development Mode apps get it only for
   * playlists the user owns or collaborates on; other playlists are metadata only.
   */
  items?: SpotifyPlaylistItems;
  name: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
  owner?: { display_name?: string };
  /** Deprecated name of `items`. */
  tracks?: SpotifyPlaylistItems;
};
