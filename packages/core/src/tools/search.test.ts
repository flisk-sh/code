import { afterAll, beforeAll, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MAX_FILE_BYTES, MAX_HITS, searchProject, searchTool } from './search'

let base: string
let root: string

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'search-test-')))
  root = join(base, 'project')
  mkdirSync(join(root, 'src', 'deep'), { recursive: true })
  mkdirSync(join(root, 'node_modules', 'dep'), { recursive: true })
  mkdirSync(join(root, '.git'), { recursive: true })
  mkdirSync(join(root, 'app-data'), { recursive: true })
  mkdirSync(join(root, '.ssh'), { recursive: true })
  mkdirSync(join(base, 'elsewhere'), { recursive: true })
  writeFileSync(join(root, 'src', 'a.ts'), 'const needle = 1\nnothing here\r\nneedle again\n')
  writeFileSync(join(root, 'src', 'deep', 'b.md'), 'the Needle is upper\n')
  writeFileSync(join(root, 'node_modules', 'dep', 'x.js'), 'needle in deps\n')
  writeFileSync(join(root, '.git', 'config'), 'needle in git\n')
  writeFileSync(join(root, '.env'), 'needle=secret\n')
  writeFileSync(join(root, '.ssh', 'id'), 'needle\n')
  writeFileSync(join(root, 'app-data', 'log.json'), 'needle\n')
  writeFileSync(join(root, 'bin.dat'), Buffer.from([0x6e, 0x65, 0x65, 0x64, 0x6c, 0x65, 0x00, 0x01]))
  writeFileSync(join(root, 'tokens.txt'), 'ghp_' + 'b'.repeat(24) + ' needle\n')
  writeFileSync(join(base, 'elsewhere', 'out.txt'), 'needle outside\n')
  symlinkSync(join(base, 'elsewhere', 'out.txt'), join(root, 'link.txt'))
})

afterAll(() => {
  rmSync(base, { recursive: true, force: true })
})

const opts = () => ({ appDataDir: join(root, 'app-data') })

test('substring search returns path, 1-based line number and line text', () => {
  const r = searchTool(root, 'needle', opts())
  expect(r.ok).toBe(true)
  if (r.ok) {
    expect(r.hits).toEqual([
      { path: 'src/a.ts', line: 1, text: 'const needle = 1' },
      { path: 'src/a.ts', line: 3, text: 'needle again' },
      { path: 'tokens.txt', line: 1, text: '[redacted] needle' },
    ])
    expect(r.truncated).toBe(false)
  }
})

test('case sensitive substring does not match other case', () => {
  const r = searchTool(root, 'Needle', opts())
  expect(r.ok && r.hits.map((h) => h.path)).toEqual(['src/deep/b.md'])
})

test('RegExp query works, including with the g flag', () => {
  const r = searchTool(root, /needle\s+again/g, opts())
  expect(r.ok && r.hits).toEqual([{ path: 'src/a.ts', line: 3, text: 'needle again' }])
  const r2 = searchTool(root, /needle/gi, opts())
  expect(r2.ok && r2.hits.length).toBe(4)
})

test('skips node_modules, .git, secret paths, app data and binary files', () => {
  const r = searchTool(root, 'needle', opts())
  expect(r.ok).toBe(true)
  if (r.ok) {
    const paths = r.hits.map((h) => h.path)
    expect(paths.some((p) => p.startsWith('node_modules'))).toBe(false)
    expect(paths.some((p) => p.startsWith('.git'))).toBe(false)
    expect(paths).not.toContain('.env')
    expect(paths.some((p) => p.startsWith('.ssh'))).toBe(false)
    expect(paths.some((p) => p.startsWith('app-data'))).toBe(false)
    expect(paths).not.toContain('bin.dat')
  }
})

test('does not follow symlinks out of the root', () => {
  const r = searchTool(root, 'outside', opts())
  expect(r.ok && r.hits).toEqual([])
})

test('caps hits at 100 and reports truncated', () => {
  const dir = join(root, 'many')
  mkdirSync(dir)
  writeFileSync(join(dir, 'm.txt'), Array.from({ length: 150 }, (_, i) => `hit ${i}`).join('\n'))
  const r = searchTool(root, 'hit ', { ...opts(), maxHits: 500 })
  expect(r.ok).toBe(true)
  if (r.ok) {
    expect(MAX_HITS).toBe(100)
    expect(r.hits.length).toBe(100)
    expect(r.truncated).toBe(true)
    expect(r.hits[0]).toEqual({ path: 'many/m.txt', line: 1, text: 'hit 0' })
  }
})

test('stops after the file cap on a huge tree, and says it is truncated', () => {
  const dir = join(root, 'lots')
  mkdirSync(dir)
  for (let i = 0; i < 30; i++) writeFileSync(join(dir, `f${i}.txt`), `nothing ${i}\n`)
  const r = searchTool(root, 'nothing', { ...opts(), maxFiles: 5 })
  expect(r.ok).toBe(true)
  if (r.ok) {
    expect(r.truncated).toBe(true)
    expect(r.filesScanned).toBeLessThanOrEqual(5)
  }
})

test('exactly 100 matches is not truncated', () => {
  const dir = join(root, 'exact100')
  mkdirSync(dir)
  writeFileSync(join(dir, 'e.txt'), Array.from({ length: 100 }, (_, i) => `row ${i}`).join('\n'))
  const r = searchTool(root, 'row ', { ...opts(), maxHits: 500 })
  expect(r.ok && r.truncated).toBe(false)
  if (r.ok) expect(r.hits.filter((h) => h.path === 'exact100/e.txt').length).toBe(100)
})

test('a smaller maxHits option is honored', () => {
  const r = searchTool(root, 'needle', { ...opts(), maxHits: 2 })
  expect(r.ok && r.hits.length).toBe(2)
  expect(r.ok && r.truncated).toBe(true)
})

test('empty query and bad RegExp-free options are invalid', () => {
  expect(searchTool(root, '')).toMatchObject({ ok: false, code: 'invalid' })
  expect(searchTool(root, 'x', { maxHits: 0 })).toMatchObject({ ok: false, code: 'invalid' })
})

test('refuses a root that is itself on the secret list', () => {
  const r = searchTool(join(root, '.ssh'), 'needle')
  expect(r).toMatchObject({ ok: false, code: 'secret' })
})

test('a match past MAX_FILE_BYTES is reported as an incomplete scan', () => {
  const big = mkdtempSync(join(tmpdir(), 'search-big-'))
  try {
    const filler = 'a'.repeat(MAX_FILE_BYTES)
    writeFileSync(join(big, 'huge.txt'), `${filler}\nNEEDLE\n`)
    writeFileSync(join(big, 'small.txt'), 'needle here\n')
    const r = searchTool(big, 'NEEDLE')
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.hits).toEqual([])
      expect(r.partialFiles).toEqual(['huge.txt'])
      expect(r.truncated).toBe(true)
      expect(r.filesScanned).toBe(2)
    }
    const small = searchTool(big, 'needle here')
    expect(small.ok && small.hits.map((h) => h.path)).toEqual(['small.txt'])
    expect(small.ok && small.partialFiles).toEqual(['huge.txt'])
  } finally {
    rmSync(big, { recursive: true, force: true })
  }
})

test('in a repository: what Git ignores is left out, new files are not, and a path narrows it', async () => {
  const repo = join(base, 'data', 'worktrees', 'w1') // a task's own worktree lies in the app data folder
  mkdirSync(join(repo, 'dist'), { recursive: true })
  mkdirSync(join(repo, 'src'))
  execFileSync('git', ['init', '-q', repo])
  writeFileSync(join(repo, '.gitignore'), 'dist/\n')
  writeFileSync(join(repo, '.env'), 'chargeCustomer=1\n')
  writeFileSync(join(repo, 'dist', 'a.js'), 'chargeCustomer\n')
  writeFileSync(join(repo, 'src', 'pay.ts'), 'function chargeCustomer (x) {}\n')
  writeFileSync(join(repo, 'top.ts'), 'chargeCustomer()\n')
  symlinkSync(join(base, 'elsewhere'), join(repo, 'out'))
  const at = async (pattern: string, o = {}) => {
    const r = await searchProject(repo, pattern, { appDataDir: join(base, 'data'), ...o })
    return r.ok ? r.hits.map((h) => h.path) : r.error
  }
  expect(await at('chargeCustomer')).toEqual(['src/pay.ts', 'top.ts'])
  expect(await at('chargeCustomer', { path: 'src' })).toEqual(['src/pay.ts'])
  expect(await at('chargeCustomer', { path: 'dist' })).toEqual(['dist/a.js'])
  expect(await at('chargecustomer\\s*\\(X', { regex: true, ignoreCase: true })).toEqual(['src/pay.ts'])
  expect(await at('CHARGECUSTOMER(', { ignoreCase: true })).toEqual(['top.ts'])
  expect(await at('(', { regex: true })).toContain('not a regular expression')
  expect(await at('x', { path: '../..' })).toContain('escapes')
  expect(await at('needle')).toEqual([])
})

test('a pattern that never ends is stopped, and an early stop says what was not searched', async () => {
  const dir = join(base, 'slow')
  mkdirSync(dir)
  for (const n of ['a', 'b', 'c']) writeFileSync(join(dir, `${n}.txt`), `${'a'.repeat(60)}!\n`)
  // Slow on purpose: this is the pattern the time limit is for. Put together here, so a scanner does not take it for one the app uses.
  const slow = ['^(a+)', '+$'].join('')
  expect(await searchProject(dir, slow, { regex: true, regexMs: 200 })).toMatchObject({ ok: false, error: expect.stringContaining('ran over 0.2 seconds') })
  expect(searchTool(dir, 'zzz', { maxFiles: 1 })).toMatchObject({ truncated: true, note: expect.stringContaining('b.txt and every file after it') })
})
