import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileTool } from './read-file'

let base: string
let root: string
let outside: string

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'read-file-test-')))
  root = join(base, 'project')
  outside = join(base, 'elsewhere')
  mkdirSync(join(root, 'src'), { recursive: true })
  mkdirSync(join(root, 'app-data'), { recursive: true })
  mkdirSync(join(root, '.ssh'), { recursive: true })
  mkdirSync(outside, { recursive: true })
  writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 1\n')
  writeFileSync(join(root, 'big.txt'), 'x'.repeat(1000))
  writeFileSync(join(root, '.env'), 'TOKEN=1\n')
  writeFileSync(join(root, '.ssh', 'config'), 'Host *\n')
  writeFileSync(join(root, 'key.pem'), 'pem\n')
  writeFileSync(join(root, 'app-data', 'paste.key'), 'k\n')
  writeFileSync(join(root, 'tokens.txt'), 'token ghp_' + 'a'.repeat(24) + ' end\n')
  writeFileSync(join(outside, 'secret.txt'), 'outside\n')
  symlinkSync(outside, join(root, 'link-out'))
  symlinkSync(join(root, 'src', 'a.ts'), join(root, 'link-in'))
  symlinkSync(join(outside, 'secret.txt'), join(root, 'link-file-out'))
})

afterAll(() => {
  rmSync(base, { recursive: true, force: true })
})

test('reads a text file under the root', () => {
  const r = readFileTool(root, 'src/a.ts')
  expect(r).toEqual({ ok: true, path: 'src/a.ts', text: 'export const a = 1\n', bytes: 19, truncated: false })
})

test('reads through an in-root symlink to its real target', () => {
  const r = readFileTool(root, 'link-in')
  expect(r.ok).toBe(true)
  if (r.ok) expect(r.text).toBe('export const a = 1\n')
})

test('caps the size and reports truncated', () => {
  const r = readFileTool(root, 'big.txt', { maxBytes: 100 })
  expect(r.ok).toBe(true)
  if (r.ok) {
    expect(r.text).toStartWith('x'.repeat(100))
    expect(r.text).toContain('the rest of it was left out')
    expect(r.truncated).toBe(true)
    expect(r.bytes).toBe(1000)
  }
})

test('file exactly at the cap is not truncated', () => {
  const r = readFileTool(root, 'big.txt', { maxBytes: 1000 })
  expect(r.ok && r.truncated).toBe(false)
})

test('default cap is 256 KiB', () => {
  writeFileSync(join(root, 'huge.txt'), 'y'.repeat(256 * 1024 + 5))
  const r = readFileTool(root, 'huge.txt')
  expect(r.ok && r.truncated).toBe(true)
  if (r.ok) expect(r.text.length).toBeLessThan(256 * 1024 + 100)
})

test('redacts known key shapes in the returned text', () => {
  const r = readFileTool(root, 'tokens.txt')
  expect(r.ok).toBe(true)
  if (r.ok) {
    expect(r.text).toContain('[redacted]')
    expect(r.text).not.toContain('ghp_')
  }
})

test('refuses paths that escape the root', () => {
  const r = readFileTool(root, '../elsewhere/secret.txt')
  expect(r).toMatchObject({ ok: false, code: 'escape' })
})

test('reads a file beside SKILL.md when the skill folder is an extra root (ADR-140)', () => {
  const skill = join(outside, 'skills', 'fast')
  mkdirSync(join(skill, 'references'), { recursive: true })
  writeFileSync(join(skill, 'references', 'prerequisites.md'), 'steps\n')
  const r = readFileTool(root, join(skill, 'references', 'prerequisites.md'), { extraRoots: [skill] })
  expect(r).toMatchObject({ ok: true, path: join(realpathSync(skill), 'references', 'prerequisites.md'), text: 'steps\n' })
  // The rest of the folder the skill sits in is still outside.
  expect(readFileTool(root, join(outside, 'secret.txt'), { extraRoots: [skill] })).toMatchObject({ ok: false, code: 'escape' })
})

test('refuses a symlink that points outside the root', () => {
  expect(readFileTool(root, 'link-file-out')).toMatchObject({ ok: false, code: 'escape' })
  expect(readFileTool(root, 'link-out/secret.txt')).toMatchObject({ ok: false, code: 'escape' })
})

test('refuses secret paths', () => {
  expect(readFileTool(root, '.env')).toMatchObject({ ok: false, code: 'secret' })
  expect(readFileTool(root, '.ssh/config')).toMatchObject({ ok: false, code: 'secret' })
  expect(readFileTool(root, 'key.pem')).toMatchObject({ ok: false, code: 'secret' })
})

test('refuses paths inside the app data dir', () => {
  const r = readFileTool(root, 'app-data/paste.key', { appDataDir: join(root, 'app-data') })
  expect(r).toMatchObject({ ok: false, code: 'app-data' })
})

test('missing file is not-found', () => {
  expect(readFileTool(root, 'nope.txt')).toMatchObject({ ok: false, code: 'not-found' })
})

test('a directory is refused as not-file', () => {
  expect(readFileTool(root, 'src')).toMatchObject({ ok: false, code: 'not-file' })
})

test('a FIFO is refused as not-file without blocking the process', () => {
  const fifo = join(root, 'pipe')
  execFileSync('mkfifo', [fifo])
  // Without O_NONBLOCK the open would block until a writer appears and freeze the whole test run.
  expect(readFileTool(root, 'pipe')).toMatchObject({ ok: false, code: 'not-file' })
})

test('empty path and bad maxBytes are invalid', () => {
  expect(readFileTool(root, '')).toMatchObject({ ok: false, code: 'invalid' })
  expect(readFileTool(root, 'src/a.ts', { maxBytes: -1 })).toMatchObject({ ok: false, code: 'invalid' })
  expect(readFileTool(root, 'src/a.ts', { maxBytes: Number.NaN })).toMatchObject({ ok: false, code: 'invalid' })
})

test('a long file is read in parts, and a key is masked wherever the part starts', () => {
  const key = ['-----BEGIN PRIVATE KEY-----', ...Array.from({ length: 5 }, () => 'QUJD'.repeat(16)), '-----END PRIVATE KEY-----']
  writeFileSync(join(root, 'long.sql'), [...key, ...Array.from({ length: 20_000 }, (_, i) => `insert ${i};`), 'last'].join('\n'))
  const first = readFileTool(root, 'long.sql')
  if (!first.ok) throw new Error(first.error)
  expect(first).toMatchObject({ truncated: true, start_line: 1 })
  const rest = readFileTool(root, 'long.sql', { startLine: first.next_line })
  expect(rest).toMatchObject({ truncated: false, end_line: 20_008 })
  if (rest.ok) expect(rest.text).toEndWith('\nlast')
  expect(readFileTool(root, 'long.sql', { startLine: 3, lines: 6 })).toMatchObject({ text: '\n\n\n\n\ninsert 0;\n', next_line: 9 })
  expect(readFileTool(root, 'long.sql', { startLine: 30_000 })).toMatchObject({ ok: false, error: 'the file has 20008 lines' })
})
