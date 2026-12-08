/**
 * Optional React layer for `@vllnt/convex-music`.
 *
 * Thin, tree-shakeable hooks over `convex/react`'s `useQuery`. Each wraps the
 * host's own re-exported query ref — the component never owns the host's `api`.
 * `react` and `convex/react` are optional peer deps: a backend-only consumer
 * never imports this entry and pulls in zero React.
 *
 * No-leak: only safe surfaces are exposed — catalog rows (factual, public) and
 * the field-source-projected image/preview URLs. No secrets cross the client.
 *
 * @example
 * ```tsx
 * // convex/music.ts (host) re-exports the query refs from its wrappers, then:
 * const image = useArtistImage(api.music.getArtistImage, "spotify", "a1", { prefer: ["apple", "spotify"] });
 * ```
 */
import { useQuery } from "convex/react";
import type { FunctionReference } from "convex/server";

import type { CatalogArtist, CatalogTrack } from "../client/types.js";
import type { Provider } from "../shared.js";
import { definedProps } from "../shared.js";

/** Single-source field policy: one provider, or the first available in order. */
export type FieldSourcePolicy = { from: Provider } | { prefer: Provider[] };

/** The host's re-exported `getArtist` query ref. */
export type ArtistRef = FunctionReference<
  "query",
  "public",
  { id: string },
  CatalogArtist | null
>;

/** The host's re-exported `getTrack` query ref. */
export type TrackRef = FunctionReference<
  "query",
  "public",
  { id: string },
  CatalogTrack | null
>;

/** The host's re-exported projection query ref (artist image / track preview). */
export type ProjectionRef = FunctionReference<
  "query",
  "public",
  { policy?: FieldSourcePolicy; provider: Provider; providerId: string },
  null | string
>;

/** The host's re-exported search query ref for a kind. */
export type SearchRef<T> = FunctionReference<
  "query",
  "public",
  { limit?: number; query: string },
  T[]
>;

/** Reactively read one unified artist by id (`undefined` while loading). */
export function useArtist(
  query: ArtistRef,
  id: string,
): CatalogArtist | null | undefined {
  return useQuery(query, { id });
}

/** Reactively read one unified track by id (`undefined` while loading). */
export function useTrack(
  query: TrackRef,
  id: string,
): CatalogTrack | null | undefined {
  return useQuery(query, { id });
}

/** Reactively project an artist's image per a field-source policy. */
// eslint-disable-next-line max-params -- published hook signature (package export ./react); an options object would change the public API
export function useArtistImage(
  query: ProjectionRef,
  provider: Provider,
  providerId: string,
  policy?: FieldSourcePolicy,
): null | string | undefined {
  return useQuery(query, { provider, providerId, ...definedProps({ policy }) });
}

/** Reactively project a track's preview URL per a field-source policy. */
// eslint-disable-next-line max-params -- published hook signature (package export ./react); an options object would change the public API
export function useTrackPreview(
  query: ProjectionRef,
  provider: Provider,
  providerId: string,
  policy?: FieldSourcePolicy,
): null | string | undefined {
  return useQuery(query, { provider, providerId, ...definedProps({ policy }) });
}

/** Reactively search artists by name. */
export function useSearchArtists(
  query: SearchRef<CatalogArtist>,
  search: string,
  limit?: number,
): CatalogArtist[] | undefined {
  return useQuery(query, { query: search, ...definedProps({ limit }) });
}

/** Reactively search tracks by title. */
export function useSearchTracks(
  query: SearchRef<CatalogTrack>,
  search: string,
  limit?: number,
): CatalogTrack[] | undefined {
  return useQuery(query, { query: search, ...definedProps({ limit }) });
}

export { type CatalogArtist, type CatalogTrack } from "../client/types.js";
export { type Provider } from "../shared.js";
