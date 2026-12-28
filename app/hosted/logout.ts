import { SESSION_COOKIE } from './session';

/**
 * Logout for the hosted code.flisk.si service (ADR-124). Only POST clears the
 * session, so a GET link cannot log a user out. The cookie is cleared with
 * the same attributes it was issued with (see makeSessionCookie).
 *
 * Cross-site protection: the Origin header must equal the configured audience
 * origin exactly. Any other https origin (including sibling subdomains and
 * 'null') is refused, so a foreign page cannot log the user out.
 */

/**
 * Returns the origin of a valid audience (https://<site>, or http://localhost
 * for development), or null when the audience is misconfigured.
 */
function audienceOrigin(audience: string): string | null {
  let url: URL;
  try {
    url = new URL(audience);
  } catch {
    return null;
  }
  if (url.protocol === 'https:') return url.origin;
  if (url.protocol === 'http:' && url.hostname === 'localhost') return url.origin;
  return null;
}

export function handleLogout(req: Request, audience: string): Response {
  try {
    const expectedOrigin = audienceOrigin(audience);
    if (expectedOrigin === null) {
      return new Response('misconfigured', {
        status: 500,
        headers: { 'Cache-Control': 'no-store' },
      });
    }

    if (req.method !== 'POST') {
      return new Response('method not allowed', {
        status: 405,
        headers: { Allow: 'POST', 'Cache-Control': 'no-store' },
      });
    }

    const origin = req.headers.get('origin');
    if (origin === null || origin !== expectedOrigin) {
      return new Response('bad origin', {
        status: 403,
        headers: { 'Cache-Control': 'no-store' },
      });
    }

    return new Response(null, {
      status: 303,
      headers: {
        Location: '/',
        'Set-Cookie': `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`,
        'Cache-Control': 'no-store',
      },
    });
  } catch {
    return new Response('bad request', {
      status: 400,
      headers: { 'Cache-Control': 'no-store' },
    });
  }
}
