/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";

import { PROVIDER } from "../../src/shared.js";
import { register } from "../../src/test.js";

import { api, components } from "./_generated/api.js";
import schema from "./schema.js";

const modules = import.meta.glob("./**/*.ts");

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const t = convexTest(schema, modules);
  register(t);
  return t;
}

const putArgs = {
  externalId: "t1",
  kind: "track" as const,
  provider: "spotify" as const,
  value: { artists: [{ name: "Artist" }], title: "Song" },
};

test.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
  "put rejects invalid ttlMs %s",
  async (ttlMs) => {
    const t = setup();
    await expect(
      t.mutation(api.mutations.put, { ...putArgs, ttlMs }),
    ).rejects.toThrow(/INVALID_TTL/);
    const stats2 = await t.query(api.queries.stats, {});
    expect(stats2.total).toBe(0);
  },
);

test("put rejects an empty externalId", async () => {
  const t = setup();
  await expect(
    t.mutation(api.mutations.put, { ...putArgs, externalId: "" }),
  ).rejects.toThrow(/INVALID_ARGUMENT/);
});

test.each([Number.NaN, 0, -1, 1.5])(
  "search and selectEligible reject invalid limit %s",
  async (limit) => {
    const t = setup();
    await expect(
      t.query(api.queries.searchArtists, { limit, query: "a" }),
    ).rejects.toThrow(/INVALID_LIMIT/);
    await expect(
      t.query(api.queries.searchTracks, { limit, query: "a" }),
    ).rejects.toThrow(/INVALID_LIMIT/);
    await expect(
      t.query(api.queries.selectEligible, { kind: "artist", limit }),
    ).rejects.toThrow(/INVALID_LIMIT/);
    await expect(
      t.query(api.queries.selectEligible, {
        kind: "track",
        limit: 1,
        scanLimit: limit,
      }),
    ).rejects.toThrow(/INVALID_LIMIT/);
  },
);

test("catalog upserts reject empty identifiers", async () => {
  const t = setup();
  const track = {
    artists: [{ name: "A" }],
    genres: [],
    isrc: "USABC1234567",
    title: "S",
  };
  await expect(
    t.mutation(api.mutations.upsertArtist, {
      externalId: "",
      provider: "spotify",
      value: { genres: [], name: "A" },
    }),
  ).rejects.toThrow(/INVALID_ARGUMENT/);
  await expect(
    t.mutation(api.mutations.upsertArtist, {
      externalId: "a1",
      provider: "spotify",
      value: { genres: [], name: "  " },
    }),
  ).rejects.toThrow(/INVALID_ARGUMENT/);
  await expect(
    t.mutation(api.mutations.upsertTrack, {
      externalId: "",
      provider: "spotify",
      value: track,
    }),
  ).rejects.toThrow(/INVALID_ARGUMENT/);
  await expect(
    t.mutation(api.mutations.upsertTrack, {
      externalId: "t1",
      provider: "spotify",
      value: { ...track, isrc: "" },
    }),
  ).rejects.toThrow(/INVALID_ARGUMENT/);
  await expect(
    t.mutation(api.mutations.upsertPlaylist, {
      provider: "spotify",
      providerId: "",
      title: "P",
      trackIds: [],
    }),
  ).rejects.toThrow(/INVALID_ARGUMENT/);
  await expect(
    t.mutation(api.mutations.upsertAlbum, {
      artistIds: [],
      provider: "spotify",
      providerId: "",
      title: "Al",
      trackIds: [],
    }),
  ).rejects.toThrow(/INVALID_ARGUMENT/);
});

test("addSource rejects an empty value and an invalid cadence", async () => {
  const t = setup();
  const source = { by: "name", kind: "artist", value: "Artist" } as const;
  await expect(
    t.mutation(api.mutations.addSource, { ...source, value: "" }),
  ).rejects.toThrow(/INVALID_ARGUMENT/);
  for (const cadenceMs of [Number.NaN, 0, -5]) {
    await expect(
      t.mutation(api.mutations.addSource, { ...source, cadenceMs }),
    ).rejects.toThrow(/INVALID_CADENCE/);
  }
});

test.each([Number.NaN, 0, -1, 1.5])(
  "import and sweep actions reject invalid limit %s",
  async (limit) => {
    const t = setup();
    await expect(
      t.action(api.actions.importPlaylist, {
        limit,
        provider: "spotify",
        providerId: "p1",
      }),
    ).rejects.toThrow(/INVALID_LIMIT/);
    await expect(
      t.action(api.actions.importAlbum, {
        limit,
        provider: "spotify",
        providerId: "al1",
      }),
    ).rejects.toThrow(/INVALID_LIMIT/);
    await expect(
      t.action(api.actions.runRefresh, { kind: "artist", limit }),
    ).rejects.toThrow(/INVALID_LIMIT/);
    await expect(
      t.action(api.actions.runAutoImport, { limit }),
    ).rejects.toThrow(/INVALID_LIMIT/);
  },
);

test.each([Number.NaN, 0, -1, 1.5])(
  "consumeBudget rejects invalid count %s",
  async (count) => {
    const t = setup();
    await expect(
      t.action(api.actions.consumeBudget, { budget: "refresh", count }),
    ).rejects.toThrow(/INVALID_COUNT/);
  },
);

test.each([Number.NaN, -1, 1.5])(
  "list queries and recoverStuckSyncs reject invalid limit %s",
  async (limit) => {
    const t = setup();
    const { imports, sources, sync } = components.music;
    await expect(
      t.query((ctx) => ctx.runQuery(sources.queries.listSources, { limit })),
    ).rejects.toThrow(/INVALID_LIMIT/);
    await expect(
      t.query((ctx) =>
        ctx.runQuery(sources.queries.listSources, { enabledOnly: true, limit }),
      ),
    ).rejects.toThrow(/INVALID_LIMIT/);
    await expect(
      t.query((ctx) =>
        ctx.runQuery(imports.queries.listRequests, { limit, status: "queued" }),
      ),
    ).rejects.toThrow(/INVALID_LIMIT/);
    await expect(
      t.query((ctx) =>
        ctx.runQuery(sync.queries.listStale, { kind: "artist", limit }),
      ),
    ).rejects.toThrow(/INVALID_LIMIT/);
    await expect(
      t.mutation((ctx) =>
        ctx.runMutation(sync.mutations.recoverStuckSyncs, {
          kind: "track",
          limit,
        }),
      ),
    ).rejects.toThrow(/INVALID_LIMIT/);
  },
);

test("list queries and recoverStuckSyncs still accept limit 0", async () => {
  const t = setup();
  const { imports, sources, sync } = components.music;
  await t.mutation(api.mutations.addSource, {
    by: "name",
    kind: "artist",
    value: "A",
  });
  await t.mutation(api.mutations.createImportRequest, {
    entityType: "artist",
    name: "A",
    providerScope: "any",
    requestType: "import",
    targetMode: "name",
  });
  // One stale track, and one artist left `running` by a refresh whose import failed.
  const future = Date.now() + 365 * 24 * 60 * 60 * 1000;
  await t.mutation(api.mutations.setRefreshEnabled, { enabled: true });
  await t.mutation(api.mutations.upsertTrack, {
    externalId: "t1",
    provider: "deezer",
    value: { artists: [], genres: [], isrc: "USABC1234567", title: "S" },
  });
  await t.mutation(api.mutations.markStale, { kind: "track", now: future });
  await t.mutation(api.mutations.configure, {
    provider: "spotify",
    secrets: { clientId: "id", clientSecret: "secret" },
  });
  await t.mutation(api.mutations.upsertArtist, {
    externalId: "a1",
    provider: "spotify",
    value: { genres: [], name: "A" },
  });
  await t.mutation(api.mutations.markStale, { kind: "artist", now: future });
  vi.stubGlobal("fetch", () =>
    Promise.resolve(new Response("{}", { status: 404 })),
  );
  // An import of the same artist is in flight, so the refresh leaves the row
  // `running` for recoverStuckSyncs to find.
  await t.mutation(api.mutations.createImportRequest, {
    entityType: "artist",
    provider: "spotify",
    providerId: "a1",
    providerScope: "spotify",
    requestType: "refresh",
    targetMode: "providerId",
  });
  expect(await t.action(api.actions.runRefresh, { kind: "artist" })).toEqual({
    refreshed: 1,
  });
  expect(await t.query(api.queries.listStale, { kind: "track" })).toHaveLength(
    1,
  );
  expect(
    await t.query((ctx) =>
      ctx.runQuery(sources.queries.listSources, { limit: 0 }),
    ),
  ).toEqual([]);
  expect(
    await t.query((ctx) =>
      ctx.runQuery(imports.queries.listRequests, {
        limit: 0,
        status: "queued",
      }),
    ),
  ).toEqual([]);
  expect(
    await t.query((ctx) =>
      ctx.runQuery(sync.queries.listStale, { kind: "track", limit: 0 }),
    ),
  ).toEqual([]);
  expect(
    await t.mutation((ctx) =>
      ctx.runMutation(sync.mutations.recoverStuckSyncs, {
        kind: "artist",
        limit: 0,
        now: future,
      }),
    ),
  ).toBe(0);
  // Without the limit, the same rows are there to find.
  expect(
    await t.mutation((ctx) =>
      ctx.runMutation(sync.mutations.recoverStuckSyncs, {
        kind: "artist",
        now: future,
      }),
    ),
  ).toBe(1);
});

test("consumeBudget rejects a count above the hourly budget", async () => {
  const t = setup();
  await expect(
    t.action(api.actions.consumeBudget, { budget: "autoImport", count: 61 }),
  ).rejects.toThrow(/INVALID_COUNT/);
  await expect(
    t.action(api.actions.consumeBudget, { budget: "refresh", count: 61 }),
  ).rejects.toThrow(/INVALID_COUNT/);
  expect(
    await t.action(api.actions.consumeBudget, {
      budget: "autoImport",
      count: 60,
    }),
  ).toBe(true);
});

test("the component's playlist and album import validators reject withAlbum", async () => {
  const t = setup();
  const withAlbum = {
    provider: PROVIDER.spotify,
    providerId: "p1",
    withAlbum: true,
  };
  const { importAlbum, importPlaylist } = components.music.imports.actions;
  await expect(
    t.action((ctx) => ctx.runAction(importPlaylist, withAlbum)),
  ).rejects.toThrow(/withAlbum/);
  await expect(
    t.action((ctx) => ctx.runAction(importAlbum, withAlbum)),
  ).rejects.toThrow(/withAlbum/);
});
