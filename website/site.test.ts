// The front page of code.flisk.si uses Flisk Sans, from the shared stylesheet. This guards the link, the CSP and the old font stack.
import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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
  expect(dir('font-src')).toBe('font-src https://raw.githubusercontent.com')
  expect(csp).not.toContain('fonts.googleapis.com')
  expect(csp).not.toContain('fonts.gstatic.com')
})

test('the old system font stack is gone and the page says where the font comes from', () => {
  const css = read('site/site.css')
  expect(css).toContain('"Flisk Sans"')
  expect(css).not.toMatch(/-apple-system|Segoe UI|Mona Sans|Inter|Geist/)
  expect(read('index.html')).toContain('raw.githubusercontent.com')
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
