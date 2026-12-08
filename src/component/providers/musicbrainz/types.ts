/**
 * Raw MusicBrainz API response shapes — private to the adapter. MusicBrainz is a
 * no-auth, facts-focused provider (nationality, gender, solo/group, debut). Only
 * the consumed fields are modeled.
 */

export type MusicBrainzArtist = {
  country?: null | string;
  gender?: null | string;
  id: string;
  "life-span"?: { begin?: null | string };
  name: string;
  tags?: { count?: number; name: string }[];
  /** "Person" | "Group" | "Orchestra" | … */
  type?: null | string;
};

export type MusicBrainzArtistSearchResponse = {
  artists?: MusicBrainzArtist[];
};
