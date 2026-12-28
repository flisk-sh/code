// Verifies a flisk-sh/login token for code.flisk.si (ADR 0124).
//
// Token format: "<payload>.<signature>", both base64url without padding.
// payload is base64url of JSON {login, id, aud, iat, exp}.
// signature is an Ed25519 signature over the payload text (the base64url
// string, not the decoded JSON). The public key is a base64url raw 32-byte key.
//
// Fails closed: returns null on any problem and never throws.

const B64U_PATTERN = /^[A-Za-z0-9_-]+$/;
const LOGIN_PATTERN = /^[A-Za-z0-9-]{1,39}$/;
const MIN_LIFETIME_SECONDS = 1;
const MAX_LIFETIME_SECONDS = 60;
const CLOCK_SKEW_SECONDS = 5;
const ED25519_PUBLIC_KEY_BYTES = 32;
const ED25519_SIGNATURE_BYTES = 64;

function decodeBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!B64U_PATTERN.test(text) || text.length % 4 === 1) {
    return null;
  }
  const base64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

export async function verifyLoginToken(
  token: string,
  publicKeyB64u: string,
  audience: string,
  now: number = Date.now(),
): Promise<{ login: string; id: number } | null> {
  try {
    if (typeof token !== "string" || typeof publicKeyB64u !== "string") {
      return null;
    }
    const parts = token.split(".");
    if (parts.length !== 2) {
      return null;
    }
    const [payloadB64u, signatureB64u] = parts;
    if (!payloadB64u || !signatureB64u) {
      return null;
    }

    const publicKeyBytes = decodeBase64Url(publicKeyB64u);
    const signatureBytes = decodeBase64Url(signatureB64u);
    if (
      !publicKeyBytes ||
      publicKeyBytes.length !== ED25519_PUBLIC_KEY_BYTES ||
      !signatureBytes ||
      signatureBytes.length !== ED25519_SIGNATURE_BYTES
    ) {
      return null;
    }

    // Verify the signature over the payload text before trusting any field.
    const key = await crypto.subtle.importKey(
      "raw",
      publicKeyBytes,
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    const signedBytes = new TextEncoder().encode(payloadB64u);
    const valid = await crypto.subtle.verify(
      "Ed25519",
      key,
      signatureBytes,
      signedBytes,
    );
    if (valid !== true) {
      return null;
    }

    const payloadBytes = decodeBase64Url(payloadB64u);
    if (!payloadBytes) {
      return null;
    }
    const payloadJson = new TextDecoder("utf-8", { fatal: true }).decode(
      payloadBytes,
    );
    const claims: unknown = JSON.parse(payloadJson);
    if (typeof claims !== "object" || claims === null || Array.isArray(claims)) {
      return null;
    }
    const { login, id, aud, iat, exp } = claims as Record<string, unknown>;

    if (aud !== audience) {
      return null;
    }
    if (!Number.isSafeInteger(iat) || !Number.isSafeInteger(exp)) {
      return null;
    }
    const expiresAtMs = (exp as number) * 1000;
    if (!(expiresAtMs > now)) {
      return null;
    }
    if ((iat as number) > now / 1000 + CLOCK_SKEW_SECONDS) {
      return null;
    }
    const lifetimeSeconds = (exp as number) - (iat as number);
    if (
      lifetimeSeconds < MIN_LIFETIME_SECONDS ||
      lifetimeSeconds > MAX_LIFETIME_SECONDS
    ) {
      return null;
    }
    if (typeof login !== "string" || !LOGIN_PATTERN.test(login)) {
      return null;
    }
    if (!Number.isSafeInteger(id) || (id as number) <= 0) {
      return null;
    }

    return { login, id: id as number };
  } catch {
    return null;
  }
}
