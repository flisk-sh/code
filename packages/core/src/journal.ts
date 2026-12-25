import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

// Pre-image journal for write_file and edit_file, and the append-only decision log (ADR-118).
// Both live in the app data dir. Only this module writes them; tools never get a handle.

export type Entry = {
  key: string // `${task}:${call}`
  path: string // absolute path the call writes
  preHash: string | null // null: the file did not exist before the write
  preImage?: string // older entries only: base64 bytes before the write. Now they are in blobs/<preHash>, once per content
  postHash: string | null // null until the write is known to have landed
  intendedHash: string | undefined // sha of the data the write was going to put in place (absent when the caller did not give it)
  seq?: number // write order within the app journal (absent on older entries); undo sorts by this, not by mtime
  dirs?: string[] // directories this write had to create, deepest first; undo removes them when they are empty
  at?: number // when the write began (ms); of a merged entry, its oldest write
  covers?: number // a merged entry (ADR-178): the seq of the oldest write it stands for
  last?: number // a merged entry: when its newest write began
  conflict?: true // recover found neither the pre-image nor the intended post-image: never restore
}

export class UndoRefused extends Error {}

const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
const jdir = (dir: string) => join(dir, 'journal')
const entryFile = (dir: string, key: string) => join(jdir(dir), `${sha(key).slice(0, 40)}.json`)
const blobFile = (dir: string, hash: string) => join(jdir(dir), 'blobs', hash)
const isMissing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT'

function readBytes(path: string): Buffer | null {
  try {
    return readFileSync(path)
  } catch (e) {
    if (isMissing(e)) return null
    throw e
  }
}

const hashFile = (path: string) => {
  const bytes = readBytes(path)
  return bytes ? sha(bytes) : null
}

// Tmp file in the target's own dir, then rename: rename is atomic on one filesystem.
// An existing file keeps its permission bits: the tmp file is chmod'ed to match before the rename.
// `only` sets the bits instead, for the app's own private files.
export function writeAtomic(path: string, data: Buffer | string, only?: number): void {
  const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`
  try {
    const mode = only ?? (existsSync(path) ? statSync(path).mode & 0o7777 : undefined)
    const fd = openSync(tmp, 'w', only)
    try {
      writeFileSync(fd, data)
      // On disk before the rename, so a power cut cannot leave an empty file under the real name.
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    if (mode !== undefined) chmodSync(tmp, mode)
    renameSync(tmp, path)
  } catch (e) {
    rmSync(tmp, { force: true })
    throw e
  }
}

// State files that cannot be read (ADR-172): moved aside, never written over.

/** Renames a damaged file to <name>.corrupt-<time> and says so. An earlier copy is never overwritten. Null: it could not be moved. */
export function setAside(file: string): string | null {
  const ts = new Date().toISOString().replace(/[:.]/g, '-')
  let target = `${file}.corrupt-${ts}`
  for (let n = 1; existsSync(target); n++) target = `${file}.corrupt-${ts}-${n}`
  try {
    renameSync(file, target)
    console.error(`could not read ${file}: it is kept as ${target}`)
    return target
  } catch {
    console.error(`could not read ${file}, and could not set it aside`)
    return null
  }
}

/** A JSON state file, as `check` reads it. Undefined when there is none, or when it was damaged and is now set aside. */
export function readState<T>(file: string, check: (v: any) => T | undefined): T | undefined {
  try {
    const got = check(JSON.parse(readFileSync(file, 'utf8')))
    if (got !== undefined) return got
  } catch (e) {
    if (isMissing(e)) return undefined
  }
  setAside(file)
  return undefined
}

/** What was set aside in the data folder in the last week, for the page. `file` is the name it had. */
export function setAsideIn(dir: string): { file: string; copy: string }[] {
  const from = new Date(Date.now() - 7 * 86400_000).toISOString().replace(/[:.]/g, '-')
  return ['', 'threads', 'journal', 'factory'].flatMap((sub) => {
    let names: string[] = []
    try { names = readdirSync(join(dir, sub)) } catch { /* no such folder */ }
    return names.flatMap((name) => {
      const [, was, at] = /^(.+)\.corrupt-(\d{4}-[\dT-]+Z)(?:-\d+)?$/.exec(name) ?? []
      return was && at! >= from ? [{ file: join(sub, was), copy: join(dir, sub, name) }] : []
    })
  })
}

export const readEntry = (file: string) => readState(file, (e): Entry | undefined => (typeof e?.key === 'string' && typeof e.path === 'string' && (typeof e.preImage === 'string' || e.preImage === undefined) && e.postHash !== undefined ? e : undefined))

function saveEntry(dir: string, e: Entry): void {
  mkdirSync(jdir(dir), { recursive: true, mode: 0o700 })
  writeAtomic(entryFile(dir, e.key), JSON.stringify(e))
}

function mustLoad(dir: string, key: string): Entry {
  const e = readEntry(entryFile(dir, key))
  if (!e) throw new Error(`no journal entry for ${key}`)
  return e
}

export type Stored = { e: Entry; file: string; mtime: number; size: number }

// Parsed journal files, kept while the file's mtime and size stay the same. A poll then costs a readdir and a stat per
// entry, not a read and a JSON parse of the whole journal.
const parsed = new Map<string, Stored & { sig: string }>()

/** Every entry in the journal, in no order. */
export function allEntries(dir: string): Stored[] {
  const root = jdir(dir)
  if (!existsSync(root)) return []
  const out: Stored[] = []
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
      hit = { sig, e, file, mtime: st.mtimeMs, size: st.size }
      parsed.set(file, hit)
    }
    out.push(hit)
  }
  for (const k of parsed.keys()) if (k.startsWith(`${root}/`) && !seen.has(k)) parsed.delete(k)
  return out
}

export const taskOf = (e: Entry) => e.key.slice(0, e.key.indexOf(':'))

/** The bytes a write replaced: null when there was no file, undefined when they are gone from the journal. */
export function preBytes(dir: string, e: Entry): Buffer | null | undefined {
  if (e.preHash === null) return null
  return e.preImage === undefined ? (readBytes(blobFile(dir, e.preHash)) ?? undefined) : Buffer.from(e.preImage, 'base64')
}

export const blobSize = (dir: string, hash: string) => statSync(blobFile(dir, hash), { throwIfNoEntry: false })?.size ?? 0

/** Removes file contents that no entry names. A new one is left alone: another window may be about to name it. */
export function sweepBlobs(dir: string, graceMs = 60_000): void {
  const root = join(jdir(dir), 'blobs')
  if (!existsSync(root)) return
  const named = new Set(allEntries(dir).map((s) => s.e.preHash))
  for (const name of readdirSync(root)) {
    const st = named.has(name) ? undefined : statSync(join(root, name), { throwIfNoEntry: false })
    if (st && Date.now() - st.mtimeMs >= graceMs) rmSync(join(root, name), { force: true })
  }
}

/** Undo history one task may take on disk, and all tasks together (ADR-178). */
export const TASK_MAX = 200_000_000
export const TOTAL_MAX = 1_000_000_000

// Per data folder: the last write number, and the bytes each task has stored since the journal was read. Read once.
const state = new Map<string, { seq: number; bytes: Map<string, number> }>()
function stateOf(dir: string) {
  let s = state.get(dir)
  if (!s) {
    s = { seq: 0, bytes: new Map() }
    for (const { e, size } of allEntries(dir)) {
      s.seq = Math.max(s.seq, e.seq ?? 0)
      s.bytes.set(taskOf(e), (s.bytes.get(taskOf(e)) ?? 0) + size + (e.preHash && e.preImage === undefined ? blobSize(dir, e.preHash) : 0))
    }
    state.set(dir, s)
  }
  return s
}

// A task over its limit keeps every file's first content and its latest writes. Older writes to one file are merged
// with the write after them, oldest first, so the whole file can still be undone and only the steps between are lost.
export function compactTask(dir: string, task: string, max = TASK_MAX): number {
  const all = allEntries(dir)
  const mine = all.filter((s) => taskOf(s.e) === task).sort((a, b) => (a.e.seq ?? 0) - (b.e.seq ?? 0))
  const uses = new Map<string, number>() // by any task: only what nobody names is removed
  for (const { e } of all) if (e.preHash && e.preImage === undefined) uses.set(e.preHash, (uses.get(e.preHash) ?? 0) + 1)
  let size = mine.reduce((n, s) => n + s.size, 0) + [...new Set(mine.flatMap((s) => (s.e.preHash && s.e.preImage === undefined ? [s.e.preHash] : [])))].reduce((n, h) => n + blobSize(dir, h), 0)
  const before = new Map<string, Stored>()
  for (const s of mine) {
    if (size <= max) break
    const a = before.get(s.e.path)
    before.set(s.e.path, s)
    if (!a || a.e.conflict || s.e.conflict || s.e.postHash === null || a.e.postHash !== s.e.preHash) continue
    const freed = s.e.preHash
    s.e = { ...s.e, preHash: a.e.preHash, preImage: a.e.preImage, covers: a.e.covers ?? a.e.seq, at: a.e.at, last: s.e.last ?? s.e.at, dirs: [...(s.e.dirs ?? []), ...(a.e.dirs ?? [])] }
    saveEntry(dir, s.e)
    rmSync(a.file, { force: true })
    size -= a.size
    if (freed && uses.has(freed)) {
      const left = uses.get(freed)! - 1
      uses.set(freed, left)
      if (left === 0) { size -= blobSize(dir, freed); rmSync(blobFile(dir, freed), { force: true }) }
    }
  }
  return size
}

// Step 1 of a journaled write: the pre-image and the intended post-image hash are on disk before the target is touched.
// Without `intended`, recover can only tell "never landed" (file still the pre-image) from "anything else" (conflict).
// Directories missing above path, deepest first. They are created by the write and removed again by undo.
function missingDirs(path: string): string[] {
  const out: string[] = []
  for (let cur = dirname(path); !existsSync(cur); cur = dirname(cur)) {
    out.push(cur)
    if (dirname(cur) === cur) break
  }
  return out
}

export function beginWrite(dir: string, key: string, path: string, intended?: Buffer | string): Entry {
  if (readBytes(entryFile(dir, key))) throw new Error(`journal already has an entry for ${key}`)
  const before = readBytes(path)
  const s = stateOf(dir)
  const entry: Entry = {
    key,
    path,
    seq: (s.seq = Math.max(s.seq + 1, Date.now() * 1000)), // from the clock, so two windows on one folder do not hand out the same number
    at: Date.now(),
    dirs: missingDirs(path),
    preHash: before ? sha(before) : null,
    postHash: null,
    intendedHash: intended === undefined ? undefined : sha(intended),
  }
  // The content is on disk before the entry that names it, and looked for once more after: another window may clean up.
  const keep = () => {
    const blob = blobFile(dir, entry.preHash!)
    if (existsSync(blob)) return 0
    mkdirSync(dirname(blob), { recursive: true, mode: 0o700 })
    writeAtomic(blob, before!, 0o600)
    return before!.length
  }
  const added = before ? keep() : 0
  saveEntry(dir, entry)
  if (before) keep()
  const total = (s.bytes.get(taskOf(entry)) ?? 0) + added + 1000
  // Down to three quarters, so that a task at its limit does not do this at every write.
  s.bytes.set(taskOf(entry), total > TASK_MAX ? compactTask(dir, taskOf(entry), TASK_MAX * 0.75) : total)
  return entry
}

// Step 2: record the post-image hash once the write has landed.
export function endWrite(dir: string, key: string): Entry {
  const e = mustLoad(dir, key)
  e.postHash = hashFile(e.path)
  saveEntry(dir, e)
  return e
}

// The write path used by write_file and edit_file: journal, write atomically, record post-image.
export function journaledWrite(dir: string, key: string, path: string, data: Buffer | string): void {
  beginWrite(dir, key, path, data)
  mkdirSync(dirname(path), { recursive: true })
  writeAtomic(path, data)
  endWrite(dir, key)
}

// Writes this process is still waiting on: an outside agent was told it may write and has not reported back.
// recover() leaves them alone, or an undo of another task would drop or poison them.
export const heldWrites = new Set<string>()

// Closes a write somebody else performed: records what is on disk, or drops the entry when nothing changed.
export function settleWrite(dir: string, key: string): void {
  heldWrites.delete(key)
  const e = mustLoad(dir, key)
  if (hashFile(e.path) === e.preHash) rmSync(entryFile(dir, key), { force: true })
  else endWrite(dir, key)
}

// Restores the pre-image byte for byte. Refuses if the file changed since the write, or if the write never completed.
export function undo(dir: string, key: string): void {
  const e = mustLoad(dir, key)
  if (e.conflict) throw new UndoRefused(`${e.path} changed since the write`)
  if (e.postHash === null) throw new UndoRefused(`write ${key} did not complete; run recover() first`)
  if (hashFile(e.path) !== e.postHash) throw new UndoRefused(`${e.path} changed since the write`)
  const before = preBytes(dir, e)
  if (before === undefined) throw new UndoRefused(`${e.path}: its earlier content is no longer kept`)
  if (before === null) {
    rmSync(e.path, { force: true })
    for (const d of e.dirs ?? []) {
      try {
        rmdirSync(d) // only succeeds on an empty directory; a directory the user filled in stays
      } catch {
        break
      }
    }
  } else writeAtomic(e.path, before)
  rmSync(entryFile(dir, key), { force: true })
}

// After a crash: the file is either the pre-image (write never landed: entry dropped), the intended
// post-image (write landed: post-hash recorded), or neither (someone else changed it: entry marked conflict,
// so undo refuses). Only the intended hash proves the agent's write landed; any other hash is not adopted.
// Leftover .tmp files in the journal dir are removed. Returns the keys that were settled.
export function recover(dir: string): string[] {
  if (!existsSync(jdir(dir))) return []
  const settled: string[] = []
  for (const name of readdirSync(jdir(dir))) {
    const file = join(jdir(dir), name)
    if (name.endsWith('.tmp')) {
      rmSync(file, { force: true })
      continue
    }
    if (!name.endsWith('.json')) continue
    const e = readEntry(file)
    if (!e) continue
    if (e.postHash !== null || e.conflict || heldWrites.has(e.key)) continue
    const now = hashFile(e.path)
    if (now === e.preHash) rmSync(file, { force: true })
    else if (e.intendedHash !== undefined && now === e.intendedHash) saveEntry(dir, { ...e, postHash: now })
    else saveEntry(dir, { ...e, conflict: true })
    settled.push(e.key)
  }
  return settled
}

// Decision log: one JSON object per line, sequence numbers from 1, never rewritten.

// prev: lineSha256 of the previous line ('' for the first). lineSha256: hash of this whole record, including prev.
export type LogLine = {
  seq: number
  ts: string
  type: string
  payload: unknown
  payloadSha256: string
  prev: string
  lineSha256: string
}

const LOG = 'decisions.jsonl'

// Canonical JSON (sorted keys) so the same payload always hashes the same, whatever its key order.
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (v !== null && typeof v === 'object') {
    const obj = v as Record<string, unknown>
    const keys = Object.keys(obj).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(',')}}`
  }
  return JSON.stringify(v) ?? 'null'
}

export const payloadSha256 = (payload: unknown) => sha(canonical(payload))

// Only the last line may be torn: a crash mid-append leaves an unterminated fragment after the final newline.
// `keep` is the byte length of the valid prefix; `tornTail` is true when bytes past `keep` are an unparseable fragment.
function parseLog(bytes: Buffer): { lines: LogLine[]; keep: number; tornTail: boolean; needsNewline: boolean } {
  const cut = bytes.lastIndexOf(0x0a) + 1
  const lines = bytes
    .subarray(0, cut)
    .toString('utf8')
    .split('\n')
    .filter((l) => l.length > 0)
    // A line that is no record breaks the chain where it stands. It must not stop the lines after it from being written.
    .map((l) => { try { return JSON.parse(l) as LogLine } catch { return {} as LogLine } })
  const tail = bytes.subarray(cut).toString('utf8')
  if (tail.length === 0) return { lines, keep: bytes.length, tornTail: false, needsNewline: false }
  try {
    return { lines: [...lines, JSON.parse(tail) as LogLine], keep: bytes.length, tornTail: false, needsNewline: true }
  } catch {
    return { lines, keep: cut, tornTail: true, needsNewline: false }
  }
}

// Hash of the whole record, including the link to the line before it (prev is '' for the first line).
const lineHash = (l: Omit<LogLine, 'lineSha256'>) =>
  sha(canonical({ seq: l.seq, ts: l.ts, type: l.type, payload: l.payload, payloadSha256: l.payloadSha256, prev: l.prev }))

// Every line must have seq = its position, a payload hash matching its payload, and a chain link to the previous line.
// Any edit, reorder, deletion or insertion breaks the chain. A CHAIN_BROKEN record, which appendDecision writes when it
// finds a break, names that line and starts a new chain after it; the lines before it are never rewritten.
const CHAIN_BROKEN = 'chain-broken'

/** The first line that fails and that no later CHAIN_BROKEN record reports, or 0. */
function firstBreak(lines: LogLine[]): number {
  let prev = ''
  let broken = 0
  lines.forEach((l, i) => {
    const restart = broken > 0 && l.type === CHAIN_BROKEN && l.prev === '' && (l.payload as { line?: unknown } | null)?.line === broken
    const ok = l.seq === i + 1 && l.payloadSha256 === payloadSha256(l.payload) && (restart || l.prev === prev) && l.lineSha256 === lineHash(l)
    if (ok && restart) broken = 0
    else if (!ok) broken ||= i + 1
    prev = l.lineSha256
  })
  return broken
}

export function readDecisions(dir: string): LogLine[] {
  const bytes = readBytes(join(dir, LOG))
  if (!bytes) return []
  const { lines } = parseLog(bytes)
  const broken = firstBreak(lines)
  if (broken) throw new Error(`decisions.jsonl: line ${broken} fails verification (edited, reordered or removed)`)
  return lines
}

// The only writer of the decision log. Callers pass an event type and payload; seq, time and hash are set here.
// A torn final line is cut off (with a warning) before the new record, so the log stays one parseable line per record.
// Last seq and byte size this process left the log at. If the size still matches, nothing was appended or torn
// behind our back, so the next append skips re-reading and re-parsing the whole log.
const tails = new Map<string, { seq: number; size: number; hash: string }>()
const fileSize = (file: string) => statSync(file, { throwIfNoEntry: false })?.size ?? 0

/** Runs `f` while no other process appends to the log. The lock is held for milliseconds, so one that is seconds old was left by a crash. */
function locked<T>(lock: string, f: () => T): T {
  for (;;) {
    try {
      writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 })
      break
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      const since = statSync(lock, { throwIfNoEntry: false })?.mtimeMs
      if (since !== undefined && Math.abs(Date.now() - since) > 5000) rmSync(lock, { force: true })
      else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5)
    }
  }
  try {
    return f()
  } finally {
    rmSync(lock, { force: true })
  }
}

export function appendDecision(dir: string, type: string, payload: unknown): LogLine {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return locked(join(dir, `${LOG}.lock`), () => append(dir, type, payload))
}

function append(dir: string, type: string, payload: unknown): LogLine {
  const file = join(dir, LOG)
  let prefix = ''
  let tail = tails.get(file)
  if (!tail || tail.size !== fileSize(file)) {
    const bytes = readBytes(file) ?? Buffer.alloc(0)
    const log = parseLog(bytes)
    if (log.tornTail) {
      console.warn(`decisions.jsonl: dropping torn final line (${bytes.length - log.keep} bytes) left by an interrupted append`)
      truncateSync(file, log.keep)
    }
    if (log.needsNewline) prefix = '\n'
    const broken = firstBreak(log.lines)
    if (broken && type !== CHAIN_BROKEN) {
      console.warn(`decisions.jsonl: line ${broken} fails verification. A new chain starts after line ${log.lines.length}; nothing is rewritten.`)
      append(dir, CHAIN_BROKEN, { line: broken })
      return append(dir, type, payload)
    }
    tail = { seq: log.lines.length, size: log.keep, hash: broken ? '' : log.lines.at(-1)?.lineSha256 ?? '' }
  }
  // Store the payload as JSON round-trips it, so the hash written here is the hash readDecisions recomputes.
  const stored: unknown = JSON.parse(JSON.stringify(payload) ?? 'null')
  const seq = tail.seq + 1
  const base = { seq, ts: new Date().toISOString(), type, payload: stored, payloadSha256: payloadSha256(stored), prev: tail.hash }
  const line: LogLine = { ...base, lineSha256: lineHash(base) }
  appendFileSync(file, `${prefix}${JSON.stringify(line)}\n`, { mode: 0o600 })
  tails.set(file, { seq, size: fileSize(file), hash: line.lineSha256 })
  return line
}
