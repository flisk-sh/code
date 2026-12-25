// GET /api/git: the read-only Git panel data (plan v0.4 M1, section 10). GET /api/changes: what differs from the
// default branch, and with ?path= the diff of one listed file (ADR-134), or with
// &view=text its text (ADR-143). Both run the Host, Origin and token guard
// from guard.ts first and read git through the git_read wrapper. Output is JSON only. /api/git sends no diff text,
// just paths, counts and the draft message. /api/changes sends the text of one listed file at a time, with saved
// keys and known token shapes masked. Dependencies are injected so tests can run without a real repo.
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { changedNames, gitRead, repoRoot } from '../../packages/core/src/git'
import { isSecretName } from '../../packages/core/src/path-class'
import { loadBranchChanges, loadGitPanel, type BranchFile, type FileChange, type GitRead } from '../../packages/core/src/git-panel'
import { isInside } from '../../packages/core/src/paths'
import { redact } from '../../packages/core/src/redact'
import { lines } from '../../packages/core/src/undo'
import { guard, type GuardOpts } from './guard'

export interface GitRouteDeps {
  /** Repository root. Defaults to the process working directory. */
  repo?: string
  /** Read function, defaulting to gitRead bound to repo. Tests pass a fake here. */
  read?: GitRead
  /** The saved provider keys, masked in diff text. */
  knownKeys?: () => readonly string[]
}

// Where git runs for a project folder: the repository it is in, and the project's folder there ('' for the root).
function place(folder: string): { root: string; under: string } {
  const real = existsSync(folder) ? realpathSync(folder) : folder
  const root = repoRoot(real) ?? real
  return { root, under: relative(root, real) }
}

const HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
const json = (v: unknown, status = 200) => Response.json(v, { status, headers: HEADERS })

export async function handleGit(req: Request, guardOpts: GuardOpts, deps: GitRouteDeps = {}): Promise<Response> {
  const denied = guard(req, guardOpts)
  if (denied) return denied
  if (req.method !== 'GET') return json({ error: 'method not allowed' }, 405)
  const repo = deps.repo ?? process.cwd()
  const { root, under } = place(repo)
  const read: GitRead = deps.read ?? ((call) => gitRead(root, call))
  const budget = { left: MAX_COUNT_BYTES }
  // A new file has the same count here as in Changes, or none at all: never a 0 that nobody counted (#304).
  const count = <T extends FileChange>(f: T): T => (f.untracked && !isSecretName(f.path) ? { ...f, ...untrackedCount(realpathSync(repo), join(repo, f.path), budget) } : f)
  try {
    return json(await loadGitPanel(read, under, deps.read ? undefined : count))
  } catch {
    return json({ error: 'git panel unavailable' }, 500)
  }
}

const MAX_LISTED = 500
const MAX_COUNT_BYTES = 5_000_000 // untracked files are read for their line counts, up to this much in all
const MAX_FILE_BYTES = 200_000 // of a larger file the first part is shown
const PART_BYTES = 100_000
const MAX_DIFF_CHARS = 200_000
const MAX_LINE_CHARS = 2_000
const SNIFF_BYTES = 8_000 // as git does: a NUL near the start means binary

/** `note` beside a text or a diff says what is left out of it. */
type Shown = { diff: string; note?: string } | { text: string; note?: string } | { note: string }
const LINK = { note: 'A link. It is not followed.' }
const BINARY = { note: 'A binary file.' }
const sized = (bytes: number) => (bytes < 1_000_000 ? `${Math.round(bytes / 1000)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`)
const TOO_LARGE: Shown = { note: 'This change is over 2 MB, too large to show. Use git diff in a terminal.' }

// The first bytes of a plain file, opened without following a link. Null for anything else.
function readStart(path: string, length: number): Buffer | null {
  let fd: number
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch {
    return null
  }
  try {
    if (!fstatSync(fd).isFile()) return null
    const out = Buffer.alloc(length)
    return out.subarray(0, readSync(fd, out, 0, length, 0))
  } finally {
    closeSync(fd)
  }
}

type Counted = { added?: number; deleted?: number; binary?: boolean }
// The page asks every few seconds, so a file is read again only when its size or time changed.
const counts = new Map<string, { at: string; is: Counted }>()

// The line count of one untracked file, {} when it is not counted, or null when it is not a file or link in the project.
function untrackedCount(realRepo: string, full: string, budget: { left: number }): Counted | null {
  try {
    const st = lstatSync(full)
    if (!(st.isFile() || st.isSymbolicLink()) || !isInside(realRepo, realpathSync(dirname(full)))) return null
    if (!st.isFile()) return {}
    const at = `${st.mtimeMs} ${st.size}`
    const hit = counts.get(full)
    if (hit?.at === at) return hit.is
    const whole = st.size <= budget.left
    const bytes = readStart(full, whole ? st.size : Math.min(st.size, SNIFF_BYTES))
    if (!bytes) return {}
    if (whole) budget.left -= st.size
    const is: Counted = bytes.subarray(0, SNIFF_BYTES).includes(0) ? { binary: true } : whole ? { added: lines(bytes.toString('utf8')).length, deleted: 0 } : {}
    if (counts.size > 5000) counts.clear()
    if (whole || is.binary) counts.set(full, { at, is })
    return is
  } catch {
    return null
  }
}

// One untracked entry as the list shows it, or null to leave it out: neither a file nor a link, or its folder is
// not really inside the project. A link is listed and never followed.
function untrackedEntry(realRepo: string, full: string, f: BranchFile, budget: { left: number }): BranchFile | null {
  const n = untrackedCount(realRepo, full, budget)
  return n && { ...f, ...n }
}

// What the page may see and open: tracked changes, then untracked files. No secret-looking name, at most MAX_LISTED.
function listable(repo: string, files: readonly BranchFile[]): { files: BranchFile[]; truncated: boolean } {
  const realRepo = realpathSync(repo)
  const budget = { left: MAX_COUNT_BYTES }
  const out: BranchFile[] = []
  for (const f of files) {
    // git leaves these out of a diff itself, but not out of the untracked files.
    if (isSecretName(f.path)) continue
    const entry = f.status === 'untracked' ? untrackedEntry(realRepo, join(repo, f.path), f, budget) : f
    if (!entry) continue
    if (out.length === MAX_LISTED) return { files: out, truncated: true }
    out.push(entry)
  }
  return { files: out, truncated: false }
}

// The text of a listed file as it is now, or a note. Of a large file the first part, up to a whole line.
function fileText(full: string): { text: string; note?: string } | { note: string } {
  const st = lstatSync(full, { throwIfNoEntry: false })
  if (!st) return { note: 'This file is no longer there.' }
  if (st.isSymbolicLink()) return LINK
  if (!st.isFile()) return { note: 'Not a plain file.' }
  const cut = st.size > MAX_FILE_BYTES
  const bytes = readStart(full, cut ? PART_BYTES : st.size)
  if (!bytes) return { note: 'This file could not be read.' }
  if (bytes.includes(0)) return cut ? { note: `A binary file of ${sized(st.size)}.` } : BINARY
  if (cut) {
    const end = bytes.lastIndexOf(10) + 1 || bytes.length
    return { text: bytes.subarray(0, end).toString('utf8'), note: `The first ${sized(end)} of ${sized(st.size)}. The other ${sized(st.size - end)} are left out here: open the file in an editor to read them.` }
  }
  const text = bytes.toString('utf8')
  return text ? { text } : { note: 'An empty file.' }
}

// An untracked file as a diff: one hunk in which every line is new.
function newFileDiff(full: string): Shown {
  const got = fileText(full)
  if (!('text' in got)) return got
  const { text } = got
  const added = lines(text).map((l) => `+${l}`)
  return { ...(got.note ? { note: got.note } : {}), diff: [`@@ -0,0 +1,${added.length} @@`, ...added, ...(text.endsWith('\n') ? [] : ['\\ No newline at end of file'])].join('\n') }
}

async function trackedDiff(read: GitRead, base: string, path: string, from?: string): Promise<Shown> {
  const r = await read({ sub: 'diff', flags: ['--merge-base', '--find-renames', '--no-color'], revs: [base], paths: [...(from === undefined ? [] : [from]), path].map((p) => `:(literal)${p}`) })
  if (!r.ok) return r.reason === 'output too large' ? TOO_LARGE : { note: `git could not show this file: ${r.reason}` }
  if (/^((new|deleted) file mode|old mode|new mode|index \w+\.\.\w+) 120000$/m.test(r.stdout)) return LINK
  if (!/^@@ /m.test(r.stdout)) return { note: /^old mode /m.test(r.stdout) ? 'Only the file mode changed.' : from === undefined ? 'No changed lines to show.' : `Renamed from ${from}. No line changed.` }
  if (r.stdout.length <= MAX_DIFF_CHARS) return { diff: r.stdout }
  const part = r.stdout.slice(0, r.stdout.lastIndexOf('\n', MAX_DIFF_CHARS) + 1)
  return part ? { diff: part, note: `The first part of a large change: ${lines(part).length} of ${lines(r.stdout).length} lines of diff. Use git diff in a terminal for the rest.` } : TOO_LARGE
}

// A note instead of text the page cannot show well, and keys masked in what is sent.
function masked(shown: Shown, keys: readonly string[]): Shown {
  if (!('diff' in shown || 'text' in shown)) return shown
  const raw = 'diff' in shown ? shown.diff : shown.text
  const rows = raw.split('\n')
  if (rows.some((l) => l.length > MAX_LINE_CHARS)) return { note: 'Its lines are too long to show (a minified file?).' }
  const safe = redact(raw, keys, { guess: false })
  // A masked block of several lines would shift every line number after it.
  if (safe.split('\n').length === rows.length) return 'diff' in shown ? { ...shown, diff: safe } : { ...shown, text: safe }
  return { note: 'Not shown: it holds what looks like a private key.' }
}

export async function handleChanges(req: Request, guardOpts: GuardOpts, deps: GitRouteDeps = {}): Promise<Response> {
  const denied = guard(req, guardOpts)
  if (denied) return denied
  if (req.method !== 'GET') return json({ error: 'method not allowed' }, 405)
  const repo = deps.repo ?? process.cwd()
  const { root, under } = place(repo)
  const read: GitRead = deps.read ?? ((call) => gitRead(root, call))
  const path = new URL(req.url).searchParams.get('path')
  const unlisted = () => json({ error: 'not in the change list' }, 404)
  try {
    const found = existsSync(join(root, '.git')) ? await loadBranchChanges(read, under) : ({ ok: false, reason: 'not a git repository' } as const)
    if (!found.ok) return path === null ? json(found) : unlisted()
    const { files, truncated } = listable(repo, found.files)
    if (path === null) {
      const totals = files.reduce((t, f) => ({ files: t.files + 1, added: t.added + (f.added ?? 0), deleted: t.deleted + (f.deleted ?? 0) }), { files: 0, added: 0, deleted: 0 })
      // git's excludes drop tracked names before they get here, so those are asked for by name alone.
      const names = new Set([...((await changedNames(root, found.base)) ?? []).filter((p) => !under || p.startsWith(`${under}/`)).map((p) => (under ? p.slice(under.length + 1) : p)), ...found.files.map((f) => f.path)])
      const hidden = [...names].filter(isSecretName).length
      // Compared with the last commit only: said, so that committed work does not look lost (#398).
      const note = found.base === 'HEAD' ? { note: 'No default branch to compare with was found, so work this branch already committed is not shown.' } : {}
      return json({ ok: true, ...note, base: found.base, branch: found.branch, files, totals, truncated: truncated || found.truncated, hidden })
    }
    // Only a file in the list: the path asked for is never opened as given.
    const file = files.find((f) => f.path === path)
    if (!file) return isSecretName(path) ? json({ path, note: 'Not shown: its name says it holds secrets.' }) : unlisted()
    // A file replaced by a folder, or the reverse: git would print the folder's files along with it.
    const shared = () => found.files.some((f) => f.status !== 'untracked' && f.path.startsWith(`${file.path}/`))
    // The folder is checked again for tracked files: a link on the way would lead the read out of the project.
    const inside = () => {
      const dir = dirname(join(repo, file.path))
      return existsSync(dir) && isInside(realpathSync(repo), realpathSync(dir))
    }
    const at = (p: string) => (under ? `${under}/${p}` : p)
    const tracked = () => trackedDiff(read, found.base, at(file.path), file.from === undefined ? undefined : at(file.from))
    const asText = (): Shown | Promise<Shown> => {
      const got = inside() ? fileText(join(repo, file.path)) : { note: 'This file is no longer there.' }
      // Only a part of a large file: its changed lines are what the person came for (#461).
      return 'text' in got && got.note && file.status !== 'untracked' && file.status !== 'added' ? tracked().then((d) => ('diff' in d ? { diff: d.diff, note: d.note ?? 'This file is too large to show whole. These are its changed lines.' } : got)) : got
    }
    const shown =
      new URL(req.url).searchParams.get('view') === 'text' ? await asText()
      : file.status === 'untracked' ? newFileDiff(join(repo, file.path))
      : file.binary ? BINARY
      : shared() ? { note: 'A file and a folder share this name. Its text is not shown.' }
      : await tracked()
    return json({ path: file.path, ...masked(shown, deps.knownKeys?.() ?? []) })
  } catch {
    return json({ error: 'changes unavailable' }, 500)
  }
}
