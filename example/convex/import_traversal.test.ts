/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, assert, expect, test, vi } from "vitest";
import { api } from "./_generated/api.js";
import schema from "./schema.js";
import { register } from "../../src/test.js";

const modules = import.meta.glob("./**/*.ts");

function setup() {
  const t = convexTest(schema, modules);
  register(t);
  return t;
}

interface Route {
  match: RegExp;
  body: unknown;
  status?: number;
}

function stubFetch(routes: Route[]): void {
  vi.stubGlobal("fetch", (url: string | URL): Promise<Response> => {
    const target = String(url);
    const route = routes.find((r) => r.match.test(target));
    return Promise.resolve(
      new Response(JSON.stringify(route?.body ?? {}), {
        status: route === undefined ? 404 : (route.status ?? 200),
        headers: { "content-type": "application/json" },
      }),
    );
  });
}

const TOKEN: Route = {
  match: /accounts\.spotify\.com\/api\/token/,
  body: { access_token: "tok", token_type: "Bearer", expires_in: 3600 },
};
const ARTIST: Route = {
  match: /\/v1\/artists\/a1$/,
  body: { id: "a1", name: "Daft Punk", genres: ["house"], popularity: 80 },
};

async function configure(t: ReturnType<typeof setup>): Promise<void> {
  await t.mutation(api.example.configure, {
    provider: "spotify",
    secrets: { clientId: "id", clientSecret: "secret" },
  });
}

afterEach(() => vi.unstubAllGlobals());

test("importArtist by providerId promotes the artist + completes the request", async () => {
  const t = setup();
  await configure(t);
  stubFetch([TOKEN, ARTIST]);
  const result = await t.action(api.example.importArtist, {
    provider: "spotify",
    targetMode: "providerId",
    providerId: "a1",
    mode: "import",
  });
  expect(result.status).toBe("completed");
  const request = await t.query(api.example.getImportRequest, {
    requestId: result.requestId,
  });
  assert(request);
  expect(request.status).toBe("completed");
  assert(request.resolvedArtistId);
  const artist = await t.query(api.example.getArtist, {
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
      match: /\/v1\/search\?.*q=daft/,
      body: { artists: { items: [{ id: "a1", name: "Daft Punk", genres: [] }] } },
    },
    ARTIST,
  ]);
  const result = await t.action(api.example.importArtist, {
    provider: "spotify",
    targetMode: "name",
    name: "daft",
  });
  expect(result.status).toBe("completed");
});

test("importArtist by name with no search hit fails the request", async () => {
  const t = setup();
  await configure(t);
  stubFetch([
    TOKEN,
    { match: /\/v1\/search\?.*q=nope/, body: { artists: { items: [] } } },
  ]);
  const result = await t.action(api.example.importArtist, {
    provider: "spotify",
    targetMode: "name",
    name: "nope",
  });
  expect(result.status).toBe("failed");
  const request = await t.query(api.example.getImportRequest, {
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
  const result = await t.action(api.example.importArtist, {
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
      match: /\/v1\/artists\/a1\/top-tracks/,
      body: {
        tracks: [
          {
            id: "t1",
            name: "Genesis",
            artists: [{ id: "a1", name: "Justice" }],
            external_ids: { isrc: "FR1234567890" },
          },
          // a market-edge track with no ISRC is skipped (can't be unified)
          { id: "t2", name: "No ISRC", artists: [{ id: "a1", name: "Justice" }] },
        ],
      },
    },
  ]);
  const result = await t.action(api.example.importArtist, {
    provider: "spotify",
    targetMode: "providerId",
    providerId: "a1",
    withTracks: true,
  });
  expect(result.status).toBe("completed");
  const request = await t.query(api.example.getImportRequest, {
    requestId: result.requestId,
  });
  assert(request);
  expect(request.resultSummary).toContain("+1 tracks");
  const track = await t.query(api.example.getTrackByIsrc, {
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
    { match: /\/v1\/artists\/a1\/albums/, body: { items: [{ id: "al1", name: "Discovery" }], total: 1 } },
    {
      match: /\/v1\/albums\/al1/,
      body: {
        id: "al1",
        name: "Discovery",
        artists: [{ id: "a1", name: "Daft Punk" }],
        tracks: {
          items: [
            { id: "t1", name: "One More Time", artists: [{ id: "a1", name: "Daft Punk" }], external_ids: { isrc: "GBDUW0000001" } },
            { id: "t2", name: "No ISRC", artists: [{ id: "a1", name: "Daft Punk" }] },
          ],
          total: 2,
        },
      },
    },
    // The ISRC lookup for t2 fails with a non-retryable error.
    { match: /\/v1\/tracks\?.*ids=t2/, status: 400, body: { error: { status: 400 } } },
    ARTIST,
  ]);
  const result = await t.action(api.example.importArtist, {
    provider: "spotify",
    targetMode: "providerId",
    providerId: "a1",
    tracks: "all",
  });
  expect(result.status).toBe("completed");
  const request = await t.query(api.example.getImportRequest, { requestId: result.requestId });
  assert(request?.resolvedArtistId);
  expect(request.resultSummary).toContain("+1 tracks, tracks partial: ProviderHttpError: spotify API error 400");
  const track = await t.query(api.example.getTrackByIsrc, { isrc: "GBDUW0000001" });
  assert(track);
  expect(track.artistIds[0]).toBe(request.resolvedArtistId);
});

test("withTracks tolerates a tracks-step failure: artist completes, tracks partial", async () => {
  const t = setup();
  await configure(t);
  // no top-tracks route -> the sub-step 404s, but the artist still imports
  stubFetch([TOKEN, ARTIST]);
  const result = await t.action(api.example.importArtist, {
    provider: "spotify",
    targetMode: "providerId",
    providerId: "a1",
    withTracks: true,
  });
  expect(result.status).toBe("completed");
  const request = await t.query(api.example.getImportRequest, {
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
      match: /\/v1\/artists\/a1\/albums/,
      body: { items: [{ id: "al1", name: "Discovery" }], total: 1 },
    },
    {
      match: /\/v1\/albums\/al1/,
      body: {
        id: "al1",
        name: "Discovery",
        artists: [{ id: "a1", name: "Daft Punk" }],
        tracks: {
          items: [
            {
              id: "t1",
              name: "One More Time",
              artists: [{ id: "a1", name: "Daft Punk" }],
              external_ids: { isrc: "GBALL00000001" },
              duration_ms: 320_000,
            },
          ],
        },
      },
    },
  ]);
  const result = await t.action(api.example.importArtist, {
    provider: "spotify",
    targetMode: "providerId",
    providerId: "a1",
    tracks: "all",
  });
  expect(result.status).toBe("completed");
  const request = await t.query(api.example.getImportRequest, {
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
    { match: /\/v1\/artists\/a1\/albums/, body: { items: [{ id: "al1", name: "Discovery" }], total: 1 } },
    {
      match: /\/v1\/albums\/al1/,
      body: {
        id: "al1",
        name: "Discovery",
        artists: [{ id: "a1", name: "Daft Punk" }],
        // Spotify album tracks are simplified track objects: no external_ids.
        tracks: {
          items: [
            { id: "t1", name: "One More Time", artists: [{ id: "a1", name: "Daft Punk" }, { id: "a2", name: "Romanthony" }] },
          ],
          total: 1,
        },
      },
    },
    {
      match: /\/v1\/tracks\?.*ids=t1/,
      body: {
        tracks: [
          {
            id: "t1",
            name: "One More Time",
            artists: [{ id: "a1", name: "Daft Punk" }, { id: "a2", name: "Romanthony" }],
            external_ids: { isrc: "GBDUW0000001" },
          },
        ],
      },
    },
    ARTIST,
  ]);
  const result = await t.action(api.example.importArtist, {
    provider: "spotify",
    targetMode: "providerId",
    providerId: "a1",
    tracks: "all",
  });
  expect(result.status).toBe("completed");
  const request = await t.query(api.example.getImportRequest, { requestId: result.requestId });
  assert(request?.resolvedArtistId);
  expect(request.resultSummary).toContain("+1 tracks");
  const track = await t.query(api.example.getTrackByIsrc, { isrc: "GBDUW0000001" });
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
      match: /\/v1\/artists\/a1$/,
      body: {
        id: "a1",
        name: "Justice",
        genres: ["electro"],
        popularity: 70,
        images: [{ url: "https://img.example/justice.jpg" }],
        external_urls: { spotify: "https://open.spotify.com/artist/a1" },
      },
    },
    {
      match: /\/v1\/tracks\/t1/,
      body: {
        id: "t1",
        name: "Genesis",
        external_ids: { isrc: "FR1234567890" },
        artists: [
          { id: "a1", name: "Justice" },
          { id: "a9", name: "Newcomer" },
        ],
      },
    },
  ]);
  const imported = await t.action(api.example.importArtist, { provider: "spotify", targetMode: "providerId", providerId: "a1" });
  const request = await t.query(api.example.getImportRequest, { requestId: imported.requestId });
  assert(request?.resolvedArtistId);
  const before = await t.query(api.example.getArtist, { id: request.resolvedArtistId });
  assert(before);
  expect(before.providers[0]).toMatchObject({ imageUrl: "https://img.example/justice.jpg", popularity: 70 });

  await t.action(api.example.importTrack, { provider: "spotify", providerId: "t1" });
  const after = await t.query(api.example.getArtist, { id: request.resolvedArtistId });
  assert(after);
  expect(after.providers).toEqual(before.providers);
  expect(after.nextSyncAt).toBe(before.nextSyncAt);
  // A credited artist the catalog did not have is still created and linked.
  const track = await t.query(api.example.getTrackByIsrc, { isrc: "FR1234567890" });
  assert(track);
  expect(track.artistIds).toHaveLength(2);
  const newcomer = await t.query(api.example.getArtist, { id: track.artistIds[1] ?? request.resolvedArtistId });
  expect(newcomer).toMatchObject({ name: "Newcomer", providers: [{ provider: "spotify", providerId: "a9" }] });
});

test("a credited artist found by name gains this provider's entry only when it has none", async () => {
  const t = setup();
  await configure(t);
  // Same names as the credits below, from Apple (no Spotify entry) and from
  // another Spotify id (already has a Spotify entry).
  const fromApple = await t.mutation(api.example.upsertArtist, {
    provider: "apple",
    externalId: "ap-1",
    value: { name: "Justice", genres: ["electro"], imageUrl: "https://img.example/apple.jpg" },
  });
  const otherSpotify = await t.mutation(api.example.upsertArtist, {
    provider: "spotify",
    externalId: "sp-old",
    value: { name: "Uffie", genres: [], imageUrl: "https://img.example/uffie.jpg" },
  });
  const appleBefore = await t.query(api.example.getArtist, { id: fromApple });
  const uffieBefore = await t.query(api.example.getArtist, { id: otherSpotify });
  stubFetch([
    TOKEN,
    {
      match: /\/v1\/tracks\/t1/,
      body: {
        id: "t1",
        name: "Genesis",
        external_ids: { isrc: "FR1234567890" },
        artists: [
          { id: "a1", name: "Justice" },
          { id: "a2", name: "Uffie" },
        ],
      },
    },
  ]);
  await t.action(api.example.importTrack, { provider: "spotify", providerId: "t1" });
  const track = await t.query(api.example.getTrackByIsrc, { isrc: "FR1234567890" });
  expect(track?.artistIds).toEqual([fromApple, otherSpotify]);
  const apple = await t.query(api.example.getArtist, { id: fromApple });
  expect(apple?.providers).toEqual([
    ...(appleBefore?.providers ?? []),
    { provider: "spotify", providerId: "a1", genres: [] },
  ]);
  expect(apple?.nextSyncAt).toBe(appleBefore?.nextSyncAt);
  expect(await t.query(api.example.getArtist, { id: otherSpotify })).toEqual(uffieBefore);
});

test("importTrack promotes the track + its credited artists (with + without id)", async () => {
  const t = setup();
  await configure(t);
  stubFetch([
    TOKEN,
    {
      match: /\/v1\/tracks\/t1/,
      body: {
        id: "t1",
        name: "Genesis",
        external_ids: { isrc: "FR1234567890" },
        artists: [
          { id: "a1", name: "Justice" },
          { name: "Uncredited" }, // no id -> skipped as a relation
        ],
      },
    },
  ]);
  const result = await t.action(api.example.importTrack, {
    provider: "spotify",
    providerId: "t1",
  });
  expect(result.status).toBe("completed");
  const track = await t.query(api.example.getTrackByIsrc, {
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
      match: /\/v1\/playlists\/p1/,
      body: {
        id: "p1",
        name: "Top Hits",
        owner: { display_name: "Spotify" },
        tracks: {
          items: [
            {
              track: {
                id: "t1",
                name: "Genesis",
                artists: [{ id: "a1", name: "Justice" }],
                external_ids: { isrc: "FR1234567890" },
              },
            },
            // ISRC-less tracks trigger enrichment via GET /tracks
            { track: { id: "t2", name: "NoIsrc", artists: [{ id: "a1", name: "X" }] } },
            { track: { id: "t3", name: "StillNoIsrc", artists: [{ id: "a1", name: "X" }] } },
            { track: null },
          ],
        },
      },
    },
    {
      // enrichment: t2 recovers an ISRC, t3 still lacks one (dropped)
      match: /\/v1\/tracks\?.*ids=t2/,
      body: {
        tracks: [
          { id: "t2", name: "NoIsrc", artists: [{ id: "a1", name: "X" }], external_ids: { isrc: "ENRICHED0001" } },
          { id: "t3", name: "StillNoIsrc", artists: [{ id: "a1", name: "X" }] },
        ],
      },
    },
  ]);
  const result = await t.action(api.example.importPlaylist, {
    provider: "spotify",
    providerId: "p1",
  });
  expect(result.status).toBe("completed");
  const request = await t.query(api.example.getImportRequest, {
    requestId: result.requestId,
  });
  assert(request);
  // t1 (had ISRC) + t2 (enriched) = 2; t3 stays ISRC-less and is dropped
  expect(request.resultSummary).toContain("2 tracks");
  assert(request.resolvedPlaylistId);
  const playlist = await t.query(api.example.getPlaylist, {
    id: request.resolvedPlaylistId,
  });
  assert(playlist);
  expect(playlist.title).toBe("Top Hits");
  expect(playlist.trackIds).toHaveLength(2);
});

test("importPlaylist reads the items / item shape, and a metadata-only answer keeps the stored tracks", async () => {
  const t = setup();
  await configure(t);
  const entry = { id: "t1", name: "Genesis", artists: [{ id: "a1", name: "Justice" }], external_ids: { isrc: "FR1234567890" } };
  stubFetch([TOKEN, { match: /\/v1\/playlists\/p1/, body: { id: "p1", name: "Mine", items: { items: [{ item: entry }], total: 1 } } }]);
  const first = await t.action(api.example.importPlaylist, { provider: "spotify", providerId: "p1" });
  const request = await t.query(api.example.getImportRequest, { requestId: first.requestId });
  assert(request?.resolvedPlaylistId);
  expect(await t.query(api.example.getPlaylist, { id: request.resolvedPlaylistId })).toMatchObject({
    trackIds: [expect.any(String)],
    membershipComplete: true,
  });
  // Spotify sends metadata only (no item list): the playlist is partial, not emptied.
  stubFetch([TOKEN, { match: /\/v1\/playlists\/p1/, body: { id: "p1", name: "Mine" } }]);
  await t.action(api.example.importPlaylist, { provider: "spotify", providerId: "p1", mode: "refresh" });
  expect(await t.query(api.example.getPlaylist, { id: request.resolvedPlaylistId })).toMatchObject({
    trackIds: [expect.any(String)],
    membershipComplete: false,
  });
});

test("importPlaylist skips enrichment when every track already has an ISRC", async () => {
  const t = setup();
  await configure(t);
  // no /v1/tracks route: a needless enrichment call would 404 + fail the import
  stubFetch([
    TOKEN,
    {
      match: /\/v1\/playlists\/p2/,
      body: {
        id: "p2",
        name: "AllISRC",
        tracks: {
          items: [
            {
              track: {
                id: "t1",
                name: "Genesis",
                artists: [{ id: "a1", name: "Justice" }],
                external_ids: { isrc: "FR1234567890" },
              },
            },
          ],
        },
      },
    },
  ]);
  const result = await t.action(api.example.importPlaylist, {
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
      match: /api\.deezer\.com\/playlist\/5/,
      body: {
        id: 5,
        title: "Deezer PL",
        tracks: {
          data: [
            { id: 1, title: "Has ISRC", isrc: "DE0000000001", artist: { id: 9, name: "X" } },
            { id: 2, title: "No ISRC", artist: { id: 9, name: "X" } },
          ],
        },
      },
    },
  ]);
  const result = await t.action(api.example.importPlaylist, {
    provider: "deezer",
    providerId: "5",
  });
  expect(result.status).toBe("completed");
  const request = await t.query(api.example.getImportRequest, {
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
      match: /\/v1\/playlists\/p3/,
      body: {
        id: "p3",
        name: "Big",
        tracks: {
          items: [
            { track: { id: "t1", name: "A", artists: [], external_ids: { isrc: "GBLIM0000001" } } },
            { track: { id: "t2", name: "B", artists: [], external_ids: { isrc: "GBLIM0000002" } } },
          ],
        },
      },
    },
  ]);
  const result = await t.action(api.example.importPlaylist, {
    provider: "spotify",
    providerId: "p3",
    limit: 1,
  });
  const request = await t.query(api.example.getImportRequest, {
    requestId: result.requestId,
  });
  assert(request);
  expect(request.resultSummary).toContain("1 tracks");
});

test("importPlaylist with no providerId fails", async () => {
  const t = setup();
  await configure(t);
  stubFetch([TOKEN]);
  const result = await t.action(api.example.importPlaylist, {
    provider: "spotify",
    providerId: "",
  });
  expect(result.status).toBe("failed");
});

test("importTrack with no providerId fails", async () => {
  const t = setup();
  await configure(t);
  stubFetch([TOKEN]);
  const result = await t.action(api.example.importTrack, {
    provider: "spotify",
    providerId: "",
  });
  expect(result.status).toBe("failed");
});

test("re-importing the same artist keeps a single catalog row", async () => {
  const t = setup();
  await configure(t);
  stubFetch([TOKEN, ARTIST]);
  await t.action(api.example.importArtist, {
    provider: "spotify",
    targetMode: "providerId",
    providerId: "a1",
  });
  await t.action(api.example.importArtist, {
    provider: "spotify",
    targetMode: "providerId",
    providerId: "a1",
  });
  const found = await t.query(api.example.searchArtists, { query: "Daft" });
  expect(found).toHaveLength(1);
});

test("importAlbum promotes ISRC tracks (+enrich) + artists + stores the album", async () => {
  const t = setup();
  await configure(t);
  stubFetch([
    TOKEN,
    {
      match: /\/v1\/albums\/al1/,
      body: {
        id: "al1",
        name: "Discovery",
        artists: [{ id: "a1", name: "Daft Punk" }],
        release_date: "2001-03-12",
        tracks: {
          items: [
            { id: "t1", name: "One More Time", artists: [{ id: "a1", name: "Daft Punk" }], external_ids: { isrc: "GBALB0000001" } },
            { id: "t2", name: "Aerodynamic", artists: [{ id: "a1", name: "Daft Punk" }] },
          ],
        },
      },
    },
    {
      match: /\/v1\/tracks\?.*ids=t2/,
      body: { tracks: [{ id: "t2", name: "Aerodynamic", artists: [{ id: "a1", name: "Daft Punk" }], external_ids: { isrc: "GBALB0000002" } }] },
    },
  ]);
  const result = await t.action(api.example.importAlbum, { provider: "spotify", providerId: "al1" });
  expect(result.status).toBe("completed");
  const request = await t.query(api.example.getImportRequest, { requestId: result.requestId });
  assert(request);
  expect(request.resultSummary).toContain("2 tracks");
  assert(request.resolvedAlbumId);
  const album = await t.query(api.example.getAlbum, { id: request.resolvedAlbumId });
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
      match: /\/v1\/albums\/al1/,
      body: {
        id: "al1",
        name: "Discovery",
        artists: [{ id: "a1", name: "Daft Punk" }],
        tracks: { items: [{ id: "t2", name: "Aerodynamic", artists: [{ id: "a1", name: "Daft Punk" }] }], total: 1 },
      },
    },
    { match: /\/v1\/tracks\?.*ids=/, status: 403, body: { error: { status: 403, message: "Forbidden" } } },
    {
      match: /\/v1\/tracks\/t2/,
      body: { id: "t2", name: "Aerodynamic", artists: [{ id: "a1", name: "Daft Punk" }], external_ids: { isrc: "GBALB0000002" } },
    },
  ]);
  const result = await t.action(api.example.importAlbum, { provider: "spotify", providerId: "al1" });
  expect(result.status).toBe("completed");
  const request = await t.query(api.example.getImportRequest, { requestId: result.requestId });
  expect(request?.resultSummary).toContain("1 tracks");
});

test("importAlbum still fails as a whole when the ISRC lookup fails", async () => {
  const t = setup();
  await configure(t);
  stubFetch([
    TOKEN,
    {
      match: /\/v1\/albums\/al1/,
      body: {
        id: "al1",
        name: "Discovery",
        artists: [{ id: "a1", name: "Daft Punk" }],
        tracks: { items: [{ id: "t2", name: "Aerodynamic", artists: [{ id: "a1", name: "Daft Punk" }] }], total: 1 },
      },
    },
    { match: /\/v1\/tracks\?.*ids=/, status: 400, body: { error: { status: 400 } } },
  ]);
  const result = await t.action(api.example.importAlbum, { provider: "spotify", providerId: "al1" });
  expect(result.status).toBe("failed");
  const request = await t.query(api.example.getImportRequest, { requestId: result.requestId });
  expect(request?.errorSummary).toContain("spotify API error 400");
});

test("importAlbum with no providerId fails", async () => {
  const t = setup();
  await configure(t);
  stubFetch([TOKEN]);
  const result = await t.action(api.example.importAlbum, { provider: "spotify", providerId: "" });
  expect(result.status).toBe("failed");
});

test("importAlbum caps tracks at the limit (every track already has an ISRC)", async () => {
  const t = setup();
  await configure(t);
  // no /v1/tracks route -> a needless enrichment call would fail; all tracks have ISRC
  stubFetch([
    TOKEN,
    {
      match: /\/v1\/albums\/al2/,
      body: {
        id: "al2",
        name: "Capped",
        artists: [{ id: "a1", name: "X" }],
        tracks: {
          items: [
            { id: "t1", name: "A", artists: [], external_ids: { isrc: "GBCAP0000001" } },
            { id: "t2", name: "B", artists: [], external_ids: { isrc: "GBCAP0000002" } },
          ],
        },
      },
    },
  ]);
  const result = await t.action(api.example.importAlbum, { provider: "spotify", providerId: "al2", limit: 1 });
  const request = await t.query(api.example.getImportRequest, { requestId: result.requestId });
  assert(request);
  expect(request.resultSummary).toContain("1 tracks");
});

test("importAlbum on a provider without batch fetch drops ISRC-less tracks", async () => {
  const t = setup();
  stubFetch([
    {
      match: /api\.deezer\.com\/album\/9/,
      body: {
        id: 9,
        title: "Deezer Album",
        artist: { id: 1, name: "X" },
        tracks: { data: [
          { id: 1, title: "Has ISRC", isrc: "DEALB0000001", artist: { id: 1, name: "X" } },
          { id: 2, title: "No ISRC", artist: { id: 1, name: "X" } },
        ] },
      },
    },
  ]);
  const result = await t.action(api.example.importAlbum, { provider: "deezer", providerId: "9" });
  const request = await t.query(api.example.getImportRequest, { requestId: result.requestId });
  assert(request);
  expect(request.resultSummary).toContain("1 tracks");
});

test("importTrack withAlbum also imports the track's album", async () => {
  const t = setup();
  await configure(t);
  stubFetch([
    TOKEN,
    {
      match: /\/v1\/tracks\/t1/,
      body: {
        id: "t1",
        name: "One More Time",
        external_ids: { isrc: "GBWAL0000001" },
        artists: [{ id: "a1", name: "Daft Punk" }],
        album: { id: "al1", name: "Discovery", images: [] },
      },
    },
    {
      match: /\/v1\/albums\/al1/,
      body: { id: "al1", name: "Discovery", artists: [{ id: "a1", name: "Daft Punk" }], tracks: { items: [] } },
    },
  ]);
  const result = await t.action(api.example.importTrack, {
    provider: "spotify",
    providerId: "t1",
    withAlbum: true,
  });
  expect(result.status).toBe("completed");
  const album = await t.query(api.example.getAlbumByProvider, {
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
      match: /\/v1\/tracks\/t2/,
      body: { id: "t2", name: "Standalone", external_ids: { isrc: "GBWAL0000002" }, artists: [] },
    },
  ]);
  const result = await t.action(api.example.importTrack, {
    provider: "spotify",
    providerId: "t2",
    withAlbum: true,
  });
  expect(result.status).toBe("completed");
});

test("an entry point attaches to an in-flight request instead of re-running", async () => {
  const t = setup();
  // pre-seed an active (queued) request the importArtist call will collapse onto
  const seeded = await t.mutation(api.example.createImportRequest, {
    entityType: "artist",
    requestType: "import",
    targetMode: "providerId",
    providerScope: "spotify",
    provider: "spotify",
    providerId: "a1",
  });
  expect(seeded.deduped).toBe(false);
  // no creds + no fetch stub: a dedup attach must NOT run the traversal
  const res = await t.action(api.example.importArtist, {
    provider: "spotify",
    targetMode: "providerId",
    providerId: "a1",
  });
  expect(res.requestId).toBe(seeded.requestId);
  expect(res.status).toBe("queued"); // the active request's status, not re-run
});

test("importArtist tracks:'all' promotes more tracks than one upsert batch holds", async () => {
  const t = setup();
  await configure(t);
  const items = Array.from({ length: 120 }, (_, i) => ({
    id: `bt${String(i)}`,
    name: `Batch ${String(i)}`,
    artists: [{ id: "a1", name: "Daft Punk" }],
    external_ids: { isrc: `GBBAT${String(i).padStart(7, "0")}` },
  }));
  stubFetch([
    TOKEN,
    ARTIST,
    {
      match: /\/v1\/artists\/a1\/albums/,
      body: { items: [{ id: "al9", name: "Big" }], total: 1 },
    },
    {
      match: /\/v1\/albums\/al9/,
      body: { id: "al9", name: "Big", artists: [{ id: "a1", name: "Daft Punk" }], tracks: { items } },
    },
  ]);
  const result = await t.action(api.example.importArtist, {
    provider: "spotify",
    targetMode: "providerId",
    providerId: "a1",
    tracks: "all",
  });
  const request = await t.query(api.example.getImportRequest, { requestId: result.requestId });
  assert(request);
  expect(request.resultSummary).toContain("+120 tracks");
  for (const index of [0, 49, 50, 119]) {
    const row = await t.query(api.example.getTrackByIsrc, {
      isrc: `GBBAT${String(index).padStart(7, "0")}`,
    });
    assert(row);
    expect(row.title).toBe(`Batch ${String(index)}`);
  }
});

test("a track that fails to upsert marks tracks partial while the rest are promoted", async () => {
  const t = setup();
  await configure(t);
  await t.mutation(api.example.upsertTrack, {
    provider: "spotify",
    externalId: "t1",
    value: { title: "Old", artists: [], genres: [], isrc: "FR0000000001" },
  });
  stubFetch([
    TOKEN,
    ARTIST,
    {
      match: /\/v1\/artists\/a1\/top-tracks/,
      body: {
        tracks: [
          { id: "t1", name: "Moved", artists: [{ id: "a1", name: "Justice" }], external_ids: { isrc: "FR0000000002" } },
          { id: "t3", name: "Fine", artists: [{ id: "a1", name: "Justice" }], external_ids: { isrc: "FR0000000003" } },
        ],
      },
    },
  ]);
  const result = await t.action(api.example.importArtist, {
    provider: "spotify",
    targetMode: "providerId",
    providerId: "a1",
    withTracks: true,
  });
  expect(result.status).toBe("completed");
  const request = await t.query(api.example.getImportRequest, { requestId: result.requestId });
  assert(request);
  expect(request.resultSummary).toMatch(/tracks partial: Error: .*changed ISRC/);
  expect((await t.query(api.example.getTrackByIsrc, { isrc: "FR0000000003" }))?.title).toBe("Fine");
});
