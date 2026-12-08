/** Shared constants + types used by both `client/` and `component/`. */

/**
 * Music data providers the catalog can combine. Opaque to the host — adding a
 * provider never changes the public API, only which adapter fills the cache.
 */
export const PROVIDER = {
  apple: "apple",
  deezer: "deezer",
  musicbrainz: "musicbrainz",
  spotify: "spotify",
  wikidata: "wikidata",
} as const;

/** A supported provider id. */
export type Provider = (typeof PROVIDER)[keyof typeof PROVIDER];

/** The catalog entities the component caches. */
export const ENTITY_KIND = {
  album: "album",
  artist: "artist",
  track: "track",
} as const;

/** A cached entity kind. */
export type EntityKind = (typeof ENTITY_KIND)[keyof typeof ENTITY_KIND];

/**
 * Sentinel `expiresAt` for an entry with no TTL. A real timestamp (not
 * `undefined`) so the `by_expiry` index never sweeps a never-expiring row.
 */
export const NEVER_EXPIRES = Number.MAX_SAFE_INTEGER;

/**
 * `T` with every property that can be `undefined` made optional instead: the
 * shape `exactOptionalPropertyTypes` expects for Convex args and rows.
 */
export type DefinedProps<T> = {
  [K in keyof T as undefined extends T[K] ? never : K]: T[K];
} & {
  [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<
    T[K],
    undefined
  >;
};

/** A copy of `value` without its `undefined` properties, in the same key order. */
export function definedProps<T extends object>(value: T): DefinedProps<T> {
  return Object.fromEntries(
    Object.entries(value).filter((entry) => entry[1] !== undefined),
  ) as DefinedProps<T>;
}
