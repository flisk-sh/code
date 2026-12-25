// Plan G2 hostile-origin suite (ADR-121 D1, D2, D3). Exercises the current server in index.ts.
// Cases the current server does not yet reject are test.todo, pointing at ADR-121; no check is weakened.
import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, existsSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { start } from './index'
import { guard } from './guard'

const keyPath = join(mkdtempSync(join(tmpdir(), 'fcr-hostile-')), 'key')
const s = start(0, { keyPath, dataDir: mkdtempSync(join(tmpdir(), 'fcr-hostile-data-')), fetch: (async () => Response.json({ model: 'm', choices: [] })) as unknown as typeof fetch })
afterAll(() => s.server.stop(true))

const port = Number(new URL(s.url).port)
const good = { authorization: `Bearer ${s.token}` }

// Raw HTTP so the Host header can be set exactly (fetch would normalise it to the URL host).
function raw(opts: { method?: string; path?: string; headers?: Record<string, string>; body?: string }) {
  return new Promise<{ status: number }>((resolve) => {
    const req = request(
      { host: '127.0.0.1', port, method: opts.method ?? 'GET', path: opts.path ?? '/', headers: opts.headers ?? {} },
      (res) => { res.resume(); resolve({ status: res.statusCode ?? 0 }) },
    )
    req.on('error', () => resolve({ status: 0 })) // connection refused or reset counts as rejected
    req.end(opts.body)
  })
}
const put = (headers: Record<string, string>, key = 'fi-hostile-key-123') =>
  raw({ method: 'PUT', path: '/api/key', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ key }) })

test('1. wrong Host (evil.test) is 403 even with a valid token', async () => {
  expect((await raw({ headers: { ...good, host: 'evil.test' } })).status).toBe(403)
})

test('2. localhost and 127.0.0.1 are both accepted; a localhost.evil.test name is 403', async () => {
  expect((await raw({ headers: { ...good, host: `localhost:${port}` } })).status).toBe(200)
  expect((await raw({ headers: { ...good, host: `127.0.0.1:${port}` } })).status).toBe(200)
  expect((await raw({ headers: { ...good, host: `localhost.evil.test:${port}` } })).status).toBe(403)
})
test.todo('2b. the non-canonical host name redirects to the canonical one; no redirect exists yet (ADR-121 D1 open question)')

test('3. evil Origin is 403 on a GET with a valid token', async () => {
  expect((await raw({ headers: { ...good, host: `127.0.0.1:${port}`, origin: 'http://evil.test' } })).status).toBe(403)
})

test('4. null Origin on POST (PUT /api/key) is 403 and writes no key', async () => {
  expect((await put({ ...good, host: `127.0.0.1:${port}`, origin: 'null' })).status).toBe(403)
  expect(existsSync(keyPath)).toBe(false)
})

test('5. missing token is 403', async () => {
  expect((await raw({ headers: { host: `127.0.0.1:${port}` } })).status).toBe(403)
})

test('6. wrong token is 403', async () => {
  expect((await raw({ headers: { host: `127.0.0.1:${port}`, authorization: 'Bearer not-the-token' } })).status).toBe(403)
})

test('7. DNS-rebinding name (127.0.0.1.nip.io) as Host is 403', async () => {
  expect((await raw({ headers: { ...good, host: `127.0.0.1.nip.io:${port}` } })).status).toBe(403)
})

test('8. trailing-dot host (127.0.0.1.:port) is 403', async () => {
  expect((await raw({ headers: { ...good, host: `127.0.0.1.:${port}` } })).status).toBe(403)
})

test('9. oversized header (64 KB Cookie) is refused by the server (431) or the connection closes, even with a valid token', async () => {
  const r = await raw({ headers: { ...good, host: `127.0.0.1:${port}`, cookie: `x=${'a'.repeat(64 * 1024)}` } })
  expect(r.status === 0 || r.status === 431).toBe(true)
})

test('10. cross-origin PUT /api/key is 403 and writes no key', async () => {
  const r = await put({ ...good, host: `127.0.0.1:${port}`, origin: 'http://evil.test', 'sec-fetch-site': 'cross-site' })
  expect(r.status).toBe(403)
  expect(existsSync(keyPath)).toBe(false)
})

test('11. SSE-like GET without token is 403', async () => {
  expect((await raw({ path: '/api/events', headers: { host: `127.0.0.1:${port}` } })).status).toBe(403)
})
test.todo('11b. SSE with a valid bearer token but no session cookie is 401 (ADR-121 D3): the cookie exchange exists (tested below), an SSE route does not')

// Browser session (ADR-121 D3): the one-time launch token is exchanged at POST /session for an HttpOnly cookie.
function rawFull(opts: { method?: string; path?: string; headers?: Record<string, string>; body?: string }) {
  return new Promise<{ status: number; setCookie: string; body: string }>((resolve) => {
    const req = request(
      { host: '127.0.0.1', port, method: opts.method ?? 'GET', path: opts.path ?? '/', headers: opts.headers ?? {} },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (c) => { body += c })
        res.on('end', () => resolve({ status: res.statusCode ?? 0, setCookie: String(res.headers['set-cookie'] ?? ''), body }))
      },
    )
    req.on('error', () => resolve({ status: 0, setCookie: '', body: '' }))
    req.end(opts.body)
  })
}
const hostOnly = { host: `127.0.0.1:${port}` }
const exchange = (token: string) =>
  rawFull({
    method: 'POST',
    path: '/session',
    headers: { ...hostOnly, origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  })

test('12. no credentials: GET / is 403; the launch token is exchanged once for an HttpOnly SameSite=Strict cookie that opens / and the API', async () => {
  expect((await rawFull({ headers: hostOnly })).status).toBe(403)
  const r = await exchange(s.session.launchToken)
  expect(r.status).toBe(200)
  expect(r.setCookie).toMatch(/^fc_session_\d+=[0-9a-f]{64}; HttpOnly; SameSite=Strict; Path=\/$/)
  const cookie = r.setCookie.split(';')[0]
  expect((await rawFull({ headers: { ...hostOnly, cookie } })).status).toBe(200)
  expect((await rawFull({ path: '/api/status', headers: { ...hostOnly, cookie } })).status).toBe(200)
  expect((await exchange(s.session.launchToken)).status).toBe(403) // one-time: a second use is refused
})

test('13. a forged session cookie is 403 on API routes, and the launch token is never accepted in a query string', async () => {
  expect((await rawFull({ path: '/api/status', headers: { ...hostOnly, cookie: `fc_session_${s.server.port}=${'a'.repeat(64)}` } })).status).toBe(403)
  expect((await rawFull({ path: `/?token=${s.session.launchToken}`, headers: hostOnly })).status).toBe(403)
})

// Unit tests of guard(): Host, Origin, token and Sec-Fetch-Site decisions without a server.
const gs = start(0, { dataDir: mkdtempSync(join(tmpdir(), 'fcr-hostile-gs-')) })
afterAll(() => gs.server.stop(true))
const get = (h: Record<string, string>) => fetch(gs.url, { headers: h })
const ok = { authorization: `Bearer ${gs.token}` }

// Unit tests call guard() directly, so Host and Origin values can be set exactly.
const o = { port: 7777, token: 'tok' }
const bearer = { authorization: 'Bearer tok' }
const req = (method: string, headers: Record<string, string>) =>
  new Request('http://127.0.0.1:7777/api/key', { method, headers })
const mut = { ...bearer, origin: 'http://127.0.0.1:7777' }
const status = (r: Request) => guard(r, o)?.status ?? null

test('valid token passes with frame protections', async () => {
  const r = await get(ok)
  expect(r.status).toBe(200)
  expect(r.headers.get('x-frame-options')).toBe('DENY')
})
test('missing or wrong token is 403', async () => {
  expect((await get({})).status).toBe(403)
  expect((await get({ authorization: 'Bearer nope' })).status).toBe(403)
})
test('cross-origin is 403', async () => {
  expect((await get({ ...ok, origin: 'https://evil.example' })).status).toBe(403)
})
test('wrong Host is 403 (DNS rebinding)', async () => {
  expect(status(req('GET', { ...bearer, host: 'evil.test:7777' }))).toBe(403)
  expect(status(req('GET', { ...bearer, host: 'localhost.evil.test:7777' }))).toBe(403)
  expect(status(req('GET', { ...bearer, host: '127.0.0.1.nip.io:7777' }))).toBe(403)
})
test('Host must be exact: allowed names pass, variants and other ports fail', () => {
  expect(status(req('GET', { ...bearer, host: '127.0.0.1:7777' }))).toBeNull()
  expect(status(req('GET', { ...bearer, host: 'localhost:7777' }))).toBeNull()
  for (const host of ['127.0.0.1.:7777', 'localhost.:7777', 'LOCALHOST:7777', 'Localhost:7777', '127.0.0.1:7778', '127.0.0.1', '']) {
    expect(status(req('GET', { ...bearer, host }))).toBe(403)
  }
})
test('GET with valid token and allowed Origin still passes', () => {
  expect(status(req('GET', { ...bearer, host: '127.0.0.1:7777', origin: 'http://127.0.0.1:7777' }))).toBeNull()
  expect(status(req('GET', { ...bearer, host: 'localhost:7777', origin: 'http://localhost:7777' }))).toBeNull()
})
test('GET Origin must be exact: null, other hosts, schemes and case fail', () => {
  for (const origin of ['null', 'http://evil.test:7777', 'https://127.0.0.1:7777', 'http://LOCALHOST:7777', 'http://127.0.0.1:7778']) {
    expect(status(req('GET', { ...bearer, host: '127.0.0.1:7777', origin }))).toBe(403)
  }
})
test('mutating methods without Origin are 403', () => {
  for (const method of ['POST', 'PUT', 'DELETE']) {
    expect(status(req(method, { ...bearer, host: '127.0.0.1:7777' }))).toBe(403)
    expect(status(req(method, { ...bearer, host: '127.0.0.1:7777', origin: 'null' }))).toBe(403)
  }
})
test('mutating methods with allowed Origin and token pass', () => {
  for (const method of ['POST', 'PUT', 'DELETE']) {
    expect(status(req(method, { ...mut, host: '127.0.0.1:7777' }))).toBeNull()
    expect(status(req(method, { ...mut, host: 'localhost:7777', origin: 'http://localhost:7777' }))).toBeNull()
  }
})
test('mutating methods reject cross-site and same-site Sec-Fetch-Site', () => {
  for (const site of ['cross-site', 'same-site']) {
    expect(status(req('POST', { ...mut, host: '127.0.0.1:7777', 'sec-fetch-site': site }))).toBe(403)
  }
  for (const site of ['same-origin', 'none']) {
    expect(status(req('POST', { ...mut, host: '127.0.0.1:7777', 'sec-fetch-site': site }))).toBeNull()
  }
})
test('mutating methods need a valid token even with a good Origin', () => {
  expect(status(req('POST', { origin: 'http://127.0.0.1:7777', host: '127.0.0.1:7777' }))).toBe(403)
  expect(status(req('POST', { ...mut, host: '127.0.0.1:7777', authorization: 'Bearer nope' }))).toBe(403)
})
test('mutating request without Origin is 403 over the real server', async () => {
  const r = await fetch(gs.url, { method: 'POST', headers: ok })
  expect(r.status).toBe(403)
})
