import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { byCodeUnit } from './system'

// Pre-image journal for write_file and edit_file, and the append-only decision log (ADR-118).
// Both live in the app data dir. Only this module writes them; tools never get a handle.

export type Entry = {
  key: string // `${task}:${call}`
  path: string // absolute path the call writes
  preHash: string | null // null: the file did not exist before the write
  preImage: string // base64 bytes before the write ('' when the file did not exist)
  postHash: string | null // null until the write is known to have landed
  intendedHash: string | undefined // sha of the data the write was going to put in place (absent when the caller did not give it)
  seq?: number // write order within the app journal (absent on older entries); undo sorts by this, not by mtime
  dirs?: string[] // directories this write had to create, deepest first; undo removes them when they are empty
  conflict?: true // recover found neither the pre-image nor the intended post-image: never restore
}

export class UndoRefused extends Error {}

const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
const jdir = (dir: string) => join(dir, 'journal')
const entryFile = (dir: string, key: string) => join(jdir(dir), `${sha(key).slice(0, 40)}.json`)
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

function saveEntry(dir: string, e: Entry): void {
  mkdirSync(jdir(dir), { recursive: true, mode: 0o700 })
  writeAtomic(entryFile(dir, e.key), JSON.stringify(e))
}

function mustLoad(dir: string, key: string): Entry {
  const bytes = readBytes(entryFile(dir, key))
  if (!bytes) throw new Error(`no journal entry for ${key}`)
  return JSON.parse(bytes.toString('utf8')) as Entry
}

// One past the highest live seq, so a new entry always sorts after every entry still in the journal.
function nextSeq(dir: string): number {
  if (!existsSync(jdir(dir))) return 1
  let max = 0
  for (const name of readdirSync(jdir(dir))) {
    if (!name.endsWith('.json')) continue
    const s = (JSON.parse(readFileSync(join(jdir(dir), name), 'utf8')) as Entry).seq ?? 0
    if (s > max) max = s
  }
  return max + 1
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
  const entry: Entry = {
    key,
    path,
    seq: nextSeq(dir),
    dirs: missingDirs(path),
    preHash: before ? sha(before) : null,
    preImage: before ? before.toString('base64') : '',
    postHash: null,
    intendedHash: intended === undefined ? undefined : sha(intended),
  }
  saveEntry(dir, entry)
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
  if (e.preHash === null) {
    rmSync(e.path, { force: true })
    for (const d of e.dirs ?? []) {
      try {
        rmdirSync(d) // only succeeds on an empty directory; a directory the user filled in stays
      } catch {
        break
      }
    }
  } else writeAtomic(e.path, Buffer.from(e.preImage, 'base64'))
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
    const e = JSON.parse(readFileSync(file, 'utf8')) as Entry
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
    const keys = Object.keys(obj).sort(byCodeUnit)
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
    .map((l) => JSON.parse(l) as LogLine)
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
// Any edit, reorder, deletion or insertion breaks the chain, so readDecisions throws instead of returning it.
function verifyChain(lines: LogLine[]): LogLine[] {
  let prev = ''
  lines.forEach((l, i) => {
    const ok =
      l.seq === i + 1 && l.payloadSha256 === payloadSha256(l.payload) && l.prev === prev && l.lineSha256 === lineHash(l)
    if (!ok) throw new Error(`decisions.jsonl: line ${i + 1} fails verification (edited, reordered or removed)`)
    prev = l.lineSha256
  })
  return lines
}

export function readDecisions(dir: string): LogLine[] {
  const bytes = readBytes(join(dir, LOG))
  if (!bytes) return []
  return verifyChain(parseLog(bytes).lines)
}

// The only writer of the decision log. Callers pass an event type and payload; seq, time and hash are set here.
// A torn final line is cut off (with a warning) before the new record, so the log stays one parseable line per record.
// Last seq and byte size this process left the log at. If the size still matches, nothing was appended or torn
// behind our back, so the next append skips re-reading and re-parsing the whole log.
const tails = new Map<string, { seq: number; size: number; hash: string }>()
const fileSize = (file: string) => statSync(file, { throwIfNoEntry: false })?.size ?? 0

export function appendDecision(dir: string, type: string, payload: unknown): LogLine {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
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
    const last = log.lines.at(-1)
    tail = { seq: last?.seq ?? 0, size: log.keep, hash: last?.lineSha256 ?? '' }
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
