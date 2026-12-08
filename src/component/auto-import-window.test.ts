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
const NOW = 1000 * HOUR;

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
    if (target.includes("accounts.spotify.com/api/token")) {
      return Promise.resolve(
        Response.json({
          // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
          access_token: "tok",
          // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
          expires_in: 3600,
          // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
          token_type: "Bearer",
        }),
      );
    }
    const artist = /\/v1\/artists\/([^/?]+)$/.exec(target);
    if (artist !== null) {
      fetched.push(artist[1] ?? "");
      return Promise.resolve(
        Response.json({
          genres: [],
          id: artist[1],
          name: `Artist ${artist[1] ?? ""}`,
        }),
      );
    }
    return Promise.resolve(new Response("{}", { status: 404 }));
  });
  return fetched;
}

const source = (
  value: string,
  fields: { cadenceMs?: number; lastImportedAt?: number },
) => ({
  by: "providerId" as const,
  createdAt: 0,
  enabled: true,
  kind: "artist" as const,
  provider: "spotify" as const,
  updatedAt: 0,
  value,
  ...fields,
});

test("imported one-shot sources do not keep a due recurring source out of the sweep", async () => {
  const t = setup();
  await t.mutation(api.config.mutations.configure, {
    provider: "spotify",
    secrets: { clientId: "id", clientSecret: "secret" },
  });
  const recurringId = await t.run(async (ctx) => {
    for (const index of Array.from({ length: 120 }).keys()) {
      await ctx.db.insert(
        "sources",
        source(`once${String(index)}`, { lastImportedAt: index }),
      );
    }
    // Imported after every one-shot, due again (cadence 1 h passed long ago).
    return await ctx.db.insert(
      "sources",
      source("weekly", { cadenceMs: HOUR, lastImportedAt: 500 }),
    );
  });
  const fetched = stubSpotify();

  expect(await t.mutation(internal.sources.mutations.kickAutoImport, {})).toBe(
    true,
  );
  expect(
    await t.action(api.sources.actions.runAutoImport, { now: NOW }),
  ).toEqual({ imported: 1, skipped: 0 });
  expect(fetched).toEqual(["weekly"]);
  const result = await t.run((ctx) => ctx.db.get("sources", recurringId));
  expect(result?.lastImportedAt).toBe(NOW);
  // Nothing is due any more.
  expect(
    await t.action(api.sources.actions.runAutoImport, { now: NOW + 1 }),
  ).toEqual({ imported: 0, skipped: 0 });
});

test("the sweep takes never-imported sources first, then the oldest import, across cadences", async () => {
  const t = setup();
  await t.mutation(api.config.mutations.configure, {
    provider: "spotify",
    secrets: { clientId: "id", clientSecret: "secret" },
  });
  await t.run(async (ctx) => {
    await ctx.db.insert(
      "sources",
      source("daily", { cadenceMs: 24 * HOUR, lastImportedAt: 10 }),
    );
    await ctx.db.insert(
      "sources",
      source("hourly", { cadenceMs: HOUR, lastImportedAt: 20 }),
    );
    await ctx.db.insert(
      "sources",
      source("hourly-old", { cadenceMs: HOUR, lastImportedAt: 5 }),
    );
    // Not due yet: imported 30 min ago with a 1 h cadence.
    await ctx.db.insert(
      "sources",
      source("fresh", { cadenceMs: HOUR, lastImportedAt: NOW - HOUR / 2 }),
    );
    await ctx.db.insert("sources", source("new-once", {}));
    await ctx.db.insert("sources", source("done-once", { lastImportedAt: 1 }));
    await ctx.db.insert("sources", {
      ...source("off", { cadenceMs: HOUR, lastImportedAt: 0 }),
      enabled: false,
    });
  });
  const fetched = stubSpotify();

  expect(
    await t.action(api.sources.actions.runAutoImport, { limit: 3, now: NOW }),
  ).toEqual({ imported: 3, skipped: 0 });
  expect(fetched).toEqual(["new-once", "hourly-old", "daily"]);
  expect(
    await t.action(api.sources.actions.runAutoImport, { limit: 3, now: NOW }),
  ).toEqual({ imported: 1, skipped: 0 });
  expect(fetched).toEqual(["new-once", "hourly-old", "daily", "hourly"]);
});

test("a due source in the old window is imported even when 100 cadence groups fill the scan budget", async () => {
  const t = setup();
  await t.mutation(api.config.mutations.configure, {
    provider: "spotify",
    secrets: { clientId: "id", clientSecret: "secret" },
  });
  await t.run(async (ctx) => {
    // Each with its own (jittered) cadence, imported 30 min ago: not due.
    for (const index of Array.from({ length: 100 }).keys()) {
      await ctx.db.insert(
        "sources",
        source(`j${String(index)}`, {
          cadenceMs: HOUR + index,
          lastImportedAt: NOW - HOUR / 2,
        }),
      );
    }
    await ctx.db.insert(
      "sources",
      source("weekly", { cadenceMs: 7 * 24 * HOUR, lastImportedAt: 0 }),
    );
  });
  const fetched = stubSpotify();

  expect(await t.mutation(internal.sources.mutations.kickAutoImport, {})).toBe(
    true,
  );
  expect(
    await t.action(api.sources.actions.runAutoImport, { now: NOW }),
  ).toEqual({ imported: 1, skipped: 0 });
  expect(fetched).toEqual(["weekly"]);
});

test("due sources outside a window of not-due ones are found, oldest first, at most 100", async () => {
  const t = setup();
  await t.run(async (ctx) => {
    // 100 long-cadence sources imported first: they fill the old window, none due.
    for (const index of Array.from({ length: 100 }).keys()) {
      await ctx.db.insert(
        "sources",
        source(`slow${String(index)}`, {
          cadenceMs: 10_000 * HOUR,
          lastImportedAt: index,
        }),
      );
    }
    for (const index of Array.from({ length: 5 }).keys()) {
      await ctx.db.insert(
        "sources",
        source(`due${String(index)}`, {
          cadenceMs: HOUR,
          lastImportedAt: 200 - index,
        }),
      );
    }
    // Never imported: first in the window and first in the result.
    await ctx.db.insert("sources", source("fresh", {}));
  });
  const due = await t.query(internal.sources.queries.listDueSources, {
    limit: 4,
    now: NOW,
  });
  expect(due.map((row) => row.value)).toEqual([
    "fresh",
    "due4",
    "due3",
    "due2",
  ]);

  // A limit above the window still returns at most 100 sources.
  await t.run(async (ctx) => {
    for (const index of Array.from({ length: 120 }).keys())
      await ctx.db.insert("sources", source(`n${String(index)}`, {}));
  });
  expect(
    await t.query(internal.sources.queries.listDueSources, {
      limit: 500,
      now: NOW,
    }),
  ).toHaveLength(100);
});
