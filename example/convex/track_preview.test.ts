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

test("getTrackPreview resolves per the field-source policy", async () => {
  const t = setup();
  // same ISRC from two providers -> one unified track, two provenance previews
  await t.mutation(api.mutations.upsertTrack, {
    externalId: "t1",
    provider: "spotify",
    value: {
      artists: [],
      genres: [],
      isrc: "GBDUW0000059",
      previewUrl: "https://sp/prev",
      title: "One More Time",
    },
  });
  await t.mutation(api.mutations.upsertTrack, {
    externalId: "ap1",
    provider: "apple",
    value: {
      artists: [],
      genres: [],
      isrc: "GBDUW0000059",
      previewUrl: "https://ap/prev",
      title: "One More Time",
    },
  });

  // {from} picks that provider's preview
  expect(
    await t.query(api.queries.getTrackPreview, {
      policy: { from: "spotify" },
      provider: "spotify",
      providerId: "t1",
    }),
  ).toBe("https://sp/prev");

  // {prefer} skips absent providers
  expect(
    await t.query(api.queries.getTrackPreview, {
      policy: { prefer: ["wikidata", "apple"] },
      provider: "apple",
      providerId: "ap1",
    }),
  ).toBe("https://ap/prev");

  // no policy -> no canonical preview (previews belong to one provider) -> null
  expect(
    await t.query(api.queries.getTrackPreview, {
      provider: "spotify",
      providerId: "t1",
    }),
  ).toBeNull();

  // unknown provider id -> null
  expect(
    await t.query(api.queries.getTrackPreview, {
      provider: "deezer",
      providerId: "nope",
    }),
  ).toBeNull();
});

test("getTrackPreview returns null when the chosen provider has no preview", async () => {
  const t = setup();
  await t.mutation(api.mutations.upsertTrack, {
    externalId: "t2",
    provider: "spotify",
    value: {
      artists: [],
      genres: [],
      isrc: "GBDUW0000060",
      title: "No Preview",
    },
  });
  expect(
    await t.query(api.queries.getTrackPreview, {
      policy: { from: "spotify" },
      provider: "spotify",
      providerId: "t2",
    }),
  ).toBeNull();
});
