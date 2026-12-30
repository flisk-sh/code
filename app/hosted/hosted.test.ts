import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { start } from '../server/index'
import { keepRunning, podDoor, RESTART } from './pod'
import { makeSessionCookie } from './session'
import worker from './worker'

const SECRET = 's'.repeat(40), POD = 'p'.repeat(40)
const dir = mkdtempSync(join(tmpdir(), 'pod-'))
const s = start(0, { projectRoot: dir, dataDir: join(dir, 'data'), keyPath: join(dir, 'key') })
const door = podDoor({ secret: POD, app: { url: s.url, headers: { authorization: `Bearer ${s.token}` } }, approvals: { url: s.approval.url, headers: {}, key: s.approval.secret } })
const pod = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: door })
afterAll(async () => { pod.stop(true); s.server.stop(true); s.approval.server.stop(true); await s.shutdown() })

const env = { FLISK_HOSTED_APPROVALS_HOST: 'code-approve.flisk.si', FLISK_HOSTED_FLEET_OWNER_BINDING: 'verified', FLISK_HOSTED_HANDOFF: 'post', FLISK_HOSTED_LOGIN_PUBLIC_KEY: 'k', FLISK_HOSTED_SESSION_SECRET: SECRET, FLISK_HOSTED_LOGINS: 'Ann, bob', FLISK_POD_SECRET: POD, FLISK_POD_URL: `http://127.0.0.1:${pod.port}` }
const cookie = (login: string) => makeSessionCookie(login, SECRET).split(';')[0]!
const go = (path: string, { login = 'ann', host = 'code.flisk.si', ...init }: RequestInit & { login?: string; host?: string } = {}) =>
  worker.fetch(new Request(`https://${host}${path}`, { ...init, headers: { ...(login ? { cookie: cookie(login) } : {}), ...(init.headers as object) } }), env)

test('an invited person reaches the app and its API through the Worker and the pod', async () => {
  const page = await go('/')
  expect([page.status, page.headers.get('content-type')]).toEqual([200, 'text/html; charset=utf-8'])
  expect(await page.text()).toContain('/astryx.js')
  expect(((await (await go('/api/status')).json()) as { project: string }).project).toBe(dir.split(/[\\/]/).pop()!)
  const made = await go('/api/tasks', { method: 'POST', headers: { origin: 'https://code.flisk.si', 'content-type': 'application/json' }, body: JSON.stringify({ goal: { text: 'x', budget: { unit: 'steps', ceiling: 20 } }, mode: 'ask' }) })
  expect(made.ok).toBe(true)
})

test('the approvals page opens with its key on its own host only', async () => {
  const at = { host: 'code-approve.flisk.si' }
  const first = await go('/', at)
  expect([first.status, first.headers.get('location')]).toEqual([302, `/approvals.html#${s.approval.secret}`])
  expect((await go('/approvals.html', at)).status).toBe(200)
  expect((await go('/pending', at)).status).toBe(403) // no key
  expect((await go('/pending', { ...at, headers: { 'x-approval-nonce': s.approval.secret } })).status).toBe(200)
  const app = [await go('/'), await go('/api/status')]
  for (const r of app) expect(await r.text() + JSON.stringify([...r.headers])).not.toContain(s.approval.secret)
})

test('no session, another login, another site and a caller without the pod secret are all refused', async () => {
  const out = await go('/', { login: '' })
  expect([out.status, (await out.text()).includes('login.flisk.si/start?post=1')]).toEqual([401, true])
  expect((await go('/', { login: 'eve' })).status).toBe(403)
  expect((await go('/api/tasks', { method: 'POST', headers: { origin: 'https://evil.example' }, body: '{}' })).status).toBe(403)
  expect((await fetch(env.FLISK_POD_URL + '/api/status', { headers: { 'x-flisk-surface': 'app' } })).status).toBe(404)
  expect(() => podDoor({ secret: 'short', app: { url: '', headers: {} }, approvals: { url: '', headers: {}, key: '' } })).toThrow('32 characters')
})

test('the browser gets the very files the Mac app loads, and neither shell has a screen of its own (ADR-187)', async () => {
  for (const path of ['/index.html', '/astryx.js', '/astryx.css']) {
    const [mac, browser] = [await fetch(s.url + path), await go(path)]
    expect([path, browser.status]).toEqual([path, 200])
    expect(Bun.hash(await browser.arrayBuffer())).toBe(Bun.hash(await mac.arrayBuffer()))
  }
  const root = join(import.meta.dir, '..', '..')
  const files = [...readdirSync(join(root, 'app/hosted')), ...readdirSync(join(root, 'mac'), { recursive: true })].map(String)
  expect(files.filter((f) => /\.(html|css|tsx|jsx|js)$/.test(f) && !f.startsWith('build/'))).toEqual([])
})

test('a pod starts the app again after an update, and stops for any other reason', async () => {
  const codes = [RESTART, RESTART, 0]
  expect(await keepRunning(async () => codes.shift()!)).toBe(0)
  expect(codes).toEqual([])
})
