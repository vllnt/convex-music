import { describe, expect, it, vi } from "vitest";

import { type FetchDeps, ProviderHttpError } from "../fetch.js";

import { fetchSpotifyToken } from "./client.js";

function deps(
  response: Response,
  spy?: (init: RequestInit) => void,
): FetchDeps {
  return {
    fetch: (_url, init) => {
      spy?.(init);
      return Promise.resolve(response);
    },
    random: () => 0,
    sleep: () => Promise.resolve(),
  };
}

describe("fetchSpotifyToken", () => {
  it("exchanges credentials and maps the token + lifetime", async () => {
    let seen: RequestInit | undefined;
    const token = await fetchSpotifyToken(
      { clientId: "id", clientSecret: "secret" },
      {
        deps: deps(
          new Response(
            JSON.stringify({
              // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
              access_token: "tok-123",
              // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
              expires_in: 3600,
              // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
              token_type: "Bearer",
            }),
            { headers: { "content-type": "application/json" }, status: 200 },
          ),
          (init) => {
            seen = init;
          },
        ),
      },
    );
    expect(token).toEqual({ accessToken: "tok-123", expiresInSec: 3600 });
    expect(seen?.method).toBe("POST");
    expect(seen?.body).toBe("grant_type=client_credentials");
    // The header order on the wire stays as on main.
    expect(seen?.headers).toEqual([
      ["Content-Type", "application/x-www-form-urlencoded"],
      ["Authorization", `Basic ${btoa("id:secret")}`],
    ]);
  });

  it("throws on invalid credentials (400)", async () => {
    await expect(
      fetchSpotifyToken(
        { clientId: "id", clientSecret: "bad" },
        {
          deps: deps(new Response("invalid_client", { status: 400 })),
        },
      ),
    ).rejects.toThrow(ProviderHttpError);
  });

  it("works against the default deps + global fetch", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
              access_token: "g",
              // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
              expires_in: 10,
              // eslint-disable-next-line @typescript-eslint/naming-convention -- Spotify Web API field name
              token_type: "Bearer",
            }),
            { headers: { "content-type": "application/json" }, status: 200 },
          ),
        ),
      ),
    );
    try {
      expect(
        await fetchSpotifyToken({ clientId: "id", clientSecret: "secret" }),
      ).toEqual({
        accessToken: "g",
        expiresInSec: 10,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
