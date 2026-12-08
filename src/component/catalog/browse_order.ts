const FNV_32_OFFSET = 2_166_136_261;
const FNV_32_PRIME = 16_777_619;

/** The UTC day bucket (`YYYY-MM-DD`) for a timestamp. */
export function utcDateBucket(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/** FNV-1a hash of `dateBucket:id` as an unsigned 32-bit int. */
export function dailyRotationHash(dateBucket: string, id: string): number {
  let hash = FNV_32_OFFSET;
  // `split("")` yields UTF-16 code units, the units this hash is defined over.
  for (const unit of `${dateBucket}:${id}`.split("")) {
    // eslint-disable-next-line unicorn/prefer-code-point -- the hash is defined over UTF-16 code units; codePointAt would change it for non-BMP ids
    hash ^= unit.charCodeAt(0);
    hash = Math.imul(hash, FNV_32_PRIME);
  }
  return hash >>> 0;
}

/**
 * Order items by their daily-rotation hash (ascending). Stable within a UTC day,
 * rotates daily. Equal hashes (astronomically rare for distinct ids) keep input
 * order via the stable sort.
 *
 * @param items - rows carrying a string `_id`.
 * @param dateBucket - the UTC day bucket (see {@link utcDateBucket}).
 */
export function orderByDailyRotation<T extends { _id: string }>(
  items: readonly T[],
  dateBucket: string,
): T[] {
  return items
    .map((item) => ({ item, key: dailyRotationHash(dateBucket, item._id) }))
    .sort((a, b) => a.key - b.key)
    .map((entry) => entry.item);
}
