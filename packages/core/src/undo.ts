import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { middleOps } from './approval-card'
import { type Entry, type Stored, TOTAL_MAX, UndoRefused, allEntries, blobSize, preBytes, readState, recover, sweepBlobs, taskOf, undo, writeAtomic } from './journal'
import { isSecretPath } from './paths'
import { redact } from './redact'

// Undo service over the pre-image journal (journal.ts). Read-only listing plus undoTask.
// Journal entries are keyed by `${task}:${call}`; a task's entries are those whose key starts with `${task}:`.

export type FileChange = { path: string; added: number; removed: number }
// `turn`: the files of the last turn, when it was asked for. `gone`: files whose undo history was removed.
export type ChangeSummary = { task: string; files: FileChange[]; added: number; removed: number; turn?: string[]; gone?: string[] }
// `partly`: it was restored, but older history was gone, so not all the way back.
export type SkippedFile = { path: string; reason: string; partly?: true }
/** What to undo: one file, what was written since a time (the last turn), or without either the whole task. */
export type UndoScope = { path?: string; since?: number }
/** What Undo would do to one file, asked before the person agrees. */
export type PlannedFile = { path: string; will: 'restored' | 'removed' | 'kept'; reason?: string }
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

// Entries for one task, newest first: by write seq, with journal file mtime only as the tie-break for older entries.
function entriesFor(dir: string, task: string): Entry[] {
  const found = allEntries(dir).filter((s) => taskOf(s.e) === task).sort((x, y) => (y.e.seq ?? 0) - (x.e.seq ?? 0) || y.mtime - x.mtime).map((x) => x.e)
  // A merge that was cut off leaves both the merged entry and the write it stands for.
  const merged = found.filter((e) => e.covers !== undefined)
  return merged.length ? found.filter((e) => !merged.some((m) => m !== e && m.path === e.path && (e.seq ?? 0) >= m.covers! && (e.seq ?? 0) < m.seq!)) : found
}

// Per changed path: the oldest pre-image against the current content. Unchanged paths are left out.
function summarize(dir: string, task: string, entries: Entry[]): ChangeSummary {
  const oldest = new Map<string, Entry>()
  for (const e of [...entries].reverse()) if (!oldest.has(e.path)) oldest.set(e.path, e)
  const files: FileChange[] = []
  for (const e of oldest.values()) {
    const before = preBytes(dir, e)
    if (before === undefined) continue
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

const CHANGED = 'it was changed after the agent wrote it'

// Checks one path's entries (newest first) before anything is restored, simulating the newest-first order so that
// several writes to one path are judged against the state each one left behind.
function precheck(entries: Entry[]): string | null {
  let expected: string | null | undefined
  for (const e of entries) {
    if (e.postHash === null) return 'the last write to it did not finish'
    if (expected === undefined) {
      const cur = readOptional(e.path)
      expected = cur ? sha(cur) : null
    }
    if (e.conflict || expected !== e.postHash) return CHANGED
    expected = e.preHash
  }
  return null
}

const PRUNE_EVERY_MS = 600_000
const lastPrune = new Map<string, number>()

// Summary of what a task changed, measured from its oldest pre-image to the current file. Read-only: it does not
// call recover(), so an in-flight write from another caller keeps its journal entry until its endWrite runs.
// `since`: when the last turn began, to name its files too.
export function listChanges(dir: string, task: string, since?: number): ChangeSummary {
  const entries = entriesFor(dir, task)
  const summary = summarize(dir, task, entries)
  // Only when the task wrote something before that too: else the last turn is the whole task.
  const early = since !== undefined && entries.some((e) => (e.at ?? 0) < since)
  const turn = early ? [...new Set(entries.filter((e) => (e.last ?? e.at ?? 0) >= since).map((e) => e.path))].filter((p) => summary.files.some((f) => f.path === p)) : []
  const gone = trimmed(dir)[task] ?? []
  return { ...summary, ...(turn.length ? { turn } : {}), ...(gone.length ? { gone } : {}) }
}

/** Prunes the journal, at most every ten minutes. `finished` says whether a task's history may go. */
export function tidyJournal(dir: string, finished: (task: string) => boolean): void {
  const now = Date.now()
  if (now - (lastPrune.get(dir) ?? 0) <= PRUNE_EVERY_MS) return
  lastPrune.set(dir, now)
  pruneJournal(dir, finished)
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
  const before = preBytes(dir, first)
  if (before === undefined) return null
  const after = readOptional(path)
  if (before === null ? after === null : after !== null && before.equals(after)) return null
  if (before?.includes(0) || after?.includes(0)) return 'Binary file changed'
  // Each whole text is masked before comparing, so a secret that spans lines is caught.
  const clean = (b: Buffer | null) => redact(b?.toString('utf8') ?? '', keys)
  const text = `--- ${before === null ? '/dev/null' : 'before'}\n+++ ${after === null ? '/dev/null' : 'now'}\n${hunks(clean(before), clean(after))}`
  return text.length > DIFF_MAX_CHARS ? `${text.slice(0, DIFF_MAX_CHARS)}\n[diff cut: too long to show]` : text
}

// The entries of a scope by path, newest first, and why a path cannot be undone, or null.
function plannedGroups(dir: string, task: string, scope: UndoScope): { path: string; group: Entry[]; reason: string | null }[] {
  const byPath = new Map<string, Entry[]>()
  for (const e of entriesFor(dir, task)) {
    if (scope.path !== undefined && e.path !== scope.path) continue
    if (scope.since !== undefined && (e.last ?? e.at ?? 0) < scope.since) continue
    byPath.set(e.path, [...(byPath.get(e.path) ?? []), e])
  }
  return [...byPath].map(([path, group]) => {
    // Its older steps were merged to save space, so this turn cannot be told apart from the one before it.
    const mixed = scope.since !== undefined && group.some((e) => (e.at ?? 0) < scope.since!)
    const reason = mixed ? 'its separate steps are no longer kept; undo the whole file instead' : precheck(group) ?? (group.some((e) => preBytes(dir, e) === undefined) ? HISTORY_GONE : null)
    return { path, group, reason }
  })
}

const HISTORY_GONE = 'its undo history was removed to save space or after 14 days'
const HISTORY_CUT = 'only as far back as its remaining undo history'
const goneIn = (dir: string, task: string, scope: UndoScope) => (scope.since === undefined ? (trimmed(dir)[task] ?? []).filter((p) => scope.path === undefined || p === scope.path) : [])

/** What Undo would do to each file, before anything is touched. */
export function planUndo(dir: string, task: string, scope: UndoScope = {}): PlannedFile[] {
  const groups = plannedGroups(dir, task, scope).filter((g) => summarize(dir, task, g.group).files.length > 0 || g.reason)
  const gone = goneIn(dir, task, scope)
  const plan = groups.map(({ path, group, reason }): PlannedFile =>
    reason ? { path, will: 'kept', reason } : { path, will: group.at(-1)!.preHash === null ? 'removed' : 'restored', ...(gone.includes(path) ? { reason: HISTORY_CUT } : {}) })
  return [...plan, ...gone.filter((p) => !groups.some((g) => g.path === p)).map((path): PlannedFile => ({ path, will: 'kept', reason: HISTORY_GONE }))]
}

// Undoes the journaled writes of a scope, newest first, one file at a time. A file that was edited by hand since, or
// whose write did not finish, is skipped with the reason; every other file is still restored.
export function undoTask(dir: string, task: string, scope: UndoScope = {}): UndoResult {
  recover(dir)
  const groups = plannedGroups(dir, task, scope)
  const summary = summarize(dir, task, groups.flatMap((g) => g.group))
  const gone = goneIn(dir, task, scope)
  const skipped: SkippedFile[] = gone.filter((p) => !groups.some((g) => g.path === p)).map((path) => ({ path, reason: HISTORY_GONE }))
  let restored = 0
  for (const g of groups) {
    let reason = g.reason
    let partly = false
    if (!reason) {
      try {
        for (const e of g.group) undo(dir, e.key)
        restored++
        if ((partly = gone.includes(g.path))) reason = HISTORY_CUT
      } catch (err) {
        if (!(err instanceof UndoRefused)) throw err
        reason = CHANGED
      }
    }
    if (reason) skipped.push({ path: g.path, reason, ...(partly ? { partly } : {}) })
  }
  if (skipped.length === 0) return { status: 'undone', summary }
  if (restored === 0) return { status: 'refused', reason: skipped[0].reason, summary, skipped }
  return { status: 'partial', summary, skipped }
}

// Which files of which task lost their history, so that Undo can say so (ADR-178). Not named .json: that is an entry.
const trimmedFile = (dir: string) => join(jdir(dir), 'trimmed')
const trimmed = (dir: string): Record<string, string[]> => readState(trimmedFile(dir), (v) => (v && typeof v === 'object' && Object.values(v).every((x) => Array.isArray(x)) ? (v as Record<string, string[]>) : undefined)) ?? {}

/** Removes the undo history of finished tasks: what is older than 14 days, then the oldest until all of it is under the
 *  limit. One file's history goes whole or not at all, and never while its task is open. Returns how many entries went. */
export function pruneJournal(dir: string, finished: (task: string) => boolean, o: { maxAgeMs?: number; totalMax?: number; now?: number } = {}): number {
  const { maxAgeMs = 14 * 86_400_000, totalMax = TOTAL_MAX, now = Date.now() } = o
  const groups = new Map<string, { task: string; path: string; mtime: number; all: Stored[] }>()
  const uses = new Map<string, number>()
  let total = 0
  for (const s of allEntries(dir)) {
    const task = taskOf(s.e)
    const g = groups.get(`${task}\0${s.e.path}`) ?? { task, path: s.e.path, mtime: 0, all: [] }
    g.all.push(s)
    g.mtime = Math.max(g.mtime, s.mtime)
    groups.set(`${task}\0${s.e.path}`, g)
    total += s.size
    if (!s.e.preHash || s.e.preImage !== undefined) continue
    if (!uses.has(s.e.preHash)) total += blobSize(dir, s.e.preHash)
    uses.set(s.e.preHash, (uses.get(s.e.preHash) ?? 0) + 1)
  }
  const done = new Map<string, boolean>()
  const isDone = (task: string) => done.get(task) ?? done.set(task, finished(task)).get(task)!
  const lost = trimmed(dir)
  let dropped = 0
  for (const g of [...groups.values()].sort((a, b) => a.mtime - b.mtime)) {
    if (now - g.mtime <= maxAgeMs && total <= totalMax) break
    if (!isDone(g.task)) continue
    for (const { e, file, size } of g.all) {
      rmSync(file, { force: true })
      dropped++
      total -= size
      if (!e.preHash || e.preImage !== undefined) continue
      const left = uses.get(e.preHash)! - 1
      uses.set(e.preHash, left)
      if (left === 0) total -= blobSize(dir, e.preHash)
    }
    lost[g.task] = [...new Set([...(lost[g.task] ?? []), g.path])].slice(-500)
  }
  if (dropped) writeAtomic(trimmedFile(dir), JSON.stringify(lost), 0o600)
  sweepBlobs(dir)
  return dropped
}

/** The undo history of a deleted task goes with it. */
export function forgetTask(dir: string, task: string): void {
  const mine = allEntries(dir).filter((s) => taskOf(s.e) === task)
  for (const s of mine) rmSync(s.file, { force: true })
  const lost = trimmed(dir)
  if (lost[task]) {
    delete lost[task]
    writeAtomic(trimmedFile(dir), JSON.stringify(lost), 0o600)
  }
  if (mine.length) sweepBlobs(dir)
}

/** Bytes the undo history takes on disk. */
export function journalBytes(dir: string): number {
  const blobs = join(jdir(dir), 'blobs')
  return allEntries(dir).reduce((n, s) => n + s.size, 0) + (existsSync(blobs) ? readdirSync(blobs).reduce((n, name) => n + blobSize(dir, name), 0) : 0)
}
