// Fail-closed launch gate for hosted mode (ADR-124 "Owner decisions").
// Hosted mode must not start unless the operator has explicitly declared that
// decision 3 (POST sign-in handoff) and decision 4 (fleet pod ownership
// binding) are resolved. This module only reads the env argument it is given.

const MIN_SESSION_SECRET_LENGTH = 32;

export function hostedLaunchGate(
  env: Record<string, string | undefined>,
): { ok: true } | { ok: false; reasons: string[] } {
  const reasons: string[] = [];

  if (env.FLISK_HOSTED_FLEET_OWNER_BINDING !== "verified") {
    reasons.push("fleet pod ownership binding not verified (ADR-124 decision 4)");
  }

  if (env.FLISK_HOSTED_HANDOFF !== "post") {
    reasons.push("login sign-in handoff is not POST (ADR-124 decision 3)");
  }

  const publicKey = env.FLISK_HOSTED_LOGIN_PUBLIC_KEY;
  if (typeof publicKey !== "string" || publicKey.trim().length === 0) {
    reasons.push("login public key not configured");
  }

  const secret = env.FLISK_HOSTED_SESSION_SECRET;
  if (
    typeof secret !== "string" ||
    secret.trim().length < MIN_SESSION_SECRET_LENGTH ||
    secret.length < MIN_SESSION_SECRET_LENGTH
  ) {
    reasons.push("session secret missing or shorter than 32 characters");
  }

  if (reasons.length === 0) {
    return { ok: true };
  }
  return { ok: false, reasons };
}
