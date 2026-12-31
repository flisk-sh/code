// A task's own git worktree and branch (ADR-146). Made with `git worktree add` under <dataDir>/worktrees/<project>/<task>
// (or <project>/.claude/worktrees when the repository already uses that), on a new branch claude/<slug>-<6hex> cut from
// the default branch, else from the checkout's HEAD. git always gets a fixed argv and no shell, and the repository's own
// hooks and config keys that run code are switched off (GUARD). Nothing here touches the main checkout's files or branch.
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, resolve, sep } from 'node:path'
import { childEnv } from '../../packages/core/src/env'
import { GUARD, runGit } from '../../packages/core/src/git'
import { run } from './pull-requests'
import { isInside, realpathOfExisting } from '../../packages/core/src/paths'
import { bin } from '../../packages/core/src/bin'
import { desktopPlatform, folderCommand } from '../../packages/core/src/desktop-open'

export interface Worktree {
  path: string
  /** The branch it was made on. The page shows the live one, which the task may have switched. */
  branch: string
  /** What the branch was cut from: a branch name, or HEAD. */
  base: string
  /** A fork of a task that has one shares its folder and never removes it. */
  shared?: boolean
  /** Said once in the thread: the base is old or not the default branch, or files are missing. Never saved. */
  note?: string
}

const git = (cwd: string, ...argv: string[]) => runGit(cwd, [...GUARD, ...argv], 20_000)
const BRANCH = /^claude\/[a-z0-9]+(-[a-z0-9]+)*-[0-9a-f]{6}$/
const NAME = /^[\w./-]{1,200}$/

/** The words of a task title as one safe path and branch segment: [a-z0-9] and single dashes, never empty. */
export const slug = (title: string): string => title.replace(/https?:\/\/\S*/gi, ' ').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 40).split('-').filter(Boolean).join('-') || 'task'

export const isGitRepo = (repo: string): boolean => existsSync(join(repo, '.git'))

// <project>/.claude/worktrees only when the repository already has it; else the data folder, one folder per project.
function homes(repo: string, dataDir: string): { own: string; data: string } {
  const real = realpathOfExisting(repo)
  return { own: join(real, '.claude', 'worktrees'), data: join(realpathOfExisting(dataDir), 'worktrees', createHash('sha256').update(real).digest('hex').slice(0, 12)) }
}

/** How long origin may take in all before a task starts from what this computer has (ADR-179). */
const ORIGIN_MS = 15_000

// One read from origin, with the person's own credential helpers only when it fails without them. A clone's config
// cannot name a program here: its ssh command, askpass, credential helper, upload-pack and ext:: address are all replaced.
async function askOrigin(repo: string, until: number, ...argv: string[]) {
  const env = { GIT_ASKPASS: '', SSH_ASKPASS: '', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=10' }
  const attempt = async (helpers: string[]) => {
    const left = Math.max(0, until - Date.now())
    let timer: ReturnType<typeof setTimeout> | undefined
    // A killed git can leave its ssh or https child holding the pipe, so the limit does not wait for that.
    const late = new Promise<{ ok: false; reason: string }>((r) => { timer = setTimeout(() => r({ ok: false, reason: `origin did not answer within ${ORIGIN_MS / 1000} seconds` }), left) })
    return Promise.race([runGit(repo, [...GUARD, '-c', 'protocol.ext.allow=never', '-c', 'credential.helper=', ...helpers.flatMap((h) => ['-c', h]), ...argv], left + 1000, env), late]).finally(() => clearTimeout(timer))
  }
  const r = await attempt([])
  const helpers = !r.ok && needsCredentials(r.reason) ? ownHelpers() : []
  return helpers.length ? attempt(helpers) : r
}

/** The words of git's failure that name the cause. The server's own ERROR or remote lines come first: git ends every
 *  refused connection with the same two lines about access rights, which hid a repository GitHub had disabled. */
export function gitCause(reason: string): string {
  const lines = reason.split('\n').map((l) => l.trim()).filter(Boolean)
  const said = lines.filter((l) => /^(ERROR|remote):\s*\S/.test(l))
  return (said.length ? said.map((l) => l.replace(/^(ERROR|remote):\s*/, '')) : lines.slice(-2)).join(' ').slice(0, 200)
}

/** The default branch, fetched just now when origin answers in time (ADR-179). `note` says how old it is when it did not. */
export async function freshBase(repo: string): Promise<{ base: string; note?: string }> {
  const until = Date.now() + ORIGIN_MS
  const head = await git(repo, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD')
  let named = head.ok ? head.stdout.trim() : ''
  let failed = ''
  if ((await git(repo, 'remote', 'get-url', 'origin')).ok) {
    if (!named) {
      const asked = await askOrigin(repo, until, 'ls-remote', '--upload-pack=git-upload-pack', '--symref', 'origin', 'HEAD')
      if (asked.ok) named = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(asked.stdout)?.[1]?.replace(/^/, 'origin/') ?? ''
      else failed = asked.reason
    }
    const branch = named.replace(/^origin\//, '')
    if (named.startsWith('origin/') && NAME.test(branch) && !/(?:^[-.])|(?:\.\.)/.test(branch)) {
      const got = await askOrigin(repo, until, 'fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--upload-pack=git-upload-pack', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`)
      if (!got.ok) failed = got.reason
      // What a clone records. Changes then compares with the same branch.
      else if (!head.ok) await git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${branch}`)
    }
  }
  for (const c of [named, 'main', 'master']) {
    if (!NAME.test(c) || c.startsWith('-') || !(await git(repo, 'rev-parse', '--verify', '--quiet', `${c}^{commit}`)).ok) continue
    if (!failed) return { base: c }
    const age = await git(repo, 'log', '-1', '--format=%cr', '--end-of-options', c)
    return { base: c, note: `Origin could not be reached (${gitCause(failed)}), so this worktree starts from ${c} as this computer last saw it${age.ok && age.stdout.trim() ? `: its last commit is from ${age.stdout.trim()}` : ''}.` }
  }
  return { base: 'HEAD' }
}

/** What git leaves out of a new worktree, with the command that brings it (ADR-179). Neither is run by itself: both can
 *  run programs or need credentials. */
export async function missingParts(path: string): Promise<string> {
  const said: string[] = []
  if (existsSync(join(path, '.gitmodules'))) {
    const r = await git(path, 'config', '--file', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$')
    const dirs = r.ok ? r.stdout.split('\n').filter(Boolean).map((l) => l.slice(l.indexOf(' ') + 1)) : []
    if (dirs.length) said.push(`Submodule folders are empty here: ${dirs.slice(0, 5).join(', ')}${dirs.length > 5 ? ` and ${dirs.length - 5} more` : ''}. To fill them: git submodule update --init --recursive`)
  }
  // A pointer file is a few lines that start with this address.
  const lfs = await git(path, 'grep', '-lE', '^version https://git-lfs\\.github\\.com/spec/')
  const files = lfs.ok ? lfs.stdout.split('\n').filter(Boolean) : []
  if (files.length) said.push(`Git LFS files are small pointers here, not the real content: ${files.slice(0, 5).join(', ')}${files.length > 5 ? ` and ${files.length - 5} more` : ''}. To get them: git lfs pull`)
  return said.join('\n')
}

/** True when git could not fetch the files of the base because it has no credentials: a blobless or other partial clone
 *  reads them from origin on demand, and the hardened environment below has no credential helper. */
export const needsCredentials = (reason: string): boolean => /promisor|could not read (Username|Password)|terminal prompts (are )?disabled|Authentication failed|Access to this repository|error: 40[134]|unable to access/i.test(reason)

// The person's own credential helpers (`credential.helper` and the per-host `credential.<url>.helper`), from their global
// git config only: never a repository's config, which a clone can set. An empty value resets the list, so order is kept.
function ownHelpers(): string[] {
  const r = spawnSync(bin('git'), ['config', '--global', '--get-regexp', '^credential\\..*helper$'], { cwd: homedir(), encoding: 'utf8', env: { ...childEnv(process.env), GIT_CONFIG_NOSYSTEM: '1' }, timeout: 5_000 })
  if (r.status !== 0) return []
  return r.stdout.split('\n').filter((l) => l.length < 400 && /^credential\.\S*helper(\s|$)/.test(l)).slice(0, 12).map((l) => l.replace(/\s+/, '='))
}

// A partial clone has to fetch the files of the base branch from origin, which needs the person's credentials. Only this
// command gets them, and only after it failed for that reason (ADR-146).
async function addWorktree(repo: string, branch: string, path: string, base: string) {
  const r = await git(repo, 'worktree', 'add', '--no-track', '-b', branch, path, base)
  if (r.ok || !needsCredentials(r.reason)) return r
  const helpers = ownHelpers()
  if (!helpers.length) return r
  // -B: the first try may have left the new branch behind.
  return runGit(repo, [...GUARD, ...helpers.flatMap((h) => ['-c', h]), 'worktree', 'add', '--no-track', '-B', branch, path, base], 120_000)
}

/** Makes the worktree and its branch. Throws an Error with git's own reason when it cannot. */
export async function createWorktree(repo: string, dataDir: string, title: string): Promise<Worktree> {
  const name = `${slug(title)}-${randomBytes(3).toString('hex')}`
  const branch = `claude/${name}`
  if (!BRANCH.test(branch)) throw new Error('could not make a safe branch name')
  const h = homes(repo, dataDir)
  // A repository can ship .claude/worktrees as a link to anywhere: only a real folder there is used, as `trusted` asks.
  const parent = realpathOfExisting(existsSync(h.own) && realpathSync(h.own) === h.own ? h.own : h.data)
  // The project folder comes from the command line: what is made stays under it or under the data folder.
  if (![repo, dataDir].some((root) => parent.startsWith(join(realpathOfExisting(root), sep)))) throw new Error('the worktree folder is outside the project and the data folder')
  mkdirSync(parent, { recursive: true, mode: 0o700 })
  const [{ base, note }, path] = [await freshBase(repo), join(parent, name)]
  const said = async (why = '') => { const all = [why, await missingParts(path)].filter(Boolean).join('\n'); return all ? { note: all } : {} }
  const r = await addWorktree(repo, branch, path, base)
  if (r.ok) return { path: realpathSync(path), branch, base, ...(await said(note)) }
  // A partial clone whose origin cannot be reached lacks the base branch's files. The local default branch, then HEAD, are on
  // disk: a worktree cut from one still leaves the person's checkout, branch and unsaved changes alone, which the project
  // folder does not. Lazy fetch is off so a missing file fails at once instead of asking origin again.
  if (needsCredentials(r.reason)) {
    for (const from of new Set([base.replace(/^origin\//, ''), 'HEAD'])) {
      if (from === base) continue // the first try already cut from it
      const again = await runGit(repo, [...GUARD, 'worktree', 'add', '--no-track', '-B', branch, path, from], 20_000, { GIT_NO_LAZY_FETCH: '1' })
      if (!again.ok) continue
      // How far the local copy is behind what this machine last saw of origin: local refs only, no fetch.
      const behind = from === 'HEAD' ? '' : await git(repo, 'rev-list', '--count', `${from}..origin/${from}`).then((c) => (c.ok ? c.stdout.trim() : ''))
      const age = behind && behind !== '0' ? `${behind} commit${behind === '1' ? '' : 's'} behind origin/${from}` : 'possibly out of date'
      return { path: realpathSync(path), branch, base: from, ...(await said(`Worktree: ${base} could not be fetched (${gitCause(r.reason)}), so this worktree is cut from the local copy of ${from} (${age}). Your checkout and its changes are not touched.`)) }
    }
  }
  // git says only "invalid reference: HEAD" (Apple's git 2.39: "not a valid object name: 'HEAD'") for a repository nobody has committed to.
  throw Object.assign(new Error(/(invalid reference: HEAD|not a valid object name: 'HEAD')$/m.test(r.reason) ? 'this repository has no commits yet' : r.reason), { branch: await git(repo, 'branch', '--show-current').then((h) => (h.ok ? h.stdout.trim() : '')) })
}

/** Brings back the folder of a worktree that is gone, on its own branch (ADR-160). Null: it is back. Else why not:
 *  'branch-gone' when the branch is gone too, or git's own reason. The branch name is checked as in `createWorktree`. */
export async function restoreWorktree(repo: string, wt: Worktree): Promise<null | { gone: boolean; reason: string }> {
  if (!BRANCH.test(wt.branch)) return { gone: false, reason: 'its branch name is not one Flisk Code makes' }
  // The record of the vanished folder would make git refuse the same branch.
  await git(repo, 'worktree', 'prune')
  if (!(await git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${wt.branch}^{commit}`)).ok) return { gone: true, reason: 'the branch is not in the repository' }
  const r = await git(repo, 'worktree', 'add', '--', wt.path, wt.branch)
  return r.ok ? null : { gone: false, reason: r.reason.slice(0, 300) }
}

/** The worktree as a saved thread names it, or null when it is not one this app could have made for THIS project (its
 *  own .claude/worktrees or its hash folder, not another project's): a thread file can be edited, and its path becomes
 *  the folder every tool works in. A folder that is gone is still returned; see `view`. */
export function trusted(repo: string, dataDir: string, v: unknown): Worktree | null {
  const o = (typeof v === 'object' && v !== null ? v : {}) as Partial<Worktree>
  if (typeof o.path !== 'string' || typeof o.branch !== 'string' || typeof o.base !== 'string' || !isAbsolute(o.path)) return null
  const real = existsSync(o.path) ? realpathSync(o.path) : resolve(o.path)
  const h = homes(repo, dataDir)
  if (![h.own, h.data].some((home) => real !== home && isInside(home, real))) return null
  return { path: real, branch: o.branch.slice(0, 200), base: o.base.slice(0, 200), ...(o.shared === true ? { shared: true } : {}) }
}

// What the page shows: the branch is read from the folder, at most every few seconds and never waited for.
const heads = new Map<string, { at: number; branch: string; detached: boolean; busy: boolean }>()
function live(path: string): { branch: string; detached: boolean } | undefined {
  const hit = heads.get(path) ?? { at: 0, branch: '', detached: false, busy: false }
  heads.set(path, hit)
  if (!hit.busy && Date.now() - hit.at > 3000) {
    hit.busy = true
    void (async () => {
      const r = await git(path, 'rev-parse', '--abbrev-ref', 'HEAD')
      if (r.ok && r.stdout.trim() !== 'HEAD') Object.assign(hit, { branch: r.stdout.trim(), detached: false })
      else if (r.ok || existsSync(path)) {
        const s = await git(path, 'rev-parse', '--short', 'HEAD')
        if (s.ok) Object.assign(hit, { branch: s.stdout.trim(), detached: true })
      }
    })().finally(() => { hit.at = Date.now(); hit.busy = false })
  }
  return hit.branch ? hit : undefined
}

export function view(wt: Worktree) {
  const missing = !existsSync(wt.path)
  const head = missing ? undefined : live(wt.path)
  return { path: wt.path, name: basename(wt.path), branch: head?.branch ?? wt.branch, ...(head?.detached ? { detached: true } : {}), base: wt.base, ...(missing ? { missing: true } : {}), ...(wt.shared ? { shared: true } : {}) }
}

// Ignored folders that a build brings back; any other ignored file (.env, local notes, data) may be the only copy.
const REBUILDABLE = new Set(['node_modules', 'dist', 'build', '.next', 'target', '__pycache__', '.cache'])
export const rebuildable = (entry: string) => entry.split('/').slice(0, entry.endsWith('/') ? undefined : -1).some((d) => REBUILDABLE.has(d))

// How many commits of the folder's HEAD and the task's branch no remote branch has. 0 when the repository has no remote
// (there is nowhere to push, and the branch stays). Undefined when git cannot say: the folder is then kept.
async function unpushed(repo: string, t: Worktree): Promise<number | undefined> {
  const remotes = await git(repo, 'remote')
  if (!remotes.ok) return undefined
  if (!remotes.stdout.trim()) return 0
  const branch = (await git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${t.branch}^{commit}`)).ok ? [`refs/heads/${t.branch}`] : []
  const r = await git(t.path, 'rev-list', '--count', 'HEAD', ...branch, '--not', '--remotes')
  return r.ok ? Number(r.stdout.trim()) : undefined
}

// Whether what `tip` holds is already in the default branch (merged, squashed or rebased), or was merged at that very
// commit by a pull request of `branch` (ADR-179). The default branch is fetched first: a squash merge is seldom local yet.
async function delivered(repo: string, branch: string, tip: string, gh: string): Promise<boolean> {
  const { base } = await freshBase(repo)
  const fork = await git(repo, 'merge-base', base, tip)
  if (fork.ok) {
    const [from, tree] = [fork.stdout.trim(), (await git(repo, 'rev-parse', `${tip}^{tree}`))]
    // `git cherry` marks a commit "-" when the default branch has one with the same change.
    const has = async (rev: string) => { const r = await git(repo, 'cherry', base, rev); return r.ok && !/^\+/m.test(r.stdout) }
    if (await has(tip)) return true
    const who = { GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x' }
    const squash = tree.ok ? await runGit(repo, [...GUARD, 'commit-tree', tree.stdout.trim(), '-p', from, '-m', 'squash'], 20_000, who) : tree
    if (squash.ok && (await has(squash.stdout.trim()))) return true
  }
  const prs = await run(gh, ['pr', 'list', '--head', branch, '--state', 'merged', '--limit', '10', '--json', 'headRefOid'], repo)
  try { return (JSON.parse(prs ?? '[]') as { headRefOid?: string }[]).some((p) => p.headRefOid === tip) } catch { return false }
}

export interface Kept { dirty: number; ignored?: string[]; /** Commits that only this computer has. They stay on the branch. */ unpushed?: number; branch?: string }

/** Takes the worktree away: null when it is gone, else why not. A folder with uncommitted work, with ignored files that
 *  are not plainly rebuildable (`ignored`: a few names) or with commits no remote has is kept unless `force`. The branch
 *  stays in the repository. Commits that no branch holds would be lost, so those keep the folder even then. */
export async function removeWorktree(repo: string, dataDir: string, wt: Worktree, force: boolean, gh = 'gh'): Promise<null | Kept | { error: string }> {
  const t = trusted(repo, dataDir, wt)
  if (!t || t.path === realpathOfExisting(repo)) return { error: 'This is not a worktree Flisk Code made, so it is not removed.' }
  if (existsSync(t.path)) {
    const n = await unpushed(repo, t)
    if (n === undefined) return { error: 'Could not check the worktree for commits that are not on a remote, so it is kept.' }
    if (n) {
      const loose = await git(t.path, 'rev-list', '--count', 'HEAD', '--not', '--branches', '--remotes')
      if (!loose.ok || Number(loose.stdout.trim())) return { error: 'Its worktree has commits that are on no branch, so removing it would lose them. Make a branch there first; the worktree is kept.' }
    }
    if (!force) {
      const tip = n ? await git(t.path, 'rev-parse', 'HEAD') : undefined
      const alone = n && !(tip?.ok && (await delivered(repo, t.branch, tip.stdout.trim(), gh))) ? { unpushed: n, branch: t.branch } : {}
      const s = await git(t.path, 'status', '--porcelain', '--ignored=matching', '--untracked-files=all')
      if (!s.ok) return { error: `Could not check the worktree for uncommitted changes: ${s.reason}` }
      const rows = s.stdout.split('\n').filter(Boolean)
      const ignored = rows.filter((r) => r.startsWith('!! ')).map((r) => r.slice(3)).filter((p) => !rebuildable(p))
      const dirty = rows.filter((r) => !r.startsWith('!! ')).length + ignored.length
      if (dirty || alone.unpushed) return { dirty, ...(ignored.length ? { ignored: ignored.slice(0, 5) } : {}), ...alone }
    }
    const r = await git(repo, 'worktree', 'remove', ...(force ? ['--force'] : []), '--', t.path)
    if (!r.ok) return { error: r.reason }
  }
  await git(repo, 'worktree', 'prune')
  return null
}

/** Opens the folder in the system's file manager. Only ever a path from `trusted`. */
export function openFolder(path: string): void {
  const platform = desktopPlatform()
  let wslPath: string | null = null
  if (platform === 'wsl') {
    const result = spawnSync(bin('wslpath'), ['-w', path], { encoding: 'utf8', timeout: 5_000, stdio: ['ignore', 'pipe', 'ignore'] })
    if (result.status !== 0) return
    // Remove only the output's line ending; spaces may be part of the folder name.
    wslPath = result.stdout.replace(/\r?\n$/, '')
  }
  const cmd = folderCommand(platform, path, wslPath, process.env.SystemRoot)
  if (!cmd) return
  const child = spawn(bin(cmd[0]!), cmd.slice(1), { stdio: 'ignore', detached: true, windowsHide: true })
  child.on('error', () => {})
  child.unref()
}
