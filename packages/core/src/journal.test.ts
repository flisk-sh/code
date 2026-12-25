import { expect, test } from 'bun:test'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  UndoRefused,
  appendDecision,
  beginWrite,
  canonical,
  endWrite,
  journaledWrite,
  payloadSha256,
  setAsideIn,
  readDecisions,
  recover,
  undo,
  writeAtomic,
} from './journal'

const setup = () => {
  const root = mkdtempSync(join(tmpdir(), 'journal-'))
  const app = join(root, 'app')
  const proj = join(root, 'proj')
  mkdirSync(proj)
  return { root, app, proj, file: (name: string) => join(proj, name) }
}

// Seeded PRNG so the 200-case run is reproducible.
const rng = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 2 ** 32
}
const randBytes = (rnd: () => number, n: number) => Buffer.from(Array.from({ length: n }, () => Math.floor(rnd() * 256)))

test('undo restores a file byte-identical after a binary overwrite', () => {
  const { app, file } = setup()
  const path = file('a.bin')
  const original = Buffer.from([0, 255, 10, 13, 0xc3, 0x28])
  writeFileSync(path, original)
  journaledWrite(app, 'task:1', path, Buffer.from([1, 2, 3]))
  expect(readFileSync(path)).toEqual(Buffer.from([1, 2, 3]))
  undo(app, 'task:1')
  expect(readFileSync(path).equals(original)).toBe(true)
})

test('undo deletes a file the agent created', () => {
  const { app, file } = setup()
  const path = file('new.txt')
  journaledWrite(app, 'task:2', path, 'hello')
  expect(existsSync(path)).toBe(true)
  undo(app, 'task:2')
  expect(existsSync(path)).toBe(false)
})

test('the pre-image is journaled before the target changes', () => {
  const { app, file } = setup()
  const path = file('b.txt')
  writeFileSync(path, 'before')
  const entry = beginWrite(app, 'task:3', path, 'after')
  expect(entry.preHash).not.toBeNull()
  expect(Buffer.from(entry.preImage, 'base64').toString()).toBe('before')
  writeAtomic(path, 'after')
  endWrite(app, 'task:3')
  undo(app, 'task:3')
  expect(readFileSync(path, 'utf8')).toBe('before')
})

test('undo refuses when the file changed since the write and leaves it alone', () => {
  const { app, file } = setup()
  const path = file('c.txt')
  writeFileSync(path, 'v0')
  journaledWrite(app, 'task:4', path, 'v1')
  writeFileSync(path, 'user edit')
  expect(() => undo(app, 'task:4')).toThrow(UndoRefused)
  expect(readFileSync(path, 'utf8')).toBe('user edit')
})

test('a journal key cannot be reused, so a pre-image is never overwritten', () => {
  const { app, file } = setup()
  const path = file('d.txt')
  writeFileSync(path, 'x')
  beginWrite(app, 'task:5', path, 'y')
  expect(() => beginWrite(app, 'task:5', path, 'y')).toThrow(/already has an entry/)
})

test('kill before the rename: recover drops the entry and the target is unchanged', () => {
  const { app, file } = setup()
  const path = file('e.txt')
  writeFileSync(path, 'keep')
  beginWrite(app, 'task:6', path, 'new')
  writeFileSync(`${path}.dead.tmp`, 'half written') // simulated crash mid-write
  expect(recover(app)).toEqual(['task:6'])
  expect(readFileSync(path, 'utf8')).toBe('keep')
  expect(() => undo(app, 'task:6')).toThrow(/no journal entry/)
})

test('kill after the rename but before endWrite: recover settles it and undo still restores', () => {
  const { app, file } = setup()
  const path = file('f.txt')
  writeFileSync(path, 'old')
  beginWrite(app, 'task:7', path, 'new')
  writeAtomic(path, 'new')
  expect(recover(app)).toEqual(['task:7'])
  expect(() => undo(app, 'task:7')).not.toThrow()
  expect(readFileSync(path, 'utf8')).toBe('old')
})

test('undo refuses an entry whose write never completed', () => {
  const { app, file } = setup()
  const path = file('g.txt')
  writeFileSync(path, 'old')
  beginWrite(app, 'task:8', path, 'new')
  writeAtomic(path, 'new')
  expect(() => undo(app, 'task:8')).toThrow(UndoRefused)
})

test('crash before the write lands, then a user edit: recover does not adopt the edit, undo refuses and keeps it', () => {
  const { app, file } = setup()
  const path = file('i.txt')
  writeFileSync(path, 'ORIGINAL')
  beginWrite(app, 'task:10', path, 'AGENT')
  writeFileSync(path, 'USER EDIT') // the agent's write never landed; someone else edits the file
  expect(recover(app)).toEqual(['task:10'])
  expect(() => undo(app, 'task:10')).toThrow(/changed since the write/)
  expect(readFileSync(path, 'utf8')).toBe('USER EDIT')
})

test('recover leaves completed entries alone and is idempotent', () => {
  const { app, file } = setup()
  journaledWrite(app, 'task:9', file('h.txt'), 'x')
  expect(recover(app)).toEqual([])
  expect(recover(app)).toEqual([])
  undo(app, 'task:9')
})

// The real filesystem writes and undos can exceed Bun's default 5 s on Windows.
test('200 random write and edit calls over four files undo byte-identical', () => {
  const { app, file } = setup()
  const rnd = rng(118)
  const paths = ['a', 'b', 'c', 'd'].map(file)
  const original = paths.map((p, i) => (i < 2 ? randBytes(rnd, 1 + Math.floor(rnd() * 300)) : null))
  original.forEach((bytes, i) => bytes && writeFileSync(paths[i], bytes))

  const keys: string[] = []
  for (let i = 0; i < 200; i++) {
    const idx = Math.floor(rnd() * paths.length)
    const path = paths[idx]
    const cur = readBytesOrEmpty(path)
    const key = `task:${i}`
    if (rnd() < 0.4 || cur.length === 0) {
      journaledWrite(app, key, path, randBytes(rnd, Math.floor(rnd() * 300))) // write_file: full replace
    } else {
      const at = Math.floor(rnd() * cur.length) // edit_file: replace a random span
      const len = Math.floor(rnd() * (cur.length - at))
      const next = Buffer.concat([cur.subarray(0, at), randBytes(rnd, Math.floor(rnd() * 40)), cur.subarray(at + len)])
      journaledWrite(app, key, path, next)
    }
    keys.push(key)
  }

  for (const key of keys.reverse()) undo(app, key)
  paths.forEach((p, i) => {
    if (original[i] === null) expect(existsSync(p)).toBe(false)
    else expect(readFileSync(p).equals(original[i] as Buffer)).toBe(true)
  })
  expect(readdirSync(join(app, 'journal'))).toEqual([])
}, 15_000)

function readBytesOrEmpty(path: string): Buffer {
  return existsSync(path) ? readFileSync(path) : Buffer.alloc(0)
}

test('writeAtomic leaves no tmp file behind on success', () => {
  const { proj } = setup()
  writeAtomic(join(proj, 'z.txt'), 'data')
  expect(readdirSync(proj)).toEqual(['z.txt'])
})

test('canonical hashing ignores key order and is stable', () => {
  expect(payloadSha256({ a: 1, b: [2, { y: 1, x: 2 }] })).toBe(payloadSha256({ b: [2, { x: 2, y: 1 }], a: 1 }))
  expect(canonical({ b: 1, a: 'x' })).toBe('{"a":"x","b":1}')
  expect(payloadSha256({ a: 1 })).not.toBe(payloadSha256({ a: 2 }))
})

test('decision log: one line per call, sequence numbers rise, earlier lines are never rewritten', () => {
  const { app } = setup()
  const first = appendDecision(app, 'approval.decided', { approvalId: 'ap1', decision: 'approved' })
  const before = readFileSync(join(app, 'decisions.jsonl'), 'utf8')
  const second = appendDecision(app, 'run_command', { argv: ['bun', 'test'], cwd: '/p' })
  const after = readFileSync(join(app, 'decisions.jsonl'), 'utf8')

  expect(first.seq).toBe(1)
  expect(second.seq).toBe(2)
  expect(after.startsWith(before)).toBe(true)
  const lines = readDecisions(app)
  expect(lines.map((l) => l.type)).toEqual(['approval.decided', 'run_command'])
  expect(lines[0].payloadSha256).toBe(payloadSha256({ approvalId: 'ap1', decision: 'approved' }))
})

test('decision log: many appends keep order and one line each', () => {
  const { app } = setup()
  for (let i = 0; i < 50; i++) appendDecision(app, 'mode.changed', { to: i % 2 ? 'ask' : 'plan' })
  const lines = readDecisions(app)
  expect(lines.length).toBe(50)
  expect(lines.map((l) => l.seq)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1))
})

test('decision log: a missing directory is created and an empty log reads as []', () => {
  const { root } = setup()
  const nested = join(root, 'deep', 'er')
  expect(readDecisions(nested)).toEqual([])
  appendDecision(nested, 'taint.cleared', { by: 'user' })
  expect(readDecisions(nested).length).toBe(1)
  rmSync(nested, { recursive: true, force: true })
})

test('decision log: a torn final line from a crash does not block later appends', () => {
  const { app } = setup()
  appendDecision(app, 'mode.changed', { to: 'plan' })
  appendFileSync(join(app, 'decisions.jsonl'), '{"seq":2,"ts":') // crash mid-append
  const next = appendDecision(app, 'mode.changed', { to: 'ask' })
  expect(next.seq).toBe(2)
  const lines = readDecisions(app)
  expect(lines.map((l) => l.seq)).toEqual([1, 2])
  expect(lines[1].payload).toEqual({ to: 'ask' })
})

test('decision log: after a torn line, later appends stay parseable and the fragment is gone', () => {
  const { app } = setup()
  appendDecision(app, 'mode.changed', { to: 'plan' })
  appendFileSync(join(app, 'decisions.jsonl'), '{"seq":2,"ts":"2026')
  appendDecision(app, 'mode.changed', { to: 'ask' })
  appendDecision(app, 'mode.changed', { to: 'plan' })
  expect(readDecisions(app).map((l) => l.seq)).toEqual([1, 2, 3])
  expect(readFileSync(join(app, 'decisions.jsonl'), 'utf8').includes('2026{')).toBe(false)
})

test('decision log: a complete final line missing its newline is kept and the next record starts on a new line', () => {
  const { app } = setup()
  appendDecision(app, 'mode.changed', { to: 'plan' })
  const file = join(app, 'decisions.jsonl')
  writeFileSync(file, readFileSync(file, 'utf8').trimEnd()) // crash after the JSON, before the newline
  const next = appendDecision(app, 'mode.changed', { to: 'ask' })
  expect(next.seq).toBe(2)
  expect(readDecisions(app).map((l) => l.seq)).toEqual([1, 2])
})

// Rewrites one decisions.jsonl line in place (test helper for tamper cases).
const tamper = (app: string, index: number, edit: (line: Record<string, unknown>) => void) => {
  const file = join(app, 'decisions.jsonl')
  const lines = readFileSync(file, 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
  edit(lines[index])
  writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`)
}

const threeDecisions = () => {
  const { app } = setup()
  appendDecision(app, 'approval.decided', { approvalId: 'ap1', decision: 'approved' })
  appendDecision(app, 'mode.changed', { to: 'plan' })
  appendDecision(app, 'mode.changed', { to: 'ask' })
  return app
}

test('decision log: an untouched log reads back without error', () => {
  expect(readDecisions(threeDecisions()).length).toBe(3)
})

test('decision log: changing a line type is detected on read', () => {
  const app = threeDecisions()
  tamper(app, 0, (l) => { l.type = 'mode.changed' })
  expect(() => readDecisions(app)).toThrow()
})

test('decision log: changing a line timestamp is detected on read', () => {
  const app = threeDecisions()
  tamper(app, 1, (l) => { l.ts = '2001-01-01T00:00:00.000Z' })
  expect(() => readDecisions(app)).toThrow()
})

test('decision log: a rewritten payload with a recomputed payloadSha256 is detected on read', () => {
  const app = threeDecisions()
  tamper(app, 0, (l) => {
    l.payload = { approvalId: 'ap1', decision: 'denied' }
    l.payloadSha256 = payloadSha256({ approvalId: 'ap1', decision: 'denied' })
  })
  expect(() => readDecisions(app)).toThrow()
})

test('decision log: a payload that does not match its payloadSha256 is detected on read', () => {
  const app = threeDecisions()
  tamper(app, 2, (l) => { l.payload = { to: 'plan' } })
  expect(() => readDecisions(app)).toThrow()
})

test('decision log: reordered lines are detected on read', () => {
  const app = threeDecisions()
  const file = join(app, 'decisions.jsonl')
  const lines = readFileSync(file, 'utf8').trimEnd().split('\n')
  writeFileSync(file, `${[lines[1], lines[0], lines[2]].join('\n')}\n`)
  expect(() => readDecisions(app)).toThrow()
})

test('decision log: a deleted middle line is detected on read', () => {
  const app = threeDecisions()
  const file = join(app, 'decisions.jsonl')
  const lines = readFileSync(file, 'utf8').trimEnd().split('\n')
  writeFileSync(file, `${[lines[0], lines[2]].join('\n')}\n`)
  expect(() => readDecisions(app)).toThrow()
})

test('a damaged journal entry is set aside, and the other entries still recover and undo (ADR-172)', () => {
  const { app, file } = setup()
  journaledWrite(app, 'k1', file('a.txt'), 'one')
  const dir = join(app, 'journal')
  const good = readdirSync(dir).filter((f) => f.endsWith('.json'))
  writeFileSync(join(dir, 'zz.json'), '{"key":')
  expect(() => recover(app)).not.toThrow()
  expect(setAsideIn(app).map((f) => f.file)).toEqual([join('journal', 'zz.json')])
  expect(readdirSync(dir).filter((f) => f.endsWith('.json'))).toEqual(good)
  journaledWrite(app, 'k2', file('b.txt'), 'two')
  undo(app, 'k1')
  expect(existsSync(file('a.txt'))).toBe(false)
})

test('decision log: after a break the next record says which line failed and starts a new chain; nothing is rewritten (ADR-172)', () => {
  const app = threeDecisions()
  const file = join(app, 'decisions.jsonl')
  tamper(app, 1, (l) => { l.payload = { to: 'x' } })
  const before = readFileSync(file, 'utf8')
  appendDecision(app, 'mode.changed', { to: 'plan' })
  expect(readFileSync(file, 'utf8').startsWith(before)).toBe(true)
  const lines = readDecisions(app)
  expect(lines[3]).toMatchObject({ seq: 4, type: 'chain-broken', payload: { line: 2 }, prev: '' })
  expect(lines.length).toBe(5)
  tamper(app, 4, (l) => { l.payload = { to: 'y' } })
  expect(() => readDecisions(app)).toThrow('line 5')
})

test('decision log: two processes that append at the same time keep one chain (ADR-172)', async () => {
  const { app } = setup()
  const code = `import { appendDecision } from ${JSON.stringify(join(import.meta.dir, 'journal.ts'))}; for (let i = 0; i < 60; i++) appendDecision(${JSON.stringify(app)}, 'n', { i })`
  const runs = [0, 1, 2].map(() => Bun.spawn(['bun', '-e', code], { stdout: 'ignore', stderr: 'pipe' }))
  expect(await Promise.all(runs.map((r) => r.exited))).toEqual([0, 0, 0])
  expect(readDecisions(app).length).toBe(180)
}, 20_000)
