// ADR-106/117 gate G3: the paste-key must never reach a response body, a response header or console output.
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { start } from './index'

const SENTINEL = 'fi-SENTINEL-7c1e9a5b3d'
const keyPath = join(mkdtempSync(join(tmpdir(), 'fcs-')), 'key')

// Fake upstream: every reply echoes the Bearer token, including the error reply.
let mode: 'ok' | 'http-error' | 'throw' = 'ok'
const fakeFetch = (async (_url: any, init: any) => {
  const auth = String(init?.headers?.authorization ?? '')
  if (mode === 'throw') throw new Error(`socket reset while sending ${auth}`)
  if (mode === 'http-error') {
    return new Response(`upstream rejected ${auth}`, { status: 500 })
  }
  return Response.json({ model: 'm', choices: [{ message: { content: `echo ${auth}` } }] })
}) as unknown as typeof fetch

const s = start(0, { keyPath, fetch: fakeFetch, dataDir: mkdtempSync(join(tmpdir(), 'fcs-data-')) })
const headers = { authorization: `Bearer ${s.token}`, 'content-type': 'application/json', origin: s.url }
const call = (path: string, method: string, body?: unknown) =>
  fetch(s.url + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })

// Everything the server could leak: body text, every response header, and console output.
const captured: string[] = []
const realConsole = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug }
const record = (...args: unknown[]) => { captured.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack ?? ''}` : String(a))).join(' ')) }
const responses: Response[] = []
const seen: string[] = []

beforeAll(() => {
  console.log = record
  console.info = record
  console.warn = record
  console.error = record
  console.debug = record
})
afterEach(() => { mode = 'ok' })
afterAll(() => {
  Object.assign(console, realConsole)
  s.server.stop(true)
})

async function track(p: Promise<Response>): Promise<Response> {
  const res = await p
  responses.push(res.clone())
  seen.push(await res.clone().text())
  return res
}

test('sentinel key never appears in status, key, or chat responses (including upstream errors)', async () => {
  // Before the key is stored: the free trial (ADR-189).
  const st0 = await track(call('/api/status', 'GET'))
  expect(await st0.json()).toEqual({ hasKey: true, trial: true, active: 'flisk', model: 'flisk-wolf-chat', baseUrl: 'https://inference.flisk.si', providers: expect.any(Array), attribution: true, defaultMode: 'ask', prePrompt: expect.stringContaining('## Session naming'), prePromptIsDefault: true, tokenWarn: 25_000_000, tokenStop: 75_000_000, factoryTokens: 50_000_000, canUpdate: expect.any(Boolean), ...(process.platform === 'darwin' ? { notify: true } : {}), project: expect.any(String), gitRepo: expect.any(Boolean) })

  // PUT the sentinel key; the reply must not echo it.
  const put = await track(call('/api/key', 'PUT', { key: SENTINEL }))
  expect(put.status).toBe(200)

  // Status reports the key exists without exposing it.
  const st1 = await track(call('/api/status', 'GET'))
  expect(await st1.json()).toEqual({ hasKey: true, active: 'flisk', model: 'flisk-wolf-chat', baseUrl: 'https://inference.flisk.si', providers: expect.any(Array), attribution: true, defaultMode: 'ask', prePrompt: expect.stringContaining('## Session naming'), prePromptIsDefault: true, tokenWarn: 25_000_000, tokenStop: 75_000_000, factoryTokens: 50_000_000, canUpdate: expect.any(Boolean), ...(process.platform === 'darwin' ? { notify: true } : {}), project: expect.any(String), gitRepo: expect.any(Boolean) })

  // Successful chat: the upstream echoes the key, the server must redact it.
  const ok = await track(call('/api/chat', 'POST', { messages: [{ role: 'user', content: 'hi' }] }))
  expect(ok.status).toBe(200)

  // Upstream HTTP error that echoes the key in its body: the server must not pass the body on.
  mode = 'http-error'
  const httpErr = await track(call('/api/chat', 'POST', { messages: [{ role: 'user', content: 'hi' }] }))
  expect(httpErr.status).toBe(400)

  // Upstream network failure whose message echoes the key.
  mode = 'throw'
  const thrown = await track(call('/api/chat', 'POST', { messages: [{ role: 'user', content: 'hi' }] }))
  expect(thrown.status).toBe(400)

  // Bad request paths that a caller could use to probe the key.
  const bad = await track(call('/api/key', 'PUT', { key: 'x y' }))
  expect(bad.status).toBe(400)
  const notFound = await track(call('/nope', 'GET'))
  expect(notFound.status).toBe(404)
})

test('sentinel key never appears in any captured response header or body', async () => {
  for (const res of responses) {
    for (const [name, value] of res.headers) {
      expect(`${name}: ${value}`).not.toContain(SENTINEL)
    }
  }
  for (const body of seen) {
    expect(body).not.toContain(SENTINEL)
  }
})

test('sentinel key never appears in captured console output', () => {
  for (const line of captured) {
    expect(line).not.toContain(SENTINEL)
  }
})
