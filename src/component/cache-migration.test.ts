/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect, test, vi } from "vitest";

import { api, internal } from "./_generated/api.js";
import schema from "./schema.js";

const modules = import.meta.glob("./**/*.ts");

function setup() {
  return convexTest(schema, modules);
}

test("reconcileCacheStats backfills pre-upgrade rows in bounded batches", async () => {
  vi.useFakeTimers();
  try {
    const t = setup();
    await t.run(async (ctx) => {
      for (const index of Array.from({ length: 101 }).keys()) {
        await ctx.db.insert("cacheEntries", {
          expiresAt: Number.MAX_SAFE_INTEGER,
          externalId: `legacy-${index}`,
          fetchedAt: 1,
          kind: "artist",
          provider: "wikidata",
          value: { genres: [], name: `Legacy ${index}` },
        });
      }
    });

    expect(await t.mutation(api.mutations.reconcileCacheStats, {})).toBe(100);
    expect(await t.query(api.queries.stats, {})).toEqual({ total: 100 });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.query(api.queries.stats, {})).toEqual({ total: 101 });
  } finally {
    vi.useRealTimers();
  }
});

test("cache mutations count an uncounted row exactly once", async () => {
  const t = setup();
  await t.run(async (ctx) => {
    await ctx.db.insert("cacheEntries", {
      expiresAt: Number.MAX_SAFE_INTEGER,
      externalId: "legacy",
      fetchedAt: 1,
      kind: "artist",
      provider: "wikidata",
      value: { genres: [], name: "Legacy" },
    });
  });

  await t.mutation(api.mutations.put, {
    externalId: "legacy",
    kind: "artist",
    provider: "wikidata",
    value: { genres: [], name: "Updated" },
  });
  expect(await t.query(api.queries.stats, {})).toEqual({ total: 1 });
  expect(
    await t.mutation(api.mutations.invalidate, {
      externalId: "legacy",
      kind: "artist",
      provider: "wikidata",
    }),
  ).toBe(true);
  expect(await t.query(api.queries.stats, {})).toEqual({ total: 0 });
});

test("invalidating an uncounted legacy row never decrements the maintained total", async () => {
  const t = setup();
  await t.run(async (ctx) => {
    await ctx.db.insert("cacheEntries", {
      expiresAt: Number.MAX_SAFE_INTEGER,
      externalId: "invalidated-legacy",
      fetchedAt: 1,
      kind: "artist",
      provider: "wikidata",
      value: { genres: [], name: "Legacy" },
    });
  });
  expect(
    await t.mutation(api.mutations.invalidate, {
      externalId: "invalidated-legacy",
      kind: "artist",
      provider: "wikidata",
    }),
  ).toBe(true);
  expect(await t.query(api.queries.stats, {})).toEqual({ total: 0 });
});

test("pruning an uncounted legacy row never decrements the maintained total", async () => {
  const t = setup();
  await t.run(async (ctx) => {
    await ctx.db.insert("cacheEntries", {
      expiresAt: 1,
      externalId: "expired-legacy",
      fetchedAt: 1,
      kind: "artist",
      provider: "wikidata",
      value: { genres: [], name: "Legacy" },
    });
  });
  expect(await t.mutation(api.mutations.pruneExpired, {})).toBe(1);
  expect(await t.query(api.queries.stats, {})).toEqual({ total: 0 });
});

test("import heartbeat rejects a request that no longer owns a running lease", async () => {
  const t = setup();
  const requestId = await t.run((ctx) =>
    ctx.db.insert("importRequests", {
      dedupeKey: "heartbeat-test",
      entityType: "track",
      priority: "normal",
      provider: "spotify",
      providerId: "track",
      providerScope: "spotify",
      requestedAt: 1,
      requestType: "import",
      retryCount: 0,
      status: "queued",
      targetMode: "providerId",
      updatedAt: 1,
    }),
  );
  await expect(
    t.mutation(internal.imports.mutations.heartbeat, { requestId }),
  ).rejects.toThrow(/IMPORT_LEASE_LOST|no longer running/);
});
