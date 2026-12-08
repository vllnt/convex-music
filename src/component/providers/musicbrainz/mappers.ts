/**
 * Map raw MusicBrainz responses to the normalized artist schema. MusicBrainz
 * supplies the facts Spotify/Apple lack — country, gender, solo/group, debut
 * year — which merge into the unified artist by name.
 */

import type { NormalizedArtist } from "../../../client/types.js";
import { definedProps } from "../../../shared.js";

import type { MusicBrainzArtist } from "./types.js";

/** Parse a leading 4-digit year from an MB `life-span.begin` (`YYYY[-MM-DD]`). */
function parseYear(begin: null | string | undefined): number | undefined {
  if (begin === null || begin === undefined) return undefined;
  const match = /^(\d{4})/.exec(begin);
  return match === null ? undefined : Number(match[1]);
}

/** MB artist `type` → solo/group (undefined for other types). */
function membersOf(
  type: null | string | undefined,
): "group" | "solo" | undefined {
  if (type === "Person") return "solo";
  if (type === "Group") return "group";
  return undefined;
}

/** MusicBrainz artist → normalized artist (facts only; no image/popularity). */
export function mapMusicBrainzArtist(raw: MusicBrainzArtist): NormalizedArtist {
  const country = raw.country ?? undefined;
  const gender = raw.gender ?? undefined;
  return {
    genres: (raw.tags ?? []).map((tag) => tag.name),
    name: raw.name,
    ...definedProps({
      country,
      debutYear: parseYear(raw["life-span"]?.begin),
      gender,
      members: membersOf(raw.type),
    }),
  };
}
