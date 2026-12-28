import { describe, expect, test } from 'bun:test';
import {
  SESSION_COOKIE,
  SESSION_SECONDS,
  makeSessionCookie,
  readSession,
} from './session';

const SECRET = 'a'.repeat(32);
const OTHER_SECRET = 'b'.repeat(32);
const NOW = 1_800_000_000_000;

/** Extract the "name=value" pair that a browser would send back. */
function asCookieHeader(setCookie: string): string {
  return setCookie.split(';')[0];
}

describe('makeSessionCookie', () => {
  test('round trip returns the login', () => {
    const cookie = makeSessionCookie('alice-01', SECRET, NOW);
    expect(readSession(asCookieHeader(cookie), SECRET, NOW)).toEqual({ login: 'alice-01' });
  });

  test('cookie carries the required attributes', () => {
    const cookie = makeSessionCookie('alice', SECRET, NOW);
    expect(cookie.startsWith(`${SESSION_COOKIE}=`)).toBe(true);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('Max-Age=28800');
    expect(SESSION_SECONDS).toBe(28800);
  });

  test('throws TypeError for an invalid login', () => {
    for (const bad of ['', 'has space', 'under_score', 'a'.repeat(40), 'dot.name', 'semi;colon']) {
      expect(() => makeSessionCookie(bad, SECRET, NOW)).toThrow(TypeError);
    }
  });

  test('throws TypeError for a short secret', () => {
    expect(() => makeSessionCookie('alice', 'x'.repeat(31), NOW)).toThrow(TypeError);
    expect(() => makeSessionCookie('alice', '', NOW)).toThrow(TypeError);
  });
});

describe('readSession', () => {
  test('a different secret returns null', () => {
    const header = asCookieHeader(makeSessionCookie('alice', SECRET, NOW));
    expect(readSession(header, OTHER_SECRET, NOW)).toBeNull();
  });

  test('a tampered payload returns null', () => {
    const header = asCookieHeader(makeSessionCookie('alice', SECRET, NOW));
    const value = header.slice(`${SESSION_COOKIE}=`.length);
    const [, sig] = value.split('.');
    const forged = Buffer.from(JSON.stringify({ login: 'mallory', exp: NOW + 10 ** 9 })).toString('base64url');
    expect(readSession(`${SESSION_COOKIE}=${forged}.${sig}`, SECRET, NOW)).toBeNull();
  });

  test('a tampered signature returns null', () => {
    const header = asCookieHeader(makeSessionCookie('alice', SECRET, NOW));
    const flipped = header.slice(0, -1) + (header.endsWith('A') ? 'B' : 'A');
    expect(readSession(flipped, SECRET, NOW)).toBeNull();
  });

  test('an expired session returns null', () => {
    const header = asCookieHeader(makeSessionCookie('alice', SECRET, NOW));
    const farFuture = NOW + 365 * 24 * 60 * 60 * 1000;
    expect(readSession(header, SECRET, farFuture)).toBeNull();
    // Exactly at expiry is not valid (exp must be > now).
    expect(readSession(header, SECRET, NOW + SESSION_SECONDS * 1000)).toBeNull();
  });

  test('a missing cookie header returns null', () => {
    expect(readSession(null, SECRET, NOW)).toBeNull();
    expect(readSession('', SECRET, NOW)).toBeNull();
  });

  test('a cookie with a different name returns null', () => {
    const header = asCookieHeader(makeSessionCookie('alice', SECRET, NOW)).replace(
      `${SESSION_COOKIE}=`,
      'other_cookie=',
    );
    expect(readSession(header, SECRET, NOW)).toBeNull();
  });

  test('finds the session among other cookies', () => {
    const header = `theme=dark; ${asCookieHeader(makeSessionCookie('alice', SECRET, NOW))}; x=1`;
    expect(readSession(header, SECRET, NOW)).toEqual({ login: 'alice' });
  });

  test('garbage input never throws and returns null', () => {
    const garbage = [
      `${SESSION_COOKIE}=`,
      `${SESSION_COOKIE}=.`,
      `${SESSION_COOKIE}=..`,
      `${SESSION_COOKIE}=abc.def`,
      `${SESSION_COOKIE}=!!!.???`,
      `${SESSION_COOKIE}=${Buffer.from('not json').toString('base64url')}.${'x'.repeat(43)}`,
      '=;;;',
      'no equals sign at all',
      '\u0000\u0001\u0002',
      `${SESSION_COOKIE}=${'a'.repeat(100000)}`,
    ];
    for (const header of garbage) {
      expect(() => readSession(header, SECRET, NOW)).not.toThrow();
      expect(readSession(header, SECRET, NOW)).toBeNull();
    }
    expect(() => readSession(`${SESSION_COOKIE}=x`, 'short', NOW)).not.toThrow();
    expect(readSession(`${SESSION_COOKIE}=x`, 'short', NOW)).toBeNull();
  });

  test('duplicate session pairs return null, even when one is valid', () => {
    const valid = asCookieHeader(makeSessionCookie('alice', SECRET, NOW));
    const junk = `${SESSION_COOKIE}=junk`;
    expect(readSession(`${valid}; ${junk}`, SECRET, NOW)).toBeNull();
    expect(readSession(`${junk}; ${valid}`, SECRET, NOW)).toBeNull();
    expect(readSession(`${valid}; ${valid}`, SECRET, NOW)).toBeNull();
  });

  test('a cookie named hx_session (without the __Host- prefix) is not accepted', () => {
    const header = asCookieHeader(makeSessionCookie('alice', SECRET, NOW)).replace(
      `${SESSION_COOKIE}=`,
      'hx_session=',
    );
    expect(readSession(header, SECRET, NOW)).toBeNull();
  });

  test('a cookie whose name merely ends in the session name is not accepted', () => {
    const header = asCookieHeader(makeSessionCookie('alice', SECRET, NOW)).replace(
      `${SESSION_COOKIE}=`,
      'xhx_session=',
    );
    expect(readSession(header, SECRET, NOW)).toBeNull();
  });

  test('the session cookie name carries the __Host- prefix', () => {
    expect(SESSION_COOKIE.startsWith('__Host-')).toBe(true);
    expect(makeSessionCookie('alice', SECRET, NOW).startsWith('__Host-hx_session=')).toBe(true);
  });
});
