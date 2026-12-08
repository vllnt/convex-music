import { describe, expect, it } from "vitest";

import {
  mapArtistRef,
  mapDeezerAlbum,
  mapDeezerArtist,
  mapDeezerPlaylist,
  mapDeezerTrack,
} from "./mappers.js";

describe("deezer mappers", () => {
  it("mapArtistRef stringifies the id", () => {
    expect(mapArtistRef({ id: 27, name: "Daft Punk" })).toEqual({
      externalId: "27",
      name: "Daft Punk",
    });
  });

  it("mapDeezerArtist maps image + url, omitting absent", () => {
    expect(
      mapDeezerArtist({
        id: 27,
        link: "https://l",
        name: "Daft Punk",
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Deezer API field name
        picture_xl: "https://p",
      }),
    ).toEqual({
      genres: [],
      imageUrl: "https://p",
      name: "Daft Punk",
      url: "https://l",
    });
    expect(mapDeezerArtist({ id: 28, name: "Bare" })).toEqual({
      genres: [],
      imageUrl: undefined,
      name: "Bare",
      url: undefined,
    });
  });

  it("mapDeezerTrack converts seconds→ms + handles missing artist/album/duration", () => {
    expect(
      mapDeezerTrack({
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Deezer API field name
        album: { cover_xl: "https://cov", id: 9, title: "Discovery" },
        artist: { id: 27, name: "Daft Punk" },
        duration: 320,
        id: 1,
        isrc: "GBDUW0000059",
        link: "https://l",
        preview: "https://prev",
        title: "One More Time",
      }),
    ).toEqual({
      albumId: "9",
      artists: [{ externalId: "27", name: "Daft Punk" }],
      coverUrl: "https://cov",
      durationMs: 320_000,
      genres: [],
      isrc: "GBDUW0000059",
      previewUrl: "https://prev",
      title: "One More Time",
      url: "https://l",
    });
    expect(mapDeezerTrack({ id: 2, title: "Bare" })).toEqual({
      artists: [],
      coverUrl: undefined,
      durationMs: undefined,
      genres: [],
      isrc: undefined,
      previewUrl: undefined,
      title: "Bare",
      url: undefined,
    });
  });

  it("mapDeezerAlbum handles missing artist", () => {
    expect(
      mapDeezerAlbum({
        artist: { id: 27, name: "Daft Punk" },
        id: 9,
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Deezer API field name
        nb_tracks: 14,
        title: "Discovery",
      }),
    ).toMatchObject({
      artists: [{ externalId: "27" }],
      title: "Discovery",
      trackCount: 14,
    });
    expect(mapDeezerAlbum({ id: 10, title: "Bare" }).artists).toEqual([]);
  });

  it("mapDeezerPlaylist maps creator + handles absent", () => {
    expect(
      mapDeezerPlaylist({
        creator: { name: "Deezer" },
        id: 5,
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Deezer API field name
        picture_xl: "https://c",
        title: "Top",
      }),
    ).toMatchObject({ coverUrl: "https://c", owner: "Deezer", title: "Top" });
    expect(mapDeezerPlaylist({ id: 6, title: "Bare" }).owner).toBeUndefined();
  });
});
