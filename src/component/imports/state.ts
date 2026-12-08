/** The lifecycle states of an import request. */
export const IMPORT_STATUS = {
  canceled: "canceled",
  claimed: "claimed",
  completed: "completed",
  failed: "failed",
  queued: "queued",
  retryWaiting: "retry_waiting",
  running: "running",
  stale: "stale",
} as const;

/** An import request status. */
export type ImportStatus = (typeof IMPORT_STATUS)[keyof typeof IMPORT_STATUS];

/** Statuses an in-flight request occupies — dedup collapses only against these. */
export const ACTIVE_STATUSES: readonly ImportStatus[] = [
  "queued",
  "claimed",
  "running",
  "retry_waiting",
];

/** Allowed transitions out of each status. */
const TRANSITIONS: Record<ImportStatus, readonly ImportStatus[]> = {
  canceled: [],
  claimed: ["running", "canceled", "failed"],
  completed: [],
  failed: ["queued"],
  queued: ["claimed", "canceled"],
  // eslint-disable-next-line @typescript-eslint/naming-convention -- stored status value
  retry_waiting: ["claimed", "canceled", "failed", "stale"],
  running: ["completed", "retry_waiting", "failed", "stale", "canceled"],
  stale: ["queued"],
};

/** Whether a status is one an in-flight request occupies. */
export function isActive(status: ImportStatus): boolean {
  return ACTIVE_STATUSES.includes(status);
}

/** Whether `from → to` is a legal transition. */
export function canTransition(from: ImportStatus, to: ImportStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Assert a legal transition, throwing on an illegal one. */
export function assertTransition(from: ImportStatus, to: ImportStatus): void {
  if (!canTransition(from, to)) {
    throw new Error(`Invalid import transition: ${from} -> ${to}`);
  }
}

/** Per-request retry backoff: `2 × [15s, 60s]` then `stale`. */
export const IMPORT_RETRY_DELAYS_MS: readonly number[] = [15_000, 60_000];

/** Max automatic retries before a request goes `stale`. */
export const MAX_IMPORT_RETRIES = 2;

/** Backoff before the next retry, by prior retry count (last value past the end). */
export function importRetryDelayMs(retryCount: number): number {
  return IMPORT_RETRY_DELAYS_MS[retryCount] ?? 60_000;
}

/** Whether another retry is within budget. */
export function shouldRetry(retryCount: number): boolean {
  return retryCount < MAX_IMPORT_RETRIES;
}
