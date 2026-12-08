import { describe, expect, it } from "vitest";

import type { FetchDeps } from "../fetch.js";

import { DeezerProvider, DEFAULT_DEEZER_CONFIG } from "./impl.js";

type Route = {
  body: unknown;
  match: RegExp;
};

function makeProvider(routes: Route[]): DeezerProvider {
  const deps: FetchDeps = {
    fetch: (url) => {
      const route = routes.find((r) => r.match.test(url));
      return Promise.resolve(
        new Response(JSON.stringify(route?.body ?? {}), {
          headers: { "content-type": "application/json" },
          status: route === undefined ? 404 : 200,
        }),
      );
    },
    random: () => 0,
    sleep: () => Promise.resolve(),
  };
  return new DeezerProvider(DEFAULT_DEEZER_CONFIG, deps);
}

const track = (id: number, isrc?: string) => ({
  artist: { id: 27, name: "Daft Punk" },
  duration: 100,
  id,
  isrc,
  title: `t${id}`,
});

describe("DeezerProvider", () => {
  it("getArtist / getTrack", async () => {
    const p = makeProvider([
      { body: { id: 27, name: "Daft Punk" }, match: /\/artist\/27$/ },
      { body: track(1, "GBDUW0000059"), match: /\/track\/1$/ },
    ]);
    const artist2 = await p.getArtist("27");
    expect(artist2.value.name).toBe("Daft Punk");
    const track2 = await p.getTrack("1");
    expect(track2.value.isrc).toBe("GBDUW0000059");
  });

  it("getAlbum + getPlaylist inline their tracks", async () => {
    const p = makeProvider([
      {
        body: {
          id: 9,
          title: "Discovery",
          tracks: { data: [track(1), track(2)] },
        },
        match: /\/album\/9$/,
      },
      {
        body: { id: 5, title: "PL", tracks: { data: [track(1)] } },
        match: /\/playlist\/5$/,
      },
    ]);
    const album2 = await p.getAlbum("9");
    expect(album2.tracks).toHaveLength(2);
    const playlist2 = await p.getPlaylist("5");
    expect(playlist2.tracks).toHaveLength(1);
  });

  it("getPlaylist + getAlbum tolerate no tracks", async () => {
    const p = makeProvider([
      { body: { id: 6, title: "Empty" }, match: /\/playlist\/6$/ },
      { body: { id: 8, title: "NoTracks" }, match: /\/album\/8$/ },
    ]);
    const playlist2 = await p.getPlaylist("6");
    expect(playlist2.tracks).toEqual([]);
    const album2 = await p.getAlbum("8");
    expect(album2.tracks).toEqual([]);
  });

  it("getArtistTopTracks", async () => {
    const p = makeProvider([
      { body: { data: [track(1), track(2)] }, match: /\/artist\/27\/top/ },
    ]);
    expect(await p.getArtistTopTracks("27")).toHaveLength(2);
  });

  it("getArtistAlbums flags partial on next + fetches album tracks", async () => {
    const p = makeProvider([
      {
        body: { data: [{ id: 9, title: "Discovery" }], next: "https://more" },
        match: /\/artist\/27\/albums/,
      },
      {
        body: { id: 9, title: "Discovery", tracks: { data: [track(1)] } },
        match: /\/album\/9$/,
      },
    ]);
    const result = await p.getArtistAlbums("27");
    expect(result.isPartial).toBe(true);
    expect(result.albums[0]?.tracks).toHaveLength(1);
  });

  it("getArtistAlbums skips a listed album Deezer no longer has (code 800), and still throws other errors", async () => {
    const p = makeProvider([
      {
        body: {
          data: [
            { id: 9, title: "Discovery" },
            { id: 404, title: "Gone" },
          ],
        },
        match: /\/artist\/27\/albums/,
      },
      {
        body: { id: 9, title: "Discovery", tracks: { data: [track(1)] } },
        match: /\/album\/9$/,
      },
      {
        body: {
          error: { code: 800, message: "no data", type: "DataException" },
        },
        match: /\/album\/404$/,
      },
      {
        body: { data: [{ id: 500, title: "Down" }] },
        match: /\/artist\/28\/albums/,
      },
    ]);
    const result = await p.getArtistAlbums("27");
    expect(result.albums.map((album) => album.externalId)).toEqual(["9"]);
    expect(result.albums[0]?.tracks).toHaveLength(1);
    // /album/500 has no route, so the stub answers HTTP 404: not Deezer's "no data", so it throws.
    await expect(p.getArtistAlbums("28")).rejects.toThrow(
      /deezer API error 404/,
    );
  });

  it("getArtistAlbums is complete with no next", async () => {
    const p = makeProvider([
      { body: { data: [] }, match: /\/artist\/28\/albums/ },
    ]);
    const artistAlbums = await p.getArtistAlbums("28");
    expect(artistAlbums.isPartial).toBe(false);
  });

  it("search(artist) + search(track)", async () => {
    const p = makeProvider([
      {
        body: { data: [{ id: 27, name: "Daft Punk" }] },
        match: /\/search\/artist/,
      },
      { body: { data: [track(1)] }, match: /\/search\/track/ },
    ]);
    const search2 = await p.search("daft", "artist");
    expect(search2[0]?.type).toBe("artist");
    const search3 = await p.search("one", "track");
    expect(search3[0]?.type).toBe("track");
  });

  it("an unknown id (HTTP 200 with Deezer's code 800 'no data' error) throws a not-found error", async () => {
    const noData = {
      error: { code: 800, message: "no data", type: "DataException" },
    };
    const p = makeProvider([
      { body: noData, match: /\/(artist|track|album|playlist)\/404$/ },
      {
        body: {
          error: {
            code: 4,
            message: "Quota limit exceeded",
            type: "Exception",
          },
        },
        match: /\/track\/busy$/,
      },
    ]);
    await expect(p.getArtist("404")).rejects.toThrow(
      'deezer: artist "404" not found',
    );
    await expect(p.getTrack("404")).rejects.toThrow(
      'deezer: track "404" not found',
    );
    await expect(p.getAlbum("404")).rejects.toThrow(
      'deezer: album "404" not found',
    );
    await expect(p.getPlaylist("404")).rejects.toThrow(
      'deezer: playlist "404" not found',
    );
    // Any other Deezer error body (here code 4, quota) is not treated as not found: it maps as
    // before, to a value with no title that the catalog upsert rejects, so a refresh backs off
    // and retries instead of marking the row failed.
    await expect(p.getTrack("busy")).resolves.toMatchObject({
      value: { title: undefined },
    });
  });

  it("searchByIsrc returns the track, or [] on a Deezer error", async () => {
    const hit = makeProvider([
      { body: track(1, "GBDUW0000059"), match: /\/track\/isrc:GBDUW0000059/ },
    ]);
    expect(await hit.searchByIsrc("GBDUW0000059")).toHaveLength(1);
    const miss = makeProvider([
      {
        body: { error: { type: "DataException" } },
        match: /\/track\/isrc:NONE/,
      },
    ]);
    expect(await miss.searchByIsrc("NONE")).toEqual([]);
  });
});
