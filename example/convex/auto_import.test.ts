/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";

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
};

function stubFetch(routes: Route[]): void {
  vi.stubGlobal("fetch", (url: string | URL): Promise<Response> => {
    const target = String(url);
    const route = routes.find((r) => r.match.test(target));
    return Promise.resolve(
      new Response(JSON.stringify(route?.body ?? {}), {
        headers: { "content-type": "application/json" },
        status: route === undefined ? 404 : 200,
      }),
    );
  });
}

const TOKEN: Route = {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
  body: { access_token: "tok", expires_in: 3600, token_type: "Bearer" },
  match: /accounts\.spotify\.com\/api\/token/,
};
const ARTIST = (id: string): Route => ({
  body: { genres: [], id, name: `Artist ${id}` },
  match: new RegExp(`/v1/artists/${id}$`),
});

async function configure(t: ReturnType<typeof setup>): Promise<void> {
  await t.mutation(api.mutations.configure, {
    provider: "spotify",
    secrets: { clientId: "id", clientSecret: "secret" },
  });
}

afterEach(() => vi.unstubAllGlobals());

test("runAutoImport imports due sources by kind + skips provider-less ones", async () => {
  const t = setup();
  await configure(t);
  stubFetch([
    TOKEN,
    ARTIST("a1"),
    {
      body: {
        artists: { items: [{ genres: [], id: "a1", name: "Daft Punk" }] },
      },
      match: /\/v1\/search\?.*q=daft/,
    },
    {
      body: {
        artists: [{ id: "a1", name: "X" }],
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
        external_ids: { isrc: "GBDUW0000059" },
        id: "t1",
        name: "Track",
      },
      match: /\/v1\/tracks\/t1/,
    },
    {
      body: {
        id: "p1",
        name: "PL",
        tracks: {
          items: [
            {
              track: {
                artists: [{ id: "a1", name: "X" }],
                // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
                external_ids: { isrc: "USPLT0000001" },
                id: "t2",
                name: "PLTrack",
              },
            },
          ],
        },
      },
      match: /\/v1\/playlists\/p1/,
    },
    {
      body: {
        artists: [],
        id: "al1",
        name: "Album",
        tracks: { items: [] },
      },
      match: /\/v1\/albums\/al1/,
    },
  ]);
  await t.mutation(api.mutations.addSource, {
    by: "name",
    kind: "artist",
    provider: "spotify",
    value: "daft",
  });
  await t.mutation(api.mutations.addSource, {
    by: "providerId",
    kind: "track",
    provider: "spotify",
    value: "t1",
  });
  await t.mutation(api.mutations.addSource, {
    by: "providerId",
    kind: "playlist",
    provider: "spotify",
    value: "p1",
  });
  await t.mutation(api.mutations.addSource, {
    by: "providerId",
    kind: "album",
    provider: "spotify",
    value: "al1",
  });
  await t.mutation(api.mutations.addSource, {
    by: "name",
    kind: "artist",
    value: "no-provider",
  });

  const first = await t.action(api.actions.runAutoImport, { now: 1000 });
  expect(first).toEqual({ imported: 4, skipped: 1 });

  // re-run with defaults (no now/limit): one-shot sources are no longer due
  const second = await t.action(api.actions.runAutoImport, {});
  expect(second).toEqual({ imported: 0, skipped: 1 });
});

test("failed imports stay due and are retried without being counted", async () => {
  const t = setup();
  await configure(t);
  stubFetch([TOKEN]);
  await t.mutation(api.mutations.addSource, {
    by: "providerId",
    kind: "track",
    provider: "spotify",
    value: "missing",
  });

  expect(await t.action(api.actions.runAutoImport, { now: 1000 })).toEqual({
    imported: 0,
    skipped: 0,
  });
  const sources = await t.query(api.queries.listSources, {});
  expect(sources[0]?.lastImportedAt).toBeUndefined();
  expect(await t.action(api.actions.runAutoImport, { now: 2000 })).toEqual({
    imported: 0,
    skipped: 0,
  });
  expect(
    await t.query(api.queries.listImportRequests, { status: "failed" }),
  ).toHaveLength(2);
});

test.each([
  ["artist", "isrc"],
  ["artist", "url"],
  ["artist", "entityId"],
  ["track", "name"],
  ["track", "isrc"],
  ["playlist", "url"],
  ["album", "name"],
] as const)(
  "addSource rejects the unsupported %s-by-%s target",
  async (kind, by) => {
    const t = setup();
    await expect(
      t.mutation(api.mutations.addSource, {
        by,
        kind,
        provider: "spotify",
        value: "unsupported",
      }),
    ).rejects.toThrow(
      new RegExp(
        `UNSUPPORTED_SOURCE_TARGET.*unsupported source target: ${kind} by ${by}`,
      ),
    );
    // Nothing was stored, so the sweep never trips over it.
    expect(await t.query(api.queries.listSources, {})).toHaveLength(0);
    expect(await t.action(api.actions.runAutoImport, { now: 1000 })).toEqual({
      imported: 0,
      skipped: 0,
    });
  },
);

test("runAutoImport respects cadence", async () => {
  const t = setup();
  await configure(t);
  stubFetch([TOKEN, ARTIST("a1")]);
  await t.mutation(api.mutations.addSource, {
    by: "providerId",
    cadenceMs: 1000,
    kind: "artist",
    provider: "spotify",
    value: "a1",
  });

  const autoImport = await t.action(api.actions.runAutoImport, { now: 10_000 });
  expect(autoImport.imported).toBe(1);
  // within cadence -> not due
  const autoImport2 = await t.action(api.actions.runAutoImport, {
    now: 10_500,
  });
  expect(autoImport2.imported).toBe(0);
  // past cadence -> due again
  const autoImport3 = await t.action(api.actions.runAutoImport, {
    now: 12_000,
  });
  expect(autoImport3.imported).toBe(1);
});

test("a source with no cadence is one-shot", async () => {
  const t = setup();
  await configure(t);
  stubFetch([TOKEN, ARTIST("a2")]);
  await t.mutation(api.mutations.addSource, {
    by: "providerId",
    kind: "artist",
    provider: "spotify",
    value: "a2",
  });
  const autoImport = await t.action(api.actions.runAutoImport, { now: 1000 });
  expect(autoImport.imported).toBe(1);
  const autoImport2 = await t.action(api.actions.runAutoImport, {
    now: 9_999_999,
  });
  expect(autoImport2.imported).toBe(0);
});

const FAR_FUTURE = Date.now() + 365 * 24 * 60 * 60 * 1000;

test("runAutoImport stops when the throughput budget is exhausted", async () => {
  const t = setup();
  await configure(t);
  await t.mutation(api.mutations.addSource, {
    by: "providerId",
    kind: "artist",
    provider: "spotify",
    value: "a1",
  });
  // drain the token bucket (default capacity = 60/hour)
  expect(
    await t.action(api.actions.consumeBudget, {
      budget: "autoImport",
      count: 60,
    }),
  ).toBe(true);
  stubFetch([TOKEN, ARTIST("a1")]);
  // budget exhausted -> the due source is not imported
  const autoImport2 = await t.action(api.actions.runAutoImport, { now: 1000 });
  expect(autoImport2.imported).toBe(0);
});

test("runRefresh stops when the refresh budget is exhausted", async () => {
  const t = setup();
  await configure(t);
  await t.mutation(api.mutations.setRefreshEnabled, { enabled: true });
  await t.mutation(api.mutations.upsertArtist, {
    externalId: "a1",
    provider: "spotify",
    value: { genres: [], name: "Daft Punk" },
  });
  await t.mutation(api.mutations.markStale, {
    kind: "artist",
    now: FAR_FUTURE,
  });
  // drain the separate refresh budget
  expect(
    await t.action(api.actions.consumeBudget, { budget: "refresh", count: 60 }),
  ).toBe(true);
  stubFetch([TOKEN, ARTIST("a1")]);
  const refresh2 = await t.action(api.actions.runRefresh, { kind: "artist" });
  expect(refresh2.refreshed).toBe(0);
});

test("runRefresh re-syncs stale artists from their providers", async () => {
  const t = setup();
  await configure(t);
  await t.mutation(api.mutations.setRefreshEnabled, { enabled: true });
  await t.mutation(api.mutations.upsertArtist, {
    externalId: "a1",
    provider: "spotify",
    value: { genres: [], name: "Daft Punk" },
  });
  await t.mutation(api.mutations.markStale, {
    kind: "artist",
    now: FAR_FUTURE,
  });
  stubFetch([TOKEN, ARTIST("a1")]);
  const refresh = await t.action(api.actions.runRefresh, { kind: "artist" });
  expect(refresh.refreshed).toBe(1);
});

test("runRefresh re-syncs stale tracks + no-ops when none are stale", async () => {
  const t = setup();
  await configure(t);
  await t.mutation(api.mutations.setRefreshEnabled, { enabled: true });
  // nothing stale yet
  const refresh = await t.action(api.actions.runRefresh, { kind: "track" });
  expect(refresh.refreshed).toBe(0);
  await t.mutation(api.mutations.upsertTrack, {
    externalId: "tr1",
    provider: "spotify",
    value: { artists: [], genres: [], isrc: "GBTEST000099", title: "X" },
  });
  await t.mutation(api.mutations.markStale, { kind: "track", now: FAR_FUTURE });
  stubFetch([
    TOKEN,
    {
      body: {
        artists: [],
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
        external_ids: { isrc: "GBTEST000099" },
        id: "tr1",
        name: "X",
      },
      match: /\/v1\/tracks\/tr1/,
    },
  ]);
  const refresh2 = await t.action(api.actions.runRefresh, { kind: "track" });
  expect(refresh2.refreshed).toBe(1);
});
