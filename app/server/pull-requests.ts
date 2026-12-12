// Pull requests of a task, for the PR icon in the task list and the task details. The task's branch is its own worktree's, else the project's
// current branch (tasks without a worktree share the project's checkout): `gh pr list --head <branch>` finds its pull requests. Pull
// request links the task itself printed are looked up with `gh pr view`. Answers come from a cache and are filled in
// the background, so a request never waits on gh; the page asks again every few seconds. A missing or logged-out gh
// fails quietly: links the task printed still show, without a state. The agent can write in a task's worktree, which
// shares .git/config with the project, so git here runs with the git panel's GUARD config and gh gets it as environment.
import { spawn } from 'node:child_process'
import { childEnv } from '../../packages/core/src/env'
import { GUARD, GUARD_ENV, runGit } from '../../packages/core/src/git'

export interface PullRequest {
  url: string
  number?: number
  state?: 'open' | 'merged' | 'closed'
  title?: string
  /** The checkout branch this was found by (`gh pr list --head`); absent for links the task printed. */
  branch?: string
  /** Found by the branch of the task's own worktree, so it is this task's. */
  own?: boolean
}

const PR_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g
const PR_ONE = new RegExp(`^${PR_URL.source}$`)
const FIELDS = 'url,number,state,title'
const TRUNK = new Set(['main', 'master', 'HEAD', ''])

export function run(bin: string, args: string[], cwd: string): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const child = spawn(bin, args, { cwd, env: { ...childEnv(process.env), ...GUARD_ENV }, stdio: ['ignore', 'pipe', 'ignore'], timeout: 8000 })
      let out = ''
      child.stdout.on('data', (d) => { if (out.length < 200_000) out += d })
      child.on('error', () => resolve(null))
      child.on('close', (code) => resolve(code === 0 ? out : null))
    } catch {
      resolve(null)
    }
  })
}

function parse(v: unknown): PullRequest | null {
  const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>
  if (typeof o.url !== 'string' || !PR_ONE.test(o.url)) return null
  const state = typeof o.state === 'string' ? o.state.toLowerCase() : ''
  return {
    url: o.url,
    ...(typeof o.number === 'number' ? { number: o.number } : {}),
    ...(state === 'open' || state === 'merged' || state === 'closed' ? { state } : {}),
    ...(typeof o.title === 'string' ? { title: o.title.slice(0, 200) } : {}),
  }
}

export function createPullRequests(o: { repo: string; gh?: string; ttlMs?: number }) {
  const gh = o.gh ?? 'gh'
  const ttl = o.ttlMs ?? 60_000
  const cache = new Map<string, { at: number; value: PullRequest[]; busy: boolean }>()
  const seen = new Map<string, { n: number; urls: string[] }>() // per task: links printed so far

  // The cached answer. A stale or missing one starts a refresh; a failure keeps the old answer.
  function cached(key: string, load: () => Promise<PullRequest[] | null>): PullRequest[] {
    const hit = cache.get(key) ?? { at: 0, value: [], busy: false }
    cache.set(key, hit)
    if (!hit.busy && Date.now() - hit.at > ttl) {
      hit.busy = true
      void load().then((v) => { if (v) hit.value = v }).catch(() => {}).finally(() => { hit.at = Date.now(); hit.busy = false })
    }
    return hit.value
  }
  const list = (out: string | null) => (out === null ? null : (JSON.parse(out) as unknown[]).map(parse).filter((p): p is PullRequest => p !== null))

  // The branch checked out in `dir`: the project's, or a task's own worktree.
  function branch(dir: string): string {
    const b = cached(`branch:${dir}`, async () => {
      const r = await runGit(dir, [...GUARD, 'rev-parse', '--abbrev-ref', 'HEAD'], 8000)
      return r.ok ? [{ url: `branch:${r.stdout.trim()}` }] : null
    })[0]?.url.slice(7) ?? ''
    return TRUNK.has(b) ? '' : b
  }

  return {
    /** The pull requests of a task: those of the project's branch and the links the task printed. */
    for(taskId: string, messages: readonly { role: string; content: string; detail?: string }[], dir = o.repo): PullRequest[] {
      let s = seen.get(taskId)
      // A command's output (`gh pr create` prints the link) is kept in `detail`, added to its row when it ends, so the key counts it too.
      const n = messages.reduce((a, m) => a + 1 + (m.detail?.length ?? 0), 0)
      if (!s || s.n !== n) {
        const urls = new Set<string>()
        for (const m of messages) if (m.role !== 'user') for (const u of `${m.content}\n${m.detail ?? ''}`.match(PR_URL) ?? []) urls.add(u)
        s = { n, urls: [...urls].slice(-10) }
        seen.set(taskId, s)
      }
      const b = branch(dir)
      const found = b ? cached(`head:${dir}:${b}`, async () => list(await run(gh, ['pr', 'list', '--head', b, '--state', 'all', '--limit', '5', '--json', FIELDS], dir))) : []
      const out = new Map<string, PullRequest>()
      for (const p of found) out.set(p.url, { ...p, branch: b, ...(dir !== o.repo ? { own: true } : {}) })
      for (const url of s.urls) {
        const [p] = cached(`url:${url}`, async () => list(`[${(await run(gh, ['pr', 'view', url, '--json', FIELDS], o.repo)) ?? 'null'}]`))
        if (!out.has(url)) out.set(url, p ?? { url, number: Number(url.split('/').pop()) })
      }
      return [...out.values()]
    },
  }
}
