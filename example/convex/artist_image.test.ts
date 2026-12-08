/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import { register } from "../../src/test.js";

import { api } from "./_generated/api.js";
import schema from "./schema.js";

const modules = import.meta.glob("./**/*.ts");

function setup() {
  const t = convexTest(schema, modules);
  register(t);
  return t;
}

test("getArtistImage resolves per the field-source policy", async () => {
  const t = setup();
  await t.mutation(api.mutations.upsertArtist, {
    externalId: "a1",
    provider: "spotify",
    value: { genres: [], imageUrl: "https://sp/img", name: "Daft Punk" },
  });
  await t.mutation(api.mutations.upsertArtist, {
    externalId: "ap1",
    provider: "apple",
    value: { genres: [], imageUrl: "https://ap/img", name: "Daft Punk" },
  });

  // {from} picks that provider's image
  expect(
    await t.query(api.queries.getArtistImage, {
      policy: { from: "spotify" },
      provider: "spotify",
      providerId: "a1",
    }),
  ).toBe("https://sp/img");

  // {prefer} skips absent providers
  expect(
    await t.query(api.queries.getArtistImage, {
      policy: { prefer: ["wikidata", "apple"] },
      provider: "spotify",
      providerId: "a1",
    }),
  ).toBe("https://ap/img");

  // no policy -> canonical image (last writer = apple)
  expect(
    await t.query(api.queries.getArtistImage, {
      provider: "spotify",
      providerId: "a1",
    }),
  ).toBe("https://ap/img");

  // unknown provider id -> null
  expect(
    await t.query(api.queries.getArtistImage, {
      provider: "deezer",
      providerId: "nope",
    }),
  ).toBeNull();
});

test("getArtistImage returns null when no image is available", async () => {
  const t = setup();
  await t.mutation(api.mutations.upsertArtist, {
    externalId: "a2",
    provider: "spotify",
    value: { genres: [], name: "Imageless" },
  });
  expect(
    await t.query(api.queries.getArtistImage, {
      policy: { from: "spotify" },
      provider: "spotify",
      providerId: "a2",
    }),
  ).toBeNull();
});
