/// <reference types="vite/client" />
// A refresh whose import completes but writes a different row
// (Spotify answers GET /tracks/{old} with a relinked track: new id, new ISRC)
// leaves the claimed row `running`. The recover cron puts it back to `stale`
// with its old, past `nextSyncAt`, so it is claimed first again every sweep
// and starves other stale rows (the music-7 symptom, via a completed import).
// fetch is stubbed; no provider is called.
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api.js";
import schema from "./schema.js";
import { register } from "../../src/test.js";

const modules = import.meta.glob("./**/*.ts");
const TOKEN_ROUTE = /accounts\.spotify\.com\/api\/token/;
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

afterEach(() => vi.unstubAllGlobals());

function track(id: string, isrc: string) {
  return { id, name: `Track ${id}`, artists: [], external_ids: { isrc } };
}

test("a refresh that completes on another row does not leave the claimed row running", async () => {
  const t = convexTest(schema, modules);
  register(t);
  await t.mutation(api.example.setRefreshEnabled, { enabled: true });
  await t.mutation(api.example.configure, {
    provider: "spotify",
    secrets: { clientId: "id", clientSecret: "secret" },
  });
  const relinkedId = await t.mutation(api.example.upsertTrack, {
    provider: "spotify",
    externalId: "old",
    value: { title: "Old", artists: [], isrc: "USAAA0000001", genres: [] },
  });
  const okId = await t.mutation(api.example.upsertTrack, {
    provider: "spotify",
    externalId: "ok",
    value: { title: "Ok", artists: [], isrc: "USAAA0000002", genres: [] },
  });
  await t.mutation(api.example.markStale, { kind: "track", now: Date.now() + YEAR_MS });
  vi.stubGlobal("fetch", (url: string | URL): Promise<Response> => {
    const target = String(url);
    if (TOKEN_ROUTE.test(target)) {
      return Promise.resolve(Response.json({ access_token: "tok", token_type: "Bearer", expires_in: 3600 }));
    }
    if (target.includes("/v1/tracks/old")) return Promise.resolve(Response.json(track("new", "USAAA0000009")));
    if (target.includes("/v1/tracks/ok")) return Promise.resolve(Response.json(track("ok", "USAAA0000002")));
    return Promise.resolve(new Response("{}", { status: 404 }));
  });

  // Three sweeps with room for one row each, with the hourly recover between them.
  for (let sweep = 1; sweep <= 3; sweep++) {
    await t.action(api.example.runRefresh, { kind: "track", limit: 1 });
    await t.mutation(api.example.recoverStuckSyncs, { kind: "track", now: Date.now() + sweep * 3_600_000 });
  }
  // The other stale row gets its turn.
  expect((await t.query(api.example.getTrack, { id: okId }))?.syncStatus).toBe("synced");
  // The claimed row is not left in the running -> stale loop.
  expect((await t.query(api.example.getTrack, { id: relinkedId }))?.syncStatus).not.toBe("stale");
});

test("an artist refresh that completes on another row ends the claim too", async () => {
  const t = convexTest(schema, modules);
  register(t);
  await t.mutation(api.example.setRefreshEnabled, { enabled: true });
  await t.mutation(api.example.configure, {
    provider: "spotify",
    secrets: { clientId: "id", clientSecret: "secret" },
  });
  const claimedId = await t.mutation(api.example.upsertArtist, {
    provider: "spotify",
    externalId: "old",
    value: { name: "Old Name", genres: [], popularity: 80 },
  });
  await t.mutation(api.example.markStale, { kind: "artist", now: Date.now() + YEAR_MS });
  vi.stubGlobal("fetch", (url: string | URL): Promise<Response> => {
    const target = String(url);
    if (TOKEN_ROUTE.test(target)) {
      return Promise.resolve(Response.json({ access_token: "tok", token_type: "Bearer", expires_in: 3600 }));
    }
    if (target.includes("/v1/artists/old")) {
      return Promise.resolve(Response.json({ id: "new", name: "New Name", genres: [], popularity: 80 }));
    }
    return Promise.resolve(new Response("{}", { status: 404 }));
  });

  expect(await t.action(api.example.runRefresh, { kind: "artist" })).toEqual({ refreshed: 1 });
  const claimed = await t.query(api.example.getArtist, { id: claimedId });
  expect(claimed?.syncStatus).toBe("synced");
  // Popularity 80 => the 7-day window, from the refresh time.
  expect(claimed?.nextSyncAt).toBeGreaterThan(Date.now() + 6 * 24 * 60 * 60 * 1000);
  expect(await t.query(api.example.listStale, { kind: "artist" })).toHaveLength(0);
});
