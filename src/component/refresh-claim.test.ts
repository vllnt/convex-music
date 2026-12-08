/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import { definedProps } from "../shared.js";

import { internal } from "./_generated/api.js";
import schema from "./schema.js";

const modules = import.meta.glob("./**/*.ts");

test("a stale row with no provider at all fails with its own message", async () => {
  const t = convexTest(schema, modules);
  const id = await t.run((ctx) =>
    ctx.db.insert("artists", {
      genres: [],
      name: "Orphan",
      nameKey: "orphan",
      nextSyncAt: 0,
      providers: [],
      syncStatus: "stale",
      updatedAt: 0,
    }),
  );

  expect(
    await t.mutation(internal.sync.mutations.claimNextStale, {
      kind: "artist",
    }),
  ).toBeNull();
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
  const row = {
    genres: [],
    nextSyncAt: 0,
    providers: [],
    syncStatus: "running" as const,
    updatedAt: 0,
  };
  const ids = await t.run(async (ctx) => {
    const request = (errorSummary: string) =>
      ctx.db.insert("importRequests", {
        dedupeKey: errorSummary,
        entityType: "artist",
        errorSummary,
        priority: "normal",
        providerScope: "spotify",
        requestedAt: 0,
        requestType: "refresh",
        retryCount: 0,
        status: "failed",
        targetMode: "providerId",
        updatedAt: 0,
      });
    const artist = (name: string, syncRetryCount?: number) =>
      ctx.db.insert("artists", {
        ...row,
        name,
        nameKey: name,
        ...definedProps({ syncRetryCount }),
      });
    return {
      appleGone: await request('Error: apple: artist "x" not found'),
      busy: await request("ProviderHttpError: spotify API error 503: busy"),
      deezerGone: await request('Error: deezer: artist "x" not found'),
      deleted: await artist("deleted"),
      first: await artist("first"),
      gone: await request(
        "ProviderHttpError: spotify API error 404: not found",
      ),
      idle: await ctx.db.insert("artists", {
        ...row,
        name: "idle",
        nameKey: "idle",
        syncStatus: "synced",
      }),
      later: await artist("later", 5),
      mixed: await artist("mixed"),
      second: await artist("second", 1),
      track: await ctx.db.insert("tracks", {
        ...row,
        artistIds: [],
        isrc: "GBDUW0000001",
        title: "T",
      }),
    };
  });
  const record = (kind: "artist" | "track", id: string, requestIds: string[]) =>
    t.mutation(internal.sync.mutations.recordRefreshFailure, {
      id,
      kind,
      requestIds,
    });

  await record("artist", ids.first, [ids.busy]);
  await record("artist", ids.second, ["missing"]);
  await record("artist", ids.later, [ids.busy]);
  await record("artist", ids.deleted, [
    ids.gone,
    ids.appleGone,
    ids.deezerGone,
  ]);
  await record("artist", ids.mixed, [ids.gone, ids.busy]);
  await record("artist", ids.idle, [ids.busy]);
  // An id from the other table changes nothing.
  await record("artist", ids.track, [ids.busy]);
  await record("track", ids.first, [ids.busy]);
  const get = (id: string) =>
    t.run((ctx) =>
      ctx.db.get("artists", ctx.db.normalizeId("artists", id) ?? ids.idle),
    );

  const first = await get(ids.first);
  expect(first).toMatchObject({
    lastSyncError:
      "refresh failed: ProviderHttpError: spotify API error 503: busy",
    syncRetryCount: 1,
    syncStatus: "stale",
  });
  expect(first?.nextSyncAt).toBeGreaterThanOrEqual(now + HOUR);
  expect(first?.nextSyncAt).toBeLessThan(now + 2 * HOUR);
  const second = await get(ids.second);
  expect(second).toMatchObject({
    lastSyncError: "refresh failed: import request not found",
    syncRetryCount: 2,
    syncStatus: "stale",
  });
  expect(second?.nextSyncAt).toBeGreaterThanOrEqual(now + 6 * HOUR);
  expect(second?.nextSyncAt).toBeLessThan(now + 7 * HOUR);
  const later2 = await get(ids.later);
  expect(later2?.nextSyncAt).toBeGreaterThanOrEqual(now + 24 * HOUR);
  expect(await get(ids.deleted)).toMatchObject({
    nextSyncAt: 0,
    syncStatus: "failed",
  });
  // One temporary failure is enough to retry later.
  expect(await get(ids.mixed)).toMatchObject({
    syncRetryCount: 1,
    syncStatus: "stale",
  });
  const idle2 = await get(ids.idle);
  expect(idle2?.syncStatus).toBe("synced");
  const result = await t.run((ctx) => ctx.db.get("tracks", ids.track));
  expect(result?.syncStatus).toBe("running");

  await record("track", ids.track, [ids.gone]);
  const result2 = await t.run((ctx) => ctx.db.get("tracks", ids.track));
  expect(result2?.syncStatus).toBe("failed");
  // A row that is no longer running is left alone.
  await record("track", ids.track, [ids.busy]);
  const result3 = await t.run((ctx) => ctx.db.get("tracks", ids.track));
  expect(result3?.syncStatus).toBe("failed");
});

test("claimNextStale takes only stale rows that are due", async () => {
  const t = convexTest(schema, modules);
  const now = Date.now();
  const row = {
    genres: [],
    providers: [],
    syncStatus: "stale" as const,
    updatedAt: 0,
  };
  const track = await t.run((ctx) =>
    ctx.db.insert("tracks", {
      ...row,
      artistIds: [],
      isrc: "GBDUW0000001",
      nextSyncAt: now + 60_000,
      title: "T",
    }),
  );
  expect(
    await t.mutation(internal.sync.mutations.claimNextStale, { kind: "track" }),
  ).toBeNull();
  // Not due, so not even marked unrefreshable.
  const result = await t.run((ctx) => ctx.db.get("tracks", track));
  expect(result?.syncStatus).toBe("stale");
});

test("endRefreshClaim sets a still-running row synced and leaves other rows alone", async () => {
  const t = convexTest(schema, modules);
  const base = {
    artistIds: [],
    genres: [],
    isrc: "USAAA0000001",
    nextSyncAt: 0,
    providers: [],
    updatedAt: 0,
  };
  const ids = await t.run(async (ctx) => ({
    running: await ctx.db.insert("tracks", {
      ...base,
      syncRetryCount: 2,
      syncStatus: "running",
      title: "Run",
    }),
    synced: await ctx.db.insert("tracks", {
      ...base,
      syncStatus: "synced",
      title: "Done",
    }),
  }));
  const end = (kind: "artist" | "track", id: string) =>
    t.mutation(internal.sync.mutations.endRefreshClaim, { id, kind });

  await end("track", ids.running);
  await end("track", ids.synced);
  // An id from the other table (or not an id at all) is ignored.
  await end("artist", ids.running);
  await end("track", "not-an-id");

  const running = await t.run((ctx) => ctx.db.get("tracks", ids.running));
  expect(running).toMatchObject({ syncStatus: "synced" });
  expect(running?.syncRetryCount).toBeUndefined();
  expect(running?.nextSyncAt).toBeGreaterThan(Date.now());
  const result = await t.run((ctx) => ctx.db.get("tracks", ids.synced));
  expect(result?.nextSyncAt).toBe(0);
});
