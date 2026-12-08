/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { assert, expect, test } from "vitest";

import { register } from "../../src/test.js";

import { api } from "./_generated/api.js";
import schema from "./schema.js";

/** Today's UTC day bucket (`YYYY-MM-DD`). */
const utcDay = (): string => new Date().toISOString().slice(0, 10);

const modules = import.meta.glob("./**/*.ts");

function setup() {
  const t = convexTest(schema, modules);
  register(t);
  return t;
}

const artist = (over: Record<string, unknown> = {}) => ({
  genres: ["house"],
  name: "Daft Punk",
  ...over,
});

const track = (over: Record<string, unknown> = {}) => ({
  artists: [{ name: "Daft Punk" }],
  genres: [],
  isrc: "GBDUW0000059",
  title: "One More Time",
  ...over,
});

test("upsertArtist inserts, then getArtist returns the unified row (synced)", async () => {
  const t = setup();
  const id = await t.mutation(api.mutations.upsertArtist, {
    externalId: "sp1",
    provider: "spotify",
    value: artist({ imageUrl: "https://sp/img", popularity: 80 }),
  });
  const got = await t.query(api.queries.getArtist, { id });
  assert(got);
  expect(got.name).toBe("Daft Punk");
  expect(got.popularity).toBe(80);
  expect(got.providers).toHaveLength(1);
  expect(got.syncStatus).toBe("synced");
});

test("upsertArtist merges a second provider by name (union genres, max popularity)", async () => {
  const t = setup();
  const id = await t.mutation(api.mutations.upsertArtist, {
    externalId: "sp1",
    provider: "spotify",
    value: artist({ genres: ["house"], popularity: 70 }),
  });
  const id2 = await t.mutation(api.mutations.upsertArtist, {
    externalId: "ap1",
    provider: "apple",
    value: artist({ genres: ["electronic"], popularity: 90 }),
  });
  expect(id2).toBe(id);
  const got = await t.query(api.queries.getArtist, { id });
  assert(got);
  expect(got.genres.sort()).toEqual(["electronic", "house"]);
  expect(got.popularity).toBe(90);
  expect(got.providers).toHaveLength(2);
});

test("upsertArtist re-links when the same provider reports a new external id", async () => {
  const t = setup();
  const id = await t.mutation(api.mutations.upsertArtist, {
    externalId: "old",
    provider: "spotify",
    value: artist(),
  });
  // same name, same provider, new external id -> resolves by name, re-links
  const id2 = await t.mutation(api.mutations.upsertArtist, {
    externalId: "new",
    provider: "spotify",
    value: artist(),
  });
  expect(id2).toBe(id);
  const got = await t.query(api.queries.getArtist, { id });
  assert(got);
  expect(got.providers).toHaveLength(1);
  expect(got.providers[0]?.providerId).toBe("new");
});

test("upsertArtist is a no-op re-link for the identical provider id", async () => {
  const t = setup();
  const id = await t.mutation(api.mutations.upsertArtist, {
    externalId: "sp1",
    provider: "spotify",
    value: artist(),
  });
  const again = await t.mutation(api.mutations.upsertArtist, {
    externalId: "sp1",
    provider: "spotify",
    value: artist({ popularity: 55 }),
  });
  expect(again).toBe(id);
  const got = await t.query(api.queries.getArtist, { id });
  assert(got);
  expect(got.providers).toHaveLength(1);
  expect(got.popularity).toBe(55);
});

test("upsertTrack requires an ISRC", async () => {
  const t = setup();
  await expect(
    t.mutation(api.mutations.upsertTrack, {
      externalId: "t1",
      provider: "spotify",
      value: track({ isrc: undefined }),
    }),
  ).rejects.toThrow(/ISRC/);
});

test("upsertTrack inserts + merges by ISRC, unioning artistIds + max duration", async () => {
  const t = setup();
  const artistId = await t.mutation(api.mutations.upsertArtist, {
    externalId: "sp1",
    provider: "spotify",
    value: artist(),
  });
  const id = await t.mutation(api.mutations.upsertTrack, {
    artistIds: [artistId],
    externalId: "t-sp",
    provider: "spotify",
    value: track({ durationMs: 320_000, previewUrl: "https://sp/prev" }),
  });
  const artistId2 = await t.mutation(api.mutations.upsertArtist, {
    externalId: "ap1",
    provider: "apple",
    value: artist({ name: "Another" }),
  });
  const id2 = await t.mutation(api.mutations.upsertTrack, {
    artistIds: [artistId2],
    externalId: "t-ap",
    provider: "apple",
    value: track({ durationMs: 100 }),
  });
  expect(id2).toBe(id);
  const got = await t.query(api.queries.getTrackByIsrc, {
    isrc: "GBDUW0000059",
  });
  assert(got);
  expect(got.durationMs).toBe(320_000);
  expect(got.providers).toHaveLength(2);
  expect(got.artistIds.sort()).toEqual([artistId, artistId2].sort());
  const byId = await t.query(api.queries.getTrack, { id });
  assert(byId);
  expect(byId._id).toBe(id);
});

test("upsertTrack re-links a provider's new external id for the same ISRC", async () => {
  const t = setup();
  await t.mutation(api.mutations.upsertTrack, {
    externalId: "old",
    provider: "spotify",
    value: track(),
  });
  const got1 = await t.query(api.queries.getTrackByIsrc, {
    isrc: "GBDUW0000059",
  });
  assert(got1);
  await t.mutation(api.mutations.upsertTrack, {
    externalId: "new",
    provider: "spotify",
    value: track(),
  });
  const got2 = await t.query(api.queries.getTrackByIsrc, {
    isrc: "GBDUW0000059",
  });
  assert(got2);
  expect(got2._id).toBe(got1._id);
  expect(got2.providers).toHaveLength(1);
  expect(got2.providers[0]?.providerId).toBe("new");
});

test("upsertTrack rejects a provider id that changes its ISRC (mismatch guard)", async () => {
  const t = setup();
  await t.mutation(api.mutations.upsertTrack, {
    externalId: "t1",
    provider: "spotify",
    value: track({ isrc: "GBDUW0000059" }),
  });
  // same provider id, different ISRC -> the provider disagrees on identity
  await expect(
    t.mutation(api.mutations.upsertTrack, {
      externalId: "t1",
      provider: "spotify",
      value: track({ isrc: "USAAA0000001" }),
    }),
  ).rejects.toThrow(/changed ISRC/);
});

test("upsertPlaylist inserts + updates by source-provider identity", async () => {
  const t = setup();
  const trackId = await t.mutation(api.mutations.upsertTrack, {
    externalId: "t1",
    provider: "spotify",
    value: track(),
  });
  const id = await t.mutation(api.mutations.upsertPlaylist, {
    owner: "Spotify",
    provider: "spotify",
    providerId: "pl1",
    title: "Top Hits",
    trackIds: [trackId],
  });
  const got = await t.query(api.queries.getPlaylist, { id });
  assert(got);
  expect(got.title).toBe("Top Hits");
  expect(got.trackIds).toEqual([trackId]);
  const id2 = await t.mutation(api.mutations.upsertPlaylist, {
    provider: "spotify",
    providerId: "pl1",
    title: "Top Hits 2024",
    trackIds: [],
  });
  expect(id2).toBe(id);
  const got2 = await t.query(api.queries.getPlaylist, { id });
  assert(got2);
  expect(got2.title).toBe("Top Hits 2024");
  expect(got2.trackIds).toEqual([]);

  await t.mutation(api.mutations.upsertPlaylist, {
    membershipComplete: false,
    provider: "spotify",
    providerId: "pl1",
    title: "Partial page",
    trackIds: [trackId],
  });
  const preserved = await t.query(api.queries.getPlaylist, { id });
  assert(preserved);
  expect(preserved.trackIds).toEqual([trackId]);
  expect(preserved.membershipComplete).toBe(false);

  const partialId = await t.mutation(api.mutations.upsertPlaylist, {
    membershipComplete: false,
    provider: "spotify",
    providerId: "partial",
    title: "Partial",
    trackIds: [trackId],
  });
  await t.mutation(api.mutations.upsertPlaylist, {
    membershipComplete: false,
    provider: "spotify",
    providerId: "partial",
    title: "Still partial",
    trackIds: [],
  });
  const stillPartial = await t.query(api.queries.getPlaylist, {
    id: partialId,
  });
  assert(stillPartial);
  expect(stillPartial.trackIds).toEqual([trackId]);
  expect(stillPartial.membershipComplete).toBe(false);
});

test("upsertPlaylist membership is a replace — removals + reorders, not a union", async () => {
  const t = setup();
  const ids = await Promise.all(
    ["t1", "t2", "t3"].map((externalId, index) =>
      t.mutation(api.mutations.upsertTrack, {
        externalId,
        provider: "spotify",
        value: track({ isrc: `GBTEST000000${index}`, title: externalId }),
      }),
    ),
  );
  const [a, b, c] = ids;
  assert(a && b && c);
  await t.mutation(api.mutations.upsertPlaylist, {
    provider: "spotify",
    providerId: "pl2",
    title: "PL",
    trackIds: [a, b, c],
  });
  // re-import drops b and reorders the rest (union-only would keep all 3)
  const id = await t.mutation(api.mutations.upsertPlaylist, {
    provider: "spotify",
    providerId: "pl2",
    title: "PL",
    trackIds: [c, a],
  });
  const got = await t.query(api.queries.getPlaylist, { id });
  assert(got);
  expect(got.trackIds).toEqual([c, a]);
});

test("upsertAlbum inserts + updates by source-provider identity", async () => {
  const t = setup();
  const artistId = await t.mutation(api.mutations.upsertArtist, {
    externalId: "a1",
    provider: "spotify",
    value: artist(),
  });
  const trackId = await t.mutation(api.mutations.upsertTrack, {
    externalId: "t1",
    provider: "spotify",
    value: track(),
  });
  const id = await t.mutation(api.mutations.upsertAlbum, {
    artistIds: [artistId],
    provider: "spotify",
    providerId: "al1",
    releaseDate: "2001",
    title: "Discovery",
    trackCount: 14,
    trackIds: [trackId],
  });
  const album = await t.query(api.queries.getAlbum, { id });
  expect(album?.trackIds).toEqual([trackId]);

  // re-link by provider identity (patch, not a new row)
  const id2 = await t.mutation(api.mutations.upsertAlbum, {
    artistIds: [artistId],
    provider: "spotify",
    providerId: "al1",
    title: "Discovery (Remastered)",
    trackIds: [],
  });
  expect(id2).toBe(id);

  const byProv = await t.query(api.queries.getAlbumByProvider, {
    provider: "spotify",
    providerId: "al1",
  });
  assert(byProv);
  expect(byProv.title).toBe("Discovery (Remastered)");
  expect(byProv.trackIds).toEqual([]);

  await t.mutation(api.mutations.upsertAlbum, {
    artistIds: [artistId],
    membershipComplete: false,
    provider: "spotify",
    providerId: "al1",
    title: "Partial page",
    trackIds: [trackId],
  });
  const preserved = await t.query(api.queries.getAlbum, { id });
  assert(preserved);
  expect(preserved.trackIds).toEqual([trackId]);
  expect(preserved.membershipComplete).toBe(false);

  const partialId = await t.mutation(api.mutations.upsertAlbum, {
    artistIds: [artistId],
    membershipComplete: false,
    provider: "spotify",
    providerId: "partial",
    title: "Partial",
    trackIds: [trackId],
  });
  await t.mutation(api.mutations.upsertAlbum, {
    artistIds: [artistId],
    membershipComplete: false,
    provider: "spotify",
    providerId: "partial",
    title: "Still partial",
    trackIds: [],
  });
  const stillPartial = await t.query(api.queries.getAlbum, { id: partialId });
  assert(stillPartial);
  expect(stillPartial.trackIds).toEqual([trackId]);
  expect(stillPartial.membershipComplete).toBe(false);

  expect(
    await t.query(api.queries.getAlbumByProvider, {
      provider: "deezer",
      providerId: "nope",
    }),
  ).toBeNull();
});

test("searchArtists + searchTracks find by name/title", async () => {
  const t = setup();
  await t.mutation(api.mutations.upsertArtist, {
    externalId: "sp1",
    provider: "spotify",
    value: artist({ name: "Daft Punk" }),
  });
  await t.mutation(api.mutations.upsertTrack, {
    externalId: "t1",
    provider: "spotify",
    value: track({ title: "Harder Better Faster Stronger" }),
  });
  // exercise both the default-limit and explicit-limit branches
  const artists = await t.query(api.queries.searchArtists, {
    limit: 5,
    query: "Daft",
  });
  expect(artists.map((a: { name: string }) => a.name)).toContain("Daft Punk");
  const artistsDefault = await t.query(api.queries.searchArtists, {
    query: "Daft",
  });
  expect(artistsDefault).toHaveLength(1);
  const tracks = await t.query(api.queries.searchTracks, { query: "Harder" });
  expect(tracks).toHaveLength(1);
  const tracksLimited = await t.query(api.queries.searchTracks, {
    limit: 3,
    query: "Harder",
  });
  expect(tracksLimited).toHaveLength(1);
});

test("searchArtists and searchTracks return at most 20 rows by default and at most limit", async () => {
  const t = setup();
  for (const index of Array.from({ length: 25 }).keys()) {
    await t.mutation(api.mutations.upsertArtist, {
      externalId: `z${String(index)}`,
      provider: "deezer",
      value: artist({ name: `Zebra Group ${String(index)}` }),
    });
    await t.mutation(api.mutations.upsertTrack, {
      externalId: `zt${String(index)}`,
      provider: "deezer",
      value: track({
        isrc: `ZEBRA${String(index).padStart(7, "0")}`,
        title: `Zebra Tune ${String(index)}`,
      }),
    });
  }
  expect(
    await t.query(api.queries.searchArtists, { query: "Zebra" }),
  ).toHaveLength(20);
  expect(
    await t.query(api.queries.searchArtists, { limit: 5, query: "Zebra" }),
  ).toHaveLength(5);
  expect(
    await t.query(api.queries.searchTracks, { query: "Zebra" }),
  ).toHaveLength(20);
  expect(
    await t.query(api.queries.searchTracks, { limit: 3, query: "Zebra" }),
  ).toHaveLength(3);
});

test("selectEligible is deterministic per salt and only draws from the first scanLimit rows", async () => {
  const t = setup();
  const ids: string[] = [];
  for (const index of Array.from({ length: 12 }).keys()) {
    ids.push(
      await t.mutation(api.mutations.upsertArtist, {
        externalId: `r${String(index)}`,
        provider: "deezer",
        value: artist({ name: `Rotation ${String(index)}` }),
      }),
    );
  }
  const order = async (salt: string) => {
    const rows = await t.query(api.queries.selectEligible, {
      kind: "artist",
      limit: 12,
      salt,
    });
    return rows.map((row: { _id: string }) => row._id);
  };
  expect(await order("day-a")).toEqual(await order("day-a"));
  expect(await order("day-a")).not.toEqual(await order("day-b"));
  const dayBefore = utcDay();
  const eligible = await t.query(api.queries.selectEligible, {
    kind: "artist",
    limit: 12,
  });
  const byDefault = eligible.map((row: { _id: string }) => row._id);
  const dayAfter = utcDay();
  expect([await order(dayBefore), await order(dayAfter)]).toContainEqual(
    byDefault,
  );
  const scanned = await t.query(api.queries.selectEligible, {
    kind: "artist",
    limit: 12,
    scanLimit: 3,
  });
  expect(scanned.map((row: { _id: string }) => row._id).sort()).toEqual(
    ids.slice(0, 3).sort(),
  );
});

test("selectEligible returns rotated rows, excludes ids, honors salt + scanLimit", async () => {
  const t = setup();
  const ids: string[] = [];
  for (const name of ["A", "B", "C", "D"]) {
    ids.push(
      await t.mutation(api.mutations.upsertArtist, {
        externalId: `sp-${name}`,
        provider: "spotify",
        value: artist({ name }),
      }),
    );
  }
  const picked = await t.query(api.queries.selectEligible, {
    kind: "artist",
    limit: 2,
  });
  expect(picked).toHaveLength(2);

  const firstId = ids[0];
  if (firstId === undefined) throw new Error("expected seeded ids");
  const excluded = await t.query(api.queries.selectEligible, {
    excludeIds: [firstId],
    kind: "artist",
    limit: 10,
    salt: "fixed-seed",
    scanLimit: 100,
  });
  expect(excluded.map((r: { _id: string }) => r._id)).not.toContain(firstId);
  expect(excluded).toHaveLength(3);

  // tracks branch
  await t.mutation(api.mutations.upsertTrack, {
    externalId: "t1",
    provider: "spotify",
    value: track(),
  });
  const tracks = await t.query(api.queries.selectEligible, {
    kind: "track",
    limit: 5,
  });
  expect(tracks).toHaveLength(1);
});
