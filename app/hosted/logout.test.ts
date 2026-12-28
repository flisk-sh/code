import { describe, expect, test } from 'bun:test';
import { SESSION_COOKIE } from './session';
import { handleLogout } from './logout';

const AUDIENCE = 'https://code.flisk.si';

function post(headers: Record<string, string> = {}): Request {
  return new Request('https://code.flisk.si/logout', { method: 'POST', headers });
}

describe('handleLogout', () => {
  test('GET returns 405 with Allow: POST and does not clear the session', () => {
    const res = handleLogout(
      new Request('https://code.flisk.si/logout', { method: 'GET' }),
      AUDIENCE,
    );
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('POST');
    expect(res.headers.get('Set-Cookie')).toBeNull();
  });

  test('POST without Origin returns 403', async () => {
    const res = handleLogout(post(), AUDIENCE);
    expect(res.status).toBe(403);
    expect(await res.text()).toBe('bad origin');
    expect(res.headers.get('Set-Cookie')).toBeNull();
  });

  test('POST with a non-URL Origin returns 403', () => {
    const res = handleLogout(post({ origin: 'not a url' }), AUDIENCE);
    expect(res.status).toBe(403);
    expect(res.headers.get('Set-Cookie')).toBeNull();
  });

  test('POST with a foreign https Origin returns 403', () => {
    const res = handleLogout(post({ origin: 'https://evil.com' }), AUDIENCE);
    expect(res.status).toBe(403);
    expect(res.headers.get('Set-Cookie')).toBeNull();
  });

  test('POST with userinfo spoofing the audience returns 403', () => {
    const res = handleLogout(post({ origin: 'https://localhost@evil.com' }), AUDIENCE);
    expect(res.status).toBe(403);
    expect(res.headers.get('Set-Cookie')).toBeNull();
  });

  test('POST with an audience-suffixed host returns 403', () => {
    const res = handleLogout(post({ origin: 'https://code.flisk.si.evil.com' }), AUDIENCE);
    expect(res.status).toBe(403);
    expect(res.headers.get('Set-Cookie')).toBeNull();
  });

  test('POST with a sibling subdomain Origin returns 403', () => {
    const res = handleLogout(post({ origin: 'https://anything.flisk.si' }), AUDIENCE);
    expect(res.status).toBe(403);
    expect(res.headers.get('Set-Cookie')).toBeNull();
  });

  test('POST with the exact audience Origin clears the session cookie', async () => {
    const res = handleLogout(post({ origin: 'https://code.flisk.si' }), AUDIENCE);
    expect(res.status).toBe(303);
    expect(res.headers.get('Location')).toBe('/');
    expect(res.headers.get('Cache-Control')).toBe('no-store');

    const setCookie = res.headers.get('Set-Cookie') ?? '';
    expect(setCookie.startsWith(`${SESSION_COOKIE}=;`)).toBe(true);
    expect(setCookie).toContain('Max-Age=0');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Strict');
    expect(setCookie).toContain('Path=/');
    expect(setCookie.split('=')[0]).toBe(SESSION_COOKIE);

    expect(await res.text()).toBe('');
  });

  test('POST with http://localhost audience and matching Origin is accepted', () => {
    const res = handleLogout(post({ origin: 'http://localhost:3000' }), 'http://localhost:3000');
    expect(res.status).toBe(303);
  });

  test('POST with a non-localhost http Origin is refused', () => {
    const res = handleLogout(post({ origin: 'http://code.flisk.si' }), AUDIENCE);
    expect(res.status).toBe(403);
  });

  test('misconfigured audience returns 500 and clears nothing', async () => {
    const res = handleLogout(post({ origin: 'https://code.flisk.si' }), 'not a url');
    expect(res.status).toBe(500);
    expect(await res.text()).toBe('misconfigured');
    expect(res.headers.get('Set-Cookie')).toBeNull();
  });
});
