// The front page of code.flisk.si uses Flisk Sans, from the shared stylesheet. This guards the link, the CSP and the old font stack.
import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { APPROVAL_TTL_MS } from '../app/server/approval'
import { whyAsk } from '../packages/core/src/destructive'
import { gate } from '../packages/core/src/gate'
import { SUBAGENT_TOOLS, TOOLS } from '../packages/core/src/modes'

const read = (p: string) => readFileSync(new URL(`./public/${p}`, import.meta.url), 'utf8')
const FONT_CSS = '<link rel="stylesheet" href="https://flisk.si/assets/fonts/flisk-sans.css?v=1">'

test('index.html links the Flisk Sans stylesheet before the site stylesheet', () => {
  const html = read('index.html')
  expect(html).toContain(FONT_CSS)
  expect(html.indexOf(FONT_CSS)).toBeLessThan(html.indexOf('/site/site.css'))
})

test('the CSP lets the stylesheet and the font files load, and nothing else for fonts', () => {
  const csp = read('_headers').match(/content-security-policy: (.*)/)?.[1] ?? ''
  const dir = (name: string) => csp.split(';').map((d) => d.trim()).find((d) => d.startsWith(`${name} `)) ?? ''
  expect(dir('style-src')).toContain('https://flisk.si')
  expect(dir('font-src')).toBe("font-src 'self' https://raw.githubusercontent.com")
  expect(csp).not.toContain('fonts.googleapis.com')
  expect(csp).not.toContain('fonts.gstatic.com')
})

test('the old system font stack is gone and the page says where the font comes from', () => {
  const css = read('site/site.css')
  expect(css).toContain('"Flisk Sans"')
  expect(css).not.toMatch(/-apple-system|Segoe UI|Mona Sans|Inter|Geist/)
  expect(read('index.html')).toContain('raw.githubusercontent.com')
})

test('every file the page names is in the site, and the shared header and footer are the only ones', () => {
  const html = read('index.html')
  const named = [...(html + read('site/site.css') + read('site/site.js')).matchAll(/["'(](\/site\/[\w./-]+\.\w+)/g)].map((m) => m[1]!)
  expect(named.length).toBeGreaterThan(10)
  for (const file of new Set(named)) expect([file, existsSync(new URL(`./public${file}`, import.meta.url))]).toEqual([file, true])
  expect(html).toContain('https://flisk.si/assets/bar.js')
  expect(html).toContain('https://flisk.si/assets/footer.js')
  expect(html).not.toContain('<footer')
})

// ADR-184: what the page says about the app is what the code does.
test('the page tells the truth about approvals, modes, helpers and destructive commands', () => {
  const html = read('index.html')
  expect(html).toContain(`expires after ${APPROVAL_TTL_MS / 60_000} minutes`)
  expect(html).toContain(`<b>${APPROVAL_TTL_MS / 60_000} min</b>`)
  const most = readFileSync(new URL('../app/server/agent-runtime.ts', import.meta.url), 'utf8').match(/MAX_SUBAGENTS = (\d+)/)![1]
  expect(html).toContain(`<b>${most}</b><p>helpers`)
  expect(SUBAGENT_TOOLS.every((t) => t.cls === 'read')).toBe(true)
  const tool: Record<string, string> = { 'Read files': 'read_file', 'Search the project': 'search', 'Look at Git': 'git_read', 'Start helpers': 'subagents', 'Edit files': 'edit_file', 'Run commands': 'run_command', 'Open web pages': 'web_fetch' }
  const rows = [...html.matchAll(/data-does="(\w+)"><span class="led"><\/span><span class="nm">([^<]+)/g)].map((m) => [m[2], m[1]])
  expect(rows).toEqual(Object.entries(tool).map(([name, id]) => [name, gate(TOOLS.find((t) => t.name === id)!.cls) === 'auto' ? 'runs' : 'asks']))
  const asks = html.match(/data-asks="([^"]+)"/)![1]!.split('|')
  for (const command of asks) expect([command, whyAsk('run_command', { argv: command.split(' ') }, [])]).toEqual([command, expect.any(String)])
})

// The one-line install, with stand-ins for the Mac's own programs. CI runs it for real on a Mac (ci.yml, job mac).
const script = read('site/install.sh')
const ZIP = 'the release zip'
function install({ zip = ZIP, open = false, os = 'Darwin', text = script } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'fc-install-'))
  const [bin, apps] = [join(home, 'bin'), join(home, 'Applications')]
  mkdirSync(bin)
  mkdirSync(join(apps, 'Flisk Code.app'), { recursive: true })
  writeFileSync(join(apps, 'Flisk Code.app', 'old'), '')
  const program = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755) }
  program('uname', `echo ${os}`)
  program('sw_vers', 'echo 14.1')
  program('pgrep', `exit ${open ? 0 : 1}`)
  program('open', `echo "$1" > "${home}/opened"`)
  program('curl', `echo "$@" > "${home}/asked"; for a; do out="$a"; done; printf '%s' '${zip}' > "$out"`)
  program('ditto', `if [ "$1" = -x ]; then mkdir -p "$4/Flisk Code.app/Contents/MacOS"; printf x > "$4/Flisk Code.app/Contents/MacOS/FliskCode"; chmod +x "$4/Flisk Code.app/Contents/MacOS/FliskCode"; else cp -R "$1" "$2"; fi`)
  // The checksum of the stand-in zip, and Applications in the test's own folder.
  const sum = createHash('sha256').update(ZIP).digest('hex')
  const run = Bun.spawnSync(['sh'], { stdin: Buffer.from(text.replace(/^sha256=.*$/m, `sha256=${sum}`).replace('dir=/Applications', `dir="${apps}"`)), env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, TMPDIR: home } })
  const trash = existsSync(join(home, '.Trash')) ? readdirSync(join(home, '.Trash')) : []
  return { code: run.exitCode, err: run.stderr.toString(), old: existsSync(join(apps, 'Flisk Code.app', 'old')), fresh: existsSync(join(apps, 'Flisk Code.app', 'Contents')), trash, opened: existsSync(join(home, 'opened')), asked: existsSync(join(home, 'asked')) ? readFileSync(join(home, 'asked'), 'utf8') : '' }
}

test('install.sh installs the pinned release, keeps the old copy in the Trash and opens the app', () => {
  const r = install()
  expect([r.err, r.code]).toEqual(['', 0])
  expect(r).toMatchObject({ old: false, fresh: true, opened: true, trash: [expect.stringMatching(/^Flisk Code .*\.app$/)] })
  expect(r.asked).toContain(`/releases/download/v${script.match(/^version=(\d+\.\d+\.\d+)$/m)![1]}/Flisk-Code-macOS.zip`)
})

test.each([
  ['a download with another checksum', { zip: 'something else' }, 'not the file we published'],
  ['the app is open', { open: true }, 'Quit it'],
  ['another system', { os: 'Linux' }, 'Mac app'],
])('install.sh changes nothing: %s', (_name, options, says) => {
  const r = install(options)
  expect(r.err).toContain(says)
  expect(r).toMatchObject({ code: 1, old: true, fresh: false, opened: false, trash: [] })
})

test('install.sh does nothing when only a part of it arrives', () => {
  expect(install({ text: script.slice(0, script.lastIndexOf('main')) })).toMatchObject({ old: true, asked: '' })
})

test('install.sh asks for no password and changes no macOS setting', () => {
  const commands = script.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n')
  expect(commands).not.toMatch(/sudo|spctl|csrutil|xattr|defaults |launchctl/)
  expect(script).toMatch(/^sha256=[0-9a-f]{64}$/m)
  expect(read('index.html')).toContain('curl -fsSL https://code.flisk.si/site/install.sh | sh')
})

test('a download is the first way in, and the page says how to open the file', () => {
  const html = read('index.html')
  expect(html.indexOf('data-tab="Download"')).toBeLessThan(html.indexOf('data-tab="Terminal"'))
  expect(html).toContain('<b>Open Anyway</b>')
  expect(html).toContain('Flisk-Code-macOS.zip" data-get')
  expect(html).toContain('href="/auth/start">Start coding in your browser</a>')
  expect(html).toContain('browser version is for invited accounts')
})

// The page's script in a stand-in page: every part of the page is a thing that accepts anything.
test('site.js handles a promise that fails, so none is left unhandled', async () => {
  const anything = (): any => {
    const kept = new Map<PropertyKey, unknown>()
    return new Proxy(function () {}, {
      get: (_t, name) => {
        if (kept.has(name)) return kept.get(name)
        if (name === 'then') return undefined
        if (name === Symbol.toPrimitive) return () => ''
        if (name === Symbol.iterator) return [][Symbol.iterator].bind([])
        kept.set(name, anything())
        return kept.get(name)
      },
      set: (_t, name, value) => (kept.set(name, value), true),
      apply: () => anything(),
      construct: () => anything(),
    })
  }
  const logged: unknown[] = []
  const document = anything()
  document.fonts = { ready: Promise.reject(new Error('the fonts did not load')) }
  document.querySelector = (selector: string) => {
    const el = anything()
    if (selector === '#term') el.dataset = { asks: 'git push|rm -rf x' }
    el.querySelector = document.querySelector
    el.querySelectorAll = () => (selector === '#tabs' ? [anything()] : [])
    return el
  }
  document.querySelectorAll = (selector: string) => (selector === '#jobs button' ? [anything()] : selector === '.table' ? [anything()] : [])
  class Observer { observe() {} disconnect() {} }
  const globals = { document, matchMedia: () => ({ matches: true, addEventListener() {} }), ResizeObserver: Observer, IntersectionObserver: Observer, addEventListener() {}, setTimeout: () => 0, console: { error: (e: unknown) => logged.push(e) } }
  new Function(...Object.keys(globals), read('site/site.js'))(...Object.values(globals))
  await Bun.sleep(10)
  expect(logged.map((e) => (e as Error).message)).toContain('the fonts did not load')
})

// getcode.flisk.si moved for good: a search engine takes a 302 as "away for now" and may keep the old address.
test('the old address answers a permanent redirect to code.flisk.si', async () => {
  const { default: site } = await import('./worker.js')
  const res = await site.fetch(new Request('https://getcode.flisk.si/anything'), {})
  expect([res.status, res.headers.get('location')]).toEqual([301, 'https://code.flisk.si/'])
})

test('the sign-in page keeps the link and the cookie of the app, and sends a signed-in person to the app', async () => {
  const { default: site } = await import('./worker.js')
  const real = globalThis.fetch
  const link = 'https://login.flisk.si/start?post=1&#38;return=https%3A%2F%2Fcode.flisk.si%2F__hosted%2Fhandoff%3Fs%3Dabc'
  const go = async (res: Response) => {
    globalThis.fetch = (async () => res) as unknown as typeof fetch
    try { return await site.fetch(new Request('https://code.flisk.si/sign-in'), {}) } finally { globalThis.fetch = real }
  }
  const page = await go(new Response(`<a href="${link}">Sign in with Flisk</a>`, { status: 401, headers: { 'set-cookie': '__Host-hx_login=abc; Path=/; Secure' } }))
  expect(page.status).toBe(200)
  expect(page.headers.get('set-cookie')).toContain('__Host-hx_login=abc')
  const html = await page.text()
  expect(html).toContain(`class="btn" href="${link}"`)
  expect(html).toContain('open to invited accounts for now') // the app behind it lets in a fixed list of logins
  const signedIn = await go(new Response('app'))
  expect([signedIn.status, signedIn.headers.get('location')]).toEqual([302, '/'])
  expect((await go(new Response('down', { status: 502 }))).status).toBe(502)
})

test('the old address /signin goes to /sign-in', async () => {
  const { default: site } = await import('./worker.js')
  const res = await site.fetch(new Request('https://code.flisk.si/signin'), {})
  expect([res.status, res.headers.get('location')]).toEqual([301, 'https://code.flisk.si/sign-in'])
})
