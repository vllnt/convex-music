/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { assert, expect, test, vi } from "vitest";

import { register } from "../../src/test.js";

import { api } from "./_generated/api.js";
import schema from "./schema.js";

const modules = import.meta.glob("./**/*.ts");

function setup() {
  const t = convexTest(schema, modules);
  register(t);
  return t;
}

const track = (title: string) => ({ artists: [{ name: "An Artist" }], title });
const artist = (name: string) => ({ genres: ["pop"], name });

test("put inserts a track with a TTL; get returns it while fresh (happy path)", async () => {
  const t = setup();
  const id = await t.mutation(api.mutations.put, {
    externalId: "t1",
    isrc: "USABC1234567",
    kind: "track",
    provider: "spotify",
    ttlMs: 60_000,
    value: track("Song One"),
  });
  expect(typeof id).toBe("string");
  const hit = await t.query(api.queries.get, {
    externalId: "t1",
    kind: "track",
    provider: "spotify",
  });
  assert(hit);
  expect(hit.value).toMatchObject({ title: "Song One" });
  expect(hit.expiresAt).toBeGreaterThan(Date.now());
});

test("put without a TTL never expires; get returns it", async () => {
  const t = setup();
  await t.mutation(api.mutations.put, {
    externalId: "a1",
    kind: "artist",
    provider: "musicbrainz",
    value: artist("Daft Punk"),
  });
  const hit = await t.query(api.queries.get, {
    externalId: "a1",
    kind: "artist",
    provider: "musicbrainz",
  });
  assert(hit);
  expect(hit.value).toMatchObject({ name: "Daft Punk" });
  expect(hit.expiresAt).toBe(Number.MAX_SAFE_INTEGER);
});

test("put is an upsert: same key keeps the id and refreshes the value", async () => {
  const t = setup();
  const key = { externalId: "t1", kind: "track", provider: "spotify" } as const;
  const id1 = await t.mutation(api.mutations.put, {
    ...key,
    value: track("v1"),
  });
  const id2 = await t.mutation(api.mutations.put, {
    ...key,
    value: track("v2"),
  });
  expect(id2).toBe(id1);
  const hit = await t.query(api.queries.get, key);
  assert(hit);
  expect(hit.value).toMatchObject({ title: "v2" });
});

test("get on an unknown key returns null", async () => {
  const t = setup();
  expect(
    await t.query(api.queries.get, {
      externalId: "missing",
      kind: "track",
      provider: "spotify",
    }),
  ).toBeNull();
});

test("get on an expired entry returns null (adversarial)", async () => {
  const t = setup();
  await t.mutation(api.mutations.put, {
    externalId: "stale",
    kind: "track",
    provider: "apple",
    ttlMs: -1000,
    value: track("Stale"),
  });
  expect(
    await t.query(api.queries.get, {
      externalId: "stale",
      kind: "track",
      provider: "apple",
    }),
  ).toBeNull();
});

test("getByIsrc returns fresh tracks across providers and excludes expired", async () => {
  const t = setup();
  const isrc = "USXYZ7654321";
  await t.mutation(api.mutations.put, {
    externalId: "s1",
    isrc,
    kind: "track",
    provider: "spotify",
    ttlMs: 60_000,
    value: track("Spotify copy"),
  });
  await t.mutation(api.mutations.put, {
    externalId: "a1",
    isrc,
    kind: "track",
    provider: "apple",
    ttlMs: 60_000,
    value: track("Apple copy"),
  });
  await t.mutation(api.mutations.put, {
    externalId: "d1",
    isrc,
    kind: "track",
    provider: "deezer",
    ttlMs: -1000,
    value: track("Stale copy"),
  });
  const fresh = await t.query(api.queries.getByIsrc, { isrc });
  expect(fresh).toHaveLength(2);
  expect(fresh.map((e: { provider: string }) => e.provider).sort()).toEqual([
    "apple",
    "spotify",
  ]);
});

test("invalidate deletes an entry (true), and is a no-op on a missing key (false)", async () => {
  const t = setup();
  const key = {
    externalId: "al1",
    kind: "album",
    provider: "spotify",
  } as const;
  await t.mutation(api.mutations.put, {
    ...key,
    value: { artists: [{ name: "An Artist" }], title: "An Album" },
  });
  expect(await t.mutation(api.mutations.invalidate, key)).toBe(true);
  expect(await t.query(api.queries.get, key)).toBeNull();
  expect(
    await t.mutation(api.mutations.invalidate, {
      externalId: "nope",
      kind: "album",
      provider: "spotify",
    }),
  ).toBe(false);
});

test("empty cache maintenance is a bounded no-op", async () => {
  const t = setup();
  expect(await t.query(api.queries.stats, {})).toEqual({ total: 0 });
  expect(await t.mutation(api.mutations.reconcileCacheStats, {})).toBe(0);
  expect(await t.mutation(api.mutations.pruneExpired, {})).toBe(0);
});

test("bounded prune reschedules until the expired backlog drains", async () => {
  vi.useFakeTimers();
  try {
    const t = setup();
    for (const index of Array.from({ length: 101 }).keys()) {
      await t.mutation(api.mutations.put, {
        externalId: `expired-${index}`,
        kind: "artist",
        provider: "wikidata",
        ttlMs: -1,
        value: artist(`Expired ${index}`),
      });
    }

    expect(await t.mutation(api.mutations.pruneExpired, {})).toBe(100);
    expect(await t.query(api.queries.stats, {})).toEqual({ total: 1 });

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.query(api.queries.stats, {})).toEqual({ total: 0 });
  } finally {
    vi.useRealTimers();
  }
});

test("pruneExpired deletes only expired entries; stats counts what remains", async () => {
  const t = setup();
  await t.mutation(api.mutations.put, {
    externalId: "fresh",
    kind: "track",
    provider: "spotify",
    ttlMs: 60_000,
    value: track("Fresh"),
  });
  await t.mutation(api.mutations.put, {
    externalId: "expired",
    kind: "track",
    provider: "spotify",
    ttlMs: -1000,
    value: track("Expired"),
  });
  await t.mutation(api.mutations.put, {
    externalId: "forever",
    kind: "artist",
    provider: "wikidata",
    value: artist("Forever"),
  });
  expect(await t.mutation(api.mutations.pruneExpired, {})).toBe(1);
  expect(await t.query(api.queries.stats, {})).toEqual({ total: 2 });
});
