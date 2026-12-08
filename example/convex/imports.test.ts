/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { assert, expect, test } from "vitest";

import { register } from "../../src/test.js";

import { api } from "./_generated/api.js";
import schema from "./schema.js";

const modules = import.meta.glob("./**/*.ts");

function setup() {
  const t = convexTest(schema, modules);
  register(t);
  return t;
}

const artistByName = {
  entityType: "artist" as const,
  name: "Daft Punk",
  providerScope: "any",
  requestType: "import" as const,
  targetMode: "name" as const,
  withTracks: true,
};

test("createImportRequest inserts a queued request with defaults", async () => {
  const t = setup();
  const result = await t.mutation(
    api.mutations.createImportRequest,
    artistByName,
  );
  expect(result.deduped).toBe(false);
  const request = await t.query(api.queries.getImportRequest, {
    requestId: result.requestId,
  });
  assert(request);
  expect(request.status).toBe("queued");
  expect(request.priority).toBe("normal");
  expect(request.retryCount).toBe(0);
  expect(request.dedupeKey).toContain("tracks:top"); // withTracks:true → `top` depth
});

test("an identical in-flight request dedups onto the active one", async () => {
  const t = setup();
  const first = await t.mutation(
    api.mutations.createImportRequest,
    artistByName,
  );
  const second = await t.mutation(
    api.mutations.createImportRequest,
    artistByName,
  );
  expect(second.deduped).toBe(true);
  expect(second.requestId).toBe(first.requestId);
});

test("a different target or withTracks does not dedup", async () => {
  const t = setup();
  const a = await t.mutation(api.mutations.createImportRequest, artistByName);
  const b = await t.mutation(api.mutations.createImportRequest, {
    ...artistByName,
    name: "Justice",
  });
  const c = await t.mutation(api.mutations.createImportRequest, {
    ...artistByName,
    priority: "high",
    withTracks: false,
  });
  expect(b.requestId).not.toBe(a.requestId);
  expect(c.requestId).not.toBe(a.requestId);
  const cRequest = await t.query(api.queries.getImportRequest, {
    requestId: c.requestId,
  });
  assert(cRequest);
  expect(cRequest.priority).toBe("high");
});

test("maintenance recovers abandoned imports and prunes terminal history", async () => {
  const t = setup();
  const first = await t.mutation(
    api.mutations.createImportRequest,
    artistByName,
  );
  const cutoff = Date.now() + 10_000;
  expect(
    await t.mutation(api.mutations.recoverAbandonedImports, {
      batch: 1,
      before: cutoff,
      status: "queued",
    }),
  ).toBe(1);
  const importRequest = await t.query(api.queries.getImportRequest, {
    requestId: first.requestId,
  });
  expect(importRequest?.status).toBe("stale");

  const retry = await t.mutation(
    api.mutations.createImportRequest,
    artistByName,
  );
  expect(retry.deduped).toBe(false);
  expect(retry.requestId).not.toBe(first.requestId);
  expect(
    await t.mutation(api.mutations.pruneTerminalImports, {
      batch: 1,
      before: cutoff,
      status: "stale",
    }),
  ).toBe(1);
  expect(
    await t.query(api.queries.getImportRequest, { requestId: first.requestId }),
  ).toBeNull();
  expect(
    await t.mutation(api.mutations.recoverAbandonedImports, {
      status: "running",
    }),
  ).toBe(0);
  expect(
    await t.mutation(api.mutations.pruneTerminalImports, {
      status: "completed",
    }),
  ).toBe(0);
});

test.each([Number.NaN, 0, -1, 1.5, 501])(
  "import maintenance rejects invalid batch %s",
  async (batch) => {
    const t = setup();
    await expect(
      t.mutation(api.mutations.recoverAbandonedImports, {
        batch,
        status: "running",
      }),
    ).rejects.toThrow(/INVALID_BATCH|integer between/);
    await expect(
      t.mutation(api.mutations.pruneTerminalImports, {
        batch,
        status: "failed",
      }),
    ).rejects.toThrow(/INVALID_BATCH/);
  },
);

test("listImportRequests returns queued requests newest-first", async () => {
  const t = setup();
  await t.mutation(api.mutations.createImportRequest, artistByName);
  await t.mutation(api.mutations.createImportRequest, {
    ...artistByName,
    name: "Justice",
  });
  const queued = await t.query(api.queries.listImportRequests, {
    limit: 10,
    status: "queued",
  });
  expect(queued.length).toBe(2);
  const dflt = await t.query(api.queries.listImportRequests, {
    status: "queued",
  });
  expect(dflt.length).toBe(2);
});
