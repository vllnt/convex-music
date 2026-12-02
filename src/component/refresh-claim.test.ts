/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { internal } from "./_generated/api.js";
import schema from "./schema.js";

const modules = import.meta.glob("./**/*.ts");

test("a stale row with no provider at all fails with its own message", async () => {
  const t = convexTest(schema, modules);
  const id = await t.run((ctx) =>
    ctx.db.insert("artists", {
      name: "Orphan",
      nameKey: "orphan",
      genres: [],
      providers: [],
      updatedAt: 0,
      syncStatus: "stale",
      nextSyncAt: 0,
    }),
  );

  expect(await t.mutation(internal.sync.mutations.claimNextStale, { kind: "artist" })).toBeNull();
  const row = await t.run((ctx) => ctx.db.get("artists", id));
  expect(row?.syncStatus).toBe("failed");
  expect(row?.lastSyncError).toBe(
    "row has no provider to refresh from; import it from a provider to link one",
  );
});

test("recordRefreshFailure backs off temporary failures and fails rows the provider no longer has", async () => {
  const t = convexTest(schema, modules);
  const now = Date.now();
  const HOUR = 60 * 60 * 1000;
  const row = { genres: [], providers: [], updatedAt: 0, nextSyncAt: 0, syncStatus: "running" as const };
  const ids = await t.run(async (ctx) => {
    const request = (errorSummary: string) =>
      ctx.db.insert("importRequests", {
        entityType: "artist",
        requestType: "refresh",
        targetMode: "providerId",
        providerScope: "spotify",
        priority: "normal",
        status: "failed",
        dedupeKey: errorSummary,
        retryCount: 0,
        errorSummary,
        requestedAt: 0,
        updatedAt: 0,
      });
    const artist = (name: string, syncRetryCount?: number) =>
      ctx.db.insert("artists", { ...row, name, nameKey: name, syncRetryCount });
    return {
      gone: await request("ProviderHttpError: spotify API error 404: not found"),
      appleGone: await request('Error: apple: artist "x" not found'),
      deezerGone: await request('Error: deezer: artist "x" not found'),
      busy: await request("ProviderHttpError: spotify API error 503: busy"),
      first: await artist("first"),
      second: await artist("second", 1),
      later: await artist("later", 5),
      deleted: await artist("deleted"),
      mixed: await artist("mixed"),
      idle: await ctx.db.insert("artists", { ...row, name: "idle", nameKey: "idle", syncStatus: "synced" }),
      track: await ctx.db.insert("tracks", { ...row, title: "T", isrc: "GBDUW0000001", artistIds: [] }),
    };
  });
  const record = (kind: "artist" | "track", id: string, requestIds: string[]) =>
    t.mutation(internal.sync.mutations.recordRefreshFailure, { kind, id, requestIds });

  await record("artist", ids.first, [ids.busy]);
  await record("artist", ids.second, ["missing"]);
  await record("artist", ids.later, [ids.busy]);
  await record("artist", ids.deleted, [ids.gone, ids.appleGone, ids.deezerGone]);
  await record("artist", ids.mixed, [ids.gone, ids.busy]);
  await record("artist", ids.idle, [ids.busy]);
  // An id from the other table changes nothing.
  await record("artist", ids.track, [ids.busy]);
  await record("track", ids.first, [ids.busy]);
  const get = (id: string) => t.run((ctx) => ctx.db.get("artists", ctx.db.normalizeId("artists", id) ?? ids.idle));

  const first = await get(ids.first);
  expect(first).toMatchObject({
    syncStatus: "stale",
    syncRetryCount: 1,
    lastSyncError: "refresh failed: ProviderHttpError: spotify API error 503: busy",
  });
  expect(first?.nextSyncAt).toBeGreaterThanOrEqual(now + HOUR);
  expect(first?.nextSyncAt).toBeLessThan(now + 2 * HOUR);
  const second = await get(ids.second);
  expect(second).toMatchObject({ syncStatus: "stale", syncRetryCount: 2, lastSyncError: "refresh failed: import request not found" });
  expect(second?.nextSyncAt).toBeGreaterThanOrEqual(now + 6 * HOUR);
  expect(second?.nextSyncAt).toBeLessThan(now + 7 * HOUR);
  expect((await get(ids.later))?.nextSyncAt).toBeGreaterThanOrEqual(now + 24 * HOUR);
  expect(await get(ids.deleted)).toMatchObject({ syncStatus: "failed", nextSyncAt: 0 });
  // One temporary failure is enough to retry later.
  expect(await get(ids.mixed)).toMatchObject({ syncStatus: "stale", syncRetryCount: 1 });
  expect((await get(ids.idle))?.syncStatus).toBe("synced");
  expect((await t.run((ctx) => ctx.db.get("tracks", ids.track)))?.syncStatus).toBe("running");

  await record("track", ids.track, [ids.gone]);
  expect((await t.run((ctx) => ctx.db.get("tracks", ids.track)))?.syncStatus).toBe("failed");
  // A row that is no longer running is left alone.
  await record("track", ids.track, [ids.busy]);
  expect((await t.run((ctx) => ctx.db.get("tracks", ids.track)))?.syncStatus).toBe("failed");
});

test("claimNextStale takes only stale rows that are due", async () => {
  const t = convexTest(schema, modules);
  const now = Date.now();
  const row = { genres: [], providers: [], updatedAt: 0, syncStatus: "stale" as const };
  const track = await t.run((ctx) =>
    ctx.db.insert("tracks", { ...row, nextSyncAt: now + 60_000, title: "T", isrc: "GBDUW0000001", artistIds: [] }),
  );
  expect(await t.mutation(internal.sync.mutations.claimNextStale, { kind: "track" })).toBeNull();
  // Not due, so not even marked unrefreshable.
  expect((await t.run((ctx) => ctx.db.get("tracks", track)))?.syncStatus).toBe("stale");
});

test("endRefreshClaim sets a still-running row synced and leaves other rows alone", async () => {
  const t = convexTest(schema, modules);
  const base = { isrc: "USAAA0000001", artistIds: [], genres: [], providers: [], updatedAt: 0, nextSyncAt: 0 };
  const ids = await t.run(async (ctx) => ({
    running: await ctx.db.insert("tracks", { ...base, title: "Run", syncStatus: "running", syncRetryCount: 2 }),
    synced: await ctx.db.insert("tracks", { ...base, title: "Done", syncStatus: "synced" }),
  }));
  const end = (kind: "artist" | "track", id: string) =>
    t.mutation(internal.sync.mutations.endRefreshClaim, { kind, id });

  await end("track", ids.running);
  await end("track", ids.synced);
  // An id from the other table (or not an id at all) is ignored.
  await end("artist", ids.running);
  await end("track", "not-an-id");

  const running = await t.run((ctx) => ctx.db.get("tracks", ids.running));
  expect(running).toMatchObject({ syncStatus: "synced" });
  expect(running?.syncRetryCount).toBeUndefined();
  expect(running?.nextSyncAt).toBeGreaterThan(Date.now());
  expect((await t.run((ctx) => ctx.db.get("tracks", ids.synced)))?.nextSyncAt).toBe(0);
});
