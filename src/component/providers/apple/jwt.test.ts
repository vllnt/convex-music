import { describe, expect, it } from "vitest";

import {
  APPLE_TOKEN_MAX_TTL_SEC,
  type AppleTokenInput,
  signAppleDeveloperToken,
} from "./jwt.js";

/** Generate a P-256 key pair and PEM-encode the private key (PKCS8). */
async function generatePemKeyPair(): Promise<{
  pem: string;
  publicKey: CryptoKey;
}> {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const pkcs8 = new Uint8Array(
    await crypto.subtle.exportKey("pkcs8", pair.privateKey),
  );
  let binary = "";
  for (const byte of pkcs8) binary += String.fromCodePoint(byte);
  const b64 = btoa(binary);
  const lines = b64.match(/.{1,64}/g)?.join("\n") ?? b64;
  const pem = `-----BEGIN PRIVATE KEY-----\n${lines}\n-----END PRIVATE KEY-----\n`;
  return { pem, publicKey: pair.publicKey };
}

function decodeBase64Url(segment: string): Uint8Array<ArrayBuffer> {
  const b64 = segment.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, "="));
  return Uint8Array.from(binary, (char) =>
    // eslint-disable-next-line unicorn/prefer-code-point -- atob returns one UTF-16 unit per byte; charCodeAt is exact and, unlike codePointAt, never undefined
    char.charCodeAt(0),
  );
}

function decodeJsonSegment(segment: string): Record<string, unknown> {
  return JSON.parse(
    new TextDecoder().decode(decodeBase64Url(segment)),
  ) as Record<string, unknown>;
}

/** Split a compact JWS into its three segments, asserting the token is well-formed. */
function jwsParts(token: string): [string, string, string] {
  const segments = token.split(".");
  expect(segments).toHaveLength(3);
  const [header, payload, signature] = segments;
  if (
    header === undefined ||
    payload === undefined ||
    signature === undefined
  ) {
    throw new Error("malformed token");
  }
  return [header, payload, signature];
}

describe("signAppleDeveloperToken", () => {
  it("produces a verifiable ES256 JWT with the right header + claims", async () => {
    const { pem, publicKey } = await generatePemKeyPair();
    const input: AppleTokenInput = {
      issuer: "TEAM123456",
      keyId: "KEY7890AB",
      nowSec: 1_700_000_000,
      privateKeyPem: pem,
    };

    const token = await signAppleDeveloperToken(input);
    const [headerB64, payloadB64, signatureB64] = jwsParts(token);

    const header = decodeJsonSegment(headerB64);
    expect(header).toEqual({ alg: "ES256", kid: "KEY7890AB", typ: "JWT" });

    const payload = decodeJsonSegment(payloadB64);
    expect(payload).toEqual({
      exp: 1_700_000_000 + APPLE_TOKEN_MAX_TTL_SEC,
      iat: 1_700_000_000,
      iss: "TEAM123456",
    });

    // The JSON key order of both segments stays as on main.
    expect(new TextDecoder().decode(decodeBase64Url(headerB64))).toBe(
      '{"alg":"ES256","kid":"KEY7890AB","typ":"JWT"}',
    );
    expect(new TextDecoder().decode(decodeBase64Url(payloadB64))).toBe(
      `{"iss":"TEAM123456","iat":1700000000,"exp":${String(1_700_000_000 + APPLE_TOKEN_MAX_TTL_SEC)}}`,
    );

    const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
    const verified = await crypto.subtle.verify(
      { hash: "SHA-256", name: "ECDSA" },
      publicKey,
      decodeBase64Url(signatureB64),
      signingInput,
    );
    expect(verified).toBe(true);
  });

  it("honors a custom ttl", async () => {
    const { pem } = await generatePemKeyPair();
    const token = await signAppleDeveloperToken(
      {
        issuer: "T",
        keyId: "K",
        nowSec: 1000,
        privateKeyPem: pem,
        ttlSec: 3600,
      },
      crypto.subtle,
    );
    const payload = decodeJsonSegment(jwsParts(token)[1]);
    expect(payload.exp).toBe(1000 + 3600);
  });

  it("clamps a ttl beyond Apple's 6-month maximum", async () => {
    const { pem } = await generatePemKeyPair();
    const token = await signAppleDeveloperToken({
      issuer: "T",
      keyId: "K",
      nowSec: 1000,
      privateKeyPem: pem,
      ttlSec: APPLE_TOKEN_MAX_TTL_SEC * 10,
    });
    const payload = decodeJsonSegment(jwsParts(token)[1]);
    expect(payload.exp).toBe(1000 + APPLE_TOKEN_MAX_TTL_SEC);
  });

  it("rejects a malformed (non-base64) PEM", async () => {
    await expect(
      signAppleDeveloperToken({
        issuer: "T",
        keyId: "K",
        nowSec: 0,
        privateKeyPem:
          "-----BEGIN PRIVATE KEY-----\n!!!not base64!!!\n-----END PRIVATE KEY-----",
      }),
    ).rejects.toThrow("Apple private key PEM is malformed");
  });

  it("rejects an empty PEM", async () => {
    await expect(
      signAppleDeveloperToken({
        issuer: "T",
        keyId: "K",
        nowSec: 0,
        privateKeyPem:
          "-----BEGIN PRIVATE KEY-----\n\n-----END PRIVATE KEY-----",
      }),
    ).rejects.toThrow("Apple private key PEM is empty");
  });

  it("re-signs deterministically into the same signing input", async () => {
    const { pem } = await generatePemKeyPair();
    const input: AppleTokenInput = {
      issuer: "T",
      keyId: "K",
      nowSec: 42,
      privateKeyPem: pem,
      ttlSec: 10,
    };
    const a = await signAppleDeveloperToken(input);
    const b = await signAppleDeveloperToken(input);
    // ECDSA is randomized, so signatures differ but the header.payload match.
    expect(a.split(".").slice(0, 2)).toEqual(b.split(".").slice(0, 2));
  });
});
