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

test("addSource defaults enabled, listSources filters, setSourceEnabled toggles, removeSource deletes", async () => {
  const t = setup();
  const a = await t.mutation(api.mutations.addSource, {
    by: "name",
    kind: "artist",
    value: "Daft Punk",
    withTracks: true,
  });
  const b = await t.mutation(api.mutations.addSource, {
    by: "providerId",
    enabled: false,
    kind: "playlist",
    provider: "spotify",
    value: "pl1",
  });

  const all = await t.query(api.queries.listSources, {});
  expect(all).toHaveLength(2);

  const enabled = await t.query(api.queries.listSources, {
    enabledOnly: true,
    limit: 10,
  });
  expect(enabled.map((s: { value: string }) => s.value)).toEqual(["Daft Punk"]);

  await t.mutation(api.mutations.setSourceEnabled, {
    enabled: true,
    sourceId: b,
  });
  expect(
    await t.query(api.queries.listSources, { enabledOnly: true }),
  ).toHaveLength(2);

  await t.mutation(api.mutations.removeSource, { sourceId: a });
  expect(await t.query(api.queries.listSources, {})).toHaveLength(1);
});
