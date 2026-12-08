import { describe, expect, it } from "vitest";

import type { FetchDeps } from "../fetch.js";

import {
  type AppleConfig,
  AppleProvider,
  DEFAULT_APPLE_CONFIG,
} from "./impl.js";

type Route = {
  body: unknown;
  match: RegExp;
  status?: number;
};

function harness(routes: Route[]): { deps: FetchDeps; urls: string[] } {
  const urls: string[] = [];
  return {
    deps: {
      fetch: (url) => {
        urls.push(url);
        const route = routes.find((r) => r.match.test(url));
        if (route === undefined) {
          return Promise.resolve(new Response("no route", { status: 404 }));
        }
        return Promise.resolve(
          new Response(JSON.stringify(route.body), {
            headers: { "content-type": "application/json" },
            status: route.status ?? 200,
          }),
        );
      },
      random: () => 0,
      sleep: () => Promise.resolve(),
    },
    urls,
  };
}

function makeProvider(
  routes: Route[],
  cfg: AppleConfig = DEFAULT_APPLE_CONFIG,
): { provider: AppleProvider; urls: string[] } {
  const { deps, urls } = harness(routes);
  return {
    provider: new AppleProvider(() => Promise.resolve("jwt"), cfg, deps),
    urls,
  };
}

function song(id: string, isrc?: string): unknown {
  return {
    attributes: { artistName: "X", isrc, name: `song-${id}` },
    id,
    type: "songs",
  };
}

describe("AppleProvider", () => {
  it("getArtist unwraps data[0]", async () => {
    const { provider, urls } = makeProvider([
      {
        body: {
          data: [
            { attributes: { name: "Daft Punk" }, id: "a1", type: "artists" },
          ],
        },
        match: /\/catalog\/us\/artists\/a1$/,
      },
    ]);
    const result = await provider.getArtist("a1");
    expect(result.value.name).toBe("Daft Punk");
    expect(urls[0]).toBe(
      "https://api.music.apple.com/v1/catalog/us/artists/a1",
    );
  });

  it("getArtist throws when the entity is missing", async () => {
    const { provider } = makeProvider([
      { body: { data: [] }, match: /\/artists\/missing$/ },
    ]);
    await expect(provider.getArtist("missing")).rejects.toThrow(
      'apple: artist "missing" not found',
    );
  });

  it("getTrack maps the song", async () => {
    const { provider } = makeProvider([
      { body: { data: [song("s1", "ISRC1")] }, match: /\/songs\/s1$/ },
    ]);
    const track = await provider.getTrack("s1");
    expect(track.value.isrc).toBe("ISRC1");
  });

  it("getAlbum maps inline tracks", async () => {
    const { provider, urls } = makeProvider([
      {
        body: {
          data: [
            {
              attributes: { artistName: "Daft Punk", name: "Discovery" },
              id: "al1",
              relationships: { tracks: { data: [song("t1"), song("t2")] } },
              type: "albums",
            },
          ],
        },
        match: /\/albums\/al1\?/,
      },
    ]);
    const album = await provider.getAlbum("al1");
    expect(album.tracks.map((t) => t.externalId)).toEqual(["t1", "t2"]);
    expect(urls[0]).toContain("include=tracks");
  });

  it("getAlbum tolerates no relationships", async () => {
    const { provider } = makeProvider([
      {
        body: {
          data: [
            {
              attributes: { artistName: "Y", name: "X" },
              id: "al2",
              type: "albums",
            },
          ],
        },
        match: /\/albums\/al2\?/,
      },
    ]);
    const album = await provider.getAlbum("al2");
    expect(album.tracks).toEqual([]);
  });

  it("getPlaylist maps metadata + inline tracks", async () => {
    const { provider } = makeProvider([
      {
        body: {
          data: [
            {
              attributes: { curatorName: "Apple", name: "Top" },
              id: "p1",
              relationships: { tracks: { data: [song("t1")] } },
              type: "playlists",
            },
          ],
        },
        match: /\/playlists\/p1\?/,
      },
    ]);
    const playlist = await provider.getPlaylist("p1");
    expect(playlist.value.owner).toBe("Apple");
    expect(playlist.tracks).toHaveLength(1);
  });

  it("getPlaylist tolerates no tracks relationship", async () => {
    const { provider } = makeProvider([
      {
        body: {
          data: [{ attributes: { name: "Bare" }, id: "p2", type: "playlists" }],
        },
        match: /\/playlists\/p2\?/,
      },
    ]);
    const playlist = await provider.getPlaylist("p2");
    expect(playlist.tracks).toEqual([]);
  });

  it("getArtistTopTracks maps every song", async () => {
    const { provider } = makeProvider([
      {
        body: { data: [song("t1"), song("t2")] },
        match: /\/artists\/a1\/view\/top-songs$/,
      },
    ]);
    expect(await provider.getArtistTopTracks("a1")).toHaveLength(2);
  });

  it("getArtistAlbums flags partial when a next page exists", async () => {
    const cfg: AppleConfig = { ...DEFAULT_APPLE_CONFIG, maxAlbumsPerArtist: 1 };
    const { provider } = makeProvider(
      [
        {
          body: {
            data: [
              {
                attributes: { artistName: "X", name: "One" },
                id: "al1",
                relationships: { tracks: { data: [song("t1")] } },
                type: "albums",
              },
              {
                attributes: { artistName: "X", name: "Two" },
                id: "al2",
                type: "albums",
              },
            ],
            next: "/v1/catalog/us/artists/a1/albums?offset=30",
          },
          match: /\/artists\/a1\/albums\?/,
        },
      ],
      cfg,
    );
    const result = await provider.getArtistAlbums("a1");
    expect(result.isPartial).toBe(true);
    expect(result.albums).toHaveLength(1);
    expect(result.albums[0]?.tracks).toHaveLength(1);
  });

  it("getArtistAlbums is complete with no next page", async () => {
    const { provider } = makeProvider([
      {
        body: {
          data: [
            {
              attributes: { artistName: "X", name: "Solo" },
              id: "al9",
              type: "albums",
            },
          ],
        },
        match: /\/artists\/a2\/albums\?/,
      },
    ]);
    const artistAlbums = await provider.getArtistAlbums("a2");
    expect(artistAlbums.isPartial).toBe(false);
  });

  it("search(artist) maps + tolerates missing results", async () => {
    const hit = makeProvider([
      {
        body: {
          results: {
            artists: {
              data: [{ attributes: { name: "X" }, id: "a1", type: "artists" }],
            },
          },
        },
        match: /\/search\?/,
      },
    ]);
    const results = await hit.provider.search("x", "artist");
    expect(results[0]?.type).toBe("artist");
    const miss = makeProvider([{ body: {}, match: /\/search\?/ }]);
    expect(await miss.provider.search("x", "artist")).toEqual([]);
  });

  it("search(track) maps + tolerates missing results", async () => {
    const hit = makeProvider([
      {
        body: { results: { songs: { data: [song("t1")] } } },
        match: /\/search\?/,
      },
    ]);
    const search2 = await hit.provider.search("a", "track");
    expect(search2[0]?.type).toBe("track");
    const miss = makeProvider([{ body: {}, match: /\/search\?/ }]);
    expect(await miss.provider.search("a", "track")).toEqual([]);
  });

  it("searchByIsrc filters by isrc", async () => {
    const { provider, urls } = makeProvider([
      { body: { data: [song("t1", "ISRC9")] }, match: /\/songs\?/ },
    ]);
    expect(await provider.searchByIsrc("ISRC9")).toHaveLength(1);
    expect(urls[0]).toContain("filter%5Bisrc%5D=ISRC9");
  });

  it("getSeveralTracks chunks ids", async () => {
    const cfg: AppleConfig = { ...DEFAULT_APPLE_CONFIG, batchSize: 2 };
    const { provider, urls } = makeProvider(
      [
        { body: { data: [song("t1"), song("t2")] }, match: /ids=t1%2Ct2/ },
        { body: { data: [song("t3")] }, match: /ids=t3(&|$)/ },
      ],
      cfg,
    );
    const tracks = await provider.getSeveralTracks(["t1", "t2", "t3"]);
    expect(tracks.map((t) => t.externalId)).toEqual(["t1", "t2", "t3"]);
    expect(urls).toHaveLength(2);
  });

  it("getSeveralTracks returns empty for no ids", async () => {
    const { provider, urls } = makeProvider([]);
    expect(await provider.getSeveralTracks([])).toEqual([]);
    expect(urls).toHaveLength(0);
  });
});
