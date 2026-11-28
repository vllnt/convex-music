import { describe, expect, it } from "vitest";
import crons from "./crons.js";

describe("crons", () => {
  it("registers every documented job with its interval, target and args", () => {
    const jobs = Object.fromEntries(
      Object.entries(crons.crons).map(([id, job]) => [
        id,
        {
          schedule: job.schedule,
          name: job.name,
          args: job.args,
        },
      ]),
    );
    expect(jobs).toEqual({
      "music:reconcile-cache-stats": { schedule: { type: "interval", hours: 1 }, name: "mutations:reconcileCacheStats", args: [{}] },
      "music:prune-expired-cache": { schedule: { type: "interval", hours: 1 }, name: "mutations:pruneExpired", args: [{}] },
      "music:mark-stale-artists": { schedule: { type: "interval", hours: 24 }, name: "sync/mutations:markStale", args: [{ kind: "artist" }] },
      "music:mark-stale-tracks": { schedule: { type: "interval", hours: 24 }, name: "sync/mutations:markStale", args: [{ kind: "track" }] },
      "music:auto-import": { schedule: { type: "interval", hours: 1 }, name: "sources/mutations:kickAutoImport", args: [{}] },
      "music:refresh-artists": { schedule: { type: "interval", hours: 6 }, name: "sources/actions:runRefresh", args: [{ kind: "artist" }] },
      "music:refresh-tracks": { schedule: { type: "interval", hours: 6 }, name: "sources/actions:runRefresh", args: [{ kind: "track" }] },
      "music:recover-artists": { schedule: { type: "interval", hours: 1 }, name: "sync/mutations:recoverStuckSyncs", args: [{ kind: "artist" }] },
      "music:recover-tracks": { schedule: { type: "interval", hours: 1 }, name: "sync/mutations:recoverStuckSyncs", args: [{ kind: "track" }] },
      "music:recover-imports-queued": { schedule: { type: "interval", hours: 1 }, name: "imports/mutations:recoverAbandoned", args: [{ status: "queued" }] },
      "music:recover-imports-claimed": { schedule: { type: "interval", hours: 1 }, name: "imports/mutations:recoverAbandoned", args: [{ status: "claimed" }] },
      "music:recover-imports-running": { schedule: { type: "interval", hours: 1 }, name: "imports/mutations:recoverAbandoned", args: [{ status: "running" }] },
      "music:recover-imports-retry_waiting": { schedule: { type: "interval", hours: 1 }, name: "imports/mutations:recoverAbandoned", args: [{ status: "retry_waiting" }] },
      "music:prune-imports-completed": { schedule: { type: "interval", hours: 24 }, name: "imports/mutations:pruneTerminal", args: [{ status: "completed" }] },
      "music:prune-imports-failed": { schedule: { type: "interval", hours: 24 }, name: "imports/mutations:pruneTerminal", args: [{ status: "failed" }] },
      "music:prune-imports-canceled": { schedule: { type: "interval", hours: 24 }, name: "imports/mutations:pruneTerminal", args: [{ status: "canceled" }] },
      "music:prune-imports-stale": { schedule: { type: "interval", hours: 24 }, name: "imports/mutations:pruneTerminal", args: [{ status: "stale" }] },
    });
  });
});
