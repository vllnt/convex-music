import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

import {
  albumFields,
  artistFields,
  artistProviderLinkFields,
  cacheEntryFields,
  cacheStatsFields,
  importRequestFields,
  playlistFields,
  providerConfigFields,
  settingsFields,
  sourceFields,
  trackClaimFields,
  trackFields,
  trackProviderLinkFields,
} from "./validators.js";

/**
 * Sandboxed tables — the component's own concern only. Two layers:
 * - `cacheEntries`: the raw provider-fetch cache (one provider's normalized facts
 *   per entity, TTL'd, keyed by provider id + ISRC for tracks).
 * - `artists` / `tracks` / `playlists` / `albums`: the durable catalog — one
 *   unified canonical entity per identity (track by ISRC, artist by name,
 *   playlist + album by source-provider id) with per-provider `providers[]`
 *   provenance (artists/tracks) + sync/repair lifecycle columns. `*Providers` are
 *   reverse indexes (`(provider, providerId)` → row) since Convex can't index
 *   inside arrays. `trackClaims` guards concurrent track syncs.
 *
 * The component never reaches the host's tables; the host keeps gameplay +
 * editorial, referencing catalog rows by id / ISRC.
 */
export default defineSchema({
  albums: defineTable(albumFields)
    .index("by_provider", ["provider", "providerId"])
    .index("by_sync", ["syncStatus", "nextSyncAt"]),

  artistProviders: defineTable(artistProviderLinkFields)
    .index("by_provider_id", ["provider", "providerId"])
    .index("by_artist", ["artistId"]),

  artists: defineTable(artistFields)
    .index("by_name_key", ["nameKey"])
    .index("by_sync", ["syncStatus", "nextSyncAt"])
    .index("by_next_sync", ["nextSyncAt"])
    .index("by_repair", ["repairStatus"])
    .searchIndex("search_name", { searchField: "name" }),

  cacheEntries: defineTable({
    ...cacheEntryFields,
    countedInStats: v.optional(v.boolean()),
  })
    .index("by_lookup", ["kind", "provider", "externalId"])
    .index("by_counted", ["countedInStats"])
    .index("by_isrc", ["kind", "isrc"])
    .index("by_expiry", ["expiresAt"]),

  cacheStats: defineTable(cacheStatsFields).index("by_key", ["key"]),

  importRequests: defineTable(importRequestFields)
    .index("by_status", ["status", "requestedAt"])
    .index("by_status_updated", ["status", "updatedAt"])
    .index("by_dedupe_status", ["dedupeKey", "status"]),

  playlists: defineTable(playlistFields)
    .index("by_provider", ["provider", "providerId"])
    .index("by_sync", ["syncStatus", "nextSyncAt"]),

  providerConfig: defineTable(providerConfigFields).index("by_provider", [
    "provider",
  ]),

  settings: defineTable(settingsFields),

  sources: defineTable(sourceFields)
    .index("by_enabled", ["enabled", "lastImportedAt"])
    // Recurring sources by cadence, then last import: the sweep reads only the
    // ones that can be due (an imported source without `cadenceMs` never is).
    .index("by_enabled_cadence", ["enabled", "cadenceMs", "lastImportedAt"])
    .index("by_kind", ["kind"]),

  trackClaims: defineTable(trackClaimFields)
    .index("by_isrc", ["isrc"])
    .index("by_lease", ["leaseUntil"]),

  trackProviders: defineTable(trackProviderLinkFields)
    .index("by_provider_id", ["provider", "providerId"])
    .index("by_track", ["trackId"]),

  tracks: defineTable(trackFields)
    .index("by_isrc", ["isrc"])
    .index("by_sync", ["syncStatus", "nextSyncAt"])
    .index("by_next_sync", ["nextSyncAt"])
    .index("by_repair", ["repairStatus"])
    .searchIndex("search_title", { searchField: "title" }),
});
