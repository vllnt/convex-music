/**
 * Raw Apple Music API response shapes — private to the Apple adapter. Apple wraps
 * resources as `{ data: [{ id, type, attributes, relationships }] }`; only the
 * consumed fields are modeled. The public contract is the normalized schema.
 */

export type AppleArtwork = {
  height?: number;
  url: string;
  width?: number;
};

export type AppleArtistRelationship = {
  data?: { id: string }[];
};

export type AppleArtistAttributes = {
  artwork?: AppleArtwork;
  genreNames?: string[];
  name: string;
  url?: string;
};

export type AppleSongAttributes = {
  artistName: string;
  artwork?: AppleArtwork;
  durationInMillis?: number;
  genreNames?: string[];
  isrc?: string;
  name: string;
  previews?: { url: string }[];
  url?: string;
};

export type AppleAlbumAttributes = {
  artistName: string;
  artwork?: AppleArtwork;
  name: string;
  releaseDate?: string;
  trackCount?: number;
  url?: string;
};

export type ApplePlaylistAttributes = {
  artwork?: AppleArtwork;
  curatorName?: string;
  description?: { standard?: string };
  name: string;
  url?: string;
};

export type AppleResource<TAttributes> = {
  attributes: TAttributes;
  id: string;
  relationships?: {
    artists?: AppleArtistRelationship;
    tracks?: {
      data?: AppleResource<AppleSongAttributes>[];
      next?: string;
    };
  };
  type: string;
};

export type AppleArtist = AppleResource<AppleArtistAttributes>;
export type AppleSong = AppleResource<AppleSongAttributes>;
export type AppleAlbum = AppleResource<AppleAlbumAttributes>;
export type ApplePlaylist = AppleResource<ApplePlaylistAttributes>;

export type AppleDataResponse<T> = {
  data: T[];
  next?: string;
};

export type AppleSearchResponse = {
  results?: {
    artists?: { data: AppleArtist[] };
    songs?: { data: AppleSong[] };
  };
};
