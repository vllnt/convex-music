/// <reference types="vite/client" />
import { register as registerActionCache } from "@convex-dev/action-cache/test";
import { register as registerRateLimiter } from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import { api } from "./_generated/api.js";
import schema from "./schema.js";
import { SOURCE_TARGETS, sourceTarget } from "./sources/mutations.js";

const modules = import.meta.glob("./**/*.ts");

test("sourceTarget accepts exactly the listed targets", () => {
  expect(SOURCE_TARGETS).toEqual([
    "artist:name",
    "artist:providerId",
    "track:providerId",
    "playlist:providerId",
    "album:providerId",
  ]);
  expect(sourceTarget("artist", "name")).toBe("artist:name");
  expect(sourceTarget("album", "providerId")).toBe("album:providerId");
  expect(sourceTarget("artist", "isrc")).toBeNull();
  expect(sourceTarget("playlist", "url")).toBeNull();
});

test("the sweep skips an unsupported source stored before addSource checked it", async () => {
  const t = convexTest(schema, modules);
  registerActionCache(t, "actionCache");
  registerRateLimiter(t, "rateLimiter");
  await t.run(async (ctx) => {
    await ctx.db.insert("sources", {
      by: "isrc",
      createdAt: 0,
      enabled: true,
      kind: "artist",
      provider: "spotify",
      updatedAt: 0,
      value: "legacy",
    });
  });

  expect(
    await t.action(api.sources.actions.runAutoImport, { now: 1000 }),
  ).toEqual({
    imported: 0,
    skipped: 1,
  });
});
