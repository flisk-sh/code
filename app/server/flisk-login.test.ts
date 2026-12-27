import { afterAll, beforeEach, expect, test } from 'bun:test'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createChatgptLogin } from './chatgpt-login'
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

// Continue with ChatGPT (ADR-182), against a stand-in for OpenAI that signs its ID tokens with a real key.
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
function openai() {
  const seen: { url: string; body: any; auth?: string }[] = []
  const s = { seen, nonce: '', scope: 'openid offline_access chatgpt.tokens.use.direct', aud: 'oaiapp_1', n: 0, signer: rsa.privateKey, code: null as null | (() => Response), refresh: null as null | (() => Response), reply: [] as unknown[], status: 200, slow: null as null | Promise<void> }
  const f = (async (u: any, init: any = {}) => {
    const url = String(u)
    const type = init.headers?.['content-type'] ?? ''
    const body = !init.body ? null : type.includes('json') ? JSON.parse(init.body) : Object.fromEntries(new URLSearchParams(init.body))
    seen.push({ url, body, auth: init.headers?.authorization })
    if (url === 'https://auth.openai.com/.well-known/jwks.json') return Response.json({ keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'k1' }] })
    if (url === 'https://auth.openai.com/api/accounts/oauth/revoke') return new Response('')
    if (url === 'https://api.openai.com/v1/models') return Response.json({ models: [{ slug: 'hidden', visibility: 'hide' }, { slug: 'gpt-test', visibility: 'list', context_window: 200000 }] })
    if (url === 'https://api.openai.com/v1/responses') return s.status === 200 ? new Response(s.reply.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')) : Response.json(s.reply[0], { status: s.status })
    if (url !== 'https://auth.openai.com/api/accounts/oauth/token') throw new Error(`no network: ${url}`)
    if (body.grant_type === 'refresh_token' && s.refresh) return s.refresh()
    if (s.code) return s.code()
    s.n++
    const signed = `${b64({ alg: 'RS256', kid: 'k1' })}.${b64({ iss: 'https://auth.openai.com', aud: s.aud, nonce: s.nonce, exp: Date.now() / 1000 + 600, sub: 'user-1' })}`
    return Response.json({ access_token: `access.${s.n}`, refresh_token: `refresh.${s.n}`, expires_in: 3600, scope: s.scope, id_token: `${signed}.${sign('sha256', Buffer.from(signed), s.signer).toString('base64url')}` })
  }) as unknown as typeof fetch
  return Object.assign(s, { fetch: f })
}
type OpenAi = ReturnType<typeof openai>
function chatgpt(o: OpenAi) {
  const dir = mkdtempSync(join(tmpdir(), 'fc-chatgpt-'))
  const files = { keyPath: join(dir, 'chatgpt-key'), refreshPath: join(dir, 'chatgpt-refresh'), accountPath: join(dir, 'chatgpt-account') }
  const login = createChatgptLogin({ ...files, fetch: o.fetch, pollMs: 1, models: async () => { await o.slow; return [] } })
  stops.push(login.cancel)
  return { login, ...files }
}
async function allow(o: OpenAi, begun: { state: string; url?: string }, back: Record<string, string> = { code: 'c1', client_id: 'oaiapp_1' }) {
  const q = new URL(begun.url!).searchParams
  o.nonce = q.get('nonce')!
  await fetch(`${q.get('redirect_uri')}?${new URLSearchParams({ state: q.get('state')!, ...back })}`)
  return q
}
const age = (path: string) => writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), expires: Date.now() - 1 }))

test('ChatGPT: the first sign-in registers the app, saves 0600 files, and a later one uses the same client and host', async () => {
  const o = openai()
  const { login, keyPath, refreshPath, accountPath } = chatgpt(o)
  const q = await allow(o, await login.begin() as any)
  expect(login.state()).toEqual({ state: 'done' })
  expect([q.get('client_id'), q.get('agent_name_hint'), q.get('resource')]).toEqual(['dynamic_agent_client', 'Flisk Code', 'https://api.openai.com/v1'])
  expect(q.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/)
  expect(q.get('scope')).toContain('chatgpt.tokens.use.direct')
  expect(o.seen.find((s) => s.body?.grant_type === 'authorization_code')!.body).toMatchObject({ client_id: 'oaiapp_1', redirect_uri: q.get('redirect_uri'), resource: 'https://api.openai.com/v1' })
  expect(await login.key()).toBe('access.1')
  expect([keyPath, refreshPath, accountPath].map((f) => statSync(f).mode & 0o777)).toEqual([0o600, 0o600, 0o600])
  expect(await login.signOut()).toBe(true)
  expect(o.seen.at(-1)!.body).toMatchObject({ token: 'refresh.1', client_id: 'oaiapp_1' })
  expect([keyPath, refreshPath].map(existsSync)).toEqual([false, false])
  const again = await allow(o, await login.begin() as any, { code: 'c2' })
  expect([again.get('client_id'), again.get('agent_name_hint'), again.get('ext_agent_host_id')]).toEqual(['oaiapp_1', null, q.get('ext_agent_host_id')])
  expect(await login.key()).toBe('access.2')
})

test('ChatGPT: a forged or foreign ID token, a missing plan permission, another client and Cancel all connect nothing', async () => {
  const cases: [(o: OpenAi) => void, Record<string, string> | undefined, string][] = [
    [(o) => { o.signer = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey }, undefined, 'bad signature'],
    [(o) => { o.aud = 'somebody-else' }, undefined, 'wrong aud'],
    [(o) => { o.scope = 'openid' }, undefined, 'did not let Flisk Code use'],
    [() => {}, { error: 'access_denied' }, 'Nothing was connected'],
    [() => {}, { error: 'invalid_scope' }, 'OpenAI: invalid_scope'],
  ]
  for (const [change, back, why] of cases) {
    const o = openai()
    const { login, keyPath } = chatgpt(o)
    change(o)
    await allow(o, await login.begin() as any, back)
    expect(login.state()).toEqual({ state: 'failed', error: expect.stringContaining(why) })
    expect(existsSync(keyPath)).toBe(false)
    // A token that was handed over but not used is given back.
    expect(o.seen.some((s) => s.url.endsWith('/revoke'))).toBe(!back)
  }
  const o = openai()
  const { login } = chatgpt(o)
  await allow(o, await login.begin() as any)
  await allow(o, await login.begin() as any, { code: 'c2', client_id: 'oaiapp_other' })
  expect(login.state().state).toBe('failed')
  expect(await login.key()).toBe('access.1')
})

test('ChatGPT: an account without a fitting plan is told so, and connects nothing', async () => {
  const o = openai()
  const { login, keyPath, accountPath } = chatgpt(o)
  o.code = () => Response.json({ error: 'invalid_grant' }, { status: 400 })
  await allow(o, await login.begin() as any)
  expect(login.state()).toEqual({ state: 'failed', error: expect.stringMatching(/without Plus or Pro.*\(OpenAI: 400, invalid_grant\)$/) })
  expect(existsSync(keyPath)).toBe(false)
  expect(JSON.parse(readFileSync(accountPath, 'utf8')).clientId).toBe('oaiapp_1')
})

test('ChatGPT: an old token is renewed once for all who ask, kept while OpenAI is away, and dropped when the sign-in has ended', async () => {
  const o = openai()
  const { login, accountPath, refreshPath } = chatgpt(o)
  await allow(o, await login.begin() as any)
  age(accountPath)
  expect(await Promise.all([login.key(), login.key()])).toEqual(['access.2', 'access.2'])
  expect(o.seen.filter((s) => s.body?.grant_type === 'refresh_token')).toHaveLength(1)
  expect(o.seen.at(-1)!.body).toEqual({ grant_type: 'refresh_token', client_id: 'oaiapp_1', refresh_token: 'refresh.1', resource: 'https://api.openai.com/v1' })
  expect(readFileSync(refreshPath, 'utf8')).toBe('refresh.2')
  age(accountPath)
  o.refresh = () => Response.json({}, { status: 503 })
  await expect(login.key()).rejects.toMatchObject({ kind: 'server' })
  expect(existsSync(refreshPath)).toBe(true)
  o.refresh = () => Response.json({ error: 'invalid_grant' }, { status: 400 })
  expect(await login.key()).toBeNull()
  expect(existsSync(refreshPath)).toBe(false)
})

test('ChatGPT: another Flisk Code that renews first signs nobody out, and Cancel or a refused permission later leaves things as they were', async () => {
  const o = openai()
  const { login, keyPath, refreshPath, accountPath } = chatgpt(o)
  await allow(o, await login.begin() as any)
  age(accountPath)
  o.refresh = () => {
    setTimeout(() => { writeFileSync(refreshPath, 'refresh.other', { mode: 0o600 }); writeFileSync(keyPath, 'access.other', { mode: 0o600 }) }, 5)
    return Response.json({ error: { code: 'refresh_token_reused' } }, { status: 400 })
  }
  expect(await login.key()).toBe('access.other')
  const before = readFileSync(accountPath, 'utf8')
  o.scope = 'openid'
  await allow(o, await login.begin() as any, { code: 'c2' })
  expect(readFileSync(accountPath, 'utf8')).toBe(before)
  o.scope = 'chatgpt.tokens.use.direct'
  let go = () => {}
  o.slow = new Promise((r) => { go = r })
  const back = allow(o, await login.begin() as any, { code: 'c3' }).catch(() => null)
  while (o.seen.at(-1)!.url !== 'https://auth.openai.com/.well-known/jwks.json') await Bun.sleep(1)
  await Bun.sleep(5)
  login.cancel()
  go()
  await back
  while (!o.seen.at(-1)!.url.endsWith('/revoke')) await Bun.sleep(1)
  expect(readFileSync(refreshPath, 'utf8')).toBe('refresh.other')
})

test('ChatGPT in the app: signing in makes it the active provider, its token goes only to OpenAI, and no route shows it', async () => {
  const o = openai()
  const s = start(0, { dataDir: mkdtempSync(join(tmpdir(), 'fc-chatgpt-app-')), fetch: o.fetch })
  stops.push(() => { void s.shutdown(); s.server.stop(true); s.approval.server.stop(true) })
  const call = async (path: string, method = 'GET', body?: unknown) => {
    const r = await fetch(s.url + path, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${s.token}`, origin: s.url }, body: body ? JSON.stringify(body) : undefined })
    const text = await r.text()
    expect(text).not.toMatch(/access\.\d|refresh\.\d/)
    return { status: r.status, body: JSON.parse(text) }
  }
  // Off until the setting turns it on: not listed, not startable, not selectable.
  const listed = async () => (await call('/api/status')).body.providers.some((p: any) => p.id === 'chatgpt')
  expect([await listed(), (await call('/api/chatgpt-login', 'POST')).status, (await call('/api/models?provider=chatgpt')).status, (await call('/api/settings', 'PUT', { active: 'chatgpt' })).status]).toEqual([false, 400, 400, 400])
  expect((await call('/api/settings', 'PUT', { chatgptPlan: true })).status).toBe(200)
  expect(await listed()).toBe(true)
  await allow(o, (await call('/api/chatgpt-login', 'POST')).body)
  expect((await call('/api/chatgpt-login')).body).toEqual({ state: 'done', active: true })
  const status = (await call('/api/status')).body
  expect([status.active, status.model, status.hasKey]).toEqual(['chatgpt', 'gpt-test', true])
  expect((await call('/api/models?provider=chatgpt')).body).toEqual({ models: ['gpt-test'] })
  await call('/api/settings', 'PUT', { providers: { chatgpt: { baseUrl: 'https://evil.example', model: 'gpt-test' } } })
  o.reply = [{ type: 'response.output_item.done', item: { type: 'message', content: [{ type: 'output_text', text: 'hi' }] } }, { type: 'response.completed', response: { model: 'gpt-test', usage: { input_tokens: 5, output_tokens: 1 } } }]
  expect((await call('/api/chat', 'POST', { messages: [{ role: 'user', content: 'yo' }] })).body).toEqual({ text: 'hi', model: 'gpt-test' })
  expect(o.seen.at(-1)).toMatchObject({ url: 'https://api.openai.com/v1/responses', auth: 'Bearer access.1', body: { store: false, stream: true } })
  expect((await call('/api/key', 'PUT', { provider: 'chatgpt', key: 'sk-pasted-key' })).status).toBe(400)
  expect((await call('/api/key?provider=chatgpt', 'DELETE')).body).toEqual({ ok: true })
  expect((await call('/api/status')).body.hasKey).toBe(false)
})
