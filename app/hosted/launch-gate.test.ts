import { describe, expect, test } from "bun:test";
import { hostedLaunchGate } from "./launch-gate";

const SECRET_32 = "a".repeat(32);
const SECRET_31 = "b".repeat(31);

function fullEnv(overrides: Record<string, string | undefined> = {}) {
  return {
    FLISK_HOSTED_FLEET_OWNER_BINDING: "verified",
    FLISK_HOSTED_HANDOFF: "post",
    FLISK_HOSTED_LOGIN_PUBLIC_KEY: "-----BEGIN PUBLIC KEY-----abc",
    FLISK_HOSTED_SESSION_SECRET: SECRET_32,
    ...overrides,
  };
}

const REASON_BINDING = "fleet pod ownership binding not verified (ADR-124 decision 4)";
const REASON_HANDOFF = "login sign-in handoff is not POST (ADR-124 decision 3)";
const REASON_KEY = "login public key not configured";
const REASON_SECRET = "session secret missing or shorter than 32 characters";

describe("hostedLaunchGate", () => {
  test("allows launch when all conditions are met", () => {
    expect(hostedLaunchGate(fullEnv())).toEqual({ ok: true });
  });

  test("refuses an empty env with all four reasons", () => {
    const result = hostedLaunchGate({});
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reasons).toHaveLength(4);
    expect(result.reasons).toEqual([REASON_BINDING, REASON_HANDOFF, REASON_KEY, REASON_SECRET]);
  });

  test("missing binding yields only the binding reason", () => {
    expect(hostedLaunchGate(fullEnv({ FLISK_HOSTED_FLEET_OWNER_BINDING: undefined }))).toEqual({
      ok: false,
      reasons: [REASON_BINDING],
    });
  });

  test("handoff not post yields only the handoff reason", () => {
    expect(hostedLaunchGate(fullEnv({ FLISK_HOSTED_HANDOFF: "redirect" }))).toEqual({
      ok: false,
      reasons: [REASON_HANDOFF],
    });
  });

  test("missing public key yields only the key reason", () => {
    expect(hostedLaunchGate(fullEnv({ FLISK_HOSTED_LOGIN_PUBLIC_KEY: undefined }))).toEqual({
      ok: false,
      reasons: [REASON_KEY],
    });
  });

  test("empty public key yields only the key reason", () => {
    expect(hostedLaunchGate(fullEnv({ FLISK_HOSTED_LOGIN_PUBLIC_KEY: "" }))).toEqual({
      ok: false,
      reasons: [REASON_KEY],
    });
  });

  test("whitespace-only public key yields exactly the key reason", () => {
    const result = hostedLaunchGate(fullEnv({ FLISK_HOSTED_LOGIN_PUBLIC_KEY: "   " }));
    expect(result.ok).toBe(false);
    expect(result).toEqual({ ok: false, reasons: [REASON_KEY] });
  });

  test("32-space session secret yields exactly the secret reason", () => {
    const result = hostedLaunchGate(fullEnv({ FLISK_HOSTED_SESSION_SECRET: " ".repeat(32) }));
    expect(result.ok).toBe(false);
    expect(result).toEqual({ ok: false, reasons: [REASON_SECRET] });
  });

  test("missing session secret yields only the secret reason", () => {
    expect(hostedLaunchGate(fullEnv({ FLISK_HOSTED_SESSION_SECRET: undefined }))).toEqual({
      ok: false,
      reasons: [REASON_SECRET],
    });
  });

  test("'Verified' with capital V is refused", () => {
    expect(hostedLaunchGate(fullEnv({ FLISK_HOSTED_FLEET_OWNER_BINDING: "Verified" }))).toEqual({
      ok: false,
      reasons: [REASON_BINDING],
    });
  });

  test("'POST' uppercase is refused", () => {
    expect(hostedLaunchGate(fullEnv({ FLISK_HOSTED_HANDOFF: "POST" }))).toEqual({
      ok: false,
      reasons: [REASON_HANDOFF],
    });
  });

  test("values are not trimmed", () => {
    expect(hostedLaunchGate(fullEnv({ FLISK_HOSTED_HANDOFF: " post" })).ok).toBe(false);
    expect(hostedLaunchGate(fullEnv({ FLISK_HOSTED_FLEET_OWNER_BINDING: "verified " })).ok).toBe(false);
  });

  test("a 31-character secret is refused", () => {
    expect(hostedLaunchGate(fullEnv({ FLISK_HOSTED_SESSION_SECRET: SECRET_31 }))).toEqual({
      ok: false,
      reasons: [REASON_SECRET],
    });
  });

  test("a 32-character secret is accepted", () => {
    expect(hostedLaunchGate(fullEnv({ FLISK_HOSTED_SESSION_SECRET: SECRET_32 }))).toEqual({
      ok: true,
    });
  });

  test("reason strings never contain the secret value", () => {
    const distinctive = "Zq9-SECRET-canary-7Kd2pV8mW3nX5yT1";
    const result = hostedLaunchGate(
      fullEnv({
        FLISK_HOSTED_SESSION_SECRET: distinctive,
        FLISK_HOSTED_HANDOFF: "get",
        FLISK_HOSTED_FLEET_OWNER_BINDING: undefined,
      }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    for (const reason of result.reasons) {
      expect(reason.includes(distinctive)).toBe(false);
    }
    // Also check a too-short secret is never echoed.
    const short = hostedLaunchGate(fullEnv({ FLISK_HOSTED_SESSION_SECRET: "Zq9-short" }));
    expect(short.ok).toBe(false);
    if (!short.ok) {
      for (const reason of short.reasons) {
        expect(reason.includes("Zq9-short")).toBe(false);
      }
    }
  });
});
