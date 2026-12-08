/**
 * Shared catalog-promotion helpers used by both the read-through fetch actions
 * and the import traversal: resolve a track/album's credited artists into the
 * unified catalog, bounded so a large credit list never opens unbounded mutations.
 */

import type { ArtistRef } from "../../client/types.js";
import type { Provider } from "../../shared.js";
import { internal } from "../_generated/api.js";
import type { Id } from "../_generated/dataModel.js";
import type { ActionCtx } from "../_generated/server.js";
import { chunked, mapWithConcurrency } from "../providers/fetch.js";
import type { ProviderTrack } from "../providers/types.js";

import { UPSERT_TRACKS_BATCH } from "./mutations.js";

/** Max concurrent cross-boundary upserts in a traversal (provider-429 safe). */
export const IMPORT_CONCURRENCY = 5;

/** A credited artist ref that carries a provider id (so it can be unified). */
export function hasExternalId(
  ref: ArtistRef,
): ref is ArtistRef & { externalId: string } {
  return ref.externalId !== undefined;
}

/**
 * Link the credited artists that carry a provider id to their catalog rows,
 * creating missing ones, bounded so a big credit list never opens unbounded
 * mutations. An artist already in the catalog is not overwritten (see
 * `linkCreditedArtist`). Returns the resolved catalog artist ids.
 */
export async function upsertCreditedArtists(
  ctx: ActionCtx,
  prov: Provider,
  references: readonly ArtistRef[],
): Promise<Id<"artists">[]> {
  return mapWithConcurrency(
    references.filter(hasExternalId),
    IMPORT_CONCURRENCY,
    (ref) =>
      ctx.runMutation(internal.catalog.mutations.linkCreditedArtist, {
        externalId: ref.externalId,
        name: ref.name,
        provider: prov,
      }),
  );
}

export async function upsertTracksBatched(
  ctx: ActionCtx,
  prov: Provider,
  tracks: readonly {
    artistIds?: Id<"artists">[];
    externalId: string;
    value: ProviderTrack["value"];
  }[],
): Promise<Id<"tracks">[]> {
  const results: ({ error: string } | { trackId: Id<"tracks"> })[] = [];
  for (const batch of chunked(tracks, UPSERT_TRACKS_BATCH)) {
    results.push(
      ...(await ctx.runMutation(internal.catalog.mutations.upsertTracks, {
        provider: prov,
        tracks: batch,
      })),
    );
  }
  // Every batch is written; then the first failure, if any, is thrown.
  const trackIds: Id<"tracks">[] = [];
  for (const result of results) {
    if ("error" in result) throw new Error(result.error);
    trackIds.push(result.trackId);
  }
  return trackIds;
}
