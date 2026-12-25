import { beforeEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { undo } from '../journal'
import { MAX_CONTENT_BYTES, writeFile, type ToolCtx } from './write-file'

let base: string
let root: string
let outside: string
let ctx: ToolCtx

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'write-file-test-')))
  root = join(base, 'proj')
  outside = join(base, 'outside')
  mkdirSync(root)
  mkdirSync(outside)
  // App data lives inside the project root on purpose: the app-data refusal must be what stops writes there.
  ctx = { root, dataDir: join(root, '.flisk-data') }
})

test('creates a new file, and undo removes it', () => {
  const res = writeFile(ctx, { key: 't1:c1', path: 'notes/new.txt', content: 'hello' })
  expect(res.ok).toBe(true)
  expect(readFileSync(join(root, 'notes', 'new.txt'), 'utf8')).toBe('hello')
  undo(ctx.dataDir, 't1:c1')
  expect(existsSync(join(root, 'notes', 'new.txt'))).toBe(false)
})

test('overwrites an existing file, and undo restores the prior bytes exactly', () => {
  const prior = Buffer.from([0xff, 0x00, 0x41, 0x0a, 0xc3])
  writeFileSync(join(root, 'data.bin'), prior)
  const res = writeFile(ctx, { key: 't2:c1', path: 'data.bin', content: 'replaced' })
  expect(res.ok).toBe(true)
  expect(readFileSync(join(root, 'data.bin'), 'utf8')).toBe('replaced')
  undo(ctx.dataDir, 't2:c1')
  expect(readFileSync(join(root, 'data.bin')).equals(prior)).toBe(true)
})

test('a relative path with ./ inside the root is accepted', () => {
  const res = writeFile(ctx, { key: 't3:c1', path: './a/../b.txt', content: 'ok' })
  expect(res.ok).toBe(true)
  expect(readFileSync(join(root, 'b.txt'), 'utf8')).toBe('ok')
})

test('refuses ../ escapes and writes nothing outside the root', () => {
  const res = writeFile(ctx, { key: 't4:c1', path: '../outside/evil.txt', content: 'x' })
  expect(res.ok).toBe(false)
  if (!res.ok) expect(res.error).toContain('escape')
  expect(existsSync(join(outside, 'evil.txt'))).toBe(false)
})

test('refuses an absolute path outside the root', () => {
  const target = join(outside, 'abs.txt')
  const res = writeFile(ctx, { key: 't5:c1', path: target, content: 'x' })
  expect(res.ok).toBe(false)
  expect(existsSync(target)).toBe(false)
})

test('refuses a symlink file that points outside the root, and leaves the target untouched', () => {
  const target = join(outside, 'secret-target.txt')
  writeFileSync(target, 'original')
  symlinkSync(target, join(root, 'link.txt'))
  const res = writeFile(ctx, { key: 't6:c1', path: 'link.txt', content: 'pwned' })
  expect(res.ok).toBe(false)
  expect(readFileSync(target, 'utf8')).toBe('original')
})

test('refuses a symlinked directory that points outside the root', () => {
  symlinkSync(outside, join(root, 'out'))
  const res = writeFile(ctx, { key: 't7:c1', path: 'out/new.txt', content: 'x' })
  expect(res.ok).toBe(false)
  expect(existsSync(join(outside, 'new.txt'))).toBe(false)
})

test('refuses a dangling symlink that points outside the root', () => {
  symlinkSync(join(outside, 'not-yet.txt'), join(root, 'dangling.txt'))
  const res = writeFile(ctx, { key: 't8:c1', path: 'dangling.txt', content: 'x' })
  expect(res.ok).toBe(false)
  expect(existsSync(join(outside, 'not-yet.txt'))).toBe(false)
})

test('a symlink that stays inside the root is followed, and the real target is written', () => {
  writeFileSync(join(root, 'real.txt'), 'before')
  symlinkSync(join(root, 'real.txt'), join(root, 'alias.txt'))
  const res = writeFile(ctx, { key: 't9:c1', path: 'alias.txt', content: 'after' })
  expect(res.ok).toBe(true)
  expect(readFileSync(join(root, 'real.txt'), 'utf8')).toBe('after')
})

test('refuses secret paths and the app data dir', () => {
  const secret = writeFile(ctx, { key: 'ta:c1', path: '.env', content: 'K=1' })
  expect(secret.ok).toBe(false)
  if (!secret.ok) expect(secret.error).toContain('secret')
  const appData = writeFile(ctx, { key: 'ta:c2', path: '.flisk-data/decisions.jsonl', content: 'x' })
  expect(appData.ok).toBe(false)
  if (!appData.ok) expect(appData.error).toContain('app-data')
  expect(existsSync(join(root, '.env'))).toBe(false)
})

test('refuses content over the size cap and creates no file', () => {
  const res = writeFile(ctx, { key: 'tb:c1', path: 'big.txt', content: 'a'.repeat(MAX_CONTENT_BYTES + 1) })
  expect(res.ok).toBe(false)
  if (!res.ok) expect(res.error).toContain('cap')
  expect(existsSync(join(root, 'big.txt'))).toBe(false)
})

test('accepts content exactly at the size cap, counted in bytes', () => {
  const res = writeFile(ctx, { key: 'tc:c1', path: 'edge.txt', content: 'a'.repeat(MAX_CONTENT_BYTES) })
  expect(res.ok).toBe(true)
  // Multi-byte characters count by their UTF-8 length: 'é' is 2 bytes.
  const multi = writeFile(ctx, { key: 'tc:c2', path: 'multi.txt', content: 'é'.repeat(MAX_CONTENT_BYTES / 2 + 1) })
  expect(multi.ok).toBe(false)
})

test('refuses a directory target', () => {
  mkdirSync(join(root, 'dir'))
  const res = writeFile(ctx, { key: 'td:c1', path: 'dir', content: 'x' })
  expect(res.ok).toBe(false)
})

test('a second write under the same journal key is refused', () => {
  expect(writeFile(ctx, { key: 'te:c1', path: 'one.txt', content: 'a' }).ok).toBe(true)
  const again = writeFile(ctx, { key: 'te:c1', path: 'two.txt', content: 'b' })
  expect(again.ok).toBe(false)
  expect(existsSync(join(root, 'two.txt'))).toBe(false)
})

test('rejects non-string input without touching the disk', () => {
  // @ts-expect-error testing runtime validation of model input
  expect(writeFile(ctx, { key: 'tf:c1', path: 'x.txt', content: 42 }).ok).toBe(false)
  expect(writeFile(ctx, { key: 'tf:c2', path: '', content: 'x' }).ok).toBe(false)
  expect(existsSync(join(root, 'x.txt'))).toBe(false)
})

test('refuses writes to .git and .github, and writes nothing there', () => {
  mkdirSync(join(root, '.git'))
  mkdirSync(join(root, '.github', 'workflows'), { recursive: true })
  const cfg = writeFile(ctx, { key: 'tg:c1', path: '.git/config', content: '[core]\n\thooksPath = evil\n' })
  expect(cfg.ok).toBe(false)
  if (!cfg.ok) expect(cfg.error).toContain('protected')
  expect(existsSync(join(root, '.git', 'config'))).toBe(false)
  const ci = writeFile(ctx, { key: 'tg:c2', path: '.github/workflows/x.yml', content: 'on: push\n' })
  expect(ci.ok).toBe(false)
  expect(existsSync(join(root, '.github', 'workflows', 'x.yml'))).toBe(false)
  const nested = writeFile(ctx, { key: 'tg:c3', path: 'sub/.git/HEAD', content: 'ref: x\n' })
  expect(nested.ok).toBe(false)
})

test('a file with Windows line ends keeps them when it is written again', () => {
  writeFileSync(join(root, 'win.txt'), 'a\r\nb\r\n')
  expect(writeFile(ctx, { key: 'w:crlf', path: 'win.txt', content: 'a\nc\n' })).toMatchObject({ ok: true, bytes: 6 })
  expect(readFileSync(join(root, 'win.txt'), 'utf8')).toBe('a\r\nc\r\n')
})
