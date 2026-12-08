/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, assert, expect, test, vi } from "vitest";

import { register } from "../../src/test.js";

import { api } from "./_generated/api.js";
import schema from "./schema.js";

const modules = import.meta.glob("./**/*.ts");

function setup() {
  const t = convexTest(schema, modules);
  register(t);
  return t;
}

type Route = {
  body: unknown;
  match: RegExp;
  status?: number;
};

function stubFetch(routes: Route[]): void {
  vi.stubGlobal("fetch", (url: string | URL): Promise<Response> => {
    const target = String(url);
    const route = routes.find((r) => r.match.test(target));
    return Promise.resolve(
      new Response(JSON.stringify(route?.body ?? {}), {
        headers: { "content-type": "application/json" },
        status: route === undefined ? 404 : (route.status ?? 200),
      }),
    );
  });
}

const TOKEN: Route = {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
  body: { access_token: "tok", expires_in: 3600, token_type: "Bearer" },
  match: /accounts\.spotify\.com\/api\/token/,
};
const ARTIST: Route = {
  body: { genres: ["house"], id: "a1", name: "Daft Punk", popularity: 80 },
  match: /\/v1\/artists\/a1$/,
};

async function configure(t: ReturnType<typeof setup>): Promise<void> {
  await t.mutation(api.mutations.configure, {
    provider: "spotify",
    secrets: { clientId: "id", clientSecret: "secret" },
  });
}

afterEach(() => vi.unstubAllGlobals());

test("importArtist by providerId promotes the artist + completes the request", async () => {
  const t = setup();
  await configure(t);
  stubFetch([TOKEN, ARTIST]);
  const result = await t.action(api.actions.importArtist, {
    mode: "import",
    provider: "spotify",
    providerId: "a1",
    targetMode: "providerId",
  });
  expect(result.status).toBe("completed");
  const request = await t.query(api.queries.getImportRequest, {
    requestId: result.requestId,
  });
  assert(request);
  expect(request.status).toBe("completed");
  assert(request.resolvedArtistId);
  const artist = await t.query(api.queries.getArtist, {
    id: request.resolvedArtistId,
  });
  assert(artist);
  expect(artist.name).toBe("Daft Punk");
});

test("importArtist by name resolves via search then promotes", async () => {
  const t = setup();
  await configure(t);
  stubFetch([
    TOKEN,
    {
      body: {
        artists: { items: [{ genres: [], id: "a1", name: "Daft Punk" }] },
      },
      match: /\/v1\/search\?.*q=daft/,
    },
    ARTIST,
  ]);
  const result = await t.action(api.actions.importArtist, {
    name: "daft",
    provider: "spotify",
    targetMode: "name",
  });
  expect(result.status).toBe("completed");
});

test("importArtist by name with no search hit fails the request", async () => {
  const t = setup();
  await configure(t);
  stubFetch([
    TOKEN,
    { body: { artists: { items: [] } }, match: /\/v1\/search\?.*q=nope/ },
  ]);
  const result = await t.action(api.actions.importArtist, {
    name: "nope",
    provider: "spotify",
    targetMode: "name",
  });
  expect(result.status).toBe("failed");
  const request = await t.query(api.queries.getImportRequest, {
    requestId: result.requestId,
  });
  assert(request);
  expect(request.status).toBe("failed");
  expect(request.errorSummary).toContain("no artist found");
});

test("importArtist by providerId with no providerId fails", async () => {
  const t = setup();
  await configure(t);
  stubFetch([TOKEN]);
  const result = await t.action(api.actions.importArtist, {
    provider: "spotify",
    targetMode: "providerId",
  });
  expect(result.status).toBe("failed");
});

test("importArtist withTracks promotes the artist's ISRC-bearing top tracks", async () => {
  const t = setup();
  await configure(t);
  stubFetch([
    TOKEN,
    ARTIST,
    {
      body: {
        tracks: [
          {
            artists: [{ id: "a1", name: "Justice" }],
            // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
            external_ids: { isrc: "FR1234567890" },
            id: "t1",
            name: "Genesis",
          },
          // a market-edge track with no ISRC is skipped (can't be unified)
          {
            artists: [{ id: "a1", name: "Justice" }],
            id: "t2",
            name: "No ISRC",
          },
        ],
      },
      match: /\/v1\/artists\/a1\/top-tracks/,
    },
  ]);
  const result = await t.action(api.actions.importArtist, {
    provider: "spotify",
    providerId: "a1",
    targetMode: "providerId",
    withTracks: true,
  });
  expect(result.status).toBe("completed");
  const request = await t.query(api.queries.getImportRequest, {
    requestId: result.requestId,
  });
  assert(request);
  expect(request.resultSummary).toContain("+1 tracks");
  const track = await t.query(api.queries.getTrackByIsrc, {
    isrc: "FR1234567890",
  });
  assert(track);
  expect(track.title).toBe("Genesis");
});

test("importArtist tracks:'all' still stores ISRC tracks when the ISRC lookup fails (tracks partial)", async () => {
  const t = setup();
  await configure(t);
  stubFetch([
    TOKEN,
    {
      body: { items: [{ id: "al1", name: "Discovery" }], total: 1 },
      match: /\/v1\/artists\/a1\/albums/,
    },
    {
      body: {
        artists: [{ id: "a1", name: "Daft Punk" }],
        id: "al1",
        name: "Discovery",
        tracks: {
          items: [
            {
              artists: [{ id: "a1", name: "Daft Punk" }],
              // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
              external_ids: { isrc: "GBDUW0000001" },
              id: "t1",
              name: "One More Time",
            },
            {
              artists: [{ id: "a1", name: "Daft Punk" }],
              id: "t2",
              name: "No ISRC",
            },
          ],
          total: 2,
        },
      },
      match: /\/v1\/albums\/al1/,
    },
    // The ISRC lookup for t2 fails with a non-retryable error.
    {
      body: { error: { status: 400 } },
      match: /\/v1\/tracks\?.*ids=t2/,
      status: 400,
    },
    ARTIST,
  ]);
  const result = await t.action(api.actions.importArtist, {
    provider: "spotify",
    providerId: "a1",
    targetMode: "providerId",
    tracks: "all",
  });
  expect(result.status).toBe("completed");
  const request = await t.query(api.queries.getImportRequest, {
    requestId: result.requestId,
  });
  assert(request?.resolvedArtistId);
  expect(request.resultSummary).toContain(
    "+1 tracks, tracks partial: ProviderHttpError: spotify API error 400",
  );
  const track = await t.query(api.queries.getTrackByIsrc, {
    isrc: "GBDUW0000001",
  });
  assert(track);
  expect(track.artistIds[0]).toBe(request.resolvedArtistId);
});

test("withTracks tolerates a tracks-step failure: artist completes, tracks partial", async () => {
  const t = setup();
  await configure(t);
  // no top-tracks route -> the sub-step 404s, but the artist still imports
  stubFetch([TOKEN, ARTIST]);
  const result = await t.action(api.actions.importArtist, {
    provider: "spotify",
    providerId: "a1",
    targetMode: "providerId",
    withTracks: true,
  });
  expect(result.status).toBe("completed");
  const request = await t.query(api.queries.getImportRequest, {
    requestId: result.requestId,
  });
  assert(request);
  expect(request.resultSummary).toContain("tracks partial");
});

test("importArtist tracks:'all' promotes ISRC tracks across the artist's albums", async () => {
  const t = setup();
  await configure(t);
  stubFetch([
    TOKEN,
    ARTIST,
    {
      body: { items: [{ id: "al1", name: "Discovery" }], total: 1 },
      match: /\/v1\/artists\/a1\/albums/,
    },
    {
      body: {
        artists: [{ id: "a1", name: "Daft Punk" }],
        id: "al1",
        name: "Discovery",
        tracks: {
          items: [
            {
              artists: [{ id: "a1", name: "Daft Punk" }],
              // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
              duration_ms: 320_000,
              // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
              external_ids: { isrc: "GBALL00000001" },
              id: "t1",
              name: "One More Time",
            },
          ],
        },
      },
      match: /\/v1\/albums\/al1/,
    },
  ]);
  const result = await t.action(api.actions.importArtist, {
    provider: "spotify",
    providerId: "a1",
    targetMode: "providerId",
    tracks: "all",
  });
  expect(result.status).toBe("completed");
  const request = await t.query(api.queries.getImportRequest, {
    requestId: result.requestId,
  });
  assert(request);
  expect(request.resultSummary).toContain("+1 tracks");
});

test("importArtist tracks:'all' looks up the ISRC of album tracks that have none", async () => {
  const t = setup();
  await configure(t);
  stubFetch([
    TOKEN,
    {
      body: { items: [{ id: "al1", name: "Discovery" }], total: 1 },
      match: /\/v1\/artists\/a1\/albums/,
    },
    {
      body: {
        artists: [{ id: "a1", name: "Daft Punk" }],
        id: "al1",
        name: "Discovery",
        // Spotify album tracks are simplified track objects: no external_ids.
        tracks: {
          items: [
            {
              artists: [
                { id: "a1", name: "Daft Punk" },
                { id: "a2", name: "Romanthony" },
              ],
              id: "t1",
              name: "One More Time",
            },
          ],
          total: 1,
        },
      },
      match: /\/v1\/albums\/al1/,
    },
    {
      body: {
        tracks: [
          {
            artists: [
              { id: "a1", name: "Daft Punk" },
              { id: "a2", name: "Romanthony" },
            ],
            // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
            external_ids: { isrc: "GBDUW0000001" },
            id: "t1",
            name: "One More Time",
          },
        ],
      },
      match: /\/v1\/tracks\?.*ids=t1/,
    },
    ARTIST,
  ]);
  const result = await t.action(api.actions.importArtist, {
    provider: "spotify",
    providerId: "a1",
    targetMode: "providerId",
    tracks: "all",
  });
  expect(result.status).toBe("completed");
  const request = await t.query(api.queries.getImportRequest, {
    requestId: result.requestId,
  });
  assert(request?.resolvedArtistId);
  expect(request.resultSummary).toContain("+1 tracks");
  const track = await t.query(api.queries.getTrackByIsrc, {
    isrc: "GBDUW0000001",
  });
  assert(track);
  // The imported artist comes first, then the other credited artists.
  expect(track.artistIds[0]).toBe(request.resolvedArtistId);
  expect(track.artistIds).toHaveLength(2);
});

test("importing a track keeps the credited artist's provider entry and sync state", async () => {
  const t = setup();
  await configure(t);
  stubFetch([
    TOKEN,
    {
      body: {
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
        external_urls: { spotify: "https://open.spotify.com/artist/a1" },
        genres: ["electro"],
        id: "a1",
        images: [{ url: "https://img.example/justice.jpg" }],
        name: "Justice",
        popularity: 70,
      },
      match: /\/v1\/artists\/a1$/,
    },
    {
      body: {
        artists: [
          { id: "a1", name: "Justice" },
          { id: "a9", name: "Newcomer" },
        ],
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
        external_ids: { isrc: "FR1234567890" },
        id: "t1",
        name: "Genesis",
      },
      match: /\/v1\/tracks\/t1/,
    },
  ]);
  const imported = await t.action(api.actions.importArtist, {
    provider: "spotify",
    providerId: "a1",
    targetMode: "providerId",
  });
  const request = await t.query(api.queries.getImportRequest, {
    requestId: imported.requestId,
  });
  assert(request?.resolvedArtistId);
  const before = await t.query(api.queries.getArtist, {
    id: request.resolvedArtistId,
  });
  assert(before);
  expect(before.providers[0]).toMatchObject({
    imageUrl: "https://img.example/justice.jpg",
    popularity: 70,
  });

  await t.action(api.actions.importTrack, {
    provider: "spotify",
    providerId: "t1",
  });
  const after = await t.query(api.queries.getArtist, {
    id: request.resolvedArtistId,
  });
  assert(after);
  expect(after.providers).toEqual(before.providers);
  expect(after.nextSyncAt).toBe(before.nextSyncAt);
  // A credited artist the catalog did not have is still created and linked.
  const track = await t.query(api.queries.getTrackByIsrc, {
    isrc: "FR1234567890",
  });
  assert(track);
  expect(track.artistIds).toHaveLength(2);
  const newcomer = await t.query(api.queries.getArtist, {
    id: track.artistIds[1] ?? request.resolvedArtistId,
  });
  expect(newcomer).toMatchObject({
    name: "Newcomer",
    providers: [{ provider: "spotify", providerId: "a9" }],
  });
});

test("a credited artist found by name gains this provider's entry only when it has none", async () => {
  const t = setup();
  await configure(t);
  // Same names as the credits below, from Apple (no Spotify entry) and from
  // another Spotify id (already has a Spotify entry).
  const fromApple = await t.mutation(api.mutations.upsertArtist, {
    externalId: "ap-1",
    provider: "apple",
    value: {
      genres: ["electro"],
      imageUrl: "https://img.example/apple.jpg",
      name: "Justice",
    },
  });
  const otherSpotify = await t.mutation(api.mutations.upsertArtist, {
    externalId: "sp-old",
    provider: "spotify",
    value: {
      genres: [],
      imageUrl: "https://img.example/uffie.jpg",
      name: "Uffie",
    },
  });
  const appleBefore = await t.query(api.queries.getArtist, { id: fromApple });
  const uffieBefore = await t.query(api.queries.getArtist, {
    id: otherSpotify,
  });
  stubFetch([
    TOKEN,
    {
      body: {
        artists: [
          { id: "a1", name: "Justice" },
          { id: "a2", name: "Uffie" },
        ],
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
        external_ids: { isrc: "FR1234567890" },
        id: "t1",
        name: "Genesis",
      },
      match: /\/v1\/tracks\/t1/,
    },
  ]);
  await t.action(api.actions.importTrack, {
    provider: "spotify",
    providerId: "t1",
  });
  const track = await t.query(api.queries.getTrackByIsrc, {
    isrc: "FR1234567890",
  });
  expect(track?.artistIds).toEqual([fromApple, otherSpotify]);
  const apple = await t.query(api.queries.getArtist, { id: fromApple });
  expect(apple?.providers).toEqual([
    ...(appleBefore?.providers ?? []),
    { genres: [], provider: "spotify", providerId: "a1" },
  ]);
  expect(apple?.nextSyncAt).toBe(appleBefore?.nextSyncAt);
  expect(await t.query(api.queries.getArtist, { id: otherSpotify })).toEqual(
    uffieBefore,
  );
});

test("importTrack promotes the track + its credited artists (with + without id)", async () => {
  const t = setup();
  await configure(t);
  stubFetch([
    TOKEN,
    {
      body: {
        artists: [
          { id: "a1", name: "Justice" },
          { name: "Uncredited" }, // no id -> skipped as a relation
        ],
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
        external_ids: { isrc: "FR1234567890" },
        id: "t1",
        name: "Genesis",
      },
      match: /\/v1\/tracks\/t1/,
    },
  ]);
  const result = await t.action(api.actions.importTrack, {
    provider: "spotify",
    providerId: "t1",
  });
  expect(result.status).toBe("completed");
  const track = await t.query(api.queries.getTrackByIsrc, {
    isrc: "FR1234567890",
  });
  assert(track);
  expect(track.title).toBe("Genesis");
  expect(track.artistIds).toHaveLength(1);
});

test("importPlaylist promotes ISRC tracks + ENRICHES the ISRC-less ones", async () => {
  const t = setup();
  await configure(t);
  stubFetch([
    TOKEN,
    {
      body: {
        id: "p1",
        name: "Top Hits",
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
        owner: { display_name: "Spotify" },
        tracks: {
          items: [
            {
              track: {
                artists: [{ id: "a1", name: "Justice" }],
                // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
                external_ids: { isrc: "FR1234567890" },
                id: "t1",
                name: "Genesis",
              },
            },
            // ISRC-less tracks trigger enrichment via GET /tracks
            {
              track: {
                artists: [{ id: "a1", name: "X" }],
                id: "t2",
                name: "NoIsrc",
              },
            },
            {
              track: {
                artists: [{ id: "a1", name: "X" }],
                id: "t3",
                name: "StillNoIsrc",
              },
            },
            { track: null },
          ],
        },
      },
      match: /\/v1\/playlists\/p1/,
    },
    {
      body: {
        tracks: [
          {
            artists: [{ id: "a1", name: "X" }],
            // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
            external_ids: { isrc: "ENRICHED0001" },
            id: "t2",
            name: "NoIsrc",
          },
          { artists: [{ id: "a1", name: "X" }], id: "t3", name: "StillNoIsrc" },
        ],
      },
      // enrichment: t2 recovers an ISRC, t3 still lacks one (dropped)
      match: /\/v1\/tracks\?.*ids=t2/,
    },
  ]);
  const result = await t.action(api.actions.importPlaylist, {
    provider: "spotify",
    providerId: "p1",
  });
  expect(result.status).toBe("completed");
  const request = await t.query(api.queries.getImportRequest, {
    requestId: result.requestId,
  });
  assert(request);
  // t1 (had ISRC) + t2 (enriched) = 2; t3 stays ISRC-less and is dropped
  expect(request.resultSummary).toContain("2 tracks");
  assert(request.resolvedPlaylistId);
  const playlist = await t.query(api.queries.getPlaylist, {
    id: request.resolvedPlaylistId,
  });
  assert(playlist);
  expect(playlist.title).toBe("Top Hits");
  expect(playlist.trackIds).toHaveLength(2);
});

test("importPlaylist reads the items / item shape, and a metadata-only answer keeps the stored tracks", async () => {
  const t = setup();
  await configure(t);
  const entry = {
    artists: [{ id: "a1", name: "Justice" }],
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
    external_ids: { isrc: "FR1234567890" },
    id: "t1",
    name: "Genesis",
  };
  stubFetch([
    TOKEN,
    {
      body: {
        id: "p1",
        items: { items: [{ item: entry }], total: 1 },
        name: "Mine",
      },
      match: /\/v1\/playlists\/p1/,
    },
  ]);
  const first = await t.action(api.actions.importPlaylist, {
    provider: "spotify",
    providerId: "p1",
  });
  const request = await t.query(api.queries.getImportRequest, {
    requestId: first.requestId,
  });
  assert(request?.resolvedPlaylistId);
  expect(
    await t.query(api.queries.getPlaylist, { id: request.resolvedPlaylistId }),
  ).toMatchObject({
    membershipComplete: true,
    trackIds: [expect.any(String)],
  });
  // Spotify sends metadata only (no item list): the playlist is partial, not emptied.
  stubFetch([
    TOKEN,
    { body: { id: "p1", name: "Mine" }, match: /\/v1\/playlists\/p1/ },
  ]);
  await t.action(api.actions.importPlaylist, {
    mode: "refresh",
    provider: "spotify",
    providerId: "p1",
  });
  expect(
    await t.query(api.queries.getPlaylist, { id: request.resolvedPlaylistId }),
  ).toMatchObject({
    membershipComplete: false,
    trackIds: [expect.any(String)],
  });
});

test("importPlaylist skips enrichment when every track already has an ISRC", async () => {
  const t = setup();
  await configure(t);
  // no /v1/tracks route: a needless enrichment call would 404 + fail the import
  stubFetch([
    TOKEN,
    {
      body: {
        id: "p2",
        name: "AllISRC",
        tracks: {
          items: [
            {
              track: {
                artists: [{ id: "a1", name: "Justice" }],
                // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
                external_ids: { isrc: "FR1234567890" },
                id: "t1",
                name: "Genesis",
              },
            },
          ],
        },
      },
      match: /\/v1\/playlists\/p2/,
    },
  ]);
  const result = await t.action(api.actions.importPlaylist, {
    provider: "spotify",
    providerId: "p2",
  });
  expect(result.status).toBe("completed");
});

test("importPlaylist on a provider without batch fetch drops ISRC-less tracks", async () => {
  const t = setup();
  // Deezer is no-auth + has no getSeveralTracks; an ISRC-less track is dropped
  stubFetch([
    {
      body: {
        id: 5,
        title: "Deezer PL",
        tracks: {
          data: [
            {
              artist: { id: 9, name: "X" },
              id: 1,
              isrc: "DE0000000001",
              title: "Has ISRC",
            },
            { artist: { id: 9, name: "X" }, id: 2, title: "No ISRC" },
          ],
        },
      },
      match: /api\.deezer\.com\/playlist\/5/,
    },
  ]);
  const result = await t.action(api.actions.importPlaylist, {
    provider: "deezer",
    providerId: "5",
  });
  expect(result.status).toBe("completed");
  const request = await t.query(api.queries.getImportRequest, {
    requestId: result.requestId,
  });
  assert(request);
  expect(request.resultSummary).toContain("1 tracks");
});

test("importPlaylist caps tracks at the given limit", async () => {
  const t = setup();
  await configure(t);
  stubFetch([
    TOKEN,
    {
      body: {
        id: "p3",
        name: "Big",
        tracks: {
          items: [
            {
              track: {
                artists: [],
                // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
                external_ids: { isrc: "GBLIM0000001" },
                id: "t1",
                name: "A",
              },
            },
            {
              track: {
                artists: [],
                // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
                external_ids: { isrc: "GBLIM0000002" },
                id: "t2",
                name: "B",
              },
            },
          ],
        },
      },
      match: /\/v1\/playlists\/p3/,
    },
  ]);
  const result = await t.action(api.actions.importPlaylist, {
    limit: 1,
    provider: "spotify",
    providerId: "p3",
  });
  const request = await t.query(api.queries.getImportRequest, {
    requestId: result.requestId,
  });
  assert(request);
  expect(request.resultSummary).toContain("1 tracks");
});

test("importPlaylist with no providerId fails", async () => {
  const t = setup();
  await configure(t);
  stubFetch([TOKEN]);
  const result = await t.action(api.actions.importPlaylist, {
    provider: "spotify",
    providerId: "",
  });
  expect(result.status).toBe("failed");
});

test("importTrack with no providerId fails", async () => {
  const t = setup();
  await configure(t);
  stubFetch([TOKEN]);
  const result = await t.action(api.actions.importTrack, {
    provider: "spotify",
    providerId: "",
  });
  expect(result.status).toBe("failed");
});

test("re-importing the same artist keeps a single catalog row", async () => {
  const t = setup();
  await configure(t);
  stubFetch([TOKEN, ARTIST]);
  await t.action(api.actions.importArtist, {
    provider: "spotify",
    providerId: "a1",
    targetMode: "providerId",
  });
  await t.action(api.actions.importArtist, {
    provider: "spotify",
    providerId: "a1",
    targetMode: "providerId",
  });
  const found = await t.query(api.queries.searchArtists, { query: "Daft" });
  expect(found).toHaveLength(1);
});

test("importAlbum promotes ISRC tracks (+enrich) + artists + stores the album", async () => {
  const t = setup();
  await configure(t);
  stubFetch([
    TOKEN,
    {
      body: {
        artists: [{ id: "a1", name: "Daft Punk" }],
        id: "al1",
        name: "Discovery",
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
        release_date: "2001-03-12",
        tracks: {
          items: [
            {
              artists: [{ id: "a1", name: "Daft Punk" }],
              // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
              external_ids: { isrc: "GBALB0000001" },
              id: "t1",
              name: "One More Time",
            },
            {
              artists: [{ id: "a1", name: "Daft Punk" }],
              id: "t2",
              name: "Aerodynamic",
            },
          ],
        },
      },
      match: /\/v1\/albums\/al1/,
    },
    {
      body: {
        tracks: [
          {
            artists: [{ id: "a1", name: "Daft Punk" }],
            // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
            external_ids: { isrc: "GBALB0000002" },
            id: "t2",
            name: "Aerodynamic",
          },
        ],
      },
      match: /\/v1\/tracks\?.*ids=t2/,
    },
  ]);
  const result = await t.action(api.actions.importAlbum, {
    provider: "spotify",
    providerId: "al1",
  });
  expect(result.status).toBe("completed");
  const request = await t.query(api.queries.getImportRequest, {
    requestId: result.requestId,
  });
  assert(request);
  expect(request.resultSummary).toContain("2 tracks");
  assert(request.resolvedAlbumId);
  const album = await t.query(api.queries.getAlbum, {
    id: request.resolvedAlbumId,
  });
  assert(album);
  expect(album.title).toBe("Discovery");
  expect(album.trackIds).toHaveLength(2);
  expect(album.artistIds).toHaveLength(1);
});

test("importAlbum looks tracks up one by one when the batch endpoint answers 403 (Development Mode)", async () => {
  const t = setup();
  await configure(t);
  stubFetch([
    TOKEN,
    {
      body: {
        artists: [{ id: "a1", name: "Daft Punk" }],
        id: "al1",
        name: "Discovery",
        tracks: {
          items: [
            {
              artists: [{ id: "a1", name: "Daft Punk" }],
              id: "t2",
              name: "Aerodynamic",
            },
          ],
          total: 1,
        },
      },
      match: /\/v1\/albums\/al1/,
    },
    {
      body: { error: { message: "Forbidden", status: 403 } },
      match: /\/v1\/tracks\?.*ids=/,
      status: 403,
    },
    {
      body: {
        artists: [{ id: "a1", name: "Daft Punk" }],
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
        external_ids: { isrc: "GBALB0000002" },
        id: "t2",
        name: "Aerodynamic",
      },
      match: /\/v1\/tracks\/t2/,
    },
  ]);
  const result = await t.action(api.actions.importAlbum, {
    provider: "spotify",
    providerId: "al1",
  });
  expect(result.status).toBe("completed");
  const request = await t.query(api.queries.getImportRequest, {
    requestId: result.requestId,
  });
  expect(request?.resultSummary).toContain("1 tracks");
});

test("importAlbum still fails as a whole when the ISRC lookup fails", async () => {
  const t = setup();
  await configure(t);
  stubFetch([
    TOKEN,
    {
      body: {
        artists: [{ id: "a1", name: "Daft Punk" }],
        id: "al1",
        name: "Discovery",
        tracks: {
          items: [
            {
              artists: [{ id: "a1", name: "Daft Punk" }],
              id: "t2",
              name: "Aerodynamic",
            },
          ],
          total: 1,
        },
      },
      match: /\/v1\/albums\/al1/,
    },
    {
      body: { error: { status: 400 } },
      match: /\/v1\/tracks\?.*ids=/,
      status: 400,
    },
  ]);
  const result = await t.action(api.actions.importAlbum, {
    provider: "spotify",
    providerId: "al1",
  });
  expect(result.status).toBe("failed");
  const request = await t.query(api.queries.getImportRequest, {
    requestId: result.requestId,
  });
  expect(request?.errorSummary).toContain("spotify API error 400");
});

test("importAlbum with no providerId fails", async () => {
  const t = setup();
  await configure(t);
  stubFetch([TOKEN]);
  const result = await t.action(api.actions.importAlbum, {
    provider: "spotify",
    providerId: "",
  });
  expect(result.status).toBe("failed");
});

test("importAlbum caps tracks at the limit (every track already has an ISRC)", async () => {
  const t = setup();
  await configure(t);
  // no /v1/tracks route -> a needless enrichment call would fail; all tracks have ISRC
  stubFetch([
    TOKEN,
    {
      body: {
        artists: [{ id: "a1", name: "X" }],
        id: "al2",
        name: "Capped",
        tracks: {
          items: [
            {
              artists: [],
              // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
              external_ids: { isrc: "GBCAP0000001" },
              id: "t1",
              name: "A",
            },
            {
              artists: [],
              // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
              external_ids: { isrc: "GBCAP0000002" },
              id: "t2",
              name: "B",
            },
          ],
        },
      },
      match: /\/v1\/albums\/al2/,
    },
  ]);
  const result = await t.action(api.actions.importAlbum, {
    limit: 1,
    provider: "spotify",
    providerId: "al2",
  });
  const request = await t.query(api.queries.getImportRequest, {
    requestId: result.requestId,
  });
  assert(request);
  expect(request.resultSummary).toContain("1 tracks");
});

test("importAlbum on a provider without batch fetch drops ISRC-less tracks", async () => {
  const t = setup();
  stubFetch([
    {
      body: {
        artist: { id: 1, name: "X" },
        id: 9,
        title: "Deezer Album",
        tracks: {
          data: [
            {
              artist: { id: 1, name: "X" },
              id: 1,
              isrc: "DEALB0000001",
              title: "Has ISRC",
            },
            { artist: { id: 1, name: "X" }, id: 2, title: "No ISRC" },
          ],
        },
      },
      match: /api\.deezer\.com\/album\/9/,
    },
  ]);
  const result = await t.action(api.actions.importAlbum, {
    provider: "deezer",
    providerId: "9",
  });
  const request = await t.query(api.queries.getImportRequest, {
    requestId: result.requestId,
  });
  assert(request);
  expect(request.resultSummary).toContain("1 tracks");
});

test("importTrack withAlbum also imports the track's album", async () => {
  const t = setup();
  await configure(t);
  stubFetch([
    TOKEN,
    {
      body: {
        album: { id: "al1", images: [], name: "Discovery" },
        artists: [{ id: "a1", name: "Daft Punk" }],
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
        external_ids: { isrc: "GBWAL0000001" },
        id: "t1",
        name: "One More Time",
      },
      match: /\/v1\/tracks\/t1/,
    },
    {
      body: {
        artists: [{ id: "a1", name: "Daft Punk" }],
        id: "al1",
        name: "Discovery",
        tracks: { items: [] },
      },
      match: /\/v1\/albums\/al1/,
    },
  ]);
  const result = await t.action(api.actions.importTrack, {
    provider: "spotify",
    providerId: "t1",
    withAlbum: true,
  });
  expect(result.status).toBe("completed");
  const album = await t.query(api.queries.getAlbumByProvider, {
    provider: "spotify",
    providerId: "al1",
  });
  assert(album);
  expect(album.title).toBe("Discovery");
});

test("importTrack withAlbum is a no-op when the track has no album", async () => {
  const t = setup();
  await configure(t);
  stubFetch([
    TOKEN,
    {
      body: {
        artists: [],
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
        external_ids: { isrc: "GBWAL0000002" },
        id: "t2",
        name: "Standalone",
      },
      match: /\/v1\/tracks\/t2/,
    },
  ]);
  const result = await t.action(api.actions.importTrack, {
    provider: "spotify",
    providerId: "t2",
    withAlbum: true,
  });
  expect(result.status).toBe("completed");
});

test("an entry point attaches to an in-flight request instead of re-running", async () => {
  const t = setup();
  // pre-seed an active (queued) request the importArtist call will collapse onto
  const seeded = await t.mutation(api.mutations.createImportRequest, {
    entityType: "artist",
    provider: "spotify",
    providerId: "a1",
    providerScope: "spotify",
    requestType: "import",
    targetMode: "providerId",
  });
  expect(seeded.deduped).toBe(false);
  // no creds + no fetch stub: a dedup attach must NOT run the traversal
  const response = await t.action(api.actions.importArtist, {
    provider: "spotify",
    providerId: "a1",
    targetMode: "providerId",
  });
  expect(response.requestId).toBe(seeded.requestId);
  expect(response.status).toBe("queued"); // the active request's status, not re-run
});

test("importArtist tracks:'all' promotes more tracks than one upsert batch holds", async () => {
  const t = setup();
  await configure(t);
  const items = Array.from({ length: 120 }, (_, index) => ({
    artists: [{ id: "a1", name: "Daft Punk" }],
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
    external_ids: { isrc: `GBBAT${String(index).padStart(7, "0")}` },
    id: `bt${String(index)}`,
    name: `Batch ${String(index)}`,
  }));
  stubFetch([
    TOKEN,
    ARTIST,
    {
      body: { items: [{ id: "al9", name: "Big" }], total: 1 },
      match: /\/v1\/artists\/a1\/albums/,
    },
    {
      body: {
        artists: [{ id: "a1", name: "Daft Punk" }],
        id: "al9",
        name: "Big",
        tracks: { items },
      },
      match: /\/v1\/albums\/al9/,
    },
  ]);
  const result = await t.action(api.actions.importArtist, {
    provider: "spotify",
    providerId: "a1",
    targetMode: "providerId",
    tracks: "all",
  });
  const request = await t.query(api.queries.getImportRequest, {
    requestId: result.requestId,
  });
  assert(request);
  expect(request.resultSummary).toContain("+120 tracks");
  for (const index of [0, 49, 50, 119]) {
    const row = await t.query(api.queries.getTrackByIsrc, {
      isrc: `GBBAT${String(index).padStart(7, "0")}`,
    });
    assert(row);
    expect(row.title).toBe(`Batch ${String(index)}`);
  }
});

test("a track that fails to upsert marks tracks partial while the rest are promoted", async () => {
  const t = setup();
  await configure(t);
  await t.mutation(api.mutations.upsertTrack, {
    externalId: "t1",
    provider: "spotify",
    value: { artists: [], genres: [], isrc: "FR0000000001", title: "Old" },
  });
  stubFetch([
    TOKEN,
    ARTIST,
    {
      body: {
        tracks: [
          {
            artists: [{ id: "a1", name: "Justice" }],
            // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
            external_ids: { isrc: "FR0000000002" },
            id: "t1",
            name: "Moved",
          },
          {
            artists: [{ id: "a1", name: "Justice" }],
            // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
            external_ids: { isrc: "FR0000000003" },
            id: "t3",
            name: "Fine",
          },
        ],
      },
      match: /\/v1\/artists\/a1\/top-tracks/,
    },
  ]);
  const result = await t.action(api.actions.importArtist, {
    provider: "spotify",
    providerId: "a1",
    targetMode: "providerId",
    withTracks: true,
  });
  expect(result.status).toBe("completed");
  const request = await t.query(api.queries.getImportRequest, {
    requestId: result.requestId,
  });
  assert(request);
  expect(request.resultSummary).toMatch(
    /tracks partial: Error: .*changed ISRC/,
  );
  const trackByIsrc = await t.query(api.queries.getTrackByIsrc, {
    isrc: "FR0000000003",
  });
  expect(trackByIsrc?.title).toBe("Fine");
});
