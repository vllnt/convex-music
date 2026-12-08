/**
 * Map raw Apple Music responses to the component's normalized schema. Pure
 * functions; Apple's `{w}x{h}` artwork URLs are templated to a concrete size.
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
  AppleAlbum,
  AppleArtist,
  AppleArtwork,
  ApplePlaylist,
  AppleSong,
} from "./types.js";

/** Default artwork edge length when templating `{w}`/`{h}`. */
export const APPLE_ARTWORK_SIZE = 600;

/** Resolve Apple's templated artwork URL to a concrete size, if present. */
export function formatArtwork(
  artwork?: AppleArtwork,
  size: number = APPLE_ARTWORK_SIZE,
): string | undefined {
  if (artwork === undefined) return undefined;
  return artwork.url.replace("{w}", String(size)).replace("{h}", String(size));
}

/** The credited artist ref for a song/album (Apple gives one primary name). */
function primaryArtistRef(
  name: string,
  relationshipArtistId: string | undefined,
): ArtistRef {
  return relationshipArtistId === undefined
    ? { name }
    : { externalId: relationshipArtistId, name };
}

/** Apple artist → normalized artist (no popularity; genres from genreNames). */
export function mapAppleArtist(raw: AppleArtist): NormalizedArtist {
  return {
    genres: raw.attributes.genreNames ?? [],
    name: raw.attributes.name,
    ...definedProps({
      imageUrl: formatArtwork(raw.attributes.artwork),
      url: raw.attributes.url,
    }),
  };
}

/** Apple song → normalized track. */
export function mapAppleTrack(raw: AppleSong): NormalizedTrack {
  return {
    artists: [
      primaryArtistRef(
        raw.attributes.artistName,
        raw.relationships?.artists?.data?.[0]?.id,
      ),
    ],
    title: raw.attributes.name,
    ...definedProps({ isrc: raw.attributes.isrc }),
    genres: raw.attributes.genreNames ?? [],
    ...definedProps({
      coverUrl: formatArtwork(raw.attributes.artwork),
      durationMs: raw.attributes.durationInMillis,
      previewUrl: raw.attributes.previews?.[0]?.url,
      url: raw.attributes.url,
    }),
  };
}

/** Apple album → normalized album. */
export function mapAppleAlbum(raw: AppleAlbum): NormalizedAlbum {
  return {
    artists: [
      primaryArtistRef(
        raw.attributes.artistName,
        raw.relationships?.artists?.data?.[0]?.id,
      ),
    ],
    title: raw.attributes.name,
    ...definedProps({
      coverUrl: formatArtwork(raw.attributes.artwork),
      releaseDate: raw.attributes.releaseDate,
      trackCount: raw.attributes.trackCount,
      url: raw.attributes.url,
    }),
  };
}

/** Apple playlist → normalized playlist metadata. */
export function mapApplePlaylist(raw: ApplePlaylist): NormalizedPlaylist {
  return {
    title: raw.attributes.name,
    ...definedProps({
      coverUrl: formatArtwork(raw.attributes.artwork),
      description: raw.attributes.description?.standard,
      owner: raw.attributes.curatorName,
      url: raw.attributes.url,
    }),
  };
}
