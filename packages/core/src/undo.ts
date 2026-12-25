import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { middleOps } from './approval-card'
import { type Entry, UndoRefused, readEntry, recover, undo } from './journal'
import { isSecretPath } from './paths'
import { redact } from './redact'

// Undo service over the pre-image journal (journal.ts). Read-only listing plus undoTask.
// Journal entries are keyed by `${task}:${call}`; a task's entries are those whose key starts with `${task}:`.

export type FileChange = { path: string; added: number; removed: number }
export type ChangeSummary = { task: string; files: FileChange[]; added: number; removed: number }
export type SkippedFile = { path: string; reason: string }
// undone: every file restored. partial: some restored, `skipped` says which were left alone and why.
// refused: nothing restored (`reason` is the first skipped reason, or a task-wide reason).
export type UndoResult =
  | { status: 'undone'; summary: ChangeSummary }
  | { status: 'partial'; summary: ChangeSummary; skipped: SkippedFile[] }
  | { status: 'refused'; reason: string; summary: ChangeSummary; skipped?: SkippedFile[] }

const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const jdir = (dir: string) => join(dir, 'journal')

function readOptional(path: string): Buffer | null {
  try {
    return readFileSync(path)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}

// Lines of text. A trailing newline does not start a new line.
export function lines(text: string): string[] {
  if (text === '') return []
  const parts = text.split('\n')
  if (text.endsWith('\n')) parts.pop()
  return parts
}

// Length of the longest common subsequence, two rolling rows (O(n*m) time, O(m) memory). Lines are compared as ids.
function lcsLength(a: Uint32Array, b: Uint32Array): number {
  if (a.length === 0 || b.length === 0) return 0
  let prev = new Uint32Array(b.length + 1)
  let cur = new Uint32Array(b.length + 1)
  for (let i = 1; i <= a.length; i++) {
    cur[0] = 0
    const ai = a[i - 1]
    for (let j = 1; j <= b.length; j++) {
      cur[j] = ai === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1])
    }
    const t = prev
    prev = cur
    cur = t
  }
  return prev[b.length]
}

// Simple line diff via longest common subsequence: added = lines only in after, removed = lines only in before.
export function lineDiff(before: string, after: string): { added: number; removed: number } {
  const a = lines(before)
  const b = lines(after)
  // Leading and trailing common lines belong to some longest common subsequence, so they are dropped before the LCS.
  let lo = 0
  while (lo < a.length && lo < b.length && a[lo] === b[lo]) lo++
  let hiA = a.length
  let hiB = b.length
  while (hiA > lo && hiB > lo && a[hiA - 1] === b[hiB - 1]) {
    hiA--
    hiB--
  }
  // Each distinct line gets one integer id, so the inner loop compares numbers instead of strings.
  const ids = new Map<string, number>()
  const id = (s: string) => {
    let v = ids.get(s)
    if (v === undefined) ids.set(s, (v = ids.size + 1))
    return v
  }
  const x = Uint32Array.from(a.slice(lo, hiA), id)
  const y = Uint32Array.from(b.slice(lo, hiB), id)
  const common = lcsLength(x, y)
  return { added: y.length - common, removed: x.length - common }
}

// Per-file diffs are a pure function of the two byte strings, so they are cached by their hashes. A poll of an
// unchanged task then costs a read and a hash, not a fresh LCS. Bounded: the cache is cleared when it fills.
const DIFF_CACHE_MAX = 256
const diffCache = new Map<string, { added: number; removed: number }>()
function fileDiff(before: Buffer | null, after: Buffer | null): { added: number; removed: number } {
  const key = `${before ? sha(before) : '-'}|${after ? sha(after) : '-'}`
  const hit = diffCache.get(key)
  if (hit) return hit
  const d = lineDiff(before ? before.toString('utf8') : '', after ? after.toString('utf8') : '')
  if (diffCache.size >= DIFF_CACHE_MAX) diffCache.clear()
  diffCache.set(key, d)
  return d
}

// Parsed journal files, kept while the file's mtime and size stay the same. The 3 s poll then costs a readdir and
// a stat per entry, not a read and a JSON parse of the whole journal. Old entries are dropped by pruneJournal.
const parsed = new Map<string, { sig: string; e: Entry; mtime: number }>()

// Entries for one task, newest first: by write seq, with journal file mtime only as the tie-break for older entries.
function entriesFor(dir: string, task: string): Entry[] {
  const root = jdir(dir)
  if (!existsSync(root)) return []
  const found: { e: Entry; mtime: number }[] = []
  const seen = new Set<string>()
  for (const name of readdirSync(root)) {
    if (!name.endsWith('.json')) continue
    const file = join(root, name)
    seen.add(file)
    const st = statSync(file, { throwIfNoEntry: false })
    if (!st) continue
    const sig = `${st.mtimeMs}:${st.size}`
    let hit = parsed.get(file)
    if (!hit || hit.sig !== sig) {
      const e = readEntry(file)
      if (!e) continue
      hit = { sig, e, mtime: st.mtimeMs }
      parsed.set(file, hit)
    }
    if (hit.e.key.startsWith(`${task}:`)) found.push(hit)
  }
  for (const k of parsed.keys()) if (k.startsWith(`${root}/`) && !seen.has(k)) parsed.delete(k)
  return found.sort((x, y) => (y.e.seq ?? 0) - (x.e.seq ?? 0) || y.mtime - x.mtime).map((x) => x.e)
}

const preBytes = (e: Entry): Buffer | null => (e.preHash === null ? null : Buffer.from(e.preImage, 'base64'))

// Per changed path: the oldest pre-image against the current content. Unchanged paths are left out.
function summarize(task: string, entries: Entry[]): ChangeSummary {
  const oldest = new Map<string, Entry>()
  for (const e of [...entries].reverse()) if (!oldest.has(e.path)) oldest.set(e.path, e)
  const files: FileChange[] = []
  for (const e of oldest.values()) {
    const before = preBytes(e)
    const after = readOptional(e.path)
    if (before === null && after === null) continue
    if (before !== null && after !== null && before.equals(after)) continue
    const d = fileDiff(before, after)
    files.push({ path: e.path, added: d.added, removed: d.removed })
  }
  return {
    task,
    files,
    added: files.reduce((n, f) => n + f.added, 0),
    removed: files.reduce((n, f) => n + f.removed, 0),
  }
}

// Checks one path's entries (newest first) before anything is restored, simulating the newest-first order so that
// several writes to one path are judged against the state each one left behind.
function precheck(entries: Entry[]): string | null {
  let expected: string | null | undefined
  for (const e of entries) {
    if (e.postHash === null) return `write ${e.key} did not complete; run recover() first`
    if (expected === undefined) {
      const cur = readOptional(e.path)
      expected = cur ? sha(cur) : null
    }
    if (e.conflict || expected !== e.postHash) return `${e.path} changed since the write`
    expected = e.preHash
  }
  return null
}

const PRUNE_EVERY_MS = 600_000
const lastPrune = new Map<string, number>()

// Summary of what a task changed, measured from its oldest pre-image to the current file. Read-only: it does not
// call recover(), so an in-flight write from another caller keeps its journal entry until its endWrite runs.
export function listChanges(dir: string, task: string): ChangeSummary {
  const now = Date.now()
  if (now - (lastPrune.get(dir) ?? 0) > PRUNE_EVERY_MS) {
    lastPrune.set(dir, now)
    pruneJournal(dir)
  }
  return summarize(task, entriesFor(dir, task))
}

const CONTEXT = 3
const DIFF_MAX_CHARS = 200_000

// Unified diff hunks. Lines both texts start or end with are skipped before the comparison.
function hunks(before: string, after: string): string {
  const a = lines(before)
  const b = lines(after)
  let lo = 0
  while (lo < a.length && lo < b.length && a[lo] === b[lo]) lo++
  let tail = 0
  while (tail < a.length - lo && tail < b.length - lo && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const same = (line: string) => ({ op: 'same' as const, line })
  const ops = [...a.slice(0, lo).map(same), ...middleOps(a.slice(lo, a.length - tail), b.slice(lo, b.length - tail), true), ...a.slice(a.length - tail).map(same)]
  const out: string[] = []
  let oldAt = 0 // lines of each side before ops[i]
  let newAt = 0
  for (let i = 0; i < ops.length; ) {
    if (ops[i].op === 'same') {
      oldAt++
      newAt++
      i++
      continue
    }
    const from = Math.max(0, i - CONTEXT)
    let end = i
    for (let j = i; j < ops.length && j <= end + 2 * CONTEXT + 1; j++) if (ops[j].op !== 'same') end = j
    const to = Math.min(ops.length, end + CONTEXT + 1)
    const body = ops.slice(from, to)
    const oldCount = body.filter((o) => o.op !== 'add').length
    const newCount = body.filter((o) => o.op !== 'remove').length
    const oldStart = oldAt - (i - from) + (oldCount ? 1 : 0)
    const newStart = newAt - (i - from) + (newCount ? 1 : 0)
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`, ...body.map((o) => (o.op === 'add' ? '+' : o.op === 'remove' ? '-' : ' ') + o.line))
    for (; i < to; i++) {
      if (ops[i].op !== 'add') oldAt++
      if (ops[i].op !== 'remove') newAt++
    }
  }
  return out.join('\n')
}

// The unified diff of one file this task changed, from its oldest before-image to the file now. Null when the task
// did not change it, when it is a secret path, or when it is now a link or sits behind one.
export function taskDiff(dir: string, task: string, path: string, keys: readonly string[] = []): string | null {
  const first = entriesFor(dir, task).filter((e) => e.path === path).at(-1)
  if (!first || isSecretPath(path)) return null
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat && (!stat.isFile() || realpathSync(path) !== path)) return null
  const before = preBytes(first)
  const after = readOptional(path)
  if (before === null ? after === null : after !== null && before.equals(after)) return null
  if (before?.includes(0) || after?.includes(0)) return 'Binary file changed'
  // Each whole text is masked before comparing, so a secret that spans lines is caught.
  const clean = (b: Buffer | null) => redact(b?.toString('utf8') ?? '', keys)
  const text = `--- ${before === null ? '/dev/null' : 'before'}\n+++ ${after === null ? '/dev/null' : 'now'}\n${hunks(clean(before), clean(after))}`
  return text.length > DIFF_MAX_CHARS ? `${text.slice(0, DIFF_MAX_CHARS)}\n[diff cut: too long to show]` : text
}

// Undoes the journaled writes of a task, newest first, one file at a time. A file that was edited by hand since, or
// whose write did not finish, is skipped with the reason; every other file is still restored.
export function undoTask(dir: string, task: string): UndoResult {
  recover(dir)
  const entries = entriesFor(dir, task)
  const summary = summarize(task, entries)
  const byPath = new Map<string, Entry[]>()
  for (const e of entries) byPath.set(e.path, [...(byPath.get(e.path) ?? []), e])
  const skipped: SkippedFile[] = []
  let restored = 0
  for (const [path, group] of byPath) {
    let reason = precheck(group)
    if (!reason) {
      try {
        for (const e of group) undo(dir, e.key)
        restored++
      } catch (err) {
        if (!(err instanceof UndoRefused)) throw err
        reason = err.message
      }
    }
    if (reason) skipped.push({ path, reason })
  }
  if (skipped.length === 0) return { status: 'undone', summary }
  if (restored === 0) return { status: 'refused', reason: skipped[0].reason, summary, skipped }
  return { status: 'partial', summary, skipped }
}

// Drops journal entries older than maxAgeMs (by file mtime). Such an entry could only restore a file that has long
// since moved on, and every poll pays for it.
export function pruneJournal(dir: string, maxAgeMs = 14 * 86_400_000, now = Date.now()): number {
  const root = jdir(dir)
  if (!existsSync(root)) return 0
  let dropped = 0
  for (const name of readdirSync(root)) {
    if (!name.endsWith('.json')) continue
    const file = join(root, name)
    const st = statSync(file, { throwIfNoEntry: false })
    if (st && now - st.mtimeMs > maxAgeMs) {
      rmSync(file, { force: true })
      dropped++
    }
    if (!existsSync(file)) parsed.delete(file)
  }
  return dropped
}
