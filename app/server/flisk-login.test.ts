import { afterAll, beforeEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFliskLogin, matchCode } from './flisk-login'
import { start } from './index'

// Stands in for connectors.flisk.si. `answer` is what /agent/token says.
const KEY = 'fi-from-the-sign-in-1'
let asked: { path: string; body: any }[] = []
let answer: () => Response
let revokeStatus = 200
let refreshes = 0
const connectors = (async (u: any, init: any) => {
  const url = new URL(String(u))
  if (url.origin !== 'https://connectors.flisk.si') throw new Error(`no network: ${url.origin}`)
  const body = url.pathname === '/agent/register' ? JSON.parse(init.body) : Object.fromEntries(new URLSearchParams(init.body))
  asked.push({ path: url.pathname, body })
  if (url.pathname === '/agent/register') return Response.json({ client_id: 'client-1' }, { status: 201 })
  if (url.pathname === '/agent/revoke') return Response.json({}, { status: revokeStatus })
  return answer()
}) as unknown as typeof fetch
const good = () => Response.json({ access_token: 'fat_x', refresh_token: `frt_token-${++refreshes}`, login: 'octo', flisk_ai_key: KEY })
beforeEach(() => { asked = []; answer = good; revokeStatus = 200; refreshes = 0 })

const stops: (() => void)[] = []
afterAll(() => stops.forEach((f) => f()))
function make(waitMs?: number) {
  const dir = mkdtempSync(join(tmpdir(), 'fc-login-'))
  const files = { keyPath: join(dir, 'key'), tokenPath: join(dir, 'flisk-login') }
  const login = createFliskLogin({ ...files, fetch: connectors, waitMs })
  stops.push(login.cancel)
  return { login, ...files }
}
async function begin(login: ReturnType<typeof createFliskLogin>) {
  const s = await login.begin()
  if (s.state !== 'waiting') throw new Error(s.state)
  const q = new URL(s.url).searchParams
  return { code: s.code, q, back: (over: Record<string, string> = {}) => fetch(`${q.get('redirect_uri')}?${new URLSearchParams({ code: 'c1', state: q.get('state')!, ...over })}`) }
}
const revoked = () => asked.filter((a) => a.path === '/agent/revoke').map((a) => a.body.token)

test('the code is the one connectors shows for the same challenge', () => {
  expect(matchCode('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')).toBe('MPSN-WVDN')
})

test('a sign-in saves the key and the sign-out token in 0600 files and shows neither', async () => {
  const { login, keyPath, tokenPath } = make()
  const { q, code, back } = await begin(login)
  expect(q.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
  expect([q.get('connectors'), q.get('code_challenge_method')]).toEqual(['flisk-ai', 'S256'])
  expect(code).toBe(matchCode(q.get('code_challenge')!))
  const html = await (await back()).text()
  expect(html).toContain('You are signed in')
  expect(login.state()).toEqual({ state: 'done' })
  const sent = asked.find((a) => a.path === '/agent/token')!.body
  expect(createHash('sha256').update(sent.code_verifier).digest('base64url')).toBe(q.get('code_challenge')!)
  expect([sent.redirect_uri, sent.client_id]).toEqual([q.get('redirect_uri')!, 'client-1'])
  expect(readFileSync(keyPath, 'utf8')).toBe(KEY)
  expect([keyPath, tokenPath].map((f) => statSync(f).mode & 0o777)).toEqual([0o600, 0o600])
  expect(html + JSON.stringify(login.state())).not.toMatch(/fi-|frt_/)
})

test('an answer with a wrong state changes nothing, and the right one still works, once', async () => {
  const { login, keyPath } = make()
  const { back } = await begin(login)
  expect((await back({ state: 'guess' })).status).toBe(400)
  expect(login.state().state).toBe('waiting')
  expect(existsSync(keyPath)).toBe(false)
  expect((await back()).status).toBe(200)
  expect((await back()).status).toBe(400)
  expect(asked.filter((a) => a.path === '/agent/token')).toHaveLength(1)
})

test('Cancel in the browser, and a refusal from connectors, say why and save nothing', async () => {
  const { login, keyPath } = make()
  const first = await begin(login)
  await fetch(`${first.q.get('redirect_uri')}?${new URLSearchParams({ error: 'access_denied', state: first.q.get('state')! })}`)
  expect(login.state()).toEqual({ state: 'failed', error: expect.stringContaining('Cancel') })
  answer = () => Response.json({ error: 'key_limit', error_description: '<b>x</b>' }, { status: 400 })
  const html = await (await (await begin(login)).back()).text()
  expect(login.state()).toEqual({ state: 'failed', error: expect.stringContaining('Remove one') })
  expect(html).not.toContain('<b>')
  expect(existsSync(keyPath)).toBe(false)
})

test('a sign-in stopped while its key is on the way does not keep that key', async () => {
  const { login, keyPath } = make()
  const { back } = await begin(login)
  answer = () => { login.cancel(); return good() }
  await back().catch(() => null) // the listener closes with the cancel
  for (let i = 0; i < 100 && !revoked().length; i++) await Bun.sleep(5)
  expect(revoked()).toEqual(['frt_token-1'])
  expect(existsSync(keyPath)).toBe(false)
  expect(login.state()).toEqual({ state: 'idle' })
})

test('nobody answers: it stops by itself', async () => {
  const { login } = make(20)
  await begin(login)
  await Bun.sleep(60)
  expect(login.state().state).toBe('failed')
})

test('signing in again ends the old connection; signing out ends the last one and says when it could not', async () => {
  const { login } = make()
  await (await begin(login)).back()
  await (await begin(login)).back()
  expect(revoked()).toEqual(['frt_token-1'])
  revokeStatus = 503
  expect(await login.signOut()).toBe(false)
  expect(login.signedIn()).toBe(false)
  expect(revoked()).toEqual(['frt_token-1', 'frt_token-2'])
  expect(await login.signOut()).toBe(true)
})

test('the app routes: sign in, status, a pasted key replaces it, remove, and never for another address', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'fc-login-app-'))
  const s = start(0, { dataDir, fetch: connectors })
  stops.push(() => { void s.shutdown(); s.server.stop(true); s.approval.server.stop(true) })
  const call = async (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = { authorization: `Bearer ${s.token}`, origin: s.url }) =>
    fetch(s.url + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined })
  const flisk = async () => ((await (await call('/api/status')).json()) as any).providers.find((p: any) => p.id === 'flisk')
  const signIn = async () => {
    const { url } = (await (await call('/api/flisk-login', 'POST')).json()) as { url: string }
    const q = new URL(url).searchParams
    await fetch(`${q.get('redirect_uri')}?code=c&state=${q.get('state')}`)
  }
  expect((await call('/api/flisk-login', 'POST', undefined, { origin: 'https://evil.test' })).status).toBe(403)
  expect(await flisk()).toMatchObject({ hasKey: false, signIn: true, signedIn: false })
  await signIn()
  expect(await flisk()).toMatchObject({ hasKey: true, signedIn: true })
  await call('/api/key', 'PUT', { provider: 'flisk', key: 'fi-pasted-key-1' })
  expect(revoked()).toEqual(['frt_token-1'])
  expect(await flisk()).toMatchObject({ hasKey: true, signedIn: false })
  await signIn()
  revokeStatus = 503
  expect(await (await call('/api/key?provider=flisk', 'DELETE')).json()).toEqual({ ok: true, stillConnected: true })
  expect(await flisk()).toMatchObject({ hasKey: false, signedIn: false })
  await call('/api/settings', 'PUT', { providers: { flisk: { baseUrl: 'https://other.example' } } })
  expect((await call('/api/flisk-login', 'POST')).status).toBe(400)
  expect((await flisk()).signIn).toBeUndefined()
})
