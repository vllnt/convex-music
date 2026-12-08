/**
 * Map raw Spotify responses to the component's normalized schema. Pure functions;
 * the only Spotify-specific knowledge in the adapter beyond endpoint paths.
 */

import type {
  ArtistRef,
  NormalizedAlbum,
  NormalizedArtist,
  NormalizedTrack,
} from "../../../client/types.js";
import { definedProps } from "../../../shared.js";
import type { NormalizedPlaylist } from "../types.js";

import type {
  SpotifyAlbum,
  SpotifyArtist,
  SpotifyArtistRef,
  SpotifyImage,
  SpotifyPlaylistResponse,
  SpotifyTrack,
} from "./types.js";

/** First image url, if any. */
function firstImage(images: SpotifyImage[] | undefined): string | undefined {
  const first = images?.[0];
  return first?.url;
}

/** Reduced track/album artist → credited artist ref. */
export function mapArtistRef(raw: SpotifyArtistRef): ArtistRef {
  return { externalId: raw.id, name: raw.name };
}

/** Full Spotify artist → normalized artist. */
export function mapArtist(raw: SpotifyArtist): NormalizedArtist {
  return {
    genres: raw.genres ?? [],
    name: raw.name,
    ...definedProps({
      imageUrl: firstImage(raw.images),
      popularity: raw.popularity,
      url: raw.external_urls?.spotify,
    }),
  };
}

/** Spotify track → normalized track. ISRC lives in `external_ids` (full objects only). */
export function mapTrack(raw: SpotifyTrack): NormalizedTrack {
  return {
    artists: raw.artists.map(mapArtistRef),
    title: raw.name,
    ...definedProps({ isrc: raw.external_ids?.isrc }),
    genres: [],
    ...definedProps({
      albumId: raw.album?.id,
      coverUrl: firstImage(raw.album?.images),
      durationMs: raw.duration_ms,
      popularity: raw.popularity,
      previewUrl: raw.preview_url ?? undefined,
      url: raw.external_urls?.spotify,
    }),
  };
}

/** Spotify album → normalized album. */
export function mapAlbum(raw: SpotifyAlbum): NormalizedAlbum {
  return {
    artists: (raw.artists ?? []).map(mapArtistRef),
    title: raw.name,
    ...definedProps({
      coverUrl: firstImage(raw.images),
      releaseDate: raw.release_date,
      trackCount: raw.total_tracks,
      url: raw.external_urls?.spotify,
    }),
  };
}

/** Spotify playlist → normalized playlist metadata (membership is separate). */
export function mapPlaylist(raw: SpotifyPlaylistResponse): NormalizedPlaylist {
  const description = raw.description ?? undefined;
  return {
    title: raw.name,
    ...definedProps({
      coverUrl: firstImage(raw.images),
      description,
      owner: raw.owner?.display_name,
      url: raw.external_urls?.spotify,
    }),
  };
}
