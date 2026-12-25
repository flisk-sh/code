// GET /api/git: the read-only Git panel data (plan v0.4 M1, section 10). GET /api/changes: what differs from the
// default branch, and with ?path= the diff of one listed file (ADR-134), or with
// &view=text its text (ADR-143). Both run the Host, Origin and token guard
// from guard.ts first and read git through the git_read wrapper. Output is JSON only. /api/git sends no diff text,
// just paths, counts and the draft message. /api/changes sends the text of one listed file at a time, with saved
// keys and known token shapes masked. Dependencies are injected so tests can run without a real repo.
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { changedNames, gitRead } from '../../packages/core/src/git'
import { isSecretName } from '../../packages/core/src/path-class'
import { loadBranchChanges, loadGitPanel, type BranchFile, type GitRead } from '../../packages/core/src/git-panel'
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

const HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
const json = (v: unknown, status = 200) => Response.json(v, { status, headers: HEADERS })

export async function handleGit(req: Request, guardOpts: GuardOpts, deps: GitRouteDeps = {}): Promise<Response> {
  const denied = guard(req, guardOpts)
  if (denied) return denied
  if (req.method !== 'GET') return json({ error: 'method not allowed' }, 405)
  const repo = deps.repo ?? process.cwd()
  const read: GitRead = deps.read ?? ((call) => gitRead(repo, call))
  try {
    return json(await loadGitPanel(read))
  } catch {
    return json({ error: 'git panel unavailable' }, 500)
  }
}

const MAX_LISTED = 500
const MAX_COUNT_BYTES = 5_000_000 // untracked files are read for their line counts, up to this much in all
const MAX_FILE_BYTES = 200_000 // a larger untracked file opens to a note
const MAX_DIFF_CHARS = 200_000
const MAX_LINE_CHARS = 2_000
const SNIFF_BYTES = 8_000 // as git does: a NUL near the start means binary

type Shown = { diff: string } | { text: string } | { note: string }
const LINK: Shown = { note: 'A link. It is not followed.' }
const BINARY: Shown = { note: 'A binary file.' }
const TOO_LARGE: Shown = { note: 'Too large to show.' }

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

// One untracked entry as the list shows it, or null to leave it out: neither a file nor a link, or its folder is
// not really inside the project. A link is listed and never followed.
function untrackedEntry(realRepo: string, full: string, f: BranchFile, budget: { left: number }): BranchFile | null {
  try {
    const st = lstatSync(full)
    if (!(st.isFile() || st.isSymbolicLink()) || !isInside(realRepo, realpathSync(dirname(full)))) return null
    if (!st.isFile()) return f
    const whole = st.size <= budget.left
    const bytes = readStart(full, whole ? st.size : Math.min(st.size, SNIFF_BYTES))
    if (!bytes) return f
    if (whole) budget.left -= st.size
    if (bytes.subarray(0, SNIFF_BYTES).includes(0)) return { ...f, binary: true }
    return whole ? { ...f, added: lines(bytes.toString('utf8')).length, deleted: 0 } : f
  } catch {
    return null
  }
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

// The text of a listed file as it is now, or a note.
function fileText(full: string): { text: string } | { note: string } {
  const st = lstatSync(full, { throwIfNoEntry: false })
  if (!st) return { note: 'This file is no longer there.' }
  if (st.isSymbolicLink()) return LINK
  if (!st.isFile()) return { note: 'Not a plain file.' }
  if (st.size > MAX_FILE_BYTES) return TOO_LARGE
  const bytes = readStart(full, st.size)
  if (!bytes) return { note: 'This file could not be read.' }
  if (bytes.includes(0)) return BINARY
  const text = bytes.toString('utf8')
  return text ? { text } : { note: 'An empty file.' }
}

// An untracked file as a diff: one hunk in which every line is new.
function newFileDiff(full: string): Shown {
  const got = fileText(full)
  if (!('text' in got)) return got
  const { text } = got
  const added = lines(text).map((l) => `+${l}`)
  return { diff: [`@@ -0,0 +1,${added.length} @@`, ...added, ...(text.endsWith('\n') ? [] : ['\\ No newline at end of file'])].join('\n') }
}

async function trackedDiff(read: GitRead, base: string, path: string): Promise<Shown> {
  const r = await read({ sub: 'diff', flags: ['--merge-base', '--no-color'], revs: [base], paths: [`:(literal)${path}`] })
  if (!r.ok) return r.reason === 'output too large' ? TOO_LARGE : { note: `git could not show this file: ${r.reason}` }
  if (/^((new|deleted) file mode|old mode|new mode|index \w+\.\.\w+) 120000$/m.test(r.stdout)) return LINK
  if (!/^@@ /m.test(r.stdout)) return { note: /^old mode /m.test(r.stdout) ? 'Only the file mode changed.' : 'No changed lines to show.' }
  return { diff: r.stdout }
}

// A note instead of text the page cannot show well, and keys masked in what is sent.
function masked(shown: Shown, keys: readonly string[]): Shown {
  if ('note' in shown) return shown
  const raw = 'diff' in shown ? shown.diff : shown.text
  if (raw.length > MAX_DIFF_CHARS) return TOO_LARGE
  const rows = raw.split('\n')
  if (rows.some((l) => l.length > MAX_LINE_CHARS)) return { note: 'Its lines are too long to show (a minified file?).' }
  const safe = redact(raw, keys, { guess: false })
  // A masked block of several lines would shift every line number after it.
  if (safe.split('\n').length === rows.length) return 'diff' in shown ? { diff: safe } : { text: safe }
  return { note: 'Not shown: it holds what looks like a private key.' }
}

export async function handleChanges(req: Request, guardOpts: GuardOpts, deps: GitRouteDeps = {}): Promise<Response> {
  const denied = guard(req, guardOpts)
  if (denied) return denied
  if (req.method !== 'GET') return json({ error: 'method not allowed' }, 405)
  const repo = deps.repo ?? process.cwd()
  const read: GitRead = deps.read ?? ((call) => gitRead(repo, call))
  const path = new URL(req.url).searchParams.get('path')
  const unlisted = () => json({ error: 'not in the change list' }, 404)
  try {
    // git.ts checks a repository's config only where .git is, so a folder below a repository root is not read.
    const found = existsSync(join(repo, '.git'))
      ? await loadBranchChanges(read)
      : ({ ok: false, reason: 'Open the repository root to see changes. This folder has no .git.' } as const)
    if (!found.ok) return path === null ? json(found) : unlisted()
    const { files, truncated } = listable(repo, found.files)
    if (path === null) {
      const totals = files.reduce((t, f) => ({ files: t.files + 1, added: t.added + (f.added ?? 0), deleted: t.deleted + (f.deleted ?? 0) }), { files: 0, added: 0, deleted: 0 })
      // git's excludes drop tracked names before they get here, so those are asked for by name alone.
      const names = new Set([...((await changedNames(repo, found.base)) ?? []), ...found.files.map((f) => f.path)])
      const hidden = [...names].filter(isSecretName).length
      return json({ ok: true, base: found.base, branch: found.branch, files, totals, truncated: truncated || found.truncated, hidden })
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
    const shown =
      new URL(req.url).searchParams.get('view') === 'text' ? (inside() ? fileText(join(repo, file.path)) : { note: 'This file is no longer there.' })
      : file.status === 'untracked' ? newFileDiff(join(repo, file.path))
      : file.binary ? BINARY
      : shared() ? { note: 'A file and a folder share this name. Its text is not shown.' }
      : await trackedDiff(read, found.base, file.path)
    return json({ path: file.path, ...masked(shown, deps.knownKeys?.() ?? []) })
  } catch {
    return json({ error: 'changes unavailable' }, 500)
  }
}
