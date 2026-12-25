// git_read: the only path from the agent to git for reads (ADR-116, plan section 10).
// A closed argv builder (no model-supplied -c, env or config), forced config that stops
// repo-controlled execution, and a refusal when the repo's own config sets an execution key.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { childEnv } from './env'
import { isSecretName as isSecretPath, SECRET_DIRS, SECRET_FILES, SECRET_PAIRS } from './path-class'
import { bin } from './bin'

export type ReadCall = { sub: string; flags?: string[]; revs?: string[]; paths?: string[] }
export type Scan = { refuse: string[]; sensitive: string[] }
export type GitReadResult =
  | { ok: true; stdout: string; sensitive: string[] }
  | { ok: false; reason: string; sensitive: string[] }

type SubSpec = { flags: string[]; valued: string[]; revs: boolean; paths: boolean }

const COMMON = ['--no-color', '--stat', '--numstat', '--name-only', '--name-status', '--no-patch', '-s', '--no-renames']
const SUBS: Record<string, SubSpec> = {
  status: { flags: ['-s', '--short', '-b', '--branch', '--porcelain', '--no-color'], valued: ['--porcelain=', '--untracked-files=', '--ignore-submodules='], revs: false, paths: true },
  log: { flags: [...COMMON, '--oneline', '--graph', '--decorate', '--no-decorate', '--abbrev-commit'], valued: ['--max-count=', '--format=', '--pretty=', '--date='], revs: true, paths: true },
  diff: { flags: [...COMMON, '--cached', '--staged', '--find-renames', '--merge-base', '-z'], valued: ['--unified=', '--abbrev=', '--find-renames='], revs: true, paths: true },
  show: { flags: [...COMMON, '--oneline', '--abbrev-commit'], valued: ['--format=', '--pretty=', '--unified=', '--abbrev=', '--date='], revs: true, paths: true },
  branch: { flags: ['--show-current', '-a', '--all', '-r', '--remotes', '-v', '-vv', '--list', '--no-color'], valued: [], revs: false, paths: false },
  'rev-parse': { flags: ['--show-toplevel', '--abbrev-ref', '--is-inside-work-tree', '--show-prefix', '--verify', '--short', '--no-color'], valued: [], revs: true, paths: false },
  'ls-files': { flags: ['--cached', '--others', '--modified', '--deleted', '--exclude-standard', '--stage', '-z'], valued: [], revs: false, paths: true },
}

// Never allowed, named so the error says why (G3).
const REFUSED = new Set(['-c', '-C', '--config-env', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--output', '--ext-diff', '--textconv'])
// Forced on every call (G1). -c keys are set by the wrapper, never by the model.
// gpg.* and log/show showSignature run the configured gpg program on signed commits (repo code).
export const GUARD = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.pager=cat', '-c', 'core.untrackedCache=false', '-c', 'diff.external=',
  '-c', 'log.showSignature=false', '-c', 'show.showSignature=false', '-c', 'gpg.program=', '-c', 'gpg.openpgp.program=', '-c', 'gpg.x509.program=', '-c', 'gpg.ssh.program=']
const DIFFLIKE = new Set(['diff', 'show', 'log'])
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ATTR_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }
// The same hardening as an environment, for programs that run git themselves (gh): config keys by number, no prompts, no locks.
export const GUARD_ENV: Record<string, string> = (() => {
  const kv = GUARD.filter((_, i) => i % 2).map((p) => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)])
  return { ...GIT_ENV, GIT_CONFIG_COUNT: String(kv.length), ...Object.fromEntries(kv.flatMap(([k, v], i) => [[`GIT_CONFIG_KEY_${i}`, k], [`GIT_CONFIG_VALUE_${i}`, v]])) }
})()
const REV = /^[\w./~^@{}:-]{1,200}$/
const CORE_BAD = new Set(['fsmonitor', 'sshcommand', 'hookspath'])
const MAX_OUTPUT = 2_000_000
// Pathspec excludes for the deny list (path-class.ts). Appended to every diff, show and log, so the patch of a tracked
// secret file is dropped.
const SECRET_EXCLUDES = [...SECRET_FILES, ...[...SECRET_DIRS, ...SECRET_PAIRS].flatMap((d) => [d, `${d}/**`])].map((g) => `:(exclude,glob,icase)**/${g}`)

// Glob characters: a wildcard pathspec cannot be matched against the deny list, so it is refused. Not after
// ':(literal)', where git globs nothing and a '[' is part of the name (app/[id]/page.tsx).
const WILDCARD = /[*?[\\]/
// Strips pathspec magic (':(...)', ':', ':/') and leading './' or '/' to the name git will match.
// Returns null when a ':(' magic group never closes.
function pathspecName(p: string): string | null {
  let s = p
  for (;;) {
    if (s.startsWith(':(')) {
      const close = s.indexOf(')')
      if (close < 0) return null
      s = s.slice(close + 1)
    } else if (s.startsWith(':') || s.startsWith('/')) {
      s = s.slice(1)
    } else if (s.startsWith('./')) {
      s = s.slice(2)
    } else {
      return s
    }
  }
}

function checkFlag(tok: string, spec: SubSpec): string | null {
  const name = tok.includes('=') ? tok.slice(0, tok.indexOf('=') + 1) : tok
  const bare = name.replace(/=$/, '')
  if (REFUSED.has(bare)) return `refused flag: ${bare}`
  if (spec.flags.includes(tok)) return null
  if (tok.includes('=') && spec.valued.includes(name) && !tok.includes('\0')) return null
  return `flag not allowed: ${tok}`
}

// Builds the full argv for a read-only call, or says why it is refused.
export function buildArgv(call: ReadCall, secret = isSecretPath): { ok: true; argv: string[] } | { ok: false; reason: string } {
  const spec = SUBS[call.sub]
  if (!spec) return { ok: false, reason: `not a read-only subcommand: ${call.sub}` }
  const flags = call.flags ?? []
  const revs = call.revs ?? []
  const paths = call.paths ?? []
  for (const tok of flags) {
    const err = checkFlag(tok, spec)
    if (err) return { ok: false, reason: err }
  }
  if (revs.length && !spec.revs) return { ok: false, reason: `${call.sub} takes no revisions` }
  if (paths.length && !spec.paths) return { ok: false, reason: `${call.sub} takes no paths` }
  for (const rev of revs) {
    if (!REV.test(rev) || rev.startsWith('-')) return { ok: false, reason: `bad revision: ${rev}` }
    // Every colon-separated tail is a candidate path: 'HEAD:p' and the index form ':<stage>:p' (or ':p').
    if (rev.split(':').slice(1).some((part) => secret(part))) return { ok: false, reason: 'refused: secret path' }
  }
  for (const p of paths) {
    if (!p || p.startsWith('-') || p.includes('\0')) return { ok: false, reason: `bad path: ${p}` }
    const name = pathspecName(p)
    if (name === null) return { ok: false, reason: `bad path: ${p}` }
    if (!p.startsWith(':(literal)') && WILDCARD.test(name)) return { ok: false, reason: `refused: wildcard path: ${p}` }
    if (secret(p) || secret(name)) return { ok: false, reason: 'refused: secret path' }
  }
  const argv = [...GUARD, call.sub]
  const difflike = DIFFLIKE.has(call.sub)
  if (difflike) argv.push('--no-ext-diff', '--no-textconv')
  argv.push(...flags)
  if (revs.length) argv.push('--end-of-options', ...revs)
  // Patch output is always pathspec-limited, so a secret file is never printed, even with no path given.
  if (difflike) argv.push('--', ...paths, ...SECRET_EXCLUDES)
  else if (paths.length) argv.push('--', ...paths)
  return { ok: true, argv }
}

// What `git lfs install` writes, word for word. A section with anything else in it is refused like any other filter.
const LFS: Record<string, string> = { clean: 'git-lfs clean -- %f', smudge: 'git-lfs smudge -- %f', process: 'git-lfs filter-process', required: 'true' }
const LFS_STANDARD = 'filter.lfs (standard)'
// With these the filter is off: reading status and changes never starts it (ADR-179).
const LFS_OFF = ['-c', 'filter.lfs.process=', '-c', 'filter.lfs.required=false']

// Config keys that run code or load files. Returns what was found, empty when clean (G2).
export function configRefusals(text: string): string[] {
  const out: string[] = []
  let sec = ''
  let sub: string | null = null
  let lfs = -1 // where the standard Git LFS section now being read stands in `out`
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (lfs >= 0 && line && !/^[[#;]/.test(line)) {
      const [, key, val] = /^(\w+)\s*=\s*(.*)$/.exec(line) ?? []
      if (!key || LFS[key.toLowerCase()] !== val) { out[lfs] = 'filter.lfs'; lfs = -1 }
    }
    const head = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]/.exec(line)
    if (head) {
      const [name, ...rest] = head[1].toLowerCase().split('.')
      sec = name
      sub = head[2] ?? (rest.length ? rest.join('.') : null)
      if (sec === 'include' || sec === 'includeif') out.push(`[${sec}]`)
      lfs = line === '[filter "lfs"]' ? out.length : -1
      if (sec === 'filter') out.push(lfs >= 0 ? LFS_STANDARD : `filter.${sub ?? ''}`)
      continue
    }
    const kv = /^([A-Za-z][\w-]*)\s*(=|$)/.exec(line)
    if (!kv) continue
    const key = kv[1].toLowerCase()
    const val = kv[2] === '=' ? line.slice(line.indexOf('=') + 1).trim().toLowerCase() : 'true'
    if (sec === 'core' && CORE_BAD.has(key)) out.push(`core.${key}`)
    if (sec === 'diff' && sub !== null && (key === 'textconv' || key === 'command')) out.push(`diff.${sub}.${key}`)
    if (sec === 'gpg' && key === 'program') out.push(sub === null ? 'gpg.program' : `gpg.${sub}.program`)
    if ((sec === 'log' || sec === 'show') && key === 'showsignature' && !['false', 'no', 'off', '0', ''].includes(val)) out.push(`${sec}.showSignature`)
  }
  return out
}

// The directory holding config and hooks. For a linked worktree .git is a file ("gitdir: ...");
// git reads the common dir named by that gitdir's commondir file. Null when it cannot be resolved.
function commonGitDir(repo: string): string | null {
  const dotGit = join(repo, '.git')
  if (statSync(dotGit).isDirectory()) return dotGit
  const m = /^gitdir:(.+)$/m.exec(readFileSync(dotGit, 'utf8'))
  if (!m) return null
  const gitdir = resolve(repo, m[1].trim())
  if (!existsSync(gitdir)) return null
  const commondir = join(gitdir, 'commondir')
  return existsSync(commondir) ? resolve(gitdir, readFileSync(commondir, 'utf8').trim()) : gitdir
}

// Per-worktree config git reads when extensions.worktreeConfig is set: config.worktree in the common
// dir (main worktree) and in each worktrees/<name>/ admin dir (linked worktrees). Read unconditionally,
// so leaving the extension unset cannot hide a filter or fsmonitor key from the scan (G2).
function worktreeConfigFiles(gitDir: string): string[] {
  const files: string[] = []
  const own = join(gitDir, 'config.worktree')
  if (existsSync(own)) files.push(own)
  const wts = join(gitDir, 'worktrees')
  if (existsSync(wts)) {
    for (const name of readdirSync(wts)) {
      const f = join(wts, name, 'config.worktree')
      if (existsSync(f)) files.push(f)
    }
  }
  return files
}

/** The folder that holds the repository `dir` is in, itself included, or null. Found without running git. */
export function repoRoot(dir: string): string | null {
  for (let at = resolve(dir); ; at = dirname(at)) {
    if (existsSync(join(at, '.git'))) return at
    if (dirname(at) === at) return null
  }
}

// Reads the repo config (refusals) and lists execution-sensitive paths for a card (G2, section 10).
export function scanRepo(dir: string): Scan {
  const refuse: string[] = []
  const sensitive: string[] = []
  // git started in a folder of a repository reads that repository's config, so that is the one to check.
  const repo = repoRoot(dir)
  if (repo === null) return { refuse, sensitive }
  const gitDir = commonGitDir(repo)
  if (gitDir === null) return { refuse: ['unresolvable .git pointer'], sensitive }
  const cfg = join(gitDir, 'config')
  if (existsSync(cfg)) {
    sensitive.push('.git/config')
    refuse.push(...configRefusals(readFileSync(cfg, 'utf8')))
  }
  for (const f of worktreeConfigFiles(gitDir)) {
    sensitive.push(`.git/${relative(gitDir, f)}`)
    refuse.push(...configRefusals(readFileSync(f, 'utf8')))
  }
  if (existsSync(join(repo, '.gitattributes'))) sensitive.push('.gitattributes')
  const hooks = join(gitDir, 'hooks')
  if (existsSync(hooks)) {
    for (const h of readdirSync(hooks)) if (!h.endsWith('.sample')) sensitive.push(`.git/hooks/${h}`)
  }
  return { refuse, sensitive }
}

export function runGit(cwd: string, argv: string[], timeoutMs: number, env: Record<string, string> = {}): Promise<{ ok: true; stdout: string } | { ok: false; reason: string }> {
  return new Promise((resolve) => {
    const child = spawn(bin('git'), argv, { cwd, env: { ...childEnv(process.env), ...GIT_ENV, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    const chunks: Buffer[] = []
    let size = 0
    let err = ''
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.stdout.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_OUTPUT) child.kill('SIGKILL')
      else chunks.push(c)
    })
    child.stderr.on('data', (c: Buffer) => { if (err.length < 4000) err += c.toString() })
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, reason: e.message }) })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (size > MAX_OUTPUT) resolve({ ok: false, reason: 'output too large' })
      else if (code === 0) resolve({ ok: true, stdout: Buffer.concat(chunks).toString('utf8') })
      // git names the repo path in its errors; the model sees the repo as '.', not the host path.
      else resolve({ ok: false, reason: (err.trim() || `git exited ${code}`).split(cwd).join('.') })
    })
  })
}

// core.hooksPath alone is not a refusal for these calls: GUARD forces it to /dev/null, so no repo hook can run. Nor is
// the standard Git LFS filter, which `off` keeps from running.
function refusals(scan: Scan): string[] {
  return scan.refuse.filter((r) => r !== 'core.hookspath' && r !== LFS_STANDARD)
}
const off = (scan: Scan) => (scan.refuse.includes(LFS_STANDARD) ? LFS_OFF : [])

// The name of every tracked file that differs from where the branch left `base`, unlisted ones too, so the page can
// say how many it left out. Names only, never text, and not reachable from git_read. Null when it cannot be told.
export async function changedNames(repo: string, base: string): Promise<string[] | null> {
  const scan = scanRepo(repo)
  if (refusals(scan).length || !REV.test(base) || base.startsWith('-')) return null
  const argv = [...GUARD, ...off(scan), 'diff', '--no-ext-diff', '--no-textconv', '--merge-base', '--no-renames', '--name-only', '-z', '--end-of-options', base, '--']
  const r = await runGit(repo, argv, 10_000)
  return r.ok ? r.stdout.split('\0').filter(Boolean) : null
}

// Runs one read-only git call in repo. Scans the repo config first, every time.
export async function gitRead(repo: string, call: ReadCall, timeoutMs = 10_000): Promise<GitReadResult> {
  const scan = scanRepo(repo)
  const refused = refusals(scan)
  if (refused.length) return { ok: false, reason: `refused: repo config sets ${refused.join(', ')}`, sensitive: scan.sensitive }
  const built = buildArgv(call)
  if (!built.ok) return { ok: false, reason: built.reason, sensitive: scan.sensitive }
  const r = await runGit(repo, [...off(scan), ...built.argv], timeoutMs)
  return r.ok ? { ok: true, stdout: r.stdout, sensitive: scan.sensitive } : { ok: false, reason: r.reason, sensitive: scan.sensitive }
}
