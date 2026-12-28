import { describe, expect, test } from 'bun:test';
import { handleHandoff, type HandoffConfig } from './handoff';
import { verifyLoginToken } from './login-token';

const AUDIENCE = 'https://code.flisk.si';
const ORIGIN = 'https://code.flisk.si';
const SECRET = 'x'.repeat(40);
const URL_BASE = 'https://code.flisk.si/auth/handoff';
const NOW = Math.floor(Date.parse('2026-12-04T12:00:00Z') / 1000);

const b64u = (bytes: Uint8Array | ArrayBuffer): string =>
  Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString('base64url');

async function keyPair() {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const raw = await crypto.subtle.exportKey('raw', pair.publicKey);
  return { privateKey: pair.privateKey, publicKeyB64u: b64u(raw) };
}

async function signToken(
  privateKey: CryptoKey,
  claims: Record<string, unknown>,
): Promise<string> {
  const payload = b64u(new TextEncoder().encode(JSON.stringify(claims)));
  const sig = await crypto.subtle.sign('Ed25519', privateKey, new TextEncoder().encode(payload));
  return `${payload}.${b64u(sig)}`;
}

function claimsFor(login = 'octocat', id = 42) {
  return { login, id, aud: AUDIENCE, iat: NOW - 5, exp: NOW + 30 };
}

function form(fields: Record<string, string> | string): string {
  return typeof fields === 'string' ? fields : new URLSearchParams(fields).toString();
}

// Builds a POST. `origin: null` omits the Origin header.
function post(
  body: string,
  {
    url = URL_BASE,
    contentType = 'application/x-www-form-urlencoded',
    origin = ORIGIN,
  }: { url?: string; contentType?: string | null; origin?: string | null } = {},
): Request {
  const headers: Record<string, string> = {};
  if (contentType !== null) headers['Content-Type'] = contentType;
  if (origin !== null) headers['Origin'] = origin;
  return new Request(url, { method: 'POST', headers, body });
}

// POST whose body is a stream of the given chunks, so no Content-Length is sent.
function streamPost(chunks: string[]): Request {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Request(URL_BASE, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: ORIGIN },
    body: stream,
    duplex: 'half',
  } as RequestInit);
}

function stubConfig(overrides: Partial<HandoffConfig> = {}): HandoffConfig {
  return {
    audience: AUDIENCE,
    publicKey: 'unused-by-stub',
    sessionSecret: SECRET,
    now: () => NOW * 1000,
    verify: async (token) => (token === 'good' ? { login: 'octocat', id: 42 } : null),
    ...overrides,
  };
}

describe('handleHandoff: request shape', () => {
  test('GET returns 405 with Allow: POST and never verifies', async () => {
    let calls = 0;
    const cfg = stubConfig({ verify: async () => { calls++; return null; } });
    const res = await handleHandoff(new Request(URL_BASE, { method: 'GET' }), cfg);
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('POST');
    expect(await res.text()).toBe('method not allowed');
    expect(calls).toBe(0);
  });

  test('token in query string returns 400 and verify is not called', async () => {
    let calls = 0;
    const cfg = stubConfig({ verify: async () => { calls++; return { login: 'octocat', id: 42 }; } });
    const res = await handleHandoff(
      post(form({ flisk_token: 'good' }), { url: `${URL_BASE}?flisk_token=good` }),
      cfg,
    );
    expect(res.status).toBe(400);
    expect(await res.text()).toBe('token must not be in the URL');
    expect(calls).toBe(0);
  });

  test('token in URL fragment returns 400 and verify is not called', async () => {
    let calls = 0;
    const cfg = stubConfig({ verify: async () => { calls++; return null; } });
    const res = await handleHandoff(post(form({ flisk_token: 'good' }), { url: `${URL_BASE}#flisk_token=good` }), cfg);
    expect(res.status).toBe(400);
    expect(await res.text()).toBe('token must not be in the URL');
    expect(calls).toBe(0);
  });

  test('FLISK_TOKEN in the query string (any case) is rejected', async () => {
    let calls = 0;
    const cfg = stubConfig({ verify: async () => { calls++; return { login: 'octocat', id: 42 }; } });
    const res = await handleHandoff(
      post(form({ flisk_token: 'good' }), { url: `${URL_BASE}?next=/&FLISK_TOKEN=good` }),
      cfg,
    );
    expect(res.status).toBe(400);
    expect(await res.text()).toBe('token must not be in the URL');
    expect(calls).toBe(0);
  });

  test('wrong content-type returns 415', async () => {
    const res = await handleHandoff(post('{"flisk_token":"good"}', { contentType: 'application/json' }), stubConfig());
    expect(res.status).toBe(415);
  });

  test('missing content-type returns 415', async () => {
    const res = await handleHandoff(post(form({ flisk_token: 'good' }), { contentType: null }), stubConfig());
    expect(res.status).toBe(415);
  });

  test('content-type with a suffix after the media type returns 415', async () => {
    const res = await handleHandoff(
      post(form({ flisk_token: 'good' }), { contentType: 'application/x-www-form-urlencodedXYZ' }),
      stubConfig(),
    );
    expect(res.status).toBe(415);
  });

  test('content-type is matched case-insensitively', async () => {
    const res = await handleHandoff(
      post(form({ flisk_token: 'good' }), { contentType: 'Application/X-WWW-Form-Urlencoded; charset=utf-8' }),
      stubConfig(),
    );
    expect(res.status).toBe(303);
  });
});

describe('handleHandoff: configuration', () => {
  const cases: Array<[string, Partial<HandoffConfig>]> = [
    ['empty audience', { audience: '' }],
    ['non-URL audience', { audience: 'code.flisk.si' }],
    ['empty publicKey', { publicKey: '' }],
    ['short sessionSecret', { sessionSecret: 'x'.repeat(31) }],
    ['sessionSecret short after trimming', { sessionSecret: `  ${'x'.repeat(30)}  ` }],
  ];

  for (const [name, overrides] of cases) {
    test(`${name} returns 500 misconfigured and verify is not called`, async () => {
      let calls = 0;
      const cfg = stubConfig({ ...overrides, verify: async () => { calls++; return { login: 'octocat', id: 42 }; } });
      const res = await handleHandoff(post(form({ flisk_token: 'good' })), cfg);
      expect(res.status).toBe(500);
      expect(await res.text()).toBe('misconfigured');
      expect(calls).toBe(0);
    });
  }
});

describe('handleHandoff: origin', () => {
  test('missing Origin returns 403 and verify is not called', async () => {
    let calls = 0;
    const cfg = stubConfig({ verify: async () => { calls++; return { login: 'octocat', id: 42 }; } });
    const res = await handleHandoff(post(form({ flisk_token: 'good' }), { origin: null }), cfg);
    expect(res.status).toBe(403);
    expect(await res.text()).toBe('bad origin');
    expect(calls).toBe(0);
  });

  test('wrong Origin returns 403 and verify is not called', async () => {
    let calls = 0;
    const cfg = stubConfig({ verify: async () => { calls++; return { login: 'octocat', id: 42 }; } });
    const res = await handleHandoff(post(form({ flisk_token: 'good' }), { origin: 'https://evil.example' }), cfg);
    expect(res.status).toBe(403);
    expect(await res.text()).toBe('bad origin');
    expect(calls).toBe(0);
  });
});

describe('handleHandoff: body size', () => {
  test('Content-Length above 8192 returns 413 and verify is not called', async () => {
    let calls = 0;
    const cfg = stubConfig({ verify: async () => { calls++; return { login: 'octocat', id: 42 }; } });
    const big = new Request(URL_BASE, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: ORIGIN,
        'Content-Length': '9000',
      },
      body: form({ flisk_token: 'good' }),
    });
    const res = await handleHandoff(big, cfg);
    expect(res.status).toBe(413);
    expect(calls).toBe(0);
  });

  test('streamed body over 8192 bytes without Content-Length returns 413', async () => {
    let calls = 0;
    const cfg = stubConfig({ verify: async () => { calls++; return { login: 'octocat', id: 42 }; } });
    const filler = 'a'.repeat(4096);
    const res = await handleHandoff(streamPost(['flisk_token=good&pad=', filler, filler, filler]), cfg);
    expect(res.status).toBe(413);
    expect(calls).toBe(0);
  });

  test('body of exactly 8192 bytes is read', async () => {
    const pad = 'a'.repeat(8192 - 'flisk_token=good&pad='.length);
    const res = await handleHandoff(post(`flisk_token=good&pad=${pad}`), stubConfig());
    expect(res.status).toBe(303);
  });
});

describe('handleHandoff: form field', () => {
  test('missing field returns 400', async () => {
    const res = await handleHandoff(post(form({ other: 'x' })), stubConfig());
    expect(res.status).toBe(400);
    expect(await res.text()).toBe('missing token');
  });

  test('empty field returns 400', async () => {
    const res = await handleHandoff(post(form({ flisk_token: '' })), stubConfig());
    expect(res.status).toBe(400);
    expect(await res.text()).toBe('missing token');
  });

  test('duplicate field returns 400 "duplicate token" without verifying', async () => {
    let calls = 0;
    const cfg = stubConfig({ verify: async () => { calls++; return { login: 'octocat', id: 42 }; } });
    const res = await handleHandoff(post('flisk_token=good&flisk_token=good'), cfg);
    expect(res.status).toBe(400);
    expect(await res.text()).toBe('duplicate token');
    expect(calls).toBe(0);
  });

  test('invalid token returns 401 with no detail', async () => {
    const res = await handleHandoff(post(form({ flisk_token: 'bad' })), stubConfig());
    expect(res.status).toBe(401);
    expect(await res.text()).toBe('sign-in failed');
  });

  test('verify receives the token, audience, and public key', async () => {
    const seen: unknown[] = [];
    const cfg = stubConfig({
      publicKey: 'PUB',
      verify: async (...args) => { seen.push(args); return null; },
    });
    await handleHandoff(post(form({ flisk_token: 'tok' })), cfg);
    expect(seen).toEqual([['tok', 'PUB', AUDIENCE, NOW * 1000]]);
  });

  test('garbage body never throws', async () => {
    const garbage = [
      '%%%%',
      '\u0000\u0001￿',
      '=&&==&flisk_token',
      '%E0%A4%A',
      'flisk_token=%ZZ',
    ];
    for (const body of garbage) {
      const res = await handleHandoff(post(body), stubConfig());
      expect([400, 401]).toContain(res.status);
      const text = await res.text();
      expect(text).not.toContain('Error');
      expect(text).not.toContain('stack');
    }
  });

  test('a body that cannot be read returns 400 bad request', async () => {
    const req = post(form({ flisk_token: 'good' }));
    await req.text(); // consume so the handler's read throws
    const res = await handleHandoff(req, stubConfig());
    expect(res.status).toBe(400);
    expect(await res.text()).toBe('bad request');
  });

  test('a throwing verifier returns 400 bad request with no stack trace', async () => {
    const cfg = stubConfig({ verify: async () => { throw new Error('boom /secret/path'); } });
    const res = await handleHandoff(post(form({ flisk_token: 'good' })), cfg);
    expect(res.status).toBe(400);
    expect(await res.text()).toBe('bad request');
  });
});

describe('handleHandoff: success', () => {
  test('valid token returns 303 to / with an HttpOnly SameSite=Strict cookie', async () => {
    const res = await handleHandoff(post(form({ flisk_token: 'good' })), stubConfig());
    expect(res.status).toBe(303);
    expect(res.headers.get('Location')).toBe('/');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    const cookie = res.headers.get('Set-Cookie') ?? '';
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain('Secure');
  });

  test('cookie is built from the verified login, secret and clock', async () => {
    const calls: unknown[] = [];
    const cfg = stubConfig({
      makeCookie: (...args) => { calls.push(args); return 'hx_session=stub; Path=/'; },
    });
    const res = await handleHandoff(post(form({ flisk_token: 'good' })), cfg);
    expect(calls).toEqual([['octocat', SECRET, NOW * 1000]]);
    expect(res.headers.get('Set-Cookie')).toBe('hx_session=stub; Path=/');
  });

  test('success response never echoes the token or login', async () => {
    const res = await handleHandoff(post(form({ flisk_token: 'good' })), stubConfig());
    const body = await res.text();
    expect(body).toBe('');
    expect(body).not.toContain('good');
    expect(body).not.toContain('octocat');
    expect(JSON.stringify([...res.headers.entries()])).not.toContain('good');
    expect(res.headers.get('Set-Cookie')).not.toContain('good.');
  });

  test('end to end with a real Ed25519 signed token', async () => {
    const { privateKey, publicKeyB64u } = await keyPair();
    const token = await signToken(privateKey, claimsFor('octocat', 42));
    const cfg: HandoffConfig = {
      audience: AUDIENCE,
      publicKey: publicKeyB64u,
      sessionSecret: SECRET,
      now: () => NOW * 1000,
    };
    const res = await handleHandoff(post(form({ flisk_token: token })), cfg);
    expect(res.status).toBe(303);
    expect(res.headers.get('Location')).toBe('/');
    const cookie = res.headers.get('Set-Cookie') ?? '';
    expect(cookie).toContain('hx_session=');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect(await res.text()).toBe('');
  });

  test('end to end rejects a token signed by another key', async () => {
    const trusted = await keyPair();
    const attacker = await keyPair();
    const token = await signToken(attacker.privateKey, claimsFor());
    const cfg: HandoffConfig = {
      audience: AUDIENCE,
      publicKey: trusted.publicKeyB64u,
      sessionSecret: SECRET,
      verify: verifyLoginToken,
      now: () => NOW * 1000,
    };
    const res = await handleHandoff(post(form({ flisk_token: token })), cfg);
    expect(res.status).toBe(401);
    expect(res.headers.get('Set-Cookie')).toBeNull();
  });

  test('end to end rejects an expired token', async () => {
    const { privateKey, publicKeyB64u } = await keyPair();
    const token = await signToken(privateKey, { login: 'octocat', id: 42, aud: AUDIENCE, iat: NOW - 200, exp: NOW - 100 });
    const cfg: HandoffConfig = {
      audience: AUDIENCE,
      publicKey: publicKeyB64u,
      sessionSecret: SECRET,
      verify: verifyLoginToken,
      now: () => NOW * 1000,
    };
    const res = await handleHandoff(post(form({ flisk_token: token })), cfg);
    expect(res.status).toBe(401);
  });
});
