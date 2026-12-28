// Sign-in return endpoint for code.flisk.si (ADR-121, ADR-124).
//
// A login token must never travel in a URL. This handler accepts it only as
// the POST form field `flisk_token`. A token anywhere in the request URL, or any
// GET request, is rejected before the token is read or verified.
//
// Fails closed: every unexpected error becomes 400 'bad request' with no detail.

import { verifyLoginToken } from './login-token';
import { makeSessionCookie } from './session';

export interface HandoffConfig {
  audience: string;
  publicKey: string;
  sessionSecret: string;
  /** Origins the handoff form may come from besides the audience: the login site, whose page posts it. */
  extraOrigins?: readonly string[];
  verify?: typeof verifyLoginToken;
  makeCookie?: typeof makeSessionCookie;
  now?: () => number;
}

const TOKEN_FIELD = 'flisk_token';
const TOKEN_IN_URL = /flisk_token/i;
const FORM_CONTENT_TYPE = 'application/x-www-form-urlencoded';
const MAX_BODY_BYTES = 8192;
const MIN_SECRET_LENGTH = 32;

function text(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', ...headers },
  });
}

// Returns the expected Origin for the configured audience, or null when the
// configuration is unusable. Audience must be an https URL (or http on localhost).
function expectedOrigin(cfg: HandoffConfig): string | null {
  if (typeof cfg.audience !== 'string' || cfg.audience.trim() === '') return null;
  if (typeof cfg.publicKey !== 'string' || cfg.publicKey.trim() === '') return null;
  if (typeof cfg.sessionSecret !== 'string') return null;
  const secret = cfg.sessionSecret;
  if (secret.length < MIN_SECRET_LENGTH || secret.trim().length < MIN_SECRET_LENGTH) return null;
  let audience: URL;
  try {
    audience = new URL(cfg.audience);
  } catch {
    return null;
  }
  const secure = audience.protocol === 'https:';
  const localDev = audience.protocol === 'http:' && audience.hostname === 'localhost';
  if (!secure && !localDev) return null;
  return audience.origin;
}

// Reads the body as text, aborting with null once more than `limit` bytes arrive.
async function readCapped(req: Request, limit: number): Promise<string | null> {
  if (req.bodyUsed) throw new Error('body already read');
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export async function handleHandoff(req: Request, cfg: HandoffConfig): Promise<Response> {
  try {
    if (req.method !== 'POST') {
      return text(405, 'method not allowed', { Allow: 'POST' });
    }

    if (TOKEN_IN_URL.test(req.url)) {
      return text(400, 'token must not be in the URL');
    }
    for (const name of new URL(req.url).searchParams.keys()) {
      if (TOKEN_IN_URL.test(name)) {
        return text(400, 'token must not be in the URL');
      }
    }

    const origin = expectedOrigin(cfg);
    if (origin === null) {
      return text(500, 'misconfigured');
    }
    if (![origin, ...(cfg.extraOrigins ?? [])].includes(req.headers.get('origin') ?? '')) {
      return text(403, 'bad origin');
    }

    const mediaType = (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (mediaType !== FORM_CONTENT_TYPE) {
      return text(415, 'unsupported media type');
    }

    const declared = req.headers.get('content-length');
    if (declared !== null && Number(declared) > MAX_BODY_BYTES) {
      return text(413, 'payload too large');
    }

    const body = await readCapped(req, MAX_BODY_BYTES);
    if (body === null) {
      return text(413, 'payload too large');
    }

    const form = new URLSearchParams(body);
    const tokens = form.getAll(TOKEN_FIELD);
    if (tokens.length > 1) {
      return text(400, 'duplicate token');
    }
    const token = tokens[0];
    if (!token) {
      return text(400, 'missing token');
    }

    const now = cfg.now ? cfg.now() : Date.now();
    const verify = cfg.verify ?? verifyLoginToken;
    const claims = await verify(token, cfg.publicKey, cfg.audience, now);
    if (!claims) {
      return text(401, 'sign-in failed');
    }

    const makeCookie = cfg.makeCookie ?? makeSessionCookie;
    const cookie = makeCookie(claims.login, cfg.sessionSecret, now);

    return new Response(null, {
      status: 303,
      headers: {
        Location: '/',
        'Set-Cookie': cookie,
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
      },
    });
  } catch {
    return text(400, 'bad request');
  }
}
