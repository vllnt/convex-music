/** Validators shared by the host wrapper modules. */
import { v } from "convex/values";

import {
  artistValue,
  importEntityType,
  importMode,
  importPriority,
  importTargetMode,
  provider,
  trackValue,
} from "../../src/component/validators.js";

/**
 * A host cannot re-validate component row ids (`v.id("artists")`) — those tables
 * live in the component, not the host — so host wrappers returning component docs
 * declare a loose return validator. The typed shape is preserved by the `Music`
 * client method return types; consumers read the typed value, not this validator.
 */
export const componentDocument = v.any();

/** One search hit returned by the host `search` action. */
export const searchResult = v.union(
  v.object({
    externalId: v.string(),
    type: v.literal("artist"),
    value: artistValue,
  }),
  v.object({
    externalId: v.string(),
    type: v.literal("track"),
    value: trackValue,
  }),
);

/** Arguments shared by the host import-request wrappers. */
export const importRequestArgs = {
  entityId: v.optional(v.string()),
  entityType: importEntityType,
  isrc: v.optional(v.string()),
  name: v.optional(v.string()),
  priority: v.optional(importPriority),
  provider: v.optional(provider),
  providerId: v.optional(v.string()),
  providerScope: v.string(),
  requestType: importMode,
  targetMode: importTargetMode,
  url: v.optional(v.string()),
  withTracks: v.optional(v.boolean()),
};
