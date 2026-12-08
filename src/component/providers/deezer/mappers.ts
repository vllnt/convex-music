/**
 * Map raw Deezer responses to the normalized schema. Deezer durations are in
 * seconds (→ ms); ids are numbers (→ string external ids).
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
  DeezerAlbum,
  DeezerArtist,
  DeezerArtistRef,
  DeezerPlaylist,
  DeezerTrack,
} from "./types.js";

/** Deezer artist ref → credited artist. */
export function mapArtistRef(raw: DeezerArtistRef): ArtistRef {
  return { externalId: String(raw.id), name: raw.name };
}

/** Deezer artist → normalized artist (no popularity; Deezer has fan-count, not 0–100). */
export function mapDeezerArtist(raw: DeezerArtist): NormalizedArtist {
  return {
    genres: [],
    name: raw.name,
    ...definedProps({ imageUrl: raw.picture_xl, url: raw.link }),
  };
}

/** Deezer track → normalized track. */
export function mapDeezerTrack(raw: DeezerTrack): NormalizedTrack {
  return {
    artists: raw.artist === undefined ? [] : [mapArtistRef(raw.artist)],
    title: raw.title,
    ...definedProps({ isrc: raw.isrc }),
    genres: [],
    ...definedProps({
      albumId: raw.album === undefined ? undefined : String(raw.album.id),
      coverUrl: raw.album?.cover_xl,
      durationMs: raw.duration === undefined ? undefined : raw.duration * 1000,
      previewUrl: raw.preview,
      url: raw.link,
    }),
  };
}

/** Deezer album → normalized album. */
export function mapDeezerAlbum(raw: DeezerAlbum): NormalizedAlbum {
  return {
    artists: raw.artist === undefined ? [] : [mapArtistRef(raw.artist)],
    title: raw.title,
    ...definedProps({
      coverUrl: raw.cover_xl,
      releaseDate: raw.release_date,
      trackCount: raw.nb_tracks,
      url: raw.link,
    }),
  };
}

/** Deezer playlist → normalized playlist metadata. */
export function mapDeezerPlaylist(raw: DeezerPlaylist): NormalizedPlaylist {
  return {
    title: raw.title,
    ...definedProps({
      coverUrl: raw.picture_xl,
      description: raw.description,
      owner: raw.creator?.name,
      url: raw.link,
    }),
  };
}
