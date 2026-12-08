import { v } from "convex/values";

import { query } from "../_generated/server.js";
import { assertLimit } from "../guards.js";
import {
  importRequestDocument as importRequestDocument,
  importStatus,
} from "../validators.js";

/** Default page size for a request listing. */
const DEFAULT_LIST_LIMIT = 50;

/** Fetch one import request by id. */
export const getRequest = query({
  args: { requestId: v.id("importRequests") },
  handler: async (ctx, args) =>
    await ctx.db.get("importRequests", args.requestId),
  returns: v.union(v.null(), importRequestDocument),
});

/** List import requests in a status, newest first. */
export const listRequests = query({
  args: { limit: v.optional(v.number()), status: importStatus },
  handler: async (ctx, args) => {
    assertLimit(args.limit, "limit", 0);
    return await ctx.db
      .query("importRequests")
      .withIndex("by_status", (q) => q.eq("status", args.status))
      .order("desc")
      .take(args.limit ?? DEFAULT_LIST_LIMIT);
  },
  returns: v.array(importRequestDocument),
});
