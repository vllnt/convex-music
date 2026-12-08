import type { GenericId, Infer } from "convex/values";

import type {
  albumDocument,
  artistDocument,
  playlistDocument,
  trackDocument,
} from "../component/validators.js";
import type { EntityKind, Provider } from "../shared.js";

/**
 * Replace every branded component `Id<T>` with a plain `string`. Host-side, the
 * component's row ids are opaque strings (the host doesn't own those tables), so
 * the public catalog types carry `string` ids — matching how `components.music`
 * exposes them.
 */
type StringifyIds<T> =
  T extends GenericId<string>
    ? string
    : T extends (infer U)[]
      ? StringifyIds<U>[]
      : T extends object
        ? { [K in keyof T]: StringifyIds<T[K]> }
        : T;

/** A unified catalog artist (every provider's facts merged), as returned. */
export type CatalogArtist = StringifyIds<Infer<typeof artistDocument>>;

/** A unified catalog track (keyed by ISRC), as returned. */
export type CatalogTrack = StringifyIds<Infer<typeof trackDocument>>;

/** A playlist (source-provider identity + ordered membership), as returned. */
export type CatalogPlaylist = StringifyIds<Infer<typeof playlistDocument>>;

/** An album (source-provider identity + track membership), as returned. */
export type CatalogAlbum = StringifyIds<Infer<typeof albumDocument>>;

/** A normalized search hit (provider id + value), discriminated by kind. */
export type SearchHit =
  | { externalId: string; type: "artist"; value: NormalizedArtist }
  | { externalId: string; type: "track"; value: NormalizedTrack };

/** A credited artist reference inside a track/album value. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- exported from the package root; interface vs type alias is public
export interface ArtistRef {
  externalId?: string;
  name: string;
}

/** Normalized, provider-sourced track facts (fields vary by provider). */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- exported from the package root; interface vs type alias is public
export interface NormalizedTrack {
  /** The track's album provider id, for `importTrack({ withAlbum })`. */
  albumId?: string;
  artists: ArtistRef[];
  coverUrl?: string;
  durationMs?: number;
  /** Track genres where the provider supplies them (Apple); `[]` otherwise. */
  genres: string[];
  isrc?: string;
  /** 0–100 where the provider supplies it (Spotify); scales staleness. */
  popularity?: number;
  previewUrl?: string;
  title: string;
  url?: string;
}

/** Normalized, provider-sourced artist facts (fields vary by provider). */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- exported from the package root; interface vs type alias is public
export interface NormalizedArtist {
  country?: string;
  debutYear?: number;
  gender?: string;
  genres: string[];
  imageUrl?: string;
  members?: "group" | "solo";
  name: string;
  popularity?: number;
  url?: string;
}

/** Normalized, provider-sourced album facts. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- exported from the package root; interface vs type alias is public
export interface NormalizedAlbum {
  artists: ArtistRef[];
  coverUrl?: string;
  releaseDate?: string;
  title: string;
  trackCount?: number;
  url?: string;
}

/** The normalized payload for any cached entity. */
export type CacheValue = NormalizedAlbum | NormalizedArtist | NormalizedTrack;

/**
 * The opaque key that addresses one cached entry. A `type` (not an `interface`)
 * so it satisfies Convex's `DefaultFunctionArgs` index-signature constraint.
 */
export type EntryKey = {
  externalId: string;
  kind: EntityKind;
  provider: Provider;
};

/** Arguments to cache one entity. `ttlMs` omitted means never expires. */
export type PutInput = EntryKey & {
  isrc?: string;
  ttlMs?: number;
  value: CacheValue;
};

/** A cache entry as returned by the component queries. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- exported from the package root; interface vs type alias is public
export interface CacheEntry extends EntryKey {
  _creationTime: number;
  _id: string;
  expiresAt: number;
  fetchedAt: number;
  isrc?: string;
  value: CacheValue;
}

export { type EntityKind, type Provider } from "../shared.js";
