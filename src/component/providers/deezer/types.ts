/**
 * Raw Deezer API response shapes — private to the adapter. Deezer is a no-auth
 * public REST provider with previews + ISRC. Ids are numbers; durations are in
 * seconds. Only consumed fields are modeled.
 */

export type DeezerArtistRef = {
  id: number;
  name: string;
};

export type DeezerArtist = {
  id: number;
  link?: string;
  name: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Deezer API field name
  picture_xl?: string;
};

export type DeezerAlbumRef = {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Deezer API field name
  cover_xl?: string;
  id: number;
  title: string;
};

export type DeezerTrack = {
  album?: DeezerAlbumRef;
  artist?: DeezerArtistRef;
  duration?: number;
  id: number;
  isrc?: string;
  link?: string;
  preview?: string;
  title: string;
};

export type DeezerAlbum = {
  artist?: DeezerArtistRef;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Deezer API field name
  cover_xl?: string;
  id: number;
  link?: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Deezer API field name
  nb_tracks?: number;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Deezer API field name
  release_date?: string;
  title: string;
  tracks?: { data: DeezerTrack[]; next?: string };
};

export type DeezerPlaylist = {
  creator?: { name?: string };
  description?: string;
  id: number;
  link?: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Deezer API field name
  picture_xl?: string;
  title: string;
  tracks?: { data: DeezerTrack[]; next?: string };
};

export type DeezerList<T> = {
  data: T[];
};

/** The error body Deezer sends with HTTP 200 (for example code 800, "no data", for an unknown id). */
export type DeezerError = {
  error: { code?: number; message?: string; type?: string };
};
