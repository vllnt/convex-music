/**
 * Spotify auth + base URL. Client-credentials OAuth: exchange the app id/secret
 * for a bearer token (~1h). The token is cached by the action layer (a provider
 * token table / action-cache); this module performs the exchange alone.
 */

import { fetchJson, type FetchOptions } from "../fetch.js";

import type { SpotifyTokenResponse } from "./types.js";

/** Spotify Web API base. */
export const SPOTIFY_API_BASE = "https://api.spotify.com/v1";

/** Spotify token endpoint. */
export const SPOTIFY_TOKEN_URL = "https://accounts.spotify.com/api/token";

/** A fetched Spotify access token and its lifetime. */
export type SpotifyToken = {
  accessToken: string;
  expiresInSec: number;
};

/**
 * Exchange client credentials for an access token.
 *
 * @param credentials - `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET`.
 * @param options - retry/timeout policy and injectable fetch/sleep/random.
 */
export async function fetchSpotifyToken(
  credentials: { clientId: string; clientSecret: string },
  options: Pick<FetchOptions, "deps" | "retry"> = {},
): Promise<SpotifyToken> {
  const { clientId, clientSecret } = credentials;
  const response = await fetchJson<SpotifyTokenResponse>(
    "spotify",
    SPOTIFY_TOKEN_URL,
    {
      ...options,
      init: {
        body: "grant_type=client_credentials",
        // Ordered pairs: the header order is the request's.
        headers: [
          ["Content-Type", "application/x-www-form-urlencoded"],
          ["Authorization", `Basic ${btoa(`${clientId}:${clientSecret}`)}`],
        ],
        method: "POST",
      },
    },
  );
  return {
    accessToken: response.access_token,
    expiresInSec: response.expires_in,
  };
}
