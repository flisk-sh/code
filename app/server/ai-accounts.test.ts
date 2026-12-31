import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clientHeaders } from '../../packages/core/src/provider'
import { createAiAccounts } from './ai-accounts'
import { start } from './index'
import type { LoginState } from './loopback-login'
import { accountUrl, defaultSettings, validateSettings } from './provider-settings'

const stops: (() => void)[] = []
afterAll(() => stops.forEach((f) => f()))
const INFERENCE = 'https://inference.flisk.si'
const KEY = 'flisk-key-123456'
const row = (provider: string, state: string, more = {}) => ({ provider, name: provider, sign_in: true, state, connected: state === 'connected', connect: `${INFERENCE}/connect/${provider}?as=kate`, base_url: accountUrl(provider), ...more })

// Stands in for inference.flisk.si. `rows` is what the list says now.
function inference(rows: object[]) {
  const it = { rows, status: 200, sent: [] as { method: string; path: string; auth: string | null }[], fetch: null as unknown as typeof fetch }
  it.fetch = (async (u: any, init: any = {}) => {
    const url = new URL(String(u))
    if (url.origin !== INFERENCE) throw new Error(`no network: ${url.origin}`)
    it.sent.push({ method: init.method ?? 'GET', path: url.pathname, auth: new Headers(init.headers).get('authorization') })
    if (it.status !== 200) return Response.json({}, { status: it.status })
    if (init.method === 'PUT') { it.rows = [...it.rows.filter((r: any) => r.provider !== 'fireworks'), row('fireworks', 'connected', { sign_in: false })]; return Response.json({ ok: true }) }
    if (init.method === 'DELETE') { it.rows = it.rows.map((r: any) => (url.pathname.endsWith(r.provider) ? row(r.provider, 'none') : r)); return Response.json({ ended: false, manage: 'https://openrouter.ai/settings/keys' }) }
    if (url.pathname === '/v1/ai-accounts') return Response.json({ data: it.rows })
    if (url.pathname.endsWith('/models')) return Response.json({ data: [{ id: 'paid/a' }, { id: 'openrouter/free' }] })
    return Response.json({}, { status: 404 })
  }) as unknown as typeof fetch
  return it
}
const make = (it: ReturnType<typeof inference>, key: { now: string | null }, flisk?: any) => {
  const path = join(mkdtempSync(join(tmpdir(), 'fc-acc-')), 'ai-accounts.json')
  const connected: string[] = []
  const a = createAiAccounts({ path, key: () => key.now, fetch: it.fetch, pollMs: 0, flisk: flisk ?? { begin: async () => ({ state: 'idle' }), cancel() {}, state: () => ({ state: 'idle' }) }, onConnected: async (id) => { connected.push(id) } })
  return { a, path, connected }
}

test('with a Flisk key, the page of the provider opens and the list says when it is connected', async () => {
  const it = inference([row('openrouter', 'none')])
  const { a, path, connected } = make(it, { now: KEY })
  expect(await a.begin('openrouter')).toEqual({ state: 'waiting', url: `${INFERENCE}/connect/openrouter?as=kate` })
  it.rows = [row('openrouter', 'waiting')]
  expect((await a.state()).state).toBe('waiting')
  it.rows = [row('openrouter', 'connected', { since: '2026-12-30T22:00:00Z' })]
  expect(await a.state()).toEqual({ state: 'done' })
  expect([connected, a.connected('openrouter')]).toEqual([['openrouter'], true])
  expect(it.sent.every((s) => s.auth === `Bearer ${KEY}`)).toBe(true)
  expect(readFileSync(path, 'utf8')).not.toContain(KEY)
})

test('connecting again is done only when the login is a new one', async () => {
  const it = inference([row('openrouter', 'connected', { since: 'a' })])
  const { a } = make(it, { now: KEY })
  await a.begin('openrouter')
  expect((await a.state()).state).toBe('waiting')
  it.rows = [row('openrouter', 'connected', { since: 'b' })]
  expect(await a.state()).toEqual({ state: 'done' })
})

test('a no at the provider ends the sign-in, and a stop is final', async () => {
  const it = inference([row('opencode-go', 'waiting')])
  const { a, connected } = make(it, { now: KEY })
  await a.begin('opencode-go')
  await a.state()
  it.rows = [row('opencode-go', 'none')]
  expect((await a.state()).state).toBe('failed')
  await a.begin('opencode-go')
  a.cancel()
  it.rows = [row('opencode-go', 'connected', { since: 'x' })]
  expect(await a.state()).toEqual({ state: 'idle' })
  expect(connected).toEqual([])
})

test('without a key, or with one that Inference ended, Flisk comes first and the same tab goes on', async () => {
  for (const first of [null, 'an-old-key-1234']) {
    const it = inference([row('openrouter', 'none')])
    it.status = 401
    const key = { now: first as string | null }
    let next: (() => Promise<string | null>) | undefined
    const at: LoginState = { state: 'waiting', url: 'https://connectors.flisk.si/agent/authorize', code: 'ABCD-EFGH' }
    const { a } = make(it, key, { begin: async (n: any) => { next = n; return at }, cancel() {}, state: () => at })
    expect(await a.begin('openrouter')).toEqual(at)
    if (!first) expect(it.sent).toEqual([])
    key.now = KEY; it.status = 200
    expect(await next!()).toBe(`${INFERENCE}/connect/openrouter?as=kate`)
    expect(await a.state()).toEqual({ state: 'waiting', url: `${INFERENCE}/connect/openrouter?as=kate` })
  }
})

test('a page outside Inference is never opened, and no answer is said as it is', async () => {
  const it = inference([row('openrouter', 'none', { connect: 'https://evil.test/connect/openrouter' })])
  const { a } = make(it, { now: KEY })
  expect((await a.begin('openrouter')).state).toBe('failed')
  const down = make({ ...it, fetch: (async () => { throw new Error('offline') }) as unknown as typeof fetch }, { now: KEY })
  expect(await down.a.begin('openrouter')).toMatchObject({ state: 'failed', error: expect.stringContaining('did not answer') })
})

test('an account address belongs to its own provider, and OpenCode gets the session', () => {
  const base = defaultSettings()
  const own = validateSettings({ providers: { openrouter: { baseUrl: 'https://elsewhere.example/v1' } } }, base)
  expect(own.ok && own.value.providers.openrouter.baseUrl).toBe(accountUrl('openrouter'))
  expect(validateSettings({ providers: { nexus: { baseUrl: accountUrl('openrouter') } } }, base).ok).toBe(false)
  expect(validateSettings({ providers: { 'opencode-go': { baseUrl: accountUrl('opencode-go') } } }, base).ok).toBe(true)
  expect(clientHeaders(`${accountUrl('opencode-go')}/chat/completions`, 's1')).toEqual({ 'x-opencode-session': 's1' })
  expect(clientHeaders(`${accountUrl('openrouter')}/chat/completions`, 's1')).toEqual({})
})

function app(it: ReturnType<typeof inference>, baseUrl?: string) {
  const dataDir = mkdtempSync(join(tmpdir(), 'fc-acc-app-'))
  writeFileSync(join(dataDir, 'key'), KEY + '\n', { mode: 0o600 })
  const run = () => {
    const s = start(0, { dataDir, fetch: it.fetch, signInPollMs: 0, ...(baseUrl ? { baseUrl } : {}) })
    stops.push(() => { void s.shutdown(); s.server.stop(true); s.approval.server.stop(true) })
    return async (path: string, method = 'GET', body?: object) => {
      const r = await fetch(s.url + path, { method, headers: { authorization: `Bearer ${s.token}`, origin: s.url, 'content-type': 'application/json' }, body: body && JSON.stringify(body) })
      return { status: r.status, body: (await r.json()) as any }
    }
  }
  return { dataDir, run }
}
const provider = async (call: any, id: string) => (await call('/api/status')).body.providers.find((p: any) => p.id === id)

test('the app: connect, use, a provider that is new on Inference, and disconnect', async () => {
  const it = inference([row('openrouter', 'none', { note: '50 free requests a day' }), row('new-ai', 'none')])
  const { dataDir, run } = app(it)
  const call = run()
  expect(it.sent).toEqual([]) // nothing is asked at the start
  expect((await provider(call, 'openrouter')).account).toMatchObject({ only: true, on: false })
  expect((await call('/api/ai-accounts')).body).toEqual({ ok: true })
  expect(await provider(call, 'new-ai')).toMatchObject({ label: 'new-ai', account: { only: true, on: false } })
  expect((await call('/api/ai-accounts/openrouter', 'POST')).body.state).toBe('waiting')
  it.rows = [row('openrouter', 'connected', { since: 's' }), row('new-ai', 'none')]
  expect((await call('/api/ai-accounts/openrouter')).body).toEqual({ state: 'done', active: true })
  expect(await provider(call, 'openrouter')).toMatchObject({ hasKey: true, model: 'openrouter/free', account: { on: true } })
  expect((await call('/api/key', 'PUT', { provider: 'openrouter', key: 'sk-or-v1-123456789' })).status).toBe(400)
  // After a restart it is still there, before Inference is asked again.
  const again = run()
  expect(await provider(again, 'openrouter')).toMatchObject({ hasKey: true })
  expect(await provider(again, 'new-ai')).toBeDefined()
  expect((await again('/api/key?provider=openrouter', 'DELETE')).body).toMatchObject({ ok: true, manage: 'https://openrouter.ai/settings/keys' })
  expect(existsSync(join(dataDir, 'key'))).toBe(true) // the Flisk key stays
  expect(await provider(again, 'openrouter')).toMatchObject({ hasKey: false })
})

test('a Nexus key moves to Inference, and leaves this computer only when it was taken (ADR-192)', async () => {
  const it = inference([row('openrouter', 'none')])
  const { dataDir, run } = app(it)
  writeFileSync(join(dataDir, 'nexus-key'), 'fw_person_key_123', { mode: 0o600 })
  it.status = 500
  const call = run()
  await call('/api/ai-accounts')
  expect(existsSync(join(dataDir, 'nexus-key'))).toBe(true)
  it.status = 200
  await call('/api/ai-accounts')
  expect(existsSync(join(dataDir, 'nexus-key'))).toBe(false)
  expect(await provider(call, 'nexus')).toMatchObject({ hasKey: true, baseUrl: accountUrl('fireworks') })
  expect(await provider(call, 'fireworks')).toBeUndefined()
  expect((await call('/api/key?provider=nexus', 'DELETE')).body.ok).toBe(true)
  expect(it.sent.some((s) => s.method === 'DELETE' && s.path === '/v1/ai-accounts/fireworks')).toBe(true)
  expect(await provider(call, 'nexus')).toMatchObject({ hasKey: false, baseUrl: 'https://api.fireworks.ai/inference' })
})

test('the key of another server never goes to Inference', async () => {
  const it = inference([row('openrouter', 'connected')])
  const call = app(it, 'https://elsewhere.example').run()
  await call('/api/ai-accounts')
  expect((await call('/api/ai-accounts/openrouter', 'POST')).status).toBe(400)
  expect(it.sent).toEqual([])
})
