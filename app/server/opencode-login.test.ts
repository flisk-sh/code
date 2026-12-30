import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createOpencodeLogin } from './opencode-login'
import { defaultSettings, validateSettings } from './provider-settings'
import { createOpenrouterLogin } from './openrouter-login'

const stops: (() => void)[] = []
afterAll(() => stops.forEach((f) => f()))

// Stands in for opencode.ai.
function opencode(tokens: object[]) {
  const asked: { path: string; body: any }[] = []
  const f = (async (u: any, init: any = {}) => {
    const url = new URL(String(u))
    if (url.origin !== 'https://opencode.ai') throw new Error(`no network: ${url.origin}`)
    const body = String(init.body ?? '').startsWith('{') ? JSON.parse(init.body) : Object.fromEntries(new URLSearchParams(init.body))
    asked.push({ path: url.pathname, body })
    if (url.pathname.endsWith('/device/code')) return Response.json({ device_code: 'dev-1', user_code: 'ABCD-EFGH', verification_uri_complete: '/console/device?user_code=ABCD-EFGH', expires_in: 600, interval: 1 })
    if (url.pathname.endsWith('/device/token')) return Response.json(tokens.shift() ?? { error: 'authorization_pending' })
    if (url.pathname.endsWith('/api/user')) return Response.json({ id: 'u1' })
    return Response.json({})
  }) as unknown as typeof fetch
  const dir = mkdtempSync(join(tmpdir(), 'fc-oc-'))
  const files = { keyPath: join(dir, 'opencode-key'), refreshPath: join(dir, 'opencode-refresh'), accountPath: join(dir, 'opencode-account') }
  let done: string[] | null = null
  const login = createOpencodeLogin({ ...files, fetch: f, pollMs: 5, models: async () => ['m1'], onSignedIn: (m) => { done = m } })
  stops.push(login.cancel)
  return { login, asked, files, done: () => done }
}
const settled = async (state: () => { state: string }) => { for (let i = 0; i < 200 && state().state === 'waiting'; i++) await Bun.sleep(5) }

test('OpenCode: the page and the code come back, and the tokens go to 0600 files', async () => {
  const o = opencode([{ error: 'authorization_pending' }, { access_token: 'access-token-1', refresh_token: 'refresh-token-1', expires_in: 3600 }])
  expect(await o.login.begin()).toEqual({ state: 'waiting', url: 'https://opencode.ai/console/device?user_code=ABCD-EFGH', code: 'ABCD-EFGH' })
  await settled(o.login.state)
  expect(o.login.state()).toEqual({ state: 'done' })
  expect(o.done()).toEqual(['m1'])
  expect(await o.login.key()).toBe('access-token-1')
  for (const file of Object.values(o.files)) expect(statSync(file).mode & 0o777).toBe(0o600)
})

test('OpenCode: a token near its end is renewed once, and a dead sign-in is forgotten', async () => {
  const o = opencode([{ access_token: 'access-token-1', refresh_token: 'refresh-token-1', expires_in: 1 }, { access_token: 'access-token-2', refresh_token: 'refresh-token-2', expires_in: 1 }, { error: 'invalid_grant' }])
  await o.login.begin()
  await settled(o.login.state)
  expect(await Promise.all([o.login.key(), o.login.key()])).toEqual(['access-token-2', 'access-token-2'])
  expect(readFileSync(o.files.refreshPath, 'utf8').trim()).toBe('refresh-token-2')
  // The second renewal is refused.
  expect(await o.login.key()).toBeNull()
  expect(o.login.signedIn()).toBe(false)
})

test('OpenCode: a pasted key is sent as it is, and a no connects nothing', async () => {
  const o = opencode([{ error: 'access_denied' }])
  writeFileSync(o.files.keyPath, 'pasted-opencode-key\n', { mode: 0o600 })
  await o.login.begin()
  await settled(o.login.state)
  expect(o.login.state().state).toBe('failed')
  expect(await o.login.key()).toBe('pasted-opencode-key')
  expect(await o.login.signOut()).toBe(true)
  expect(await o.login.key()).toBe('pasted-opencode-key')
})

test('OpenRouter: the code is exchanged with PKCE for a key', async () => {
  const sent: any[] = []
  const f = (async (u: any, init: any) => { sent.push([String(u), JSON.parse(init.body)]); return Response.json({ key: 'sk-or-v1-test' }) }) as unknown as typeof fetch
  const keyPath = join(mkdtempSync(join(tmpdir(), 'fc-or-')), 'openrouter-key')
  const login = createOpenrouterLogin({ keyPath, fetch: f })
  stops.push(login.cancel)
  const s = await login.begin()
  if (s.state !== 'waiting') throw new Error(s.state)
  const q = new URL(s.url).searchParams
  const callback = new URL(q.get('callback_url')!)
  expect([callback.hostname, callback.pathname, q.get('code_challenge_method'), q.get('key_label')]).toEqual(['127.0.0.1', '/callback', 'S256', 'Flisk Code'])
  callback.searchParams.set('code', 'c1')
  expect(await (await fetch(callback)).text()).toContain('You are signed in')
  expect(readFileSync(keyPath, 'utf8').trim()).toBe('sk-or-v1-test')
  expect([sent[0][0], sent[0][1].code, sent[0][1].code_verifier.length > 30]).toEqual(['https://openrouter.ai/api/v1/auth/keys', 'c1', true])
})

test('OpenRouter keeps its own address', () => {
  const typed = validateSettings({ providers: { openrouter: { baseUrl: 'https://elsewhere.example/v1' } } }, defaultSettings())
  expect(typed.ok && typed.value.providers.openrouter.baseUrl).toBe('https://openrouter.ai/api/v1')
})
