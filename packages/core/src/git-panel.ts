// Git panel and Changes data (plan v0.4 M1, backlog 4; ADR-134). Pure data: an injected read function runs the
// read-only git calls and this module parses their output. No process is spawned here and no DOM is touched.
// The commit draft is text held as data only. Committing is a carded git_write (M3) and is out of scope.
import { isSecretName } from './path-class'
import type { GitReadResult, ReadCall } from './git'

export type GitRead = (call: ReadCall) => Promise<GitReadResult>

export type FileChange = {
  path: string
  status: string // modified, added, deleted, renamed, copied, conflicted, type changed, untracked, unknown
  added: number
  deleted: number
  binary: boolean
  untracked: boolean
}

export type GitPanelData =
  | {
      ok: true
      branch: string | null // null when HEAD is detached
      ahead: number
      behind: number
      files: FileChange[]
      totals: { files: number; added: number; deleted: number }
      commitDraft: string
      sensitive: string[]
    }
  | { ok: false; reason: string; sensitive: string[] }

const CODE_WORDS: Record<string, string> = {
  M: 'modified',
  A: 'added',
  D: 'deleted',
  R: 'renamed',
  C: 'copied',
  U: 'conflicted',
  T: 'type changed',
}

const C_ESCAPES: Record<string, number> = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 }

// Git quotes unusual paths as "...". Octal escapes are bytes, so decode the whole token as UTF-8 bytes.
export function unquotePath(p: string): string {
  if (p.length < 2 || !p.startsWith('"') || !p.endsWith('"')) return p
  const body = p.slice(1, -1)
  const tokens = body.match(/\\[0-7]{3}|\\[\s\S]|[^\\]+/g) ?? []
  const bytes: number[] = []
  for (const tok of tokens) {
    if (tok.length === 4 && tok[0] === '\\' && /^[0-7]{3}$/.test(tok.slice(1))) {
      bytes.push(Number.parseInt(tok.slice(1), 8))
    } else if (tok[0] === '\\' && tok.length === 2) {
      const mapped = C_ESCAPES[tok[1]]
      if (mapped !== undefined) bytes.push(mapped)
      else bytes.push(...new TextEncoder().encode(tok[1]))
    } else {
      bytes.push(...new TextEncoder().encode(tok))
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes))
}

export type StatusEntry = { path: string; status: string; untracked: boolean }

// Parses `git status -s -b`. The "## " header carries branch sync counts; each other line is "XY path".
export function parseStatus(text: string): { ahead: number; behind: number; entries: StatusEntry[] } {
  let ahead = 0
  let behind = 0
  const entries: StatusEntry[] = []
  for (const line of text.split('\n')) {
    if (line.startsWith('## ')) {
      ahead = Number(/ahead (\d+)/.exec(line)?.[1] ?? 0)
      behind = Number(/behind (\d+)/.exec(line)?.[1] ?? 0)
      continue
    }
    if (line.length < 4) continue
    const x = line[0]
    const y = line[1]
    const rest = line.slice(3)
    if (x === '?' && y === '?') {
      entries.push({ path: unquotePath(rest), status: 'untracked', untracked: true })
      continue
    }
    if (x === '!' && y === '!') continue
    // Unmerged pairs: DD AU UD UA DU AA UU. Every one is a conflict, whatever its letters say.
    const conflicted = x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')
    const code = conflicted ? 'U' : x !== ' ' ? x : y
    let path = rest
    const arrow = rest.indexOf(' -> ')
    if ((x === 'R' || x === 'C') && arrow >= 0) path = rest.slice(arrow + 4)
    entries.push({ path: unquotePath(path), status: CODE_WORDS[code] ?? 'unknown', untracked: false })
  }
  return { ahead, behind, entries }
}

export type NumstatRow = { added: number; deleted: number; binary: boolean }

// Parses `git diff --numstat` lines: "added<TAB>deleted<TAB>path". Binary files show "-" for both counts.
export function parseNumstat(text: string): Map<string, NumstatRow> {
  const out = new Map<string, NumstatRow>()
  for (const line of text.split('\n')) {
    const parts = line.split('\t')
    if (parts.length < 3) continue
    const binary = parts[0] === '-' || parts[1] === '-'
    const added = binary ? 0 : Number(parts[0]) || 0
    const deleted = binary ? 0 : Number(parts[1]) || 0
    out.set(unquotePath(parts.slice(2).join('\t')), { added, deleted, binary })
  }
  return out
}

// Verb from the change mix: all removals say Remove, all new files say Add, anything else says Update.
function pickVerb(files: FileChange[]): string {
  if (files.every((f) => f.status === 'deleted')) return 'Remove'
  if (files.every((f) => f.status === 'added' || f.status === 'untracked')) return 'Add'
  return 'Update'
}

// Commit-message draft as plain text. Nothing here runs git or reads a file.
export function buildCommitDraft(files: FileChange[]): string {
  // The draft is made to be pasted into a commit, so it never proposes a file whose name says it holds secrets.
  files = files.filter((f) => !isSecretName(f.path)).map((f) => (/[\x00-\x1f\x7f]/.test(f.path) ? { ...f, path: JSON.stringify(f.path) } : f))
  if (files.length === 0) return ''
  const verb = pickVerb(files)
  const subject = files.length === 1 ? `${verb} ${files[0].path}` : `${verb} ${files.length} files`
  const body = files.map((f) => `- ${f.status} ${f.path} (+${f.added} -${f.deleted})`)
  return `${subject}\n\n${body.join('\n')}`
}

export type BranchFile = {
  path: string
  status: 'modified' | 'added' | 'deleted' | 'type changed' | 'untracked' | 'conflicted'
  added: number | null // null: not counted (a binary file, a link, or an untracked file the server did not read)
  deleted: number | null
  binary: boolean
}

export type BranchChanges =
  | { ok: true; base: string; branch: string | null; files: BranchFile[]; truncated: boolean }
  | { ok: false; reason: string }

const FALLBACK_BASES = ['origin/main', 'origin/master', 'main', 'master']
const BRANCH_STATUS: Record<string, BranchFile['status']> = { A: 'added', D: 'deleted', T: 'type changed' }

// Everything that differs from where the branch left the default branch (committed, staged and not staged), then the
// untracked files. No file is opened here, so those carry no counts.
export async function loadBranchChanges(read: GitRead): Promise<BranchChanges> {
  const run = async (call: ReadCall): Promise<GitReadResult> => {
    try {
      return await read(call)
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : String(e), sensitive: [] }
    }
  }
  const verify = (rev: string) => run({ sub: 'rev-parse', flags: ['--verify'], revs: [rev] })
  const [head, where, named] = await Promise.all([
    verify('HEAD'),
    run({ sub: 'rev-parse', flags: ['--is-inside-work-tree', '--show-prefix'] }),
    // origin's default branch. git prints --end-of-options on the line before the name.
    run({ sub: 'rev-parse', flags: ['--abbrev-ref'], revs: ['origin/HEAD'] }),
  ])
  if (!head.ok) return { ok: false, reason: head.reason.includes('single revision') ? 'This repository has no commits yet.' : head.reason }
  // "true" with an empty prefix: this folder is the root of the work tree. core.worktree in the repository's config
  // can send git somewhere else, and those files are not this project's to show.
  if (!where.ok || where.stdout.trim() !== 'true') return { ok: false, reason: where.ok ? 'Open the repository root to see changes. git works on another folder here (core.worktree).' : where.reason }
  let base = named.ok ? (named.stdout.trim().split('\n').pop() ?? '') : ''
  for (const rev of FALLBACK_BASES) {
    if (!base && (await verify(rev)).ok) base = rev
  }
  // "^<commit>" lines are the merge bases. With none (an orphan branch, a shallow clone) or several, git cannot
  // compare, and only what is not committed yet is shown.
  if (base) {
    const fork = await run({ sub: 'rev-parse', revs: [`${base}...HEAD`] })
    if (!fork.ok || fork.stdout.split('\n').filter((l) => l.startsWith('^')).length !== 1) base = ''
  }
  base ||= 'HEAD'

  const flags = ['--merge-base', '--no-renames', '--no-color']
  const compare = () => Promise.all([
    run({ sub: 'diff', flags: [...flags, '--numstat'], revs: [base] }),
    run({ sub: 'diff', flags: [...flags, '--name-status'], revs: [base] }),
  ])
  let [[numstat, names], branch, others, state] = await Promise.all([
    compare(),
    run({ sub: 'branch', flags: ['--show-current'] }),
    run({ sub: 'ls-files', flags: ['--others', '--exclude-standard', '-z'] }),
    // A diff against the base lists an unmerged path as added or modified. Only status says it is a conflict.
    run({ sub: 'status', flags: ['-s', '--untracked-files=no'] }),
  ])
  // A partial clone has to download the base's files to compare, and that can fail. HEAD is checked out already.
  if (base !== 'HEAD' && !(numstat.ok && names.ok)) {
    base = 'HEAD'
    ;[numstat, names] = await compare()
  }
  if (!numstat.ok) return { ok: false, reason: `diff: ${numstat.reason}` }
  if (!names.ok) return { ok: false, reason: `diff: ${names.reason}` }
  if (!branch.ok) return { ok: false, reason: `branch: ${branch.reason}` }
  // Too many untracked files to list still leaves the tracked changes true.
  if (!others.ok && others.reason !== 'output too large') return { ok: false, reason: `ls-files: ${others.reason}` }

  const counts = parseNumstat(numstat.stdout)
  const conflicted = new Set(state.ok ? parseStatus(state.stdout).entries.filter((e) => e.status === 'conflicted').map((e) => e.path) : [])
  const files = new Map<string, BranchFile>()
  for (const line of names.stdout.split('\n')) {
    const tab = line.indexOf('\t')
    if (tab < 1) continue
    const path = unquotePath(line.slice(tab + 1))
    const n = counts.get(path)
    const counted = n && !n.binary ? n : null
    files.set(path, { path, status: conflicted.has(path) ? 'conflicted' : (BRANCH_STATUS[line[0]!] ?? 'modified'), added: counted?.added ?? null, deleted: counted?.deleted ?? null, binary: n?.binary ?? false })
  }
  // A file dropped from the index but still on disk is in both lists; it stays listed once.
  for (const path of others.ok ? others.stdout.split('\0') : []) {
    if (path && !files.has(path)) files.set(path, { path, status: 'untracked', added: null, deleted: null, binary: false })
  }
  return { ok: true, base, branch: branch.stdout.trim() || null, files: [...files.values()], truncated: !others.ok }
}

// Loads the panel: status (-s -b), branch (--show-current) and diff --numstat, in that order.
// A failed call stops the load with its reason. Sensitive paths from every call are collected.
export async function loadGitPanel(read: GitRead): Promise<GitPanelData> {
  const sensitive = new Set<string>()
  const run = async (label: string, call: ReadCall): Promise<{ ok: true; stdout: string } | { ok: false; reason: string }> => {
    let r: GitReadResult
    try {
      r = await read(call)
    } catch (e) {
      return { ok: false, reason: `${label}: ${e instanceof Error ? e.message : String(e)}` }
    }
    for (const s of r.sensitive ?? []) sensitive.add(s)
    return r.ok ? { ok: true, stdout: r.stdout } : { ok: false, reason: `${label}: ${r.reason}` }
  }

  // The three reads are independent, so they run concurrently; the first failure in call order still decides the reason.
  const [status, branch, diff] = await Promise.all([
    run('status', { sub: 'status', flags: ['-s', '-b'] }),
    run('branch', { sub: 'branch', flags: ['--show-current'] }),
    run('diff', { sub: 'diff', flags: ['--numstat', '--no-renames'] }),
  ])
  if (!status.ok) return { ok: false, reason: status.reason, sensitive: [...sensitive] }
  if (!branch.ok) return { ok: false, reason: branch.reason, sensitive: [...sensitive] }
  if (!diff.ok) return { ok: false, reason: diff.reason, sensitive: [...sensitive] }

  const parsed = parseStatus(status.stdout)
  const stats = parseNumstat(diff.stdout)
  const files: FileChange[] = parsed.entries.map((e) => {
    const s = stats.get(e.path)
    return {
      path: e.path,
      status: e.status,
      added: s?.added ?? 0,
      deleted: s?.deleted ?? 0,
      binary: s?.binary ?? false,
      untracked: e.untracked,
    }
  })
  const totals = files.reduce(
    (t, f) => ({ files: t.files + 1, added: t.added + f.added, deleted: t.deleted + f.deleted }),
    { files: 0, added: 0, deleted: 0 },
  )
  return {
    ok: true,
    branch: branch.stdout.trim() || null,
    ahead: parsed.ahead,
    behind: parsed.behind,
    files,
    totals,
    commitDraft: buildCommitDraft(files),
    sensitive: [...sensitive],
  }
}
