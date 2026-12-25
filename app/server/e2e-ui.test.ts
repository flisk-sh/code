// UI smoke over HTTP (static shell, CSP and session cookie in static-ui blocks below): the real server, the launch-token cookie, every static module the page imports, and one task round trip.
// Inference is a stub fetch. No network, no real key.
import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveKey } from '../../packages/core/src/keystore'
import { start } from './index'

const dataDir = mkdtempSync(join(tmpdir(), 'fcui-data-'))
const keyPath = join(dataDir, 'key')
saveKey(keyPath, 'fi-ui-test-key-123456')
const stubFetch = (async () => Response.json({ model: 'flisk-wolf-chat', choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] })) as unknown as typeof fetch
const s = start(0, { keyPath, dataDir, projectRoot: dataDir, approvalPollMs: 10, fetch: stubFetch })
afterAll(() => {
  s.server.stop(true)
  s.approval.server.stop(true)
})

let sessionCookie = ''
test('UI loads with the launch cookie, every imported module is 200, and a task is listed', async () => {
  const ex = await fetch(`${s.url}/session`, {
    method: 'POST',
    headers: { origin: s.url, 'content-type': 'application/json' },
    body: JSON.stringify({ token: s.session.launchToken }),
  })
  expect(ex.status).toBe(200)
  const cookie = (ex.headers.get('set-cookie') ?? '').split(';')[0]
  sessionCookie = cookie

  const index = await fetch(`${s.url}/classic.html`)
  expect(index.status).toBe(200)
  const html = await index.text()
  const queue = [...html.matchAll(/<script[^>]*src="\.\/([^"]+)"/g)].map((m) => m[1])
  const seen = new Set<string>()
  while (queue.length > 0) {
    const name = queue.shift() as string
    if (seen.has(name)) continue
    seen.add(name)
    const res = await fetch(`${s.url}/${name}`)
    expect(res.status).toBe(200)
    const src = await res.text()
    for (const m of src.matchAll(/(?:import|export)[^'"]*?from\s*['"]\.\/([^'"]+)['"]|import\s*['"]\.\/([^'"]+)['"]/g)) {
      queue.push(m[1] ?? m[2])
    }
  }
  expect(seen.has('app.js')).toBe(true)

  const created = await fetch(`${s.url}/api/tasks`, {
    method: 'POST',
    headers: { cookie, origin: s.url, 'content-type': 'application/json' },
    body: JSON.stringify({ goal: { text: 'ui smoke goal', budget: { unit: 'steps', ceiling: 5 } }, mode: 'ask' }),
  })
  expect(created.status).toBe(201)
  const { id } = (await created.json()) as { id: string }

  const listed = await fetch(`${s.url}/api/tasks`, { headers: { cookie } })
  expect(listed.status).toBe(200)
  const body = (await listed.json()) as { tasks: { id: string }[] }
  expect(body.tasks.some((t) => t.id === id)).toBe(true)
})

const CSP = "default-src 'self'; script-src 'self'; img-src 'none'; connect-src 'self'; form-action 'none'; base-uri 'none'"
const st = start(0, { keyPath: join(mkdtempSync(join(tmpdir(), 'fcs-')), 'key') })
afterAll(() => { st.server.stop(true); st.approval.server.stop(true) })
const web = (name: string) => Bun.file(join(import.meta.dir, '..', 'web', name)).text()

test('index.html, js and css load without a token, with the security headers and types', async () => {
  for (const [path, type] of [['classic.html', 'text/html'], ['app.js', 'text/javascript'], ['styles.css', 'text/css']] as const) {
    const r = await fetch(`${st.url}/${path}`)
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toContain(type)
    expect(r.headers.get('content-security-policy')).toBe(CSP)
    expect(r.headers.get('x-frame-options')).toBe('DENY')
    expect(r.headers.get('cache-control')).toBe('no-store')
    expect(await r.text()).toBe(await web(path === 'classic.html' ? 'index.html' : path))
  }
})

test('static files refuse a foreign Origin; unlisted paths and "/" stay behind the token', async () => {
  const denied = await fetch(`${st.url}/app.js`, { headers: { origin: 'http://evil.example' } })
  expect(denied.status).toBe(403)
  expect(denied.headers.get('content-security-policy')).toBe(CSP)
  expect(denied.headers.get('x-frame-options')).toBe('DENY')
  expect(denied.headers.get('cache-control')).toBe('no-store')
  expect((await fetch(`${st.url}/static.ts`)).status).toBe(403)
  expect((await fetch(`${st.url}/`)).status).toBe(403)
})

test('/api is 403 without a cookie or bearer token', async () => {
  expect((await fetch(`${st.url}/api/status`)).status).toBe(403)
})

test('session exchange sets an HttpOnly SameSite=Strict cookie that unlocks /api once', async () => {
  const bad = await fetch(`${st.url}/session`, { method: 'POST', headers: { origin: st.url, 'content-type': 'application/json' }, body: JSON.stringify({ token: 'nope' }) })
  expect(bad.status).toBe(403)
  const ok = await fetch(`${st.url}/session`, { method: 'POST', headers: { origin: st.url, 'content-type': 'application/json' }, body: JSON.stringify({ token: st.session.launchToken }) })
  expect(ok.status).toBe(200)
  const cookie = ok.headers.get('set-cookie') ?? ''
  expect(cookie).toMatch(/^fc_session_\d+=[0-9a-f]{64};/)
  expect(cookie).toContain('HttpOnly')
  expect(cookie).toContain('SameSite=Strict')
  const pair = cookie.split(';')[0]
  expect((await fetch(`${st.url}/api/status`, { headers: { cookie: pair } })).status).toBe(200)
  // The launch token is one-time: a second exchange is refused.
  const again = await fetch(`${st.url}/session`, { method: 'POST', headers: { origin: st.url, 'content-type': 'application/json' }, body: JSON.stringify({ token: st.session.launchToken }) })
  expect(again.status).toBe(403)
})

test('every module the page imports is in the static allowlist', async () => {
  const { readdirSync, readFileSync } = await import('node:fs')
  const { FILES } = await import('./static')
  const web = new URL('../web/', import.meta.url)
  const missing: string[] = []
  for (const f of readdirSync(web).filter((n) => n.endsWith('.js'))) {
    for (const m of readFileSync(new URL(f, web), 'utf8').matchAll(/from '\.\/([\w.-]+\.js)'/g)) {
      if (!FILES.has(`/${m[1]}`)) missing.push(`${f} -> ${m[1]}`)
    }
  }
  expect(missing).toEqual([])
})

test('no approvals link route, and no main-origin response or file carries the approval secret', async () => {
  const cookie = sessionCookie
  for (const h of [{}, { cookie }]) expect([403, 404]).toContain((await fetch(`${s.url}/api/approvals/link`, { headers: h })).status)
  const { FILES } = await import('./static')
  for (const p of [...FILES.keys(), '/api/tasks', '/api/approvals/link']) {
    const r = await fetch(`${s.url}${p}`, { headers: { cookie } })
    expect(await r.text()).not.toContain(s.approval.secret)
  }
})

test('astryx.html serves the React UI: external script and css only, style-src limited to listed hashes', async () => {
  const page = await fetch(`${st.url}/astryx.html`)
  expect(page.status).toBe(200)
  const csp = page.headers.get('content-security-policy') ?? ''
  expect(csp.startsWith(CSP.replace("img-src 'none'", "img-src 'self' blob:"))).toBe(true)
  expect(csp).toMatch(/style-src 'self' ('sha256-[A-Za-z0-9+/=]+' ?)+$/)
  expect(csp).not.toContain('unsafe-inline')
  const html = await page.text()
  expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/)
  expect(html).not.toMatch(/\sstyle=/)
  for (const path of ['astryx.js', 'astryx.css']) {
    const r = await fetch(`${st.url}/${path}`)
    expect(r.status).toBe(200)
    expect(r.headers.get('content-security-policy')).toBe(CSP)
  }
})

// ADR-151: each bundle's CSS keeps only the Astryx rules whose classes the bundle uses.
test('pruneCss drops rules whose classes no bundle text uses, and keeps everything it cannot rule out', async () => {
  const { pruneCss } = await import('../../scripts/prune-css.mjs')
  const css = '@layer a{@property --x{syntax:"*";inherits:false}@media (x){.ua{color:red}.gone{content:"}"}}div{x:1}}@keyframes k{0%{a:1}}.gone,.ua{y:2}.gone .ua{z:3}@media (y){.gone{a:1}}'
  const r = pruneCss(css, 'className:"ua"')
  expect(r.css).toBe('@layer a{@property --x{syntax:"*";inherits:false}@media (x){.ua{color:red}}div{x:1}}@keyframes k{0%{a:1}}.gone,.ua{y:2}.gone .ua{z:3}')
  expect(r.dropped).toEqual(['.gone', '.gone'])
  // The design tokens sit under ":root, .xHASH": losing them squashed every button and list row to its text height.
  expect(pruneCss(':root, .gone{--size:2rem}', '').css).toBe(':root, .gone{--size:2rem}')
})

test('the bundled CSS sets the control heights and font weights its rules read', async () => {
  for (const name of ['astryx', 'approvals']) {
    const css = await Bun.file(join(import.meta.dir, '..', 'web', `${name}.css`)).text()
    for (const token of ['--size-element-sm', '--size-element-md', '--font-weight-semibold']) expect(css).toMatch(new RegExp(`${token}:`))
  }
})

test('the committed astryx.css and approvals.css hold the Astryx rules their bundle uses (rebuild with bun scripts/build-astryx.mjs)', async () => {
  const { pruneCss } = await import('../../scripts/prune-css.mjs')
  const { readFileSync } = await import('node:fs')
  let corePath: string
  try { corePath = Bun.resolveSync('@astryxdesign/core/astryx.css', join(import.meta.dir, '..')) }
  catch { throw new Error('run bun install --frozen-lockfile first: the Astryx package is not installed') }
  const core = readFileSync(corePath, 'utf8')
  for (const name of ['astryx', 'approvals']) {
    const web = (f: string) => readFileSync(join(import.meta.dir, '..', 'web', f), 'utf8')
    expect(web(`${name}.css`).includes(pruneCss(core, web(`${name}.js`)).css)).toBe(true)
  }
})
