import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import { internal } from "./_generated/api.js";
import schema from "./schema.js";

const modules = import.meta.glob("./**/*.ts");

test("the auto-import cron schedules no action when no enabled source is due", async () => {
  const t = convexTest(schema, modules);
  expect(await t.mutation(internal.sources.mutations.kickAutoImport, {})).toBe(
    false,
  );
  await t.run(async (ctx) => {
    await ctx.db.insert("sources", {
      by: "name",
      createdAt: 0,
      enabled: false,
      kind: "artist",
      updatedAt: 0,
      value: "Off",
    });
    await ctx.db.insert("sources", {
      by: "name",
      createdAt: 0,
      enabled: true,
      kind: "artist",
      lastImportedAt: Date.now(),
      updatedAt: 0,
      value: "Done",
    });
  });
  expect(await t.mutation(internal.sources.mutations.kickAutoImport, {})).toBe(
    false,
  );
  expect(
    await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect()),
  ).toEqual([]);
});

test("the auto-import cron schedules one action when a source is due", async () => {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    await ctx.db.insert("sources", {
      by: "name",
      createdAt: 0,
      enabled: true,
      kind: "artist",
      updatedAt: 0,
      value: "New",
    });
  });
  expect(await t.mutation(internal.sources.mutations.kickAutoImport, {})).toBe(
    true,
  );
  const scheduled = await t.run((ctx) =>
    ctx.db.system.query("_scheduled_functions").collect(),
  );
  expect(scheduled).toHaveLength(1);
  expect(scheduled[0]?.name).toContain("runAutoImport");
});
