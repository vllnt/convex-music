import { describe, expect, it } from "vitest";

import crons from "./crons.js";

describe("crons", () => {
  it("registers every documented job with its interval, target and args", () => {
    const jobs = Object.fromEntries(
      Object.entries(crons.crons).map(([id, job]) => [
        id,
        {
          args: job.args,
          name: job.name,
          schedule: job.schedule,
        },
      ]),
    );
    expect(jobs).toEqual({
      "music:auto-import": {
        args: [{}],
        name: "sources/mutations:kickAutoImport",
        schedule: { hours: 1, type: "interval" },
      },
      "music:mark-stale-artists": {
        args: [{ kind: "artist" }],
        name: "sync/mutations:markStale",
        schedule: { hours: 24, type: "interval" },
      },
      "music:mark-stale-tracks": {
        args: [{ kind: "track" }],
        name: "sync/mutations:markStale",
        schedule: { hours: 24, type: "interval" },
      },
      "music:prune-expired-cache": {
        args: [{}],
        name: "mutations:pruneExpired",
        schedule: { hours: 1, type: "interval" },
      },
      "music:prune-imports-canceled": {
        args: [{ status: "canceled" }],
        name: "imports/mutations:pruneTerminal",
        schedule: { hours: 24, type: "interval" },
      },
      "music:prune-imports-completed": {
        args: [{ status: "completed" }],
        name: "imports/mutations:pruneTerminal",
        schedule: { hours: 24, type: "interval" },
      },
      "music:prune-imports-failed": {
        args: [{ status: "failed" }],
        name: "imports/mutations:pruneTerminal",
        schedule: { hours: 24, type: "interval" },
      },
      "music:prune-imports-stale": {
        args: [{ status: "stale" }],
        name: "imports/mutations:pruneTerminal",
        schedule: { hours: 24, type: "interval" },
      },
      "music:reconcile-cache-stats": {
        args: [{}],
        name: "mutations:reconcileCacheStats",
        schedule: { hours: 1, type: "interval" },
      },
      "music:recover-artists": {
        args: [{ kind: "artist" }],
        name: "sync/mutations:recoverStuckSyncs",
        schedule: { hours: 1, type: "interval" },
      },
      "music:recover-imports-claimed": {
        args: [{ status: "claimed" }],
        name: "imports/mutations:recoverAbandoned",
        schedule: { hours: 1, type: "interval" },
      },
      "music:recover-imports-queued": {
        args: [{ status: "queued" }],
        name: "imports/mutations:recoverAbandoned",
        schedule: { hours: 1, type: "interval" },
      },
      "music:recover-imports-retry_waiting": {
        args: [{ status: "retry_waiting" }],
        name: "imports/mutations:recoverAbandoned",
        schedule: { hours: 1, type: "interval" },
      },
      "music:recover-imports-running": {
        args: [{ status: "running" }],
        name: "imports/mutations:recoverAbandoned",
        schedule: { hours: 1, type: "interval" },
      },
      "music:recover-tracks": {
        args: [{ kind: "track" }],
        name: "sync/mutations:recoverStuckSyncs",
        schedule: { hours: 1, type: "interval" },
      },
      "music:refresh-artists": {
        args: [{ kind: "artist" }],
        name: "sources/actions:runRefresh",
        schedule: { hours: 6, type: "interval" },
      },
      "music:refresh-tracks": {
        args: [{ kind: "track" }],
        name: "sources/actions:runRefresh",
        schedule: { hours: 6, type: "interval" },
      },
    });
  });
});
