import { v } from "convex/values";
import { mutation } from "../_generated/server.js";
import { provider, providerSecrets } from "../validators.js";

/**
 * Store (or replace) a provider's credentials. The host reads its own deployment
 * env vars and calls this once at setup — a Convex component is sandboxed from
 * the deployment's env, so credentials must be passed in explicitly. They live
 * in the component's own sandboxed table and never leave it.
 */
export const configure = mutation({
  args: { provider, secrets: providerSecrets },
  returns: v.null(),
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("providerConfig")
      .withIndex("by_provider", (q) => q.eq("provider", args.provider))
      .unique();
    if (existing === null) {
      await ctx.db.insert("providerConfig", {
        provider: args.provider,
        secrets: args.secrets,
        revision: 1,
      });
    } else {
      await ctx.db.patch("providerConfig", existing._id, {
        secrets: args.secrets,
        // v8 ignore next -- migration fallback for rows written before revisions existed
        revision: (existing.revision ?? 0) + 1,
      });
    }
    return null;
  },
});

/**
 * Opt in to (or out of) the scheduled freshness refresh. Off by default: until
 * the host calls this with `true`, the mark-stale and refresh sweeps are no-ops,
 * so catalog rows are never re-synced from providers behind the host's back.
 */
export const setRefreshEnabled = mutation({
  args: { enabled: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const existing = await ctx.db.query("settings").first();
    if (existing === null) {
      await ctx.db.insert("settings", { refreshEnabled: args.enabled });
    } else {
      await ctx.db.patch("settings", existing._id, {
        refreshEnabled: args.enabled,
      });
    }
    return null;
  },
});
