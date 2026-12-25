import { beforeEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { undo } from '../journal'
import { MAX_CONTENT_BYTES, type ToolCtx } from './write-file'
import { editFile } from './edit-file'

let base: string
let root: string
let outside: string
let ctx: ToolCtx

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'edit-file-test-')))
  root = join(base, 'proj')
  outside = join(base, 'outside')
  mkdirSync(root)
  mkdirSync(outside)
  ctx = { root, dataDir: join(root, '.flisk-data') }
})

const put = (name: string, text: string) => {
  writeFileSync(join(root, name), text)
  return join(root, name)
}
const read = (name: string) => readFileSync(join(root, name), 'utf8')

test('replaces one unique match, and undo restores the original bytes', () => {
  const original = 'const a = 1\nconst b = 2\n'
  put('f.ts', original)
  const res = editFile(ctx, { key: 'e1:c1', path: 'f.ts', old_string: 'const b = 2', new_string: 'const b = 3' })
  expect(res.ok).toBe(true)
  expect(read('f.ts')).toBe('const a = 1\nconst b = 3\n')
  undo(ctx.dataDir, 'e1:c1')
  expect(read('f.ts')).toBe(original)
})

test('zero matches returns an error, writes nothing, and journals nothing', () => {
  put('f.txt', 'alpha beta')
  const miss = editFile(ctx, { key: 'e2:c1', path: 'f.txt', old_string: 'gamma', new_string: 'x' })
  expect(miss.ok).toBe(false)
  if (!miss.ok) expect(miss.error).toContain('not found')
  expect(read('f.txt')).toBe('alpha beta')
  // No journal entry was written, so the same key is still free for a real edit.
  const retry = editFile(ctx, { key: 'e2:c1', path: 'f.txt', old_string: 'alpha', new_string: 'ALPHA' })
  expect(retry.ok).toBe(true)
})

test('more than one match returns an error and writes nothing', () => {
  put('dup.txt', 'x = 1\nx = 1\n')
  const res = editFile(ctx, { key: 'e3:c1', path: 'dup.txt', old_string: 'x = 1', new_string: 'x = 2' })
  expect(res.ok).toBe(false)
  if (!res.ok) expect(res.error).toContain('2 times')
  expect(read('dup.txt')).toBe('x = 1\nx = 1\n')
})

test('overlapping occurrences count as several matches, so the edit is refused', () => {
  put('aa.txt', 'aaa')
  const res = editFile(ctx, { key: 'e4:c1', path: 'aa.txt', old_string: 'aa', new_string: 'b' })
  expect(res.ok).toBe(false)
  expect(read('aa.txt')).toBe('aaa')
})

test('new_string is inserted literally, so $& and $1 are not expanded', () => {
  put('lit.txt', 'KEY')
  const res = editFile(ctx, { key: 'e5:c1', path: 'lit.txt', old_string: 'KEY', new_string: '$& $1 $$' })
  expect(res.ok).toBe(true)
  expect(read('lit.txt')).toBe('$& $1 $$')
})

test('a file with Windows line ends is matched with plain ones and keeps its own', () => {
  put('win.txt', 'class A {\r\n  int x = 1;\r\n}\r\n')
  expect(editFile(ctx, { key: 'e6:w1', path: 'win.txt', old_string: '{\n  int x = 1;', new_string: '{\n  int x = 1;\n  int y = 2;' }).ok).toBe(true)
  expect(read('win.txt')).toBe('class A {\r\n  int x = 1;\r\n  int y = 2;\r\n}\r\n')
  put('mixed.txt', 'a\r\nb\nc\n')
  expect(editFile(ctx, { key: 'e6:m1', path: 'mixed.txt', old_string: 'b\nc', new_string: 'b\nd' }).ok).toBe(true)
  expect(read('mixed.txt')).toBe('a\r\nb\nd\n')
  put('crlf.txt', 'one\r\ntwo\r\n')
  const res = editFile(ctx, { key: 'e6:c2', path: 'crlf.txt', old_string: 'one\r\ntwo', new_string: 'uno\r\ntwo' })
  expect(res.ok).toBe(true)
  expect(read('crlf.txt')).toBe('uno\r\ntwo\r\n')
})

test('an empty new_string deletes the match, and undo puts it back', () => {
  put('del.txt', 'keep REMOVE keep')
  expect(editFile(ctx, { key: 'e7:c1', path: 'del.txt', old_string: ' REMOVE', new_string: '' }).ok).toBe(true)
  expect(read('del.txt')).toBe('keep keep')
  undo(ctx.dataDir, 'e7:c1')
  expect(read('del.txt')).toBe('keep REMOVE keep')
})

test('refuses ../ escapes and leaves the outside file untouched', () => {
  writeFileSync(join(outside, 'x.txt'), 'same')
  const res = editFile(ctx, { key: 'e8:c1', path: '../outside/x.txt', old_string: 'same', new_string: 'changed' })
  expect(res.ok).toBe(false)
  expect(readFileSync(join(outside, 'x.txt'), 'utf8')).toBe('same')
})

test('refuses a symlink that points outside the root', () => {
  const target = join(outside, 'target.txt')
  writeFileSync(target, 'same')
  symlinkSync(target, join(root, 'link.txt'))
  const res = editFile(ctx, { key: 'e9:c1', path: 'link.txt', old_string: 'same', new_string: 'changed' })
  expect(res.ok).toBe(false)
  expect(readFileSync(target, 'utf8')).toBe('same')
})

test('refuses a symlinked directory that points outside the root', () => {
  writeFileSync(join(outside, 'deep.txt'), 'same')
  symlinkSync(outside, join(root, 'out'))
  const res = editFile(ctx, { key: 'e10:c1', path: 'out/deep.txt', old_string: 'same', new_string: 'changed' })
  expect(res.ok).toBe(false)
  expect(readFileSync(join(outside, 'deep.txt'), 'utf8')).toBe('same')
})

test('refuses secret paths', () => {
  put('.env', 'KEY=abc')
  const res = editFile(ctx, { key: 'e11:c1', path: '.env', old_string: 'abc', new_string: 'xyz' })
  expect(res.ok).toBe(false)
  if (!res.ok) expect(res.error).toContain('secret')
  expect(read('.env')).toBe('KEY=abc')
})

test('a missing file or a directory is an error', () => {
  expect(editFile(ctx, { key: 'e12:c1', path: 'nope.txt', old_string: 'a', new_string: 'b' }).ok).toBe(false)
  mkdirSync(join(root, 'dir'))
  expect(editFile(ctx, { key: 'e12:c2', path: 'dir', old_string: 'a', new_string: 'b' }).ok).toBe(false)
  expect(existsSync(join(root, 'nope.txt'))).toBe(false)
})

test('refuses a result over the size cap and writes nothing', () => {
  const small = 'MARK'
  put('grow.txt', small)
  const res = editFile(ctx, {
    key: 'e13:c1',
    path: 'grow.txt',
    old_string: small,
    new_string: 'b'.repeat(MAX_CONTENT_BYTES + 1),
  })
  expect(res.ok).toBe(false)
  if (!res.ok) expect(res.error).toContain('cap')
  expect(read('grow.txt')).toBe(small)
})

test('refuses a file over the input cap before reading it, and writes nothing', () => {
  // A 2 MiB file with a small edit: the old code read and UTF-8 round-tripped the whole file before any cap check.
  const big = 'MARK' + 'y'.repeat(2 * 1024 * 1024)
  put('huge.txt', big)
  const res = editFile(ctx, { key: 'e16:c1', path: 'huge.txt', old_string: 'MARK', new_string: 'mark' })
  expect(res.ok).toBe(false)
  if (!res.ok) expect(res.error).toContain('too large to edit')
  expect(read('huge.txt')).toBe(big)
})

test('refuses a file that is not valid UTF-8 and leaves it unchanged', () => {
  const bytes = Buffer.from([0x61, 0xff, 0xfe, 0x61])
  writeFileSync(join(root, 'bin.dat'), bytes)
  const res = editFile(ctx, { key: 'e14:c1', path: 'bin.dat', old_string: 'a', new_string: 'b' })
  expect(res.ok).toBe(false)
  expect(readFileSync(join(root, 'bin.dat')).equals(bytes)).toBe(true)
})

test('rejects an empty old_string and non-string fields', () => {
  put('v.txt', 'abc')
  expect(editFile(ctx, { key: 'e15:c1', path: 'v.txt', old_string: '', new_string: 'x' }).ok).toBe(false)
  // @ts-expect-error testing runtime validation of model input
  expect(editFile(ctx, { key: 'e15:c2', path: 'v.txt', old_string: 'a', new_string: 1 }).ok).toBe(false)
  expect(read('v.txt')).toBe('abc')
})

test('refuses edits under .git and .github, and leaves the file unchanged', () => {
  mkdirSync(join(root, '.git'))
  mkdirSync(join(root, '.github', 'workflows'), { recursive: true })
  writeFileSync(join(root, '.git', 'config'), '[core]\n')
  writeFileSync(join(root, '.github', 'workflows', 'x.yml'), 'on: push\n')
  const a = editFile(ctx, { key: 'eg:c1', path: '.git/config', old_string: '[core]', new_string: '[core]\n\tfsmonitor = evil' })
  expect(a.ok).toBe(false)
  expect(readFileSync(join(root, '.git', 'config'), 'utf8')).toBe('[core]\n')
  const b = editFile(ctx, { key: 'eg:c2', path: '.github/workflows/x.yml', old_string: 'push', new_string: 'pull_request_target' })
  expect(b.ok).toBe(false)
  expect(readFileSync(join(root, '.github', 'workflows', 'x.yml'), 'utf8')).toBe('on: push\n')
})
