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
