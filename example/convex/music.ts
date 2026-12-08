import { Music } from "../../src/client/index.js";

import { components } from "./_generated/api.js";

/**
 * Host-app wrappers. The host owns auth: in a real app you would resolve and
 * check identity here before calling the cache write methods, then persist the
 * returned facts into your own domain tables.
 */
export const music = new Music(components.music);
