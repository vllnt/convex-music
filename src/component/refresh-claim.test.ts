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

test("failRefresh marks only a row that is still running, and only in its own table", async () => {
  const t = convexTest(schema, modules);
  const row = { genres: [], providers: [], updatedAt: 0, nextSyncAt: 0 };
  const { running, synced, track } = await t.run(async (ctx) => ({
    running: await ctx.db.insert("artists", { ...row, name: "A", nameKey: "a", syncStatus: "running" }),
    synced: await ctx.db.insert("artists", { ...row, name: "B", nameKey: "b", syncStatus: "synced" }),
    track: await ctx.db.insert("tracks", {
      ...row,
      title: "T",
      isrc: "GBDUW0000001",
      artistIds: [],
      syncStatus: "running",
    }),
  }));
  const fail = (kind: "artist" | "track", id: string) =>
    t.mutation(internal.sync.mutations.failRefresh, { kind, id, requestId: "missing" });

  await fail("artist", running);
  await fail("artist", synced);
  // An id from the other table changes nothing.
  await fail("artist", track);
  await fail("track", running);
  const after = await t.run(async (ctx) => ({
    running: await ctx.db.get("artists", running),
    synced: await ctx.db.get("artists", synced),
    track: await ctx.db.get("tracks", track),
  }));
  expect(after.running).toMatchObject({
    syncStatus: "failed",
    lastSyncError: "refresh failed: import request not found",
  });
  expect(after.synced?.syncStatus).toBe("synced");
  expect(after.track?.syncStatus).toBe("running");

  await fail("track", track);
  expect((await t.run((ctx) => ctx.db.get("tracks", track)))?.syncStatus).toBe("failed");
  // A row that is no longer running is left alone.
  await t.run((ctx) => ctx.db.patch("tracks", track, { syncStatus: "synced" }));
  await fail("track", track);
  expect((await t.run((ctx) => ctx.db.get("tracks", track)))?.syncStatus).toBe("synced");
});
