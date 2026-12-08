/** Status codes worth retrying: rate-limit + transient overload. */
const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([
  429, 500, 502, 503, 504, 529,
]);

/** Tunable retry/timeout policy for a provider call. */
export type RetryConfig = {
  /** Random jitter added to each wait, in ms (`0..jitterMs`). */
  jitterMs: number;
  /** Max total attempts before giving up. */
  maxAttempts: number;
  /** Upper bound on any single backoff wait, in ms. */
  maxWaitMs: number;
  /** Per-request timeout before aborting, in ms. */
  timeoutMs: number;
};

export const DEFAULT_RETRY_CONFIG: RetryConfig = {
  jitterMs: 250,
  maxAttempts: 6,
  maxWaitMs: 60_000,
  timeoutMs: 15_000,
};

/** Injectable side-effects so the retry loop is deterministic under test. */
export type FetchDeps = {
  /** The `fetch` implementation to call. */
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** RNG in `[0, 1)` for jitter. */
  random: () => number;
  /** Sleep helper for backoff waits. */
  sleep: (ms: number) => Promise<void>;
};

/** Default deps bound to the runtime's real `fetch`, timer, and RNG. */
export const defaultFetchDeps: FetchDeps = {
  fetch: (url, init) => globalThis.fetch(url, init),
  random: () => Math.random(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** A non-2xx provider response that is non-retryable or survived all retries. */
export class ProviderHttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
    readonly provider: string,
  ) {
    super(`${provider} API error ${status}: ${body.slice(0, 256)}`);
    this.name = "ProviderHttpError";
  }
}

/** A request that exceeded the per-attempt timeout (retried like an overload). */
export class ProviderTimeoutError extends Error {
  constructor(
    readonly provider: string,
    readonly timeoutMs: number,
  ) {
    super(`${provider} API timeout after ${timeoutMs}ms`);
    this.name = "ProviderTimeoutError";
  }
}

/** Parse a `Retry-After` header (delta-seconds or HTTP-date) to ms, or undefined. */
function parseRetryAfterMs(
  header: null | string,
  now: number,
): number | undefined {
  if (header === null) return undefined;
  const seconds = Number(header);
  if (!Number.isNaN(seconds)) return Math.max(0, Math.floor(seconds * 1000));
  const dateMs = Date.parse(header);
  return Number.isNaN(dateMs) ? undefined : Math.max(0, dateMs - now);
}

/** Capped exponential backoff for a 1-based attempt, before jitter. */
function backoffMs(attempt: number, cfg: RetryConfig): number {
  return Math.min(cfg.maxWaitMs, 2 ** (attempt - 1) * 1000);
}

/**
 * URL query parameters as ordered `[name, value]` pairs: the order is the
 * request URL's, so it stays as written.
 */
export type QueryPairs = readonly (readonly [string, string])[];

/** Options for {@link fetchJson}. */
export type FetchOptions = {
  /** Injectable fetch/sleep/random (defaults to the runtime). */
  deps?: FetchDeps;
  /** Fetch init (headers, method); `signal` is managed internally. */
  init?: RequestInit;
  /** Retry/timeout policy. */
  retry?: RetryConfig;
};

/** One provider request with its resolved options. */
type FetchCall = {
  cfg: RetryConfig;
  deps: FetchDeps;
  init: RequestInit;
  provider: string;
  url: string;
};

/** What one attempt returned: a parsed 2xx body, a timeout, or another status. */
type Attempt =
  | { body: string; kind: "http"; response: Response }
  | { kind: "ok"; value: unknown }
  | { kind: "timeout" };

/** Wait for a retryable attempt: `Retry-After` (or backoff) + jitter, capped. */
function nextWaitMs(
  call: FetchCall,
  attempt: number,
  retryAfterMs?: number,
): number {
  const base = retryAfterMs ?? backoffMs(attempt, call.cfg);
  const jitter = Math.floor(call.deps.random() * call.cfg.jitterMs);
  return Math.min(call.cfg.maxWaitMs, base + jitter);
}

/** Make one request under the per-attempt timeout. */
async function fetchOnce(call: FetchCall): Promise<Attempt> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort();
  }, call.cfg.timeoutMs);
  try {
    const response = await call.deps.fetch(call.url, {
      ...call.init,
      signal: controller.signal,
    });
    if (response.ok) return { kind: "ok", value: await response.json() };
    // Read the body under the SAME timeout: a provider that sends headers fast
    // then stalls the stream is aborted too, as well as the headers wait.
    return { body: await response.text(), kind: "http", response };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      return { kind: "timeout" };
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

/** Run attempt number `attempt`; on a retryable failure, wait and run the next. */
async function attemptFetch(
  call: FetchCall,
  attempt: number,
): Promise<unknown> {
  const outcome = await fetchOnce(call);
  if (outcome.kind === "ok") return outcome.value;
  const isLast = attempt >= call.cfg.maxAttempts;
  if (outcome.kind === "timeout") {
    if (isLast)
      throw new ProviderTimeoutError(call.provider, call.cfg.timeoutMs);
    await call.deps.sleep(nextWaitMs(call, attempt));
    return await attemptFetch(call, attempt + 1);
  }
  const { body, response } = outcome;
  if (isLast || !RETRYABLE_STATUSES.has(response.status)) {
    throw new ProviderHttpError(response.status, body, call.provider);
  }
  const retryAfter = parseRetryAfterMs(
    response.headers.get("Retry-After"),
    Date.now(),
  );
  await call.deps.sleep(nextWaitMs(call, attempt, retryAfter));
  return await attemptFetch(call, attempt + 1);
}

/**
 * Fetch JSON from a provider with timeout + bounded retries. Resolves the parsed
 * body on a 2xx; throws {@link ProviderHttpError} on a non-retryable or
 * retry-exhausted response, or {@link ProviderTimeoutError} if every attempt
 * timed out.
 *
 * @param provider - provider id, for error messages.
 * @param url - the absolute request URL (query already encoded).
 * @param options - fetch init, retry policy and injectable deps.
 */
export async function fetchJson<T>(
  provider: string,
  url: string,
  options: FetchOptions = {},
): Promise<T> {
  const value = await attemptFetch(
    {
      cfg: options.retry ?? DEFAULT_RETRY_CONFIG,
      deps: options.deps ?? defaultFetchDeps,
      init: options.init ?? {},
      provider,
      url,
    },
    1,
  );
  return value as T;
}

export async function mapWithConcurrency<T, TResult>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<TResult>,
): Promise<TResult[]> {
  if (limit <= 0)
    throw new Error(`Concurrency limit must be > 0, got ${limit}`);
  const results: TResult[] = [];
  const shared = items.entries();
  async function worker(): Promise<void> {
    for (const [index, item] of shared) {
      results[index] = await task(item, index);
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () =>
    worker(),
  );
  await Promise.all(workers);
  return results;
}

/** Split `items` into consecutive chunks of at most `size` items. */
export function chunked<TItem>(
  items: readonly TItem[],
  size: number,
): TItem[][] {
  return Array.from(
    { length: Math.ceil(items.length / size) },
    (_unused, index) => items.slice(index * size, (index + 1) * size),
  );
}
