/// <reference types="vite/client" />
// A refresh whose import completes but writes a different row
// (Spotify answers GET /tracks/{old} with a relinked track: new id, new ISRC)
// leaves the claimed row `running`. The recover cron puts it back to `stale`
// with its old, past `nextSyncAt`, so the sweep claims it first again every time
// and starves other stale rows (the music-7 symptom, via a completed import).
// fetch is stubbed; no provider is called.
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";

import { register } from "../../src/test.js";

import { api } from "./_generated/api.js";
import schema from "./schema.js";

const modules = import.meta.glob("./**/*.ts");
const TOKEN_URL = "accounts.spotify.com/api/token";
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

afterEach(() => vi.unstubAllGlobals());

function track(id: string, isrc: string) {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
  return { artists: [], external_ids: { isrc }, id, name: `Track ${id}` };
}

test("a refresh that completes on another row does not leave the claimed row running", async () => {
  const t = convexTest(schema, modules);
  register(t);
  await t.mutation(api.mutations.setRefreshEnabled, { enabled: true });
  await t.mutation(api.mutations.configure, {
    provider: "spotify",
    secrets: { clientId: "id", clientSecret: "secret" },
  });
  const relinkedId = await t.mutation(api.mutations.upsertTrack, {
    externalId: "old",
    provider: "spotify",
    value: { artists: [], genres: [], isrc: "USAAA0000001", title: "Old" },
  });
  const okId = await t.mutation(api.mutations.upsertTrack, {
    externalId: "ok",
    provider: "spotify",
    value: { artists: [], genres: [], isrc: "USAAA0000002", title: "Ok" },
  });
  await t.mutation(api.mutations.markStale, {
    kind: "track",
    now: Date.now() + YEAR_MS,
  });
  vi.stubGlobal("fetch", (url: string | URL): Promise<Response> => {
    const target = String(url);
    if (target.includes(TOKEN_URL)) {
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
    if (target.includes("/v1/tracks/old"))
      return Promise.resolve(Response.json(track("new", "USAAA0000009")));
    if (target.includes("/v1/tracks/ok"))
      return Promise.resolve(Response.json(track("ok", "USAAA0000002")));
    return Promise.resolve(new Response("{}", { status: 404 }));
  });

  // Three sweeps with room for one row each, with a recover run between them.
  for (const sweep of [1, 2, 3]) {
    await t.action(api.actions.runRefresh, { kind: "track", limit: 1 });
    await t.mutation(api.mutations.recoverStuckSyncs, {
      kind: "track",
      now: Date.now() + sweep * 3_600_000,
    });
  }
  // The other stale row gets its turn.
  const track2 = await t.query(api.queries.getTrack, { id: okId });
  expect(track2?.syncStatus).toBe("synced");
  // The claimed row is not left in the running -> stale loop.
  const track3 = await t.query(api.queries.getTrack, { id: relinkedId });
  expect(track3?.syncStatus).not.toBe("stale");
});

test("an artist refresh that completes on another row ends the claim too", async () => {
  const t = convexTest(schema, modules);
  register(t);
  await t.mutation(api.mutations.setRefreshEnabled, { enabled: true });
  await t.mutation(api.mutations.configure, {
    provider: "spotify",
    secrets: { clientId: "id", clientSecret: "secret" },
  });
  const claimedId = await t.mutation(api.mutations.upsertArtist, {
    externalId: "old",
    provider: "spotify",
    value: { genres: [], name: "Old Name", popularity: 80 },
  });
  await t.mutation(api.mutations.markStale, {
    kind: "artist",
    now: Date.now() + YEAR_MS,
  });
  vi.stubGlobal("fetch", (url: string | URL): Promise<Response> => {
    const target = String(url);
    if (target.includes(TOKEN_URL)) {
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
    if (target.includes("/v1/artists/old")) {
      return Promise.resolve(
        Response.json({
          genres: [],
          id: "new",
          name: "New Name",
          popularity: 80,
        }),
      );
    }
    return Promise.resolve(new Response("{}", { status: 404 }));
  });

  expect(await t.action(api.actions.runRefresh, { kind: "artist" })).toEqual({
    refreshed: 1,
  });
  const claimed = await t.query(api.queries.getArtist, { id: claimedId });
  expect(claimed?.syncStatus).toBe("synced");
  // Popularity 80 => the 7-day window, from the refresh time.
  expect(claimed?.nextSyncAt).toBeGreaterThan(
    Date.now() + 6 * 24 * 60 * 60 * 1000,
  );
  expect(await t.query(api.queries.listStale, { kind: "artist" })).toHaveLength(
    0,
  );
});
