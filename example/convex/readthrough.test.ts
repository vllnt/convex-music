/// <reference types="vite/client" />
import type { GenericSchema, SchemaDefinition } from "convex/server";
import { convexTest, type TestConvex } from "convex-test";
import { afterEach, assert, beforeAll, expect, test, vi } from "vitest";

import { register } from "../../src/test.js";

import { api } from "./_generated/api.js";
import schema from "./schema.js";

const modules = import.meta.glob("./**/*.ts");

type T = TestConvex<SchemaDefinition<GenericSchema, boolean>>;

function setup(): T {
  const t = convexTest(schema, modules);
  register(t);
  return t;
}

type Route = {
  body: unknown;
  match: RegExp;
  status?: number;
};

function stubFetch(routes: Route[]): void {
  vi.stubGlobal("fetch", (url: string | URL): Promise<Response> => {
    const target = String(url);
    const route = routes.find((r) => r.match.test(target));
    if (route === undefined) {
      return Promise.resolve(
        new Response(`no route: ${target}`, { status: 404 }),
      );
    }
    return Promise.resolve(
      new Response(JSON.stringify(route.body), {
        headers: { "content-type": "application/json" },
        status: route.status ?? 200,
      }),
    );
  });
}

const SPOTIFY_TOKEN: Route = {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
  body: { access_token: "tok", expires_in: 3600, token_type: "Bearer" },
  match: /accounts\.spotify\.com\/api\/token/,
};

let applePem: string;

async function generatePem(): Promise<string> {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const pkcs8 = new Uint8Array(
    await crypto.subtle.exportKey("pkcs8", pair.privateKey),
  );
  let binary = "";
  for (const byte of pkcs8) binary += String.fromCodePoint(byte);
  const lines =
    btoa(binary)
      .match(/.{1,64}/g)
      ?.join("\n") ?? "";
  return `-----BEGIN PRIVATE KEY-----\n${lines}\n-----END PRIVATE KEY-----\n`;
}

async function configureCreds(t: T): Promise<void> {
  await t.mutation(api.mutations.configure, {
    provider: "spotify",
    secrets: { clientId: "id", clientSecret: "secret" },
  });
  await t.mutation(api.mutations.configure, {
    provider: "apple",
    secrets: {
      issuer: "TEAM123456",
      keyId: "KEY7890AB",
      privateKeyPem: applePem,
    },
  });
}

beforeAll(async () => {
  applePem = await generatePem();
});

afterEach(() => vi.unstubAllGlobals());

test("configure is an upsert (insert then patch)", async () => {
  const t = setup();
  await t.mutation(api.mutations.configure, {
    provider: "spotify",
    secrets: { clientId: "old", clientSecret: "x" },
  });
  await t.mutation(api.mutations.configure, {
    provider: "spotify",
    secrets: { clientId: "new", clientSecret: "y" },
  });
  stubFetch([
    SPOTIFY_TOKEN,
    { body: { genres: [], id: "a1", name: "A" }, match: /\/v1\/artists\/a1$/ },
  ]);
  // a second provider config row exercises insert again
  await t.mutation(api.mutations.configure, {
    provider: "apple",
    secrets: { issuer: "T", keyId: "K", privateKeyPem: applePem },
  });
  const artist = await t.action(api.actions.fetchArtist, {
    externalId: "a1",
    provider: "spotify",
  });
  expect(artist?.name).toBe("A");
});

test("fetchArtist: cache-miss fetches + promotes; cache-hit + force re-fetch", async () => {
  const t = setup();
  await configureCreds(t);
  let artistCalls = 0;
  stubFetch([
    SPOTIFY_TOKEN,
    {
      get body() {
        artistCalls += 1;
        return {
          genres: ["house"],
          id: "a1",
          name: "Daft Punk",
          popularity: 80,
        };
      },
      match: /\/v1\/artists\/a1$/,
    },
  ]);
  const first = await t.action(api.actions.fetchArtist, {
    externalId: "a1",
    provider: "spotify",
  });
  expect(first?.name).toBe("Daft Punk");
  expect(artistCalls).toBe(1);

  const hit = await t.action(api.actions.fetchArtist, {
    externalId: "a1",
    provider: "spotify",
  });
  expect(hit?.name).toBe("Daft Punk");
  expect(artistCalls).toBe(1);

  await t.action(api.actions.fetchArtist, {
    externalId: "a1",
    force: true,
    provider: "spotify",
  });
  expect(artistCalls).toBe(2);
});

test("fetchTrack (spotify): promotes the track + its credited artist", async () => {
  const t = setup();
  await configureCreds(t);
  stubFetch([
    SPOTIFY_TOKEN,
    {
      body: {
        artists: [{ id: "sa1", name: "Daft Punk" }],
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
        duration_ms: 320_000,
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
        external_ids: { isrc: "GBDUW0000059" },
        id: "t1",
        name: "One More Time",
      },
      match: /\/v1\/tracks\/t1/,
    },
  ]);
  const track = await t.action(api.actions.fetchTrack, {
    externalId: "t1",
    provider: "spotify",
  });
  expect(track?.isrc).toBe("GBDUW0000059");
  expect(track?.artistIds).toHaveLength(1);

  await t.action(api.actions.fetchTrack, {
    externalId: "t1",
    provider: "spotify",
  });
  await t.action(api.actions.fetchTrack, {
    externalId: "t1",
    force: true,
    provider: "spotify",
  });
});

test("fetchTrack (apple): a song with no artist relationship promotes no artists", async () => {
  const t = setup();
  await configureCreds(t);
  stubFetch([
    {
      body: {
        data: [
          {
            attributes: {
              artistName: "Solo",
              isrc: "USAPPLE00001",
              name: "Apple Song",
            },
            id: "s1",
            type: "songs",
          },
        ],
      },
      match: /\/catalog\/us\/songs\/s1/,
    },
  ]);
  const track = await t.action(api.actions.fetchTrack, {
    externalId: "s1",
    provider: "apple",
  });
  expect(track?.isrc).toBe("USAPPLE00001");
  expect(track?.artistIds).toHaveLength(0);
});

test("search returns normalized artist + track hits", async () => {
  const t = setup();
  await configureCreds(t);
  stubFetch([
    SPOTIFY_TOKEN,
    {
      body: {
        artists: { items: [{ genres: [], id: "a1", name: "Daft Punk" }] },
      },
      match: /\/v1\/search\?.*type=artist/,
    },
    {
      body: {
        tracks: {
          items: [
            { artists: [{ id: "a", name: "X" }], id: "t1", name: "Get Lucky" },
          ],
        },
      },
      match: /\/v1\/search\?.*type=track/,
    },
  ]);
  const artists = await t.action(api.actions.search, {
    provider: "spotify",
    query: "daft",
    type: "artist",
  });
  expect(artists[0]).toMatchObject({ externalId: "a1", type: "artist" });
  const tracks = await t.action(api.actions.search, {
    provider: "spotify",
    query: "lucky",
    type: "track",
  });
  expect(tracks[0]?.type).toBe("track");
});

test("resolveByIsrc: catalog hit returns without searching", async () => {
  const t = setup();
  await configureCreds(t);
  await t.mutation(api.mutations.upsertTrack, {
    externalId: "t1",
    provider: "spotify",
    value: {
      artists: [{ name: "X" }],
      genres: [],
      isrc: "GBDUW0000059",
      title: "Cached",
    },
  });
  // no fetch stub: a catalog hit must not hit the network
  vi.stubGlobal("fetch", () => Promise.reject(new Error("should not fetch")));
  const track = await t.action(api.actions.resolveByIsrc, {
    isrc: "GBDUW0000059",
    provider: "spotify",
  });
  assert(track);
  expect(track.title).toBe("Cached");
});

test("resolveByIsrc: cross-provider miss searches + promotes", async () => {
  const t = setup();
  await configureCreds(t);
  stubFetch([
    SPOTIFY_TOKEN,
    {
      body: {
        tracks: {
          items: [
            {
              artists: [{ id: "a1", name: "X" }],
              // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
              external_ids: { isrc: "USNEW0000001" },
              id: "t9",
              name: "Resolved",
            },
          ],
        },
      },
      match: /\/v1\/search\?.*q=isrc/,
    },
  ]);
  const track = await t.action(api.actions.resolveByIsrc, {
    isrc: "USNEW0000001",
    provider: "spotify",
  });
  assert(track);
  expect(track.title).toBe("Resolved");
});

test("resolveByIsrc: no provider has it -> null", async () => {
  const t = setup();
  await configureCreds(t);
  stubFetch([
    SPOTIFY_TOKEN,
    { body: { tracks: { items: [] } }, match: /\/v1\/search\?.*q=isrc/ },
  ]);
  expect(
    await t.action(api.actions.resolveByIsrc, {
      isrc: "USNONE0000001",
      provider: "spotify",
    }),
  ).toBeNull();
});

test("fetchArtist via MusicBrainz (no-auth) merges artist facts", async () => {
  const t = setup();
  // MusicBrainz needs no credentials — no configure()
  stubFetch([
    {
      body: {
        country: "FR",
        gender: null,
        id: "mb1",
        "life-span": { begin: "1993" },
        name: "Daft Punk",
        type: "Group",
      },
      match: /musicbrainz\.org\/ws\/2\/artist\/mb1/,
    },
  ]);
  const artist = await t.action(api.actions.fetchArtist, {
    externalId: "mb1",
    provider: "musicbrainz",
  });
  assert(artist);
  expect(artist.country).toBe("FR");
  expect(artist.members).toBe("group");
  expect(artist.debutYear).toBe(1993);
});

test("an unconfigured provider rejects", async () => {
  const t = setup();
  stubFetch([SPOTIFY_TOKEN]);
  await expect(
    t.action(api.actions.fetchArtist, {
      externalId: "a1",
      provider: "spotify",
    }),
  ).rejects.toThrow(/No credentials configured/);
});

test("fetchTrack, search and resolveByIsrc reject an unconfigured provider", async () => {
  const t = setup();
  stubFetch([SPOTIFY_TOKEN]);
  await expect(
    t.action(api.actions.fetchTrack, { externalId: "t1", provider: "apple" }),
  ).rejects.toThrow(/No credentials configured for provider "apple"/);
  await expect(
    t.action(api.actions.search, {
      provider: "apple",
      query: "x",
      type: "artist",
    }),
  ).rejects.toThrow(/No credentials configured for provider "apple"/);
  await expect(
    t.action(api.actions.resolveByIsrc, {
      isrc: "USNONE0000001",
      provider: "spotify",
    }),
  ).rejects.toThrow(/No credentials configured for provider "spotify"/);
});

test("a missing credential field rejects", async () => {
  const t = setup();
  await t.mutation(api.mutations.configure, {
    provider: "spotify",
    secrets: { clientId: "id" }, // clientSecret missing
  });
  stubFetch([SPOTIFY_TOKEN]);
  await expect(
    t.action(api.actions.fetchArtist, {
      externalId: "a1",
      provider: "spotify",
    }),
  ).rejects.toThrow(/Missing required credential/);
});
