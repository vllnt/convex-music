/**
 * Identity-merge: fold a provider's normalized facts into a unified catalog
 * entity's columns (layer-1-raw → layer-2-unified, `catalog-store.4`). Pure: the
 * mutation does the db read/write + ISRC keying; this computes the new field set.
 * One entity holds every provider's contribution in `providers[]` so the
 * field-source policy can project across them.
 */

import type { NormalizedArtist, NormalizedTrack } from "../../client/types.js";
import type { Provider } from "../../shared.js";
import { definedProps } from "../../shared.js";

/** A provider's contribution to a unified artist. */
export type ArtistProviderEntry = {
  genres?: string[];
  imageUrl?: string;
  popularity?: number;
  provider: Provider;
  providerId: string;
  url?: string;
};

/** A provider's contribution to a unified track. */
export type TrackProviderEntry = {
  coverUrl?: string;
  previewUrl?: string;
  provider: Provider;
  providerId: string;
  url?: string;
};

/** The merged artist columns (excluding identity + lifecycle). */
export type ArtistMergeState = {
  country?: string;
  debutYear?: number;
  gender?: string;
  genres: string[];
  imageUrl?: string;
  members?: "group" | "solo";
  popularity?: number;
  providers: ArtistProviderEntry[];
};

/** The merged track columns (excluding identity + relations + lifecycle). */
export type TrackMergeState = {
  durationMs?: number;
  genres: string[];
  popularity?: number;
  providers: TrackProviderEntry[];
};

/** Set-union two genre lists, preserving first-seen order. */
function unionGenres(a: readonly string[], b: readonly string[]): string[] {
  return [...new Set([...a, ...b])];
}

/** The larger of two optional numbers (undefined acts as absent). */
function maxDefined(
  a: number | undefined,
  b: number | undefined,
): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.max(a, b);
}

/** The provider and its id that a merged value came from. */
export type ProviderRef = { provider: Provider; providerId: string };

/** Replace this provider's entry in the provenance list, or append it. */
function upsertEntry<T extends { provider: Provider }>(
  entries: readonly T[],
  entry: T,
): T[] {
  const next = entries.filter(
    (existing) => existing.provider !== entry.provider,
  );
  next.push(entry);
  return next;
}

/**
 * Merge a provider artist into the unified artist state. Scalars prefer the
 * incoming value, falling back to what's already known; genres union; popularity
 * takes the max across providers; the provider's slice lands in `providers[]`.
 */
export function mergeArtist(
  existing: ArtistMergeState | null,
  source: ProviderRef,
  value: NormalizedArtist,
): ArtistMergeState {
  const base: ArtistMergeState = existing ?? { genres: [], providers: [] };
  const entry: ArtistProviderEntry = {
    provider: source.provider,
    providerId: source.providerId,
    ...definedProps({
      imageUrl: value.imageUrl,
      popularity: value.popularity,
      url: value.url,
    }),
    genres: value.genres,
  };
  return {
    genres: unionGenres(base.genres, value.genres),
    ...definedProps({
      country: value.country ?? base.country,
      debutYear: value.debutYear ?? base.debutYear,
      gender: value.gender ?? base.gender,
      imageUrl: value.imageUrl ?? base.imageUrl,
      members: value.members ?? base.members,
      popularity: maxDefined(base.popularity, value.popularity),
    }),
    providers: upsertEntry(base.providers, entry),
  };
}

/**
 * Merge a provider track into the unified track state. ISRC keys the row (the
 * mutation enforces it); genres union across providers, popularity takes the max
 * (it scales staleness), duration takes the max, and the provider's media-url
 * slice lands in `providers[]`.
 */
export function mergeTrack(
  existing: null | TrackMergeState,
  source: ProviderRef,
  value: NormalizedTrack,
): TrackMergeState {
  const base: TrackMergeState = existing ?? { genres: [], providers: [] };
  const entry: TrackProviderEntry = {
    provider: source.provider,
    providerId: source.providerId,
    ...definedProps({
      coverUrl: value.coverUrl,
      previewUrl: value.previewUrl,
      url: value.url,
    }),
  };
  const popularity = maxDefined(base.popularity, value.popularity);
  const durationMs = maxDefined(base.durationMs, value.durationMs);
  return {
    genres: unionGenres(base.genres, value.genres),
    ...definedProps({ durationMs, popularity }),
    providers: upsertEntry(base.providers, entry),
  };
}
