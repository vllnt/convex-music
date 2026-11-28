/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { assert, expect, test } from "vitest";
import { api } from "./_generated/api.js";
import schema from "./schema.js";
import { register } from "../../src/test.js";

const modules = import.meta.glob("./**/*.ts");

function setup() {
  const t = convexTest(schema, modules);
  register(t);
  return t;
}

const artist = (over: Record<string, unknown> = {}) => ({
  name: "Daft Punk",
  genres: ["house"],
  ...over,
});

const track = (over: Record<string, unknown> = {}) => ({
  title: "One More Time",
  artists: [{ name: "Daft Punk" }],
  isrc: "GBDUW0000059",
  genres: [],
  ...over,
});

test("upsertArtist inserts, then getArtist returns the unified row (synced)", async () => {
  const t = setup();
  const id = await t.mutation(api.example.upsertArtist, {
    provider: "spotify",
    externalId: "sp1",
    value: artist({ popularity: 80, imageUrl: "https://sp/img" }),
  });
  const got = await t.query(api.example.getArtist, { id });
  assert(got);
  expect(got.name).toBe("Daft Punk");
  expect(got.popularity).toBe(80);
  expect(got.providers).toHaveLength(1);
  expect(got.syncStatus).toBe("synced");
});

test("upsertArtist merges a second provider by name (union genres, max popularity)", async () => {
  const t = setup();
  const id = await t.mutation(api.example.upsertArtist, {
    provider: "spotify",
    externalId: "sp1",
    value: artist({ genres: ["house"], popularity: 70 }),
  });
  const id2 = await t.mutation(api.example.upsertArtist, {
    provider: "apple",
    externalId: "ap1",
    value: artist({ genres: ["electronic"], popularity: 90 }),
  });
  expect(id2).toBe(id);
  const got = await t.query(api.example.getArtist, { id });
  assert(got);
  expect(got.genres.sort()).toEqual(["electronic", "house"]);
  expect(got.popularity).toBe(90);
  expect(got.providers).toHaveLength(2);
});

test("upsertArtist re-links when the same provider reports a new external id", async () => {
  const t = setup();
  const id = await t.mutation(api.example.upsertArtist, {
    provider: "spotify",
    externalId: "old",
    value: artist(),
  });
  // same name, same provider, new external id -> resolves by name, re-links
  const id2 = await t.mutation(api.example.upsertArtist, {
    provider: "spotify",
    externalId: "new",
    value: artist(),
  });
  expect(id2).toBe(id);
  const got = await t.query(api.example.getArtist, { id });
  assert(got);
  expect(got.providers).toHaveLength(1);
  expect(got.providers[0]?.providerId).toBe("new");
});

test("upsertArtist is a no-op re-link for the identical provider id", async () => {
  const t = setup();
  const id = await t.mutation(api.example.upsertArtist, {
    provider: "spotify",
    externalId: "sp1",
    value: artist(),
  });
  const again = await t.mutation(api.example.upsertArtist, {
    provider: "spotify",
    externalId: "sp1",
    value: artist({ popularity: 55 }),
  });
  expect(again).toBe(id);
  const got = await t.query(api.example.getArtist, { id });
  assert(got);
  expect(got.providers).toHaveLength(1);
  expect(got.popularity).toBe(55);
});

test("upsertTrack requires an ISRC", async () => {
  const t = setup();
  await expect(
    t.mutation(api.example.upsertTrack, {
      provider: "spotify",
      externalId: "t1",
      value: track({ isrc: undefined }),
    }),
  ).rejects.toThrow(/ISRC/);
});

test("upsertTrack inserts + merges by ISRC, unioning artistIds + max duration", async () => {
  const t = setup();
  const artistId = await t.mutation(api.example.upsertArtist, {
    provider: "spotify",
    externalId: "sp1",
    value: artist(),
  });
  const id = await t.mutation(api.example.upsertTrack, {
    provider: "spotify",
    externalId: "t-sp",
    value: track({ durationMs: 320_000, previewUrl: "https://sp/prev" }),
    artistIds: [artistId],
  });
  const artistId2 = await t.mutation(api.example.upsertArtist, {
    provider: "apple",
    externalId: "ap1",
    value: artist({ name: "Another" }),
  });
  const id2 = await t.mutation(api.example.upsertTrack, {
    provider: "apple",
    externalId: "t-ap",
    value: track({ durationMs: 100 }),
    artistIds: [artistId2],
  });
  expect(id2).toBe(id);
  const got = await t.query(api.example.getTrackByIsrc, { isrc: "GBDUW0000059" });
  assert(got);
  expect(got.durationMs).toBe(320_000);
  expect(got.providers).toHaveLength(2);
  expect(got.artistIds.sort()).toEqual([artistId, artistId2].sort());
  const byId = await t.query(api.example.getTrack, { id });
  assert(byId);
  expect(byId._id).toBe(id);
});

test("upsertTrack re-links a provider's new external id for the same ISRC", async () => {
  const t = setup();
  await t.mutation(api.example.upsertTrack, {
    provider: "spotify",
    externalId: "old",
    value: track(),
  });
  const got1 = await t.query(api.example.getTrackByIsrc, {
    isrc: "GBDUW0000059",
  });
  assert(got1);
  await t.mutation(api.example.upsertTrack, {
    provider: "spotify",
    externalId: "new",
    value: track(),
  });
  const got2 = await t.query(api.example.getTrackByIsrc, {
    isrc: "GBDUW0000059",
  });
  assert(got2);
  expect(got2._id).toBe(got1._id);
  expect(got2.providers).toHaveLength(1);
  expect(got2.providers[0]?.providerId).toBe("new");
});

test("upsertTrack rejects a provider id that changes its ISRC (mismatch guard)", async () => {
  const t = setup();
  await t.mutation(api.example.upsertTrack, {
    provider: "spotify",
    externalId: "t1",
    value: track({ isrc: "GBDUW0000059" }),
  });
  // same provider id, different ISRC -> the provider disagrees on identity
  await expect(
    t.mutation(api.example.upsertTrack, {
      provider: "spotify",
      externalId: "t1",
      value: track({ isrc: "USAAA0000001" }),
    }),
  ).rejects.toThrow(/changed ISRC/);
});

test("upsertPlaylist inserts + updates by source-provider identity", async () => {
  const t = setup();
  const trackId = await t.mutation(api.example.upsertTrack, {
    provider: "spotify",
    externalId: "t1",
    value: track(),
  });
  const id = await t.mutation(api.example.upsertPlaylist, {
    provider: "spotify",
    providerId: "pl1",
    title: "Top Hits",
    owner: "Spotify",
    trackIds: [trackId],
  });
  const got = await t.query(api.example.getPlaylist, { id });
  assert(got);
  expect(got.title).toBe("Top Hits");
  expect(got.trackIds).toEqual([trackId]);
  const id2 = await t.mutation(api.example.upsertPlaylist, {
    provider: "spotify",
    providerId: "pl1",
    title: "Top Hits 2024",
    trackIds: [],
  });
  expect(id2).toBe(id);
  const got2 = await t.query(api.example.getPlaylist, { id });
  assert(got2);
  expect(got2.title).toBe("Top Hits 2024");
  expect(got2.trackIds).toEqual([]);

  await t.mutation(api.example.upsertPlaylist, {
    provider: "spotify",
    providerId: "pl1",
    title: "Partial page",
    trackIds: [trackId],
    membershipComplete: false,
  });
  const preserved = await t.query(api.example.getPlaylist, { id });
  assert(preserved);
  expect(preserved.trackIds).toEqual([trackId]);
  expect(preserved.membershipComplete).toBe(false);

  const partialId = await t.mutation(api.example.upsertPlaylist, {
    provider: "spotify",
    providerId: "partial",
    title: "Partial",
    trackIds: [trackId],
    membershipComplete: false,
  });
  await t.mutation(api.example.upsertPlaylist, {
    provider: "spotify",
    providerId: "partial",
    title: "Still partial",
    trackIds: [],
    membershipComplete: false,
  });
  const stillPartial = await t.query(api.example.getPlaylist, { id: partialId });
  assert(stillPartial);
  expect(stillPartial.trackIds).toEqual([trackId]);
  expect(stillPartial.membershipComplete).toBe(false);
});

test("upsertPlaylist membership is a replace — removals + reorders, not a union", async () => {
  const t = setup();
  const ids = await Promise.all(
    ["t1", "t2", "t3"].map((externalId, i) =>
      t.mutation(api.example.upsertTrack, {
        provider: "spotify",
        externalId,
        value: track({ isrc: `GBTEST000000${i}`, title: externalId }),
      }),
    ),
  );
  const [a, b, c] = ids;
  assert(a && b && c);
  await t.mutation(api.example.upsertPlaylist, {
    provider: "spotify",
    providerId: "pl2",
    title: "PL",
    trackIds: [a, b, c],
  });
  // re-import drops b and reorders the rest (union-only would keep all 3)
  const id = await t.mutation(api.example.upsertPlaylist, {
    provider: "spotify",
    providerId: "pl2",
    title: "PL",
    trackIds: [c, a],
  });
  const got = await t.query(api.example.getPlaylist, { id });
  assert(got);
  expect(got.trackIds).toEqual([c, a]);
});

test("upsertAlbum inserts + updates by source-provider identity", async () => {
  const t = setup();
  const artistId = await t.mutation(api.example.upsertArtist, {
    provider: "spotify",
    externalId: "a1",
    value: artist(),
  });
  const trackId = await t.mutation(api.example.upsertTrack, {
    provider: "spotify",
    externalId: "t1",
    value: track(),
  });
  const id = await t.mutation(api.example.upsertAlbum, {
    provider: "spotify",
    providerId: "al1",
    title: "Discovery",
    artistIds: [artistId],
    releaseDate: "2001",
    trackCount: 14,
    trackIds: [trackId],
  });
  expect((await t.query(api.example.getAlbum, { id }))?.trackIds).toEqual([trackId]);

  // re-link by provider identity (patch, not a new row)
  const id2 = await t.mutation(api.example.upsertAlbum, {
    provider: "spotify",
    providerId: "al1",
    title: "Discovery (Remastered)",
    artistIds: [artistId],
    trackIds: [],
  });
  expect(id2).toBe(id);

  const byProv = await t.query(api.example.getAlbumByProvider, {
    provider: "spotify",
    providerId: "al1",
  });
  assert(byProv);
  expect(byProv.title).toBe("Discovery (Remastered)");
  expect(byProv.trackIds).toEqual([]);

  await t.mutation(api.example.upsertAlbum, {
    provider: "spotify",
    providerId: "al1",
    title: "Partial page",
    artistIds: [artistId],
    trackIds: [trackId],
    membershipComplete: false,
  });
  const preserved = await t.query(api.example.getAlbum, { id });
  assert(preserved);
  expect(preserved.trackIds).toEqual([trackId]);
  expect(preserved.membershipComplete).toBe(false);

  const partialId = await t.mutation(api.example.upsertAlbum, {
    provider: "spotify",
    providerId: "partial",
    title: "Partial",
    artistIds: [artistId],
    trackIds: [trackId],
    membershipComplete: false,
  });
  await t.mutation(api.example.upsertAlbum, {
    provider: "spotify",
    providerId: "partial",
    title: "Still partial",
    artistIds: [artistId],
    trackIds: [],
    membershipComplete: false,
  });
  const stillPartial = await t.query(api.example.getAlbum, { id: partialId });
  assert(stillPartial);
  expect(stillPartial.trackIds).toEqual([trackId]);
  expect(stillPartial.membershipComplete).toBe(false);

  expect(
    await t.query(api.example.getAlbumByProvider, {
      provider: "deezer",
      providerId: "nope",
    }),
  ).toBeNull();
});

test("searchArtists + searchTracks find by name/title", async () => {
  const t = setup();
  await t.mutation(api.example.upsertArtist, {
    provider: "spotify",
    externalId: "sp1",
    value: artist({ name: "Daft Punk" }),
  });
  await t.mutation(api.example.upsertTrack, {
    provider: "spotify",
    externalId: "t1",
    value: track({ title: "Harder Better Faster Stronger" }),
  });
  // exercise both the default-limit and explicit-limit branches
  const artists = await t.query(api.example.searchArtists, {
    query: "Daft",
    limit: 5,
  });
  expect(artists.map((a: { name: string }) => a.name)).toContain("Daft Punk");
  const artistsDefault = await t.query(api.example.searchArtists, {
    query: "Daft",
  });
  expect(artistsDefault).toHaveLength(1);
  const tracks = await t.query(api.example.searchTracks, { query: "Harder" });
  expect(tracks).toHaveLength(1);
  const tracksLimited = await t.query(api.example.searchTracks, {
    query: "Harder",
    limit: 3,
  });
  expect(tracksLimited).toHaveLength(1);
});

test("searchArtists and searchTracks return at most 20 rows by default and at most limit", async () => {
  const t = setup();
  for (let i = 0; i < 25; i++) {
    await t.mutation(api.example.upsertArtist, {
      provider: "deezer",
      externalId: `z${String(i)}`,
      value: artist({ name: `Zebra Group ${String(i)}` }),
    });
    await t.mutation(api.example.upsertTrack, {
      provider: "deezer",
      externalId: `zt${String(i)}`,
      value: track({ title: `Zebra Tune ${String(i)}`, isrc: `ZEBRA${String(i).padStart(7, "0")}` }),
    });
  }
  expect(await t.query(api.example.searchArtists, { query: "Zebra" })).toHaveLength(20);
  expect(await t.query(api.example.searchArtists, { query: "Zebra", limit: 5 })).toHaveLength(5);
  expect(await t.query(api.example.searchTracks, { query: "Zebra" })).toHaveLength(20);
  expect(await t.query(api.example.searchTracks, { query: "Zebra", limit: 3 })).toHaveLength(3);
});

test("selectEligible is deterministic per salt and only draws from the first scanLimit rows", async () => {
  const t = setup();
  const ids: string[] = [];
  for (let i = 0; i < 12; i++) {
    ids.push(
      await t.mutation(api.example.upsertArtist, {
        provider: "deezer",
        externalId: `r${String(i)}`,
        value: artist({ name: `Rotation ${String(i)}` }),
      }),
    );
  }
  const order = async (salt: string) =>
    (await t.query(api.example.selectEligible, { kind: "artist", limit: 12, salt })).map(
      (row: { _id: string }) => row._id,
    );
  expect(await order("day-a")).toEqual(await order("day-a"));
  expect(await order("day-a")).not.toEqual(await order("day-b"));
  const utcDay = () => new Date().toISOString().slice(0, 10);
  const dayBefore = utcDay();
  const byDefault = (await t.query(api.example.selectEligible, { kind: "artist", limit: 12 })).map(
    (row: { _id: string }) => row._id,
  );
  const dayAfter = utcDay();
  expect([await order(dayBefore), await order(dayAfter)]).toContainEqual(byDefault);
  const scanned = await t.query(api.example.selectEligible, {
    kind: "artist",
    limit: 12,
    scanLimit: 3,
  });
  expect(scanned.map((row: { _id: string }) => row._id).sort()).toEqual(ids.slice(0, 3).sort());
});

test("selectEligible returns rotated rows, excludes ids, honors salt + scanLimit", async () => {
  const t = setup();
  const ids: string[] = [];
  for (const name of ["A", "B", "C", "D"]) {
    ids.push(
      await t.mutation(api.example.upsertArtist, {
        provider: "spotify",
        externalId: `sp-${name}`,
        value: artist({ name }),
      }),
    );
  }
  const picked = await t.query(api.example.selectEligible, {
    kind: "artist",
    limit: 2,
  });
  expect(picked).toHaveLength(2);

  const firstId = ids[0];
  if (firstId === undefined) throw new Error("expected seeded ids");
  const excluded = await t.query(api.example.selectEligible, {
    kind: "artist",
    limit: 10,
    excludeIds: [firstId],
    salt: "fixed-seed",
    scanLimit: 100,
  });
  expect(excluded.map((r: { _id: string }) => r._id)).not.toContain(firstId);
  expect(excluded).toHaveLength(3);

  // tracks branch
  await t.mutation(api.example.upsertTrack, {
    provider: "spotify",
    externalId: "t1",
    value: track(),
  });
  const tracks = await t.query(api.example.selectEligible, {
    kind: "track",
    limit: 5,
  });
  expect(tracks).toHaveLength(1);
});
