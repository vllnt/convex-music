import { describe, expect, it } from "vitest";

import {
  APPLE_ARTWORK_SIZE,
  formatArtwork,
  mapAppleAlbum,
  mapAppleArtist,
  mapApplePlaylist,
  mapAppleTrack,
} from "./mappers.js";
import type {
  AppleAlbum,
  AppleArtist,
  ApplePlaylist,
  AppleSong,
} from "./types.js";

describe("formatArtwork", () => {
  it("templates {w}x{h} at the default size", () => {
    expect(
      formatArtwork({
        height: 3000,
        url: "https://a/{w}x{h}.jpg",
        width: 3000,
      }),
    ).toBe(`https://a/${APPLE_ARTWORK_SIZE}x${APPLE_ARTWORK_SIZE}.jpg`);
  });

  it("templates at a custom size", () => {
    expect(formatArtwork({ url: "https://a/{w}x{h}.jpg" }, 100)).toBe(
      "https://a/100x100.jpg",
    );
  });

  it("returns undefined when absent", () => {
    expect(formatArtwork()).toBe(undefined);
  });
});

describe("mapAppleArtist", () => {
  it("maps a full artist", () => {
    const raw: AppleArtist = {
      attributes: {
        artwork: { url: "https://art/{w}x{h}.jpg" },
        genreNames: ["Electronic"],
        name: "Daft Punk",
        url: "https://music.apple.com/artist/a1",
      },
      id: "a1",
      type: "artists",
    };
    expect(mapAppleArtist(raw)).toEqual({
      genres: ["Electronic"],
      imageUrl: "https://art/600x600.jpg",
      name: "Daft Punk",
      url: "https://music.apple.com/artist/a1",
    });
  });

  it("defaults genres + omits missing fields", () => {
    expect(
      mapAppleArtist({ attributes: { name: "X" }, id: "a2", type: "artists" }),
    ).toEqual({ genres: [], imageUrl: undefined, name: "X", url: undefined });
  });
});

describe("mapAppleTrack", () => {
  it("maps a full song with relationship artist id", () => {
    const raw: AppleSong = {
      attributes: {
        artistName: "Daft Punk",
        artwork: { url: "https://art/{w}x{h}.jpg" },
        durationInMillis: 320_000,
        genreNames: ["Electronic"],
        isrc: "GBDUW0000059",
        name: "One More Time",
        previews: [{ url: "https://preview/1" }],
        url: "https://music.apple.com/song/s1",
      },
      id: "s1",
      relationships: { artists: { data: [{ id: "a1" }] } },
      type: "songs",
    };
    expect(mapAppleTrack(raw)).toEqual({
      artists: [{ externalId: "a1", name: "Daft Punk" }],
      coverUrl: "https://art/600x600.jpg",
      durationMs: 320_000,
      genres: ["Electronic"],
      isrc: "GBDUW0000059",
      previewUrl: "https://preview/1",
      title: "One More Time",
      url: "https://music.apple.com/song/s1",
    });
  });

  it("maps a song with no relationship + no previews", () => {
    const raw: AppleSong = {
      attributes: { artistName: "Solo", name: "Bare" },
      id: "s2",
      type: "songs",
    };
    expect(mapAppleTrack(raw)).toEqual({
      artists: [{ name: "Solo" }],
      coverUrl: undefined,
      durationMs: undefined,
      genres: [],
      isrc: undefined,
      previewUrl: undefined,
      title: "Bare",
      url: undefined,
    });
  });
});

describe("mapAppleAlbum", () => {
  it("maps a full album", () => {
    const raw: AppleAlbum = {
      attributes: {
        artistName: "Daft Punk",
        artwork: { url: "https://art/{w}x{h}.jpg" },
        name: "Discovery",
        releaseDate: "2001-03-12",
        trackCount: 14,
        url: "https://music.apple.com/album/al1",
      },
      id: "al1",
      relationships: { artists: { data: [{ id: "a1" }] } },
      type: "albums",
    };
    expect(mapAppleAlbum(raw)).toEqual({
      artists: [{ externalId: "a1", name: "Daft Punk" }],
      coverUrl: "https://art/600x600.jpg",
      releaseDate: "2001-03-12",
      title: "Discovery",
      trackCount: 14,
      url: "https://music.apple.com/album/al1",
    });
  });

  it("maps a bare album", () => {
    expect(
      mapAppleAlbum({
        attributes: { artistName: "Solo", name: "Bare" },
        id: "al2",
        type: "albums",
      }),
    ).toEqual({
      artists: [{ name: "Solo" }],
      coverUrl: undefined,
      releaseDate: undefined,
      title: "Bare",
      trackCount: undefined,
      url: undefined,
    });
  });
});

describe("mapApplePlaylist", () => {
  it("maps a full playlist", () => {
    const raw: ApplePlaylist = {
      attributes: {
        artwork: { url: "https://art/{w}x{h}.jpg" },
        curatorName: "Apple Music",
        description: { standard: "the best" },
        name: "Top",
        url: "https://music.apple.com/playlist/p1",
      },
      id: "p1",
      type: "playlists",
    };
    expect(mapApplePlaylist(raw)).toEqual({
      coverUrl: "https://art/600x600.jpg",
      description: "the best",
      owner: "Apple Music",
      title: "Top",
      url: "https://music.apple.com/playlist/p1",
    });
  });

  it("maps a bare playlist", () => {
    expect(
      mapApplePlaylist({
        attributes: { name: "Bare" },
        id: "p2",
        type: "playlists",
      }),
    ).toEqual({
      coverUrl: undefined,
      description: undefined,
      owner: undefined,
      title: "Bare",
      url: undefined,
    });
  });
});
