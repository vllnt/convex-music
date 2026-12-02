/// <reference types="vite/client" />
// The auto-import sweep reads a bounded window of sources. An imported source
// without `cadenceMs` is never due again, so it must not take a place in that
// window: 100+ of them used to push every recurring source out, and the sweep
// stopped importing anything. fetch is stubbed; no provider is called.
import { register as registerActionCache } from "@convex-dev/action-cache/test";
import { register as registerRateLimiter } from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api.js";
import schema from "./schema.js";

const modules = import.meta.glob("./**/*.ts");
const HOUR = 60 * 60 * 1000;
const NOW = 1_000 * HOUR;

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const t = convexTest(schema, modules);
  registerActionCache(t, "actionCache");
  registerRateLimiter(t, "rateLimiter");
  return t;
}

function stubSpotify(): string[] {
  const fetched: string[] = [];
  vi.stubGlobal("fetch", (url: string | URL): Promise<Response> => {
    const target = String(url);
    if (/accounts\.spotify\.com\/api\/token/.test(target)) {
      return Promise.resolve(Response.json({ access_token: "tok", token_type: "Bearer", expires_in: 3600 }));
    }
    const artist = /\/v1\/artists\/([^/?]+)$/.exec(target);
    if (artist !== null) {
      fetched.push(artist[1] ?? "");
      return Promise.resolve(Response.json({ id: artist[1], name: `Artist ${artist[1] ?? ""}`, genres: [] }));
    }
    return Promise.resolve(new Response("{}", { status: 404 }));
  });
  return fetched;
}

const source = (value: string, fields: { cadenceMs?: number; lastImportedAt?: number }) => ({
  kind: "artist" as const,
  by: "providerId" as const,
  value,
  provider: "spotify" as const,
  enabled: true,
  createdAt: 0,
  updatedAt: 0,
  ...fields,
});

test("imported one-shot sources do not keep a due recurring source out of the sweep", async () => {
  const t = setup();
  await t.mutation(api.config.mutations.configure, {
    provider: "spotify",
    secrets: { clientId: "id", clientSecret: "secret" },
  });
  const recurringId = await t.run(async (ctx) => {
    for (let i = 0; i < 120; i++) {
      await ctx.db.insert("sources", source(`once${String(i)}`, { lastImportedAt: i }));
    }
    // Imported after every one-shot, due again (cadence 1 h passed long ago).
    return await ctx.db.insert("sources", source("weekly", { cadenceMs: HOUR, lastImportedAt: 500 }));
  });
  const fetched = stubSpotify();

  expect(await t.mutation(internal.sources.mutations.kickAutoImport, {})).toBe(true);
  expect(await t.action(api.sources.actions.runAutoImport, { now: NOW })).toEqual({ imported: 1, skipped: 0 });
  expect(fetched).toEqual(["weekly"]);
  expect((await t.run((ctx) => ctx.db.get("sources", recurringId)))?.lastImportedAt).toBe(NOW);
  // Nothing is due any more.
  expect(await t.action(api.sources.actions.runAutoImport, { now: NOW + 1 })).toEqual({ imported: 0, skipped: 0 });
});

test("the sweep takes never-imported sources first, then the oldest import, across cadences", async () => {
  const t = setup();
  await t.mutation(api.config.mutations.configure, {
    provider: "spotify",
    secrets: { clientId: "id", clientSecret: "secret" },
  });
  await t.run(async (ctx) => {
    await ctx.db.insert("sources", source("daily", { cadenceMs: 24 * HOUR, lastImportedAt: 10 }));
    await ctx.db.insert("sources", source("hourly", { cadenceMs: HOUR, lastImportedAt: 20 }));
    await ctx.db.insert("sources", source("hourly-old", { cadenceMs: HOUR, lastImportedAt: 5 }));
    // Not due yet: imported 30 min ago with a 1 h cadence.
    await ctx.db.insert("sources", source("fresh", { cadenceMs: HOUR, lastImportedAt: NOW - HOUR / 2 }));
    await ctx.db.insert("sources", source("new-once", {}));
    await ctx.db.insert("sources", source("done-once", { lastImportedAt: 1 }));
    await ctx.db.insert("sources", { ...source("off", { cadenceMs: HOUR, lastImportedAt: 0 }), enabled: false });
  });
  const fetched = stubSpotify();

  expect(await t.action(api.sources.actions.runAutoImport, { now: NOW, limit: 3 })).toEqual({ imported: 3, skipped: 0 });
  expect(fetched).toEqual(["new-once", "hourly-old", "daily"]);
  expect(await t.action(api.sources.actions.runAutoImport, { now: NOW, limit: 3 })).toEqual({ imported: 1, skipped: 0 });
  expect(fetched).toEqual(["new-once", "hourly-old", "daily", "hourly"]);
});

test("the recurring read stays bounded when every source has its own cadence", async () => {
  const t = setup();
  await t.run(async (ctx) => {
    for (let i = 0; i < 150; i++) {
      await ctx.db.insert("sources", source(`c${String(i)}`, { cadenceMs: HOUR + i, lastImportedAt: 1_000 - i }));
    }
  });
  const due = await t.query(internal.sources.queries.listDueSources, { now: NOW, limit: 10 });
  expect(due).toHaveLength(10);
  // 100 rows read: one head and one due row for each of the first 50 groups
  // (smallest cadence first); the oldest imports among them come first.
  expect(due.map((row) => row.value)).toEqual(
    Array.from({ length: 10 }, (_, i) => `c${String(49 - i)}`),
  );
  // A limit above the window still returns at most 100 sources.
  await t.run(async (ctx) => {
    for (let i = 0; i < 120; i++) await ctx.db.insert("sources", source(`n${String(i)}`, {}));
  });
  expect(await t.query(internal.sources.queries.listDueSources, { now: NOW, limit: 500 })).toHaveLength(100);
});
