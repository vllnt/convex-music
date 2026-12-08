import { describe, expect, it } from "vitest";

import type { FetchDeps } from "../fetch.js";

import {
  DEFAULT_SPOTIFY_CONFIG,
  type SpotifyConfig,
  SpotifyProvider,
} from "./impl.js";

type Route = {
  body: unknown;
  match: RegExp;
  status?: number;
};

/** A routed fake `fetch` returning fixtures keyed by URL pattern. */
function harness(routes: Route[]): {
  deps: FetchDeps;
  urls: string[];
} {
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
  cfg: SpotifyConfig = DEFAULT_SPOTIFY_CONFIG,
): { provider: SpotifyProvider; urls: string[] } {
  const { deps, urls } = harness(routes);
  return {
    provider: new SpotifyProvider(() => Promise.resolve("tok"), cfg, deps),
    urls,
  };
}

describe("SpotifyProvider", () => {
  it("getArtist maps the artist (no query params)", async () => {
    const { provider, urls } = makeProvider([
      {
        body: {
          genres: ["house"],
          id: "a1",
          name: "Daft Punk",
          popularity: 80,
        },
        match: /\/artists\/a1$/,
      },
    ]);
    const result = await provider.getArtist("a1");
    expect(result.externalId).toBe("a1");
    expect(result.value.name).toBe("Daft Punk");
    expect(urls[0]).toBe("https://api.spotify.com/v1/artists/a1");
  });

  it("getTrack passes the market param", async () => {
    const { provider, urls } = makeProvider([
      {
        body: {
          artists: [{ id: "a1", name: "Daft Punk" }],
          // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
          external_ids: { isrc: "GBDUW0000059" },
          id: "t1",
          name: "One More Time",
        },
        match: /\/tracks\/t1\?/,
      },
    ]);
    const result = await provider.getTrack("t1");
    expect(result.value.isrc).toBe("GBDUW0000059");
    expect(urls[0]).toContain("market=US");
  });

  it("getAlbum maps album + first-page tracks", async () => {
    const { provider } = makeProvider([
      {
        body: {
          id: "al1",
          name: "Discovery",
          // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
          total_tracks: 2,
          tracks: {
            items: [
              {
                artists: [{ id: "a1", name: "Daft Punk" }],
                id: "t1",
                name: "A",
              },
              {
                artists: [{ id: "a1", name: "Daft Punk" }],
                id: "t2",
                name: "B",
              },
            ],
            next: "https://api.spotify.test/next",
            total: 2,
          },
        },
        match: /\/albums\/al1\?/,
      },
    ]);
    const album = await provider.getAlbum("al1");
    expect(album.value.title).toBe("Discovery");
    expect(album.tracks.map((t) => t.externalId)).toEqual(["t1", "t2"]);
    expect(album.isPartial).toBe(true);
  });

  it("getAlbum detects truncation from total when next is absent", async () => {
    const { provider } = makeProvider([
      {
        body: {
          id: "al-total",
          name: "Partial",
          tracks: { items: [], total: 1 },
        },
        match: /\/albums\/al-total\?/,
      },
    ]);
    const album = await provider.getAlbum("al-total");
    expect(album.isPartial).toBe(true);
  });

  it("getAlbum tolerates a missing tracks object", async () => {
    const { provider } = makeProvider([
      { body: { id: "al2", name: "Empty" }, match: /\/albums\/al2\?/ },
    ]);
    const album = await provider.getAlbum("al2");
    expect(album.tracks).toEqual([]);
  });

  it("getPlaylist maps metadata + filters null tracks", async () => {
    const { provider } = makeProvider([
      {
        body: {
          description: "d",
          id: "p1",
          name: "Top",
          // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
          owner: { display_name: "Spotify" },
          tracks: {
            items: [
              {
                track: {
                  artists: [{ id: "a1", name: "X" }],
                  id: "t1",
                  name: "A",
                },
              },
              { track: null },
            ],
            total: 3,
          },
        },
        match: /\/playlists\/p1\?/,
      },
    ]);
    const playlist = await provider.getPlaylist("p1");
    expect(playlist.value.owner).toBe("Spotify");
    expect(playlist.tracks).toHaveLength(1);
    expect(playlist.isPartial).toBe(true);
  });

  it("getPlaylist reads the items / item shape Development Mode apps get", async () => {
    const { provider } = makeProvider([
      {
        body: {
          id: "p3",
          items: {
            items: [
              {
                item: {
                  artists: [{ id: "a1", name: "X" }],
                  id: "t1",
                  name: "A",
                },
              },
              { item: null },
            ],
            next: null,
            total: 2,
          },
          name: "Mine",
        },
        match: /\/playlists\/p3\?/,
      },
    ]);
    const playlist = await provider.getPlaylist("p3");
    expect(playlist.tracks.map((track) => track.externalId)).toEqual(["t1"]);
    expect(playlist.isPartial).toBe(false);
  });

  it("getPlaylist without an item list (only metadata) is partial, not an empty playlist", async () => {
    const { provider } = makeProvider([
      { body: { id: "p2", name: "Bare" }, match: /\/playlists\/p2\?/ },
    ]);
    const playlist = await provider.getPlaylist("p2");
    expect(playlist.tracks).toEqual([]);
    expect(playlist.value.title).toBe("Bare");
    expect(playlist.isPartial).toBe(true);
  });

  it("getArtistTopTracks maps every track", async () => {
    const { provider } = makeProvider([
      {
        body: {
          tracks: [
            { artists: [{ id: "a1", name: "X" }], id: "t1", name: "A" },
            { artists: [{ id: "a1", name: "X" }], id: "t2", name: "B" },
          ],
        },
        match: /\/artists\/a1\/top-tracks\?/,
      },
    ]);
    expect(await provider.getArtistTopTracks("a1")).toHaveLength(2);
  });

  it("getArtistAlbums slices to the cap + flags partial", async () => {
    const cfg: SpotifyConfig = {
      ...DEFAULT_SPOTIFY_CONFIG,
      maxAlbumsPerArtist: 1,
    };
    const { provider } = makeProvider(
      [
        {
          body: {
            items: [
              { id: "al1", name: "One" },
              { id: "al2", name: "Two" },
            ],
            total: 2,
          },
          match: /\/artists\/a1\/albums\?/,
        },
        { body: { id: "al1", name: "One" }, match: /\/albums\/al1\?/ },
        { body: { id: "al2", name: "Two" }, match: /\/albums\/al2\?/ },
      ],
      cfg,
    );
    const result = await provider.getArtistAlbums("a1");
    expect(result.isPartial).toBe(true);
    expect(result.albums).toHaveLength(1);
    expect(result.albums[0]?.externalId).toBe("al1");
  });

  it("getArtistAlbums returns all when under the cap", async () => {
    const { provider } = makeProvider([
      {
        body: { items: [{ id: "al9", name: "Solo" }], total: 1 },
        match: /\/artists\/a2\/albums\?/,
      },
      { body: { id: "al9", name: "Solo" }, match: /\/albums\/al9\?/ },
    ]);
    const result = await provider.getArtistAlbums("a2");
    expect(result.isPartial).toBe(false);
    expect(result.albums).toHaveLength(1);
  });

  it("search(artist) maps hits", async () => {
    const { provider } = makeProvider([
      {
        body: { artists: { items: [{ genres: [], id: "a1", name: "X" }] } },
        match: /\/search\?/,
      },
    ]);
    const results = await provider.search("x", "artist");
    expect(results).toEqual([
      {
        data: {
          externalId: "a1",
          value: {
            genres: [],
            imageUrl: undefined,
            name: "X",
            popularity: undefined,
            url: undefined,
          },
        },
        type: "artist",
      },
    ]);
  });

  it("search(artist) tolerates a missing artists field", async () => {
    const { provider } = makeProvider([{ body: {}, match: /\/search\?/ }]);
    expect(await provider.search("x", "artist")).toEqual([]);
  });

  it("search(track) maps hits", async () => {
    const { provider } = makeProvider([
      {
        body: {
          tracks: {
            items: [
              { artists: [{ id: "a1", name: "X" }], id: "t1", name: "A" },
            ],
          },
        },
        match: /\/search\?/,
      },
    ]);
    const results = await provider.search("a", "track");
    expect(results[0]?.type).toBe("track");
  });

  it("search(track) tolerates a missing tracks field", async () => {
    const { provider } = makeProvider([{ body: {}, match: /\/search\?/ }]);
    expect(await provider.search("x", "track")).toEqual([]);
  });

  it("searchByIsrc maps + tolerates empties", async () => {
    const hit = makeProvider([
      {
        body: {
          tracks: {
            items: [
              {
                artists: [{ id: "a1", name: "X" }],
                // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
                external_ids: { isrc: "X" },
                id: "t1",
                name: "A",
              },
            ],
          },
        },
        match: /\/search\?/,
      },
    ]);
    expect(await hit.provider.searchByIsrc("X")).toHaveLength(1);
    const miss = makeProvider([{ body: {}, match: /\/search\?/ }]);
    expect(await miss.provider.searchByIsrc("Y")).toEqual([]);
  });

  it("getSeveralTracks chunks ids + filters market-restricted nulls", async () => {
    const cfg: SpotifyConfig = { ...DEFAULT_SPOTIFY_CONFIG, batchSize: 2 };
    const { provider, urls } = makeProvider(
      [
        {
          body: {
            tracks: [
              { artists: [{ id: "a", name: "X" }], id: "t1", name: "A" },
              null,
            ],
          },
          match: /ids=t1%2Ct2/,
        },
        {
          body: {
            tracks: [
              { artists: [{ id: "a", name: "X" }], id: "t3", name: "C" },
            ],
          },
          match: /ids=t3(&|$)/,
        },
      ],
      cfg,
    );
    const tracks = await provider.getSeveralTracks(["t1", "t2", "t3"]);
    expect(tracks.map((t) => t.externalId)).toEqual(["t1", "t3"]);
    expect(urls).toHaveLength(2);
  });

  it("getSeveralTracks falls back to GET /tracks/{id} when the batch endpoint answers 403", async () => {
    const { provider, urls } = makeProvider([
      {
        body: { error: { status: 403 } },
        match: /\/tracks\?ids=/,
        status: 403,
      },
      {
        body: {
          artists: [{ id: "a", name: "X" }],
          // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
          external_ids: { isrc: "ISRC00000001" },
          id: "t1",
          name: "A",
        },
        match: /\/tracks\/t1\?/,
      },
      // an id the provider no longer has is skipped, like a null in the batch answer
      {
        body: { error: { status: 404 } },
        match: /\/tracks\/t2\?/,
        status: 404,
      },
    ]);
    const tracks = await provider.getSeveralTracks(["t1", "t2"]);
    expect(tracks.map((t) => [t.externalId, t.value.isrc])).toEqual([
      ["t1", "ISRC00000001"],
    ]);
    expect(urls.filter((url) => /\/tracks\/t\d/.test(url))).toHaveLength(2);
  });

  it("getSeveralTracks stops calling the batch endpoint after its first 403", async () => {
    const { provider, urls } = makeProvider(
      [
        {
          body: { error: { status: 403 } },
          match: /\/tracks\?ids=/,
          status: 403,
        },
        {
          body: {
            artists: [{ id: "a", name: "X" }],
            // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
            external_ids: { isrc: "ISRC00000001" },
            id: "t",
            name: "A",
          },
          match: /\/tracks\/t\d\?/,
        },
      ],
      { ...DEFAULT_SPOTIFY_CONFIG, batchSize: 2 },
    );
    const tracks = await provider.getSeveralTracks([
      "t1",
      "t2",
      "t3",
      "t4",
      "t5",
    ]);
    expect(tracks).toHaveLength(5);
    // Three batch chunks; only the first is tried before the per-track fallback.
    expect(urls.filter((url) => url.includes("/tracks?ids="))).toHaveLength(1);
    expect(urls.filter((url) => /\/tracks\/t\d/.test(url))).toHaveLength(5);
  });

  it("getSeveralTracks still throws other errors", async () => {
    const batchDenied = makeProvider([
      { body: {}, match: /\/tracks\?ids=/, status: 401 },
    ]);
    await expect(batchDenied.provider.getSeveralTracks(["t1"])).rejects.toThrow(
      /spotify API error 401/,
    );
    const singleDenied = makeProvider([
      { body: {}, match: /\/tracks\?ids=/, status: 403 },
      { body: {}, match: /\/tracks\/t1\?/, status: 401 },
    ]);
    await expect(
      singleDenied.provider.getSeveralTracks(["t1"]),
    ).rejects.toThrow(/spotify API error 401/);
  });

  it("getSeveralTracks returns empty for no ids", async () => {
    const { provider, urls } = makeProvider([]);
    expect(await provider.getSeveralTracks([])).toEqual([]);
    expect(urls).toHaveLength(0);
  });
});
