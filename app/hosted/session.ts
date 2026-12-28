import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Self-contained, HMAC-signed session cookie for the hosted code.flisk.si
 * service (ADR-124 decision 2). The service issues its own HttpOnly cookie
 * after a login token is verified; nothing is stored server-side. The
 * Account session cookie is never accepted here.
 */

export const SESSION_COOKIE = '__Host-hx_session';
export const SESSION_SECONDS = 8 * 60 * 60;

const LOGIN_RE = /^[A-Za-z0-9-]{1,39}$/;
const MIN_SECRET_LENGTH = 32;

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function sign(payload: string, secret: string): string {
  return base64url(createHmac('sha256', secret).update(payload).digest());
}

export function makeSessionCookie(login: string, secret: string, now: number = Date.now()): string {
  if (typeof login !== 'string' || !LOGIN_RE.test(login)) {
    throw new TypeError('session login must match /^[A-Za-z0-9-]{1,39}$/');
  }
  if (typeof secret !== 'string' || secret.length < MIN_SECRET_LENGTH) {
    throw new TypeError(`session secret must be at least ${MIN_SECRET_LENGTH} characters`);
  }
  const exp = now + SESSION_SECONDS * 1000;
  const payload = base64url(JSON.stringify({ login, exp }));
  const value = `${payload}.${sign(payload, secret)}`;
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_SECONDS}`;
}

/** Returns the session value only when exactly one matching pair is present. */
function findCookieValue(cookieHeader: string): string | null {
  const values: string[] = [];
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === SESSION_COOKIE) {
      values.push(part.slice(eq + 1).trim());
    }
  }
  return values.length === 1 ? values[0] : null;
}

export function readSession(
  cookieHeader: string | null,
  secret: string,
  now: number = Date.now(),
): { login: string } | null {
  try {
    if (typeof cookieHeader !== 'string' || cookieHeader.length === 0) return null;
    if (typeof secret !== 'string' || secret.length < MIN_SECRET_LENGTH) return null;

    const value = findCookieValue(cookieHeader);
    if (!value) return null;

    const dot = value.indexOf('.');
    if (dot <= 0 || value.indexOf('.', dot + 1) !== -1) return null;
    const payload = value.slice(0, dot);
    const sig = value.slice(dot + 1);

    const expected = Buffer.from(sign(payload, secret));
    const actual = Buffer.from(sig);
    if (actual.length !== expected.length) return null;
    if (!timingSafeEqual(actual, expected)) return null;

    const data: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (typeof data !== 'object' || data === null) return null;
    const { login, exp } = data as { login?: unknown; exp?: unknown };
    if (typeof login !== 'string' || !LOGIN_RE.test(login)) return null;
    if (typeof exp !== 'number' || !Number.isFinite(exp) || !(exp > now)) return null;

    return { login };
  } catch {
    return null;
  }
}
