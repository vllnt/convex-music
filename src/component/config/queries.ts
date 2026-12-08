import { v } from "convex/values";

import type { Provider } from "../../shared.js";
import { internalQuery, type QueryCtx } from "../_generated/server.js";
import { NEEDS_CREDENTIALS } from "../providers/registry.js";
import { provider, providerSecrets } from "../validators.js";

type DbCtx = Pick<QueryCtx, "db">;

/**
 * Whether a provider can be called right now: it needs no credentials, or the
 * host stored them with `configure()`.
 */
export async function isProviderReady(
  ctx: DbCtx,
  prov: Provider,
): Promise<boolean> {
  if (!NEEDS_CREDENTIALS[prov]) return true;
  const row = await ctx.db
    .query("providerConfig")
    .withIndex("by_provider", (q) => q.eq("provider", prov))
    .unique();
  return row !== null;
}

/** Whether the host opted in to the scheduled refresh (`setRefreshEnabled`). */
export async function readRefreshEnabled(ctx: DbCtx): Promise<boolean> {
  const row = await ctx.db.query("settings").first();
  return row?.refreshEnabled === true;
}

/** Internal read of the refresh opt-in, for the refresh sweep action. */
export const isRefreshEnabled = internalQuery({
  args: {},
  handler: (ctx) => readRefreshEnabled(ctx),
  returns: v.boolean(),
});

/**
 * Read a provider's stored credentials, or `null` if unconfigured. Internal —
 * credentials are read only by the component's own token actions, never exposed
 * back to the host.
 */
export const getProviderRevision = internalQuery({
  args: { provider },
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("providerConfig")
      .withIndex("by_provider", (q) => q.eq("provider", args.provider))
      .unique();
    // v8 ignore next -- migration fallback for rows written before revisions existed
    return row === null ? null : (row.revision ?? 0);
  },
  returns: v.union(v.null(), v.number()),
});

export const getProviderSecrets = internalQuery({
  args: { provider },
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("providerConfig")
      .withIndex("by_provider", (q) => q.eq("provider", args.provider))
      .unique();
    return row === null ? null : row.secrets;
  },
  returns: v.union(v.null(), providerSecrets),
});
