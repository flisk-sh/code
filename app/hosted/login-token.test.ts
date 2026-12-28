import { describe, expect, test } from "bun:test";
import { verifyLoginToken } from "./login-token";

const AUD = "https://code.flisk.si";
const NOW = 1_800_000_000_000; // ms
const IAT = NOW / 1000;

function b64u(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64uText(text: string): string {
  return b64u(new TextEncoder().encode(text));
}

async function makeKeys() {
  const pair = (await crypto.subtle.generateKey("Ed25519", true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { privateKey: pair.privateKey, publicKeyB64u: b64u(raw) };
}

async function signPayloadText(
  privateKey: CryptoKey,
  payloadB64u: string,
): Promise<string> {
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      "Ed25519",
      privateKey,
      new TextEncoder().encode(payloadB64u),
    ),
  );
  return b64u(sig);
}

async function mintToken(
  privateKey: CryptoKey,
  claims: Record<string, unknown>,
): Promise<string> {
  const payload = b64uText(JSON.stringify(claims));
  return `${payload}.${await signPayloadText(privateKey, payload)}`;
}

async function mintRawPayloadToken(
  privateKey: CryptoKey,
  payloadJson: string,
): Promise<string> {
  const payload = b64uText(payloadJson);
  return `${payload}.${await signPayloadText(privateKey, payload)}`;
}

function validClaims(overrides: Record<string, unknown> = {}) {
  return {
    login: "octocat",
    id: 583231,
    aud: AUD,
    iat: IAT,
    exp: IAT + 60,
    ...overrides,
  };
}

describe("verifyLoginToken", () => {
  test("valid token returns login and id", async () => {
    const keys = await makeKeys();
    const token = await mintToken(keys.privateKey, validClaims());
    expect(
      await verifyLoginToken(token, keys.publicKeyB64u, AUD, NOW),
    ).toEqual({ login: "octocat", id: 583231 });
  });

  test("wrong audience returns null", async () => {
    const keys = await makeKeys();
    const token = await mintToken(
      keys.privateKey,
      validClaims({ aud: "https://evil.example" }),
    );
    expect(await verifyLoginToken(token, keys.publicKeyB64u, AUD, NOW)).toBeNull();
  });

  test("expired token returns null", async () => {
    const keys = await makeKeys();
    const token = await mintToken(
      keys.privateKey,
      validClaims({ iat: IAT - 120, exp: IAT - 60 }),
    );
    expect(await verifyLoginToken(token, keys.publicKeyB64u, AUD, NOW)).toBeNull();
  });

  test("exp equal to now returns null", async () => {
    const keys = await makeKeys();
    const token = await mintToken(
      keys.privateKey,
      validClaims({ iat: IAT - 60, exp: IAT }),
    );
    expect(await verifyLoginToken(token, keys.publicKeyB64u, AUD, NOW)).toBeNull();
  });

  test("tampered payload returns null", async () => {
    const keys = await makeKeys();
    const token = await mintToken(keys.privateKey, validClaims());
    const [, sig] = token.split(".");
    const forged = b64uText(
      JSON.stringify(validClaims({ login: "mallory", id: 1 })),
    );
    expect(
      await verifyLoginToken(`${forged}.${sig}`, keys.publicKeyB64u, AUD, NOW),
    ).toBeNull();
  });

  test("wrong key returns null", async () => {
    const signer = await makeKeys();
    const other = await makeKeys();
    const token = await mintToken(signer.privateKey, validClaims());
    expect(await verifyLoginToken(token, other.publicKeyB64u, AUD, NOW)).toBeNull();
  });

  test("malformed tokens return null", async () => {
    const keys = await makeKeys();
    const good = await mintToken(keys.privateKey, validClaims());
    const [payload, sig] = good.split(".");
    const cases = [
      "no-dot-at-all",
      `.${sig}`,
      `${payload}.`,
      `${payload}.${sig}.extra`,
      `${payload}!.${sig}`,
      `${payload}.${sig}=`,
      `${payload}.${sig.slice(0, -2)}+/`,
      "",
      "...",
    ];
    for (const token of cases) {
      expect(await verifyLoginToken(token, keys.publicKeyB64u, AUD, NOW)).toBeNull();
    }
  });

  test("bad login characters return null", async () => {
    const keys = await makeKeys();
    for (const login of ["bad_name", "has space", "", "a".repeat(40), "dot.name"]) {
      const token = await mintToken(keys.privateKey, validClaims({ login }));
      expect(await verifyLoginToken(token, keys.publicKeyB64u, AUD, NOW)).toBeNull();
    }
  });

  test("login of 39 characters is accepted", async () => {
    const keys = await makeKeys();
    const login = "a".repeat(39);
    const token = await mintToken(keys.privateKey, validClaims({ login }));
    expect(await verifyLoginToken(token, keys.publicKeyB64u, AUD, NOW)).toEqual({
      login,
      id: 583231,
    });
  });

  test("non-integer or non-positive id returns null", async () => {
    const keys = await makeKeys();
    for (const id of ["583231", 1.5, 0, -4, null, Number.MAX_SAFE_INTEGER + 2]) {
      const token = await mintToken(keys.privateKey, validClaims({ id }));
      expect(await verifyLoginToken(token, keys.publicKeyB64u, AUD, NOW)).toBeNull();
    }
  });

  test("exp more than 60 seconds after iat returns null", async () => {
    const keys = await makeKeys();
    const token = await mintToken(
      keys.privateKey,
      validClaims({ iat: IAT, exp: IAT + 61 }),
    );
    expect(await verifyLoginToken(token, keys.publicKeyB64u, AUD, NOW)).toBeNull();
  });

  test("exp - iat of exactly 60 seconds is accepted", async () => {
    const keys = await makeKeys();
    const token = await mintToken(
      keys.privateKey,
      validClaims({ iat: IAT, exp: IAT + 60 }),
    );
    expect(await verifyLoginToken(token, keys.publicKeyB64u, AUD, NOW)).toEqual({
      login: "octocat",
      id: 583231,
    });
  });

  test("exp - iat of 61 seconds is rejected", async () => {
    const keys = await makeKeys();
    const token = await mintToken(
      keys.privateKey,
      validClaims({ iat: IAT, exp: IAT + 61 }),
    );
    expect(await verifyLoginToken(token, keys.publicKeyB64u, AUD, NOW)).toBeNull();
  });

  test("exp - iat of zero or negative is rejected", async () => {
    const keys = await makeKeys();
    const cases = [
      { iat: IAT + 1, exp: IAT + 1 }, // lifetime 0
      { iat: IAT + 2, exp: IAT + 1 }, // lifetime -1
    ];
    for (const { iat, exp } of cases) {
      const token = await mintToken(keys.privateKey, validClaims({ iat, exp }));
      expect(await verifyLoginToken(token, keys.publicKeyB64u, AUD, NOW)).toBeNull();
    }
  });

  test("iat one hour in the future is rejected", async () => {
    const keys = await makeKeys();
    const token = await mintToken(
      keys.privateKey,
      validClaims({ iat: IAT + 3600, exp: IAT + 3660 }),
    );
    expect(await verifyLoginToken(token, keys.publicKeyB64u, AUD, NOW)).toBeNull();
  });

  test("expiry one second after now is accepted", async () => {
    const keys = await makeKeys();
    const now = NOW + 999;
    const exp = Math.floor(now / 1000) + 1; // expires at NOW + 1000 ms, after now
    const token = await mintToken(
      keys.privateKey,
      validClaims({ iat: exp - 1, exp }),
    );
    expect(await verifyLoginToken(token, keys.publicKeyB64u, AUD, now)).toEqual({
      login: "octocat",
      id: 583231,
    });
  });

  test("signed JSON array or null payload returns null", async () => {
    const keys = await makeKeys();
    for (const payloadJson of ["[]", "[1,2,3]", "null"]) {
      const token = await mintRawPayloadToken(keys.privateKey, payloadJson);
      expect(await verifyLoginToken(token, keys.publicKeyB64u, AUD, NOW)).toBeNull();
    }
  });

  test("never throws on garbage input", async () => {
    const keys = await makeKeys();
    const inputs: unknown[] = [
      undefined,
      null,
      42,
      {},
      "a.b",
      "AAAA.AAAA",
      "%%%.%%%",
      "....",
    ];
    for (const token of inputs) {
      await expect(
        verifyLoginToken(token as string, keys.publicKeyB64u, AUD, NOW),
      ).resolves.toBeNull();
    }
    await expect(
      verifyLoginToken("x.y", "not-a-key!", AUD, NOW),
    ).resolves.toBeNull();
    await expect(verifyLoginToken("x.y", "", AUD, NOW)).resolves.toBeNull();
  });
});
