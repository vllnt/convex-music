import { ConvexError } from "convex/values";

/** Reject empty strings for identifiers a caller must supply (mutations only). */
export function assertNonEmpty(value: string, name: string): void {
  if (value.length === 0) {
    throw new ConvexError({
      code: "INVALID_ARGUMENT",
      message: `${name} must not be empty`,
    });
  }
}

/**
 * Reject `limit` values that are not integers of at least `min` (NaN, negative,
 * fractional, and 0 unless `min` is 0). `min` is 1 by default; the list queries
 * pass 0 because a limit of 0 has always returned an empty page there.
 */
export function assertLimit(
  value: number | undefined,
  name = "limit",
  min: 0 | 1 = 1,
): void {
  if (value !== undefined && !(Number.isInteger(value) && value >= min)) {
    throw new ConvexError({
      code: "INVALID_LIMIT",
      message: `${name} must be a ${min === 1 ? "positive" : "non-negative"} integer`,
    });
  }
}

/** Reject token counts that are not positive integers, or exceed `max`. */
export function assertCount(value: number, max: number): void {
  if (!(Number.isInteger(value) && value >= 1)) {
    throw new ConvexError({
      code: "INVALID_COUNT",
      message: "count must be a positive integer",
    });
  }
  if (value > max) {
    throw new ConvexError({
      code: "INVALID_COUNT",
      message: `count must be at most ${String(max)}, the budget's hourly capacity`,
    });
  }
}

/**
 * Reject a non-finite `ttlMs` (NaN would store an unsweepable, never-fresh `expiresAt`).
 * Zero and negative values stay valid: they write an already-expired entry.
 */
export function assertTtl(value: number | undefined): void {
  if (value !== undefined && !Number.isFinite(value)) {
    throw new ConvexError({
      code: "INVALID_TTL",
      message: "ttlMs must be a finite number of milliseconds",
    });
  }
}

/** Reject a source `cadenceMs` that is not a positive finite number. */
export function assertCadence(value: number | undefined): void {
  if (value !== undefined && !(Number.isFinite(value) && value > 0)) {
    throw new ConvexError({
      code: "INVALID_CADENCE",
      message: "cadenceMs must be a positive finite number of milliseconds",
    });
  }
}
