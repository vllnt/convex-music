/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api.js";
import schema from "./schema.js";
import { register } from "../../src/test.js";

const modules = import.meta.glob("./**/*.ts");

/** A test mount that opted in to the scheduled refresh. */
async function setup() {
  const t = convexTest(schema, modules);
  register(t);
  await t.mutation(api.example.setRefreshEnabled, { enabled: true });
  return t;
}

afterEach(() => vi.unstubAllGlobals());

/** Every provider call fails (404), so a refresh's imports fail. */
function stubFailingFetch(): void {
  vi.stubGlobal("fetch", () =>
    Promise.resolve(new Response("{}", { status: 404 })),
  );
}

async function configureSpotify(t: Awaited<ReturnType<typeof setup>>) {
  await t.mutation(api.example.configure, {
    provider: "spotify",
    secrets: { clientId: "id", clientSecret: "secret" },
  });
}

const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

test("markStale flips past-window synced rows to stale", async () => {
  const t = await setup();
  await t.mutation(api.example.upsertArtist, {
    provider: "spotify",
    externalId: "a1",
    value: { name: "Daft Punk", genres: [] },
  });
  await t.mutation(api.example.upsertArtist, {
    provider: "spotify",
    externalId: "a2",
    value: { name: "Justice", genres: [] },
  });

  // fresh rows are not stale
  expect(
    await t.mutation(api.example.markStale, { kind: "artist", now: Date.now() }),
  ).toBe(0);

  // far in the future, both are past their window
  const future = Date.now() + YEAR_MS;
  expect(
    await t.mutation(api.example.markStale, {
      kind: "artist",
      limit: 2,
      now: future,
    }),
  ).toBe(2);

  // already stale -> nothing left synced
  expect(
    await t.mutation(api.example.markStale, { kind: "artist", now: future }),
  ).toBe(0);

  // default now (no synced artists remain anyway)
  expect(await t.mutation(api.example.markStale, { kind: "artist" })).toBe(0);
});

test("fresh rows beyond the batch cannot hide an indexed due row", async () => {
  const t = await setup();
  for (let index = 0; index < 201; index += 1) {
    await t.mutation(api.example.upsertArtist, {
      provider: "spotify",
      externalId: `fresh-${index}`,
      value: { name: `Fresh ${index}`, genres: [], popularity: 1 },
    });
  }
  await t.mutation(api.example.upsertArtist, {
    provider: "spotify",
    externalId: "due",
    value: { name: "Due", genres: [], popularity: 100 },
  });

  expect(
    await t.mutation(api.example.markStale, {
      kind: "artist",
      limit: 200,
      now: Date.now() + 8 * 24 * 60 * 60 * 1000,
    }),
  ).toBe(1);
  expect(await t.query(api.example.listStale, { kind: "artist" })).toHaveLength(1);
});

test("markStale handles the track kind", async () => {
  const t = await setup();
  await t.mutation(api.example.upsertTrack, {
    provider: "spotify",
    externalId: "t1",
    value: { title: "One More Time", artists: [], isrc: "GBDUW0000059", genres: [] },
  });
  expect(
    await t.mutation(api.example.markStale, {
      kind: "track",
      limit: 1,
      now: Date.now() + YEAR_MS,
    }),
  ).toBe(1);
});

test.each([Number.NaN, 0, -1, 1.5, 501])(
  "markStale rejects invalid limit %s",
  async (limit) => {
    const t = await setup();
    await expect(
      t.mutation(api.example.markStale, { kind: "artist", limit }),
    ).rejects.toThrow(/INVALID_LIMIT|integer between/);
  },
);

test("listStale returns the rows markStale flagged (default limit)", async () => {
  const t = await setup();
  await t.mutation(api.example.upsertArtist, {
    provider: "spotify",
    externalId: "a1",
    value: { name: "Daft Punk", genres: [] },
  });
  // none stale yet
  expect(await t.query(api.example.listStale, { kind: "artist" })).toHaveLength(0);
  await t.mutation(api.example.markStale, {
    kind: "artist",
    now: Date.now() + YEAR_MS,
  });
  // no limit arg -> exercises the default-limit branch
  const stale = await t.query(api.example.listStale, { kind: "artist" });
  expect(stale).toHaveLength(1);
});

test("listStale handles the track kind", async () => {
  const t = await setup();
  await t.mutation(api.example.upsertTrack, {
    provider: "spotify",
    externalId: "t1",
    value: { title: "One More Time", artists: [], isrc: "GBDUW0000059", genres: [] },
  });
  expect(await t.query(api.example.listStale, { kind: "track" })).toHaveLength(0);
  await t.mutation(api.example.markStale, { kind: "track", now: Date.now() + YEAR_MS });
  expect(await t.query(api.example.listStale, { kind: "track" })).toHaveLength(1);
});

test("recoverStuckSyncs salvages rows left running by a re-sync that never finished", async () => {
  const t = await setup();
  await configureSpotify(t);
  stubFailingFetch();
  await t.mutation(api.example.upsertArtist, {
    provider: "spotify",
    externalId: "a1",
    value: { name: "X", genres: [] },
  });
  await t.mutation(api.example.markStale, { kind: "artist", now: Date.now() + YEAR_MS });
  // An import of the same artist is already in flight, so runRefresh leases the
  // row `running` and attaches to that import, which never finishes -> the row
  // is left stuck in `running`.
  const inFlight = {
    requestType: "refresh",
    targetMode: "providerId",
    providerScope: "spotify",
    provider: "spotify",
    providerId: "a1",
  } as const;
  await t.mutation(api.example.createImportRequest, { entityType: "artist", ...inFlight });
  await t.action(api.example.runRefresh, { kind: "artist" });
  // within the lease -> not recovered
  expect(
    await t.mutation(api.example.recoverStuckSyncs, { kind: "artist", now: Date.now() }),
  ).toBe(0);
  // past the lease -> salvaged back to stale
  expect(
    await t.mutation(api.example.recoverStuckSyncs, {
      kind: "artist",
      now: Date.now() + 3_600_000,
    }),
  ).toBe(1);
  // Track branch: a failed refresh leaves a running row that the explicit
  // lease/limit configuration recovers.
  await t.mutation(api.example.upsertTrack, {
    provider: "spotify",
    externalId: "t1",
    value: {
      title: "Track",
      artists: [],
      genres: [],
      isrc: "GBDUW0000059",
    },
  });
  await t.mutation(api.example.markStale, {
    kind: "track",
    now: Date.now() + YEAR_MS,
  });
  await t.mutation(api.example.createImportRequest, {
    entityType: "track",
    ...inFlight,
    providerId: "t1",
  });
  await t.action(api.example.runRefresh, { kind: "track" });
  expect(
    await t.mutation(api.example.recoverStuckSyncs, {
      kind: "track",
      leaseMs: 1000,
      limit: 10,
      now: Date.now() + 3_600_000,
    }),
  ).toBe(1);
  expect(
    await t.mutation(api.example.recoverStuckSyncs, { kind: "track" }),
  ).toBe(0);
});

test("a row whose refresh fails is marked failed and does not starve other stale rows", async () => {
  const t = await setup();
  await configureSpotify(t);
  const goneId = await t.mutation(api.example.upsertArtist, { provider: "spotify", externalId: "gone", value: { name: "Gone", genres: [] } });
  const aliveId = await t.mutation(api.example.upsertArtist, { provider: "spotify", externalId: "alive", value: { name: "Alive", genres: [] } });
  await t.mutation(api.example.markStale, { kind: "artist", now: Date.now() + YEAR_MS });
  // Spotify answers 404 for "gone" (deleted upstream) and the artist for "alive".
  stubSpotifyArtist("alive");
  // Three sweeps with room for one row each, with the hourly recover between them.
  for (let sweep = 1; sweep <= 3; sweep++) {
    await t.action(api.example.runRefresh, { kind: "artist", limit: 1 });
    await t.mutation(api.example.recoverStuckSyncs, { kind: "artist", now: Date.now() + sweep * 3_600_000 });
  }
  expect((await t.query(api.example.getArtist, { id: aliveId }))?.syncStatus).toBe("synced");
  const gone = await t.query(api.example.getArtist, { id: goneId });
  expect(gone?.syncStatus).toBe("failed");
  expect(gone?.lastSyncError).toMatch(/^refresh failed: .*spotify API error 404/);
  // Only one failed import: the failed row is not claimed again.
  expect(await t.query(api.example.listImportRequests, { status: "failed" })).toHaveLength(1);
});

test("a row whose refresh fails for a temporary reason waits out its backoff, then is retried", async () => {
  const t = await setup();
  await configureSpotify(t);
  const flakyId = await t.mutation(api.example.upsertArtist, { provider: "spotify", externalId: "flaky", value: { name: "Flaky", genres: [] } });
  const aliveId = await t.mutation(api.example.upsertArtist, { provider: "spotify", externalId: "alive", value: { name: "Alive", genres: [] } });
  // A year later both rows are due and the cron marks them stale.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + YEAR_MS);
  try {
    await t.mutation(api.example.markStale, { kind: "artist" });
    // Spotify answers 503 for "flaky" until `flakyUp`, and the artist otherwise.
    let flakyUp = false;
    vi.stubGlobal("fetch", (url: string | URL): Promise<Response> => {
      const target = String(url);
      if (TOKEN_ROUTE.test(target)) {
        return Promise.resolve(Response.json({ access_token: "tok", token_type: "Bearer", expires_in: 3600 }));
      }
      const id = target.endsWith("/v1/artists/flaky") ? "flaky" : "alive";
      if (id === "flaky" && !flakyUp) {
        return Promise.resolve(new Response("{}", { status: 503, headers: { "Retry-After": "0" } }));
      }
      return Promise.resolve(Response.json({ id, name: id, genres: [] }));
    });

    // Sweep 1 claims "flaky" first (older), fails, and claims it only once even with room for more.
    expect(await t.action(api.example.runRefresh, { kind: "artist", limit: 1 })).toEqual({ refreshed: 1 });
    const flaky = await t.query(api.example.getArtist, { id: flakyId });
    expect(flaky).toMatchObject({ syncStatus: "stale", syncRetryCount: 1 });
    expect(flaky?.lastSyncError).toMatch(/^refresh failed: .*spotify API error 503/);
    // Sweep 2 refreshes "alive"; the backed-off row is not due for an hour.
    flakyUp = true;
    expect(await t.action(api.example.runRefresh, { kind: "artist", limit: 5 })).toEqual({ refreshed: 1 });
    expect((await t.query(api.example.getArtist, { id: aliveId }))?.syncStatus).toBe("synced");
    expect(await t.query(api.example.getArtist, { id: flakyId })).toMatchObject({ syncStatus: "stale" });
    // 59 minutes later it is still not claimed.
    vi.setSystemTime(Date.now() + 59 * 60 * 1000);
    expect(await t.action(api.example.runRefresh, { kind: "artist", limit: 5 })).toEqual({ refreshed: 0 });
    // After the hour it is claimed; Spotify is back, so it is synced and the error cleared.
    vi.setSystemTime(Date.now() + 2 * 60 * 1000);
    expect(await t.action(api.example.runRefresh, { kind: "artist", limit: 5 })).toEqual({ refreshed: 1 });
    const synced = await t.query(api.example.getArtist, { id: flakyId });
    expect(synced).toMatchObject({ syncStatus: "synced" });
    expect(synced?.lastSyncError).toBeUndefined();
    expect(synced?.syncRetryCount).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

test("a row backed off after a failure is not claimed again in the same sweep", async () => {
  const t = await setup();
  await configureSpotify(t);
  await t.mutation(api.example.upsertArtist, { provider: "spotify", externalId: "a1", value: { name: "X", genres: [] } });
  await t.mutation(api.example.markStale, { kind: "artist", now: Date.now() + YEAR_MS });
  // A temporary error (401: credentials being rotated) puts the row back to `stale`.
  vi.stubGlobal("fetch", (url: string | URL) =>
    Promise.resolve(
      TOKEN_ROUTE.test(String(url))
        ? Response.json({ access_token: "tok", token_type: "Bearer", expires_in: 3600 })
        : new Response("{}", { status: 401 }),
    ),
  );
  expect(await t.action(api.example.runRefresh, { kind: "artist", limit: 5 })).toEqual({ refreshed: 1 });
  expect(await t.query(api.example.listImportRequests, { status: "failed" })).toHaveLength(1);
  expect(await t.query(api.example.listStale, { kind: "artist" })).toHaveLength(1);
});

const TOKEN_ROUTE = /accounts\.spotify\.com\/api\/token/;

/** Spotify answers the token call and `GET /v1/artists/<id>`; anything else 404s. */
function stubSpotifyArtist(id: string): void {
  vi.stubGlobal("fetch", (url: string | URL): Promise<Response> => {
    const target = String(url);
    const body = TOKEN_ROUTE.test(target)
      ? { access_token: "tok", token_type: "Bearer", expires_in: 3600 }
      : target.endsWith(`/v1/artists/${id}`)
        ? { id, name: `Artist ${id}`, genres: [] }
        : undefined;
    return Promise.resolve(
      new Response(JSON.stringify(body ?? {}), {
        status: body === undefined ? 404 : 200,
        headers: { "content-type": "application/json" },
      }),
    );
  });
}

test("scheduled refresh is off until the host opts in with setRefreshEnabled", async () => {
  const t = convexTest(schema, modules);
  register(t);
  await configureSpotify(t);
  stubSpotifyArtist("a1");
  const id = await t.mutation(api.example.upsertArtist, {
    provider: "spotify",
    externalId: "a1",
    value: { name: "Daft Punk", genres: [] },
  });

  // Default (never opted in): the mark-stale cron flags nothing.
  expect(
    await t.mutation(api.example.markStale, { kind: "artist", now: Date.now() + YEAR_MS }),
  ).toBe(0);
  expect(await t.query(api.example.listStale, { kind: "artist" })).toHaveLength(0);

  await t.mutation(api.example.setRefreshEnabled, { enabled: true });
  expect(
    await t.mutation(api.example.markStale, { kind: "artist", now: Date.now() + YEAR_MS }),
  ).toBe(1);

  // Opted out again: the refresh cron leaves the stale row alone.
  await t.mutation(api.example.setRefreshEnabled, { enabled: false });
  expect(await t.action(api.example.runRefresh, { kind: "artist" })).toEqual({ refreshed: 0 });
  expect(await t.query(api.example.listStale, { kind: "artist" })).toHaveLength(1);

  await t.mutation(api.example.setRefreshEnabled, { enabled: true });
  expect(await t.action(api.example.runRefresh, { kind: "artist" })).toEqual({ refreshed: 1 });
  expect((await t.query(api.example.getArtist, { id }))?.syncStatus).toBe("synced");
});

test("a host-written row keeps its values and calls no provider while refresh is off", async () => {
  const t = convexTest(schema, modules);
  register(t);
  const calls: string[] = [];
  vi.stubGlobal("fetch", (url: string | URL): Promise<Response> => {
    calls.push(String(url));
    return Promise.resolve(
      new Response(JSON.stringify({ id: 27, name: "Provider Name" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  });
  const id = await t.mutation(api.example.upsertArtist, {
    provider: "deezer",
    externalId: "27",
    value: { name: "Host Curated Name", genres: ["host"] },
  });
  const future = Date.now() + YEAR_MS;

  // Off on a new mount: every refresh entry point is a no-op, even for due rows.
  expect(await t.mutation(api.example.markStale, { kind: "artist", now: future })).toBe(0);
  expect(await t.action(api.example.runRefresh, { kind: "artist" })).toEqual({ refreshed: 0 });

  // Stale rows that exist while refresh is off are left alone too.
  await t.mutation(api.example.setRefreshEnabled, { enabled: true });
  expect(await t.mutation(api.example.markStale, { kind: "artist", now: future })).toBe(1);
  await t.mutation(api.example.setRefreshEnabled, { enabled: false });
  expect(await t.action(api.example.runRefresh, { kind: "artist" })).toEqual({ refreshed: 0 });
  const kept = await t.query(api.example.getArtist, { id });
  expect(kept?.name).toBe("Host Curated Name");
  expect(kept?.syncStatus).toBe("stale");
  expect(calls).toEqual([]);

  // Once on, the refresh re-imports and overwrites the host value, as documented.
  await t.mutation(api.example.setRefreshEnabled, { enabled: true });
  expect(await t.action(api.example.runRefresh, { kind: "artist" })).toEqual({ refreshed: 1 });
  const refreshed = await t.query(api.example.getArtist, { id });
  expect(refreshed?.name).toBe("Provider Name");
  expect(refreshed?.syncStatus).toBe("synced");
  expect(calls).toHaveLength(1);
});

test("a stale row whose only provider is unconfigured fails once instead of retrying forever", async () => {
  const t = await setup();
  stubFailingFetch();
  const id = await t.mutation(api.example.upsertArtist, {
    provider: "spotify",
    externalId: "a1",
    value: { name: "Daft Punk", genres: [] },
  });
  await t.mutation(api.example.markStale, { kind: "artist", now: Date.now() + YEAR_MS });

  // No spotify credentials: the row is not claimed and no import is attempted.
  expect(await t.action(api.example.runRefresh, { kind: "artist" })).toEqual({ refreshed: 0 });
  const failed = await t.query(api.example.getArtist, { id });
  expect(failed?.syncStatus).toBe("failed");
  expect(failed?.lastSyncError).toMatch(/no configured provider to refresh from \(spotify\)/);
  expect(await t.query(api.example.listImportRequests, { status: "failed" })).toHaveLength(0);

  // The recovery watchdog and later sweeps leave it alone: no retry loop.
  expect(
    await t.mutation(api.example.recoverStuckSyncs, {
      kind: "artist",
      now: Date.now() + 3_600_000,
    }),
  ).toBe(0);
  expect(await t.query(api.example.listStale, { kind: "artist" })).toHaveLength(0);
  expect(await t.action(api.example.runRefresh, { kind: "artist" })).toEqual({ refreshed: 0 });

  // Configure + re-import brings it back to `synced` and clears the error.
  await configureSpotify(t);
  stubSpotifyArtist("a1");
  await t.action(api.example.importArtist, {
    provider: "spotify",
    targetMode: "providerId",
    providerId: "a1",
  });
  const synced = await t.query(api.example.getArtist, { id });
  expect(synced?.syncStatus).toBe("synced");
  expect(synced?.lastSyncError).toBeUndefined();
});

test("an unconfigured track fails the same way", async () => {
  const t = await setup();
  const id = await t.mutation(api.example.upsertTrack, {
    provider: "spotify",
    externalId: "t1",
    value: { title: "One More Time", artists: [], isrc: "GBDUW0000059", genres: [] },
  });
  await t.mutation(api.example.markStale, { kind: "track", now: Date.now() + YEAR_MS });
  expect(await t.action(api.example.runRefresh, { kind: "track" })).toEqual({ refreshed: 0 });
  expect((await t.query(api.example.getTrack, { id }))?.syncStatus).toBe("failed");
});

test("refresh only calls the row's callable providers", async () => {
  const t = await setup();
  stubFailingFetch();
  // One artist row with spotify (unconfigured) + musicbrainz (no credentials needed).
  await t.mutation(api.example.upsertArtist, {
    provider: "spotify",
    externalId: "sp1",
    value: { name: "Justice", genres: [] },
  });
  await t.mutation(api.example.upsertArtist, {
    provider: "musicbrainz",
    externalId: "mb1",
    value: { name: "Justice", genres: [] },
  });
  await t.mutation(api.example.markStale, { kind: "artist", now: Date.now() + YEAR_MS });

  expect(await t.action(api.example.runRefresh, { kind: "artist" })).toEqual({ refreshed: 1 });
  const requests = await t.query(api.example.listImportRequests, { status: "failed" });
  expect(requests.map((request) => request.provider)).toEqual([
    "musicbrainz",
  ]);
});

test("the claim cap does not end the sweep: a refreshable row after 25 unrefreshable ones is still refreshed", async () => {
  const t = await setup();
  stubFailingFetch();
  // 25 Spotify-only rows (no credentials) fill one claim's cap of failed rows.
  for (let index = 0; index < 25; index += 1) {
    await t.mutation(api.example.upsertArtist, {
      provider: "spotify",
      externalId: `sp-${index}`,
      value: { name: `Artist ${index}`, genres: [] },
    });
  }
  // Upserted last, so it is the last stale row in index order.
  const musicbrainz = await t.mutation(api.example.upsertArtist, {
    provider: "musicbrainz",
    externalId: "mb-1",
    value: { name: "MusicBrainz Artist", genres: [] },
  });
  await t.mutation(api.example.markStale, { kind: "artist", now: Date.now() + YEAR_MS });

  expect(await t.action(api.example.runRefresh, { kind: "artist" })).toEqual({ refreshed: 1 });
  expect(await t.query(api.example.listStale, { kind: "artist" })).toHaveLength(0);
  // It was claimed and its re-import attempted (the stubbed provider fails it).
  expect(await t.query(api.example.getArtist, { id: musicbrainz })).toMatchObject({
    syncStatus: "failed",
    lastSyncError: expect.stringMatching(/^refresh failed: /),
  });
});
