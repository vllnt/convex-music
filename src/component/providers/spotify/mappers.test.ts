import { describe, expect, it } from "vitest";

import {
  mapAlbum,
  mapArtist,
  mapArtistRef,
  mapPlaylist,
  mapTrack,
} from "./mappers.js";
import type {
  SpotifyAlbum,
  SpotifyArtist,
  SpotifyPlaylistResponse,
  SpotifyTrack,
} from "./types.js";

describe("mapArtistRef", () => {
  it("carries name + provider id", () => {
    expect(mapArtistRef({ id: "a1", name: "Daft Punk" })).toEqual({
      externalId: "a1",
      name: "Daft Punk",
    });
  });
});

describe("mapArtist", () => {
  it("maps a full artist", () => {
    const raw: SpotifyArtist = {
      // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
      external_urls: { spotify: "https://open.spotify.com/artist/a1" },
      genres: ["french house"],
      id: "a1",
      images: [{ url: "https://img/1" }, { url: "https://img/2" }],
      name: "Daft Punk",
      popularity: 82,
    };
    expect(mapArtist(raw)).toEqual({
      genres: ["french house"],
      imageUrl: "https://img/1",
      name: "Daft Punk",
      popularity: 82,
      url: "https://open.spotify.com/artist/a1",
    });
  });

  it("defaults genres + omits missing image/url", () => {
    expect(mapArtist({ id: "a2", name: "Unknown" })).toEqual({
      genres: [],
      imageUrl: undefined,
      name: "Unknown",
      popularity: undefined,
      url: undefined,
    });
  });

  it("treats an empty image array as no image", () => {
    expect(mapArtist({ id: "a3", images: [], name: "NoArt" }).imageUrl).toBe(
      undefined,
    );
  });
});

describe("mapTrack", () => {
  it("maps a full track with ISRC, preview, cover, url", () => {
    const raw: SpotifyTrack = {
      album: {
        id: "al1",
        images: [{ url: "https://cov/1" }],
        name: "Discovery",
      },
      artists: [{ id: "a1", name: "Daft Punk" }],
      // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
      duration_ms: 320_000,
      // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
      external_ids: { isrc: "GBDUW0000059" },
      // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
      external_urls: { spotify: "https://open.spotify.com/track/t1" },
      id: "t1",
      name: "One More Time",
      popularity: 88,
      // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
      preview_url: "https://preview/1",
    };
    expect(mapTrack(raw)).toEqual({
      albumId: "al1",
      artists: [{ externalId: "a1", name: "Daft Punk" }],
      coverUrl: "https://cov/1",
      durationMs: 320_000,
      genres: [],
      isrc: "GBDUW0000059",
      popularity: 88,
      previewUrl: "https://preview/1",
      title: "One More Time",
      url: "https://open.spotify.com/track/t1",
    });
  });

  it("maps a reduced track (no isrc, null preview, no album)", () => {
    const raw: SpotifyTrack = {
      artists: [{ id: "a1", name: "Daft Punk" }],
      id: "t2",
      name: "Reduced",
      // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
      preview_url: null,
    };
    expect(mapTrack(raw)).toEqual({
      artists: [{ externalId: "a1", name: "Daft Punk" }],
      coverUrl: undefined,
      durationMs: undefined,
      genres: [],
      isrc: undefined,
      popularity: undefined,
      previewUrl: undefined,
      title: "Reduced",
      url: undefined,
    });
  });

  it("reads ISRC from external_ids when present but empty", () => {
    const raw: SpotifyTrack = {
      artists: [{ id: "a1", name: "X" }],
      // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
      external_ids: {},
      id: "t3",
      name: "NoIsrcField",
    };
    expect(mapTrack(raw).isrc).toBe(undefined);
  });
});

describe("mapAlbum", () => {
  it("maps a full album", () => {
    const raw: SpotifyAlbum = {
      artists: [{ id: "a1", name: "Daft Punk" }],
      // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
      external_urls: { spotify: "https://open.spotify.com/album/al1" },
      id: "al1",
      images: [{ url: "https://cov/1" }],
      name: "Discovery",
      // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
      release_date: "2001-03-12",
      // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
      total_tracks: 14,
    };
    expect(mapAlbum(raw)).toEqual({
      artists: [{ externalId: "a1", name: "Daft Punk" }],
      coverUrl: "https://cov/1",
      releaseDate: "2001-03-12",
      title: "Discovery",
      trackCount: 14,
      url: "https://open.spotify.com/album/al1",
    });
  });

  it("defaults artists + omits missing fields", () => {
    expect(mapAlbum({ id: "al2", name: "Bare" })).toEqual({
      artists: [],
      coverUrl: undefined,
      releaseDate: undefined,
      title: "Bare",
      trackCount: undefined,
      url: undefined,
    });
  });
});

describe("mapPlaylist", () => {
  it("maps full playlist metadata", () => {
    const raw: SpotifyPlaylistResponse = {
      description: "the best",
      // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
      external_urls: { spotify: "https://open.spotify.com/playlist/p1" },
      id: "p1",
      images: [{ url: "https://cov/p1" }],
      name: "Top Hits",
      // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
      owner: { display_name: "Spotify" },
    };
    expect(mapPlaylist(raw)).toEqual({
      coverUrl: "https://cov/p1",
      description: "the best",
      owner: "Spotify",
      title: "Top Hits",
      url: "https://open.spotify.com/playlist/p1",
    });
  });

  it("nulls a missing description + owner", () => {
    expect(mapPlaylist({ description: null, id: "p2", name: "Bare" })).toEqual({
      coverUrl: undefined,
      description: undefined,
      owner: undefined,
      title: "Bare",
      url: undefined,
    });
  });
});
