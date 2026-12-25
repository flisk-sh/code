// Babysit PRs (ADR-156): watches a task's own open pull requests, and starts a fix turn on the task when a check fails, the PR
// conflicts with its base, or a review thread is open. Kept in <dataDir>/babysit.json. The routines timer calls tick() under its
// process lock (ADR-144); nothing runs while the app is closed. A check is one gh call and never writes.
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { readState, writeAtomic } from '../../packages/core/src/journal'
import { run, type PullRequest } from './pull-requests'

export type WatchState = 'planned' | 'waiting' | 'checking' | 'fixing' | 'green' | 'needs-you' | 'done'
export interface Watch {
  id: string; task: string; url: string; number: number
  title?: string
  project?: string
  days: 1 | 3 | 7
  /** When the pull request was opened (ms). */
  openedAt: number
  addedAt: number; state: WatchState
  /** Plain words: the latest finding, why it needs the person, or merged / closed / time limit. */
  why?: string
  /** When the next check is due (ms). */
  next: number | null
  /** Backoff index. */
  step: number
  /** Problem keys already given to a fix turn (the last 20). */
  seen: string[]
  fixes: number
}

export interface BabysitPr {
  state: 'OPEN' | 'MERGED' | 'CLOSED'
  headRefOid: string; headRefName: string; baseRefName: string
  mergeable: string; createdAt: number; title: string
  /** A next page of checks or threads was not read. */
  more?: boolean
  /** A check run has status and conclusion; a status context has state. */
  checks: { name: string; status?: string; conclusion?: string; state?: string }[]
  threads: { isResolved: boolean; isOutdated: boolean; author: string; body: string; path: string; line: number | null }[]
}

export interface BabysitDeps {
  dataDir: string
  /** The task's pull requests as the page shows them, or null for an unknown task. */
  prsOf: (task: string) => readonly PullRequest[] | null | Promise<readonly PullRequest[] | null>
  /** One gh call: the pull request now, or null when gh could not read it. */
  view: (url: string) => Promise<BabysitPr | null>
  /** Starts a fix turn on the watch's task. `done` settles when the turn ends. */
  fix: (w: Watch, message: string) => Promise<{ error?: string; retry?: boolean; done?: Promise<{ error?: string; /** The task did not accept the message (busy, no key): ask again later. */ retry?: boolean }> }>
  projectRoot?: string
  now?: () => number
}

export const MAX_WATCHES = 30
const MIN = 60_000
const DAY = 86_400_000
const BAD = new Set(['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE', 'ERROR'])
const json = (v: unknown, status = 200) => Response.json(v, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } })

/** Minutes between checks: 3, 6, 12, 24, 48, then 60. */
export const delay = (step: number) => Math.min(3 * 2 ** step, 60) * MIN

/** What a check found. Pure: the same pull request and `seen` always give the same answer. */
export function assess(pr: BabysitPr, seen: readonly string[], at = Date.now()): { verdict: 'merged' | 'closed' | 'fix' | 'needs-you' | 'pending' | 'green'; problems: string[]; key: string } {
  const problems: string[] = []
  let pending = false
  for (const c of pr.checks) {
    if (BAD.has(c.conclusion ?? c.state ?? '')) problems.push(`check "${c.name}" failed`)
    else pending ||= c.state ? c.state === 'PENDING' || c.state === 'EXPECTED' : c.status !== 'COMPLETED' || c.conclusion === 'ACTION_REQUIRED' || c.conclusion === 'STALE' || c.conclusion === 'CANCELLED'
  }
  // Nothing read yet: GitHub is still working out the merge, has not started checks, or there is more than one page.
  pending ||= pr.mergeable === 'UNKNOWN' || !!pr.more || (pr.checks.length === 0 && at - pr.createdAt < 10 * MIN)
  if (pr.mergeable === 'CONFLICTING') problems.push(`merge conflict with ${pr.baseRefName}`)
  for (const t of pr.threads) if (!t.isResolved && !t.isOutdated) problems.push(`review thread at ${t.path}:${t.line ?? '?'} by ${t.author}: ${flat(t.body).slice(0, 300)}`)
  const key = [pr.headRefOid, ...problems].join('|')
  const verdict = pr.state === 'MERGED' ? 'merged' : pr.state === 'CLOSED' ? 'closed' : problems.length ? (seen.includes(key) ? 'needs-you' : 'fix') : pending ? 'pending' : 'green'
  return { verdict, problems, key }
}

const flat = (text: string) => text.replace(/\s+/g, ' ').trim()

const QUERY = `query($o:String!,$n:String!,$p:Int!){repository(owner:$o,name:$n){pullRequest(number:$p){state headRefOid headRefName baseRefName mergeable createdAt title
commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){pageInfo{hasNextPage} nodes{__typename ... on CheckRun{name status conclusion} ... on StatusContext{context state}}}}}}}
reviewThreads(first:50){pageInfo{hasNextPage} nodes{isResolved isOutdated comments(first:1){nodes{author{login} body path line}}}}}}}`

/** The pull request from one `gh api graphql` call, or null when gh failed or the answer is not what was asked. */
export async function ghView(url: string, gh = 'gh', cwd = process.cwd()): Promise<BabysitPr | null> {
  // Only a pull request of the task gets here, so its host is one that createPullRequests accepted.
  const m = /^https:\/\/[\w.-]+\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)$/.exec(url)
  const out = m && (await run(gh, ['api', 'graphql', ...(url.startsWith('https://github.com/') ? [] : ['--hostname', new URL(url).host]), '-f', `query=${QUERY}`, '-f', `o=${m[1]}`, '-f', `n=${m[2]}`, '-F', `p=${m[3]}`], cwd))
  try {
    return parseView(JSON.parse(out || 'null'))
  } catch {
    return null
  }
}

/** A BabysitPr from the graphql answer, or null when it is not a pull request. */
export function parseView(data: any): BabysitPr | null {
  const p = data?.data?.repository?.pullRequest
  if (!p) return null
  const rollup = p.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts
  return {
    state: p.state, headRefOid: p.headRefOid, headRefName: p.headRefName, baseRefName: p.baseRefName, mergeable: p.mergeable, createdAt: Date.parse(p.createdAt), title: String(p.title ?? '').slice(0, 200),
    more: !!(rollup?.pageInfo?.hasNextPage || p.reviewThreads?.pageInfo?.hasNextPage),
    checks: (rollup?.nodes ?? []).map((c: any) => (c.__typename === 'CheckRun' ? { name: c.name, status: c.status, conclusion: c.conclusion } : { name: c.context, state: c.state })),
    threads: (p.reviewThreads?.nodes ?? []).map((t: any) => {
      const c = t.comments?.nodes?.[0]
      return { isResolved: !!t.isResolved, isOutdated: !!t.isOutdated, author: c?.author?.login ?? 'someone', body: c?.body ?? '', path: c?.path ?? '', line: c?.line ?? null }
    }),
  }
}

function message(w: Watch, pr: BabysitPr, problems: string[]): string {
  return [
    `Babysit: pull request ${w.url} (branch ${flat(pr.headRefName)}, base ${flat(pr.baseRefName)}) needs work:`,
    ...problems.map((p) => `- ${p}`),
    'Read each failing job with `gh run view <id> --log-failed` and tell whose failure it is: this PR, the base branch, or a transient GitHub error (then `gh run rerun <id> --failed`).',
    `Merge ${flat(pr.baseRefName)} into the branch; never rebase or force-push. Fix or answer each review comment, reply on its thread and resolve it.`,
    `Run the checks for the files you touched, commit, and push to ${flat(pr.headRefName)} only. Never merge the PR.`,
  ].join('\n')
}

export function createBabysit(deps: BabysitDeps) {
  const path = join(deps.dataDir, 'babysit.json')
  const now = deps.now ?? Date.now
  let watches = readState(path, (v: { watches?: Watch[] } | null) => (Array.isArray(v?.watches) ? v.watches.filter((w) => typeof w?.id === 'string' && typeof w.task === 'string' && typeof w.url === 'string') : undefined)) ?? []
  // A check or a fix turn that was running when the app closed is checked again.
  for (const w of watches) if (w.state === 'checking' || w.state === 'fixing') { w.state = 'waiting'; w.next = now() }
  const save = (): boolean => {
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      writeAtomic(path, JSON.stringify({ watches }), 0o600)
      return true
    } catch {
      return false
    }
  }
  const saved = (res: Response) => (save() ? res : json({ error: 'Could not save: the folder is not writable.' }, 500))
  // An old pull request gets its whole time from when the watch started.
  const until = (w: Watch) => Math.max(w.openedAt, w.addedAt) + w.days * DAY
  // Green is not the end: main moves, so a green PR is looked at again, hourly, until it is merged, closed or past the time limit.
  const live = (w: Watch) => w.state !== 'done'
  const here = (w: Watch) => w.project === deps.projectRoot
  const find = (id: string) => watches.find((w) => w.id === id)

  function view(w: Watch) {
    const plan: number[] = []
    let t = w.next ?? Math.max(w.openedAt + 3 * MIN, now())
    for (let s = w.step; live(w) && plan.length < 6 && t <= until(w); s++, t += delay(s - 1)) plan.push(t)
    return { ...w, until: until(w), plan }
  }

  /** The next check after one that found nothing to do: later and later. */
  const later = (w: Watch, state: WatchState, why?: string) => {
    w.state = state
    w.why = why
    w.next = now() + delay(w.step++)
  }

  async function check(w: Watch): Promise<void> {
    try {
      if (now() > until(w)) { w.state = 'done'; w.why = 'time limit'; w.next = null; return }
      if (!(await deps.prsOf(w.task))) { w.state = 'done'; w.why = 'task gone'; w.next = null; return }
      w.state = 'checking'
      const pr = await deps.view(w.url).catch(() => null)
      if (!find(w.id)) return
      if (!pr) return later(w, 'waiting', 'Could not read the pull request with gh. Trying again later.')
      const { verdict, problems, key } = assess(pr, w.seen, now())
      if (verdict === 'merged' || verdict === 'closed') { w.state = 'done'; w.why = verdict; w.next = null }
      else if (verdict === 'green') { w.state = 'green'; w.why = undefined; w.step = 5; w.next = now() + delay(5) }
      else if (verdict === 'pending') later(w, 'waiting')
      else if (verdict === 'needs-you') later(w, 'needs-you', `The same problem is still there after a fix turn: ${problems[0]}`)
      else if (w.fixes >= 5) later(w, 'needs-you', 'Stopped after 5 fix turns. Look at it yourself.')
      else await fix(w, pr, problems, key)
    } catch {
      later(w, 'waiting', 'The check failed unexpectedly. Trying again later.')
    } finally {
      if (find(w.id)) save()
    }
  }

  async function fix(w: Watch, pr: BabysitPr, problems: string[], key: string): Promise<void> {
    w.state = 'fixing'
    w.next = null
    const out = await deps.fix(w, message(w, pr, problems)).catch(() => ({ error: 'The fix turn could not be started.' }))
    if (out.error) return later(w, 'needs-you', out.error)
    if (out.retry) { w.state = 'waiting'; w.next = now() + 3 * MIN; return }
    w.seen = [...w.seen, key].slice(-20)
    w.fixes++
    w.why = problems[0]
    const ended = (end: { error?: string; retry?: boolean }) => {
      if (!find(w.id)) return
      // Refused or cut off by a limit: no fix ran. Ask again later and later.
      if (end.retry) { w.seen = w.seen.filter((k) => k !== key); w.fixes-- }
      else w.step = 0
      w.next = now() + (end.retry ? delay(w.step++) : 3 * MIN)
      w.state = end.error && !end.retry ? 'needs-you' : 'waiting'
      w.why = end.error ?? w.why
      save()
    }
    if (out.done) void out.done.then(ended, () => ended({ error: 'The fix turn could not be sent.' }))
    else ended({})
  }

  /** Checks what is due, at most 3. Called by the routines timer once it holds the process lock. */
  function tick(): Promise<unknown> {
    const at = now()
    const due = watches.filter((w) => (w.state === 'waiting' || w.state === 'needs-you' || w.state === 'green') && w.next !== null && w.next <= at && here(w))
    return Promise.all(due.slice(0, 3).map(check))
  }

  async function propose(body: Record<string, unknown>): Promise<Response> {
    const days = body.days === undefined ? 7 : body.days
    if (typeof body.task !== 'string' || (days !== 1 && days !== 3 && days !== 7)) return json({ error: 'task must be text and days 1, 3 or 7' }, 400)
    const prs = await deps.prsOf(body.task)
    if (!prs) return json({ error: 'unknown task' }, 404)
    const open = prs.filter((p) => p.state === 'open')
    const urls = body.urls as unknown[] | undefined
    if (urls !== undefined && (!Array.isArray(urls) || urls.some((u) => !open.some((p) => p.url === u)))) return json({ error: 'urls must be open pull requests of this task' }, 400)
    const wanted = open.filter((p) => !Array.isArray(urls) || urls.includes(p.url))
    const out: Watch[] = []
    const added: Watch[] = []
    for (const p of wanted) {
      const have = watches.find((w) => live(w) && w.task === body.task && w.url === p.url)
      if (have) { out.push(have); continue }
      if (watches.filter(live).length + added.length >= MAX_WATCHES) return json({ error: `At most ${MAX_WATCHES} pull requests are watched. Remove one first.` }, 409)
      const pr = await deps.view(p.url).catch(() => null)
      if (!pr) return json({ error: `Could not read ${p.url} with gh. Is gh installed and signed in?` }, 502)
      if (pr.state !== 'OPEN') continue
      const w: Watch = { id: randomUUID(), task: body.task, url: p.url, number: Number(p.url.split('/').pop()), ...(pr.title ? { title: pr.title } : {}), ...(deps.projectRoot ? { project: deps.projectRoot } : {}), days, openedAt: pr.createdAt, addedAt: now(), state: 'planned', next: null, step: 0, seen: [], fixes: 0 }
      added.push(w)
      out.push(w)
    }
    watches = [...watches.filter((x) => !added.some((a) => a.task === x.task && a.url === x.url)), ...added]
    return saved(json({ watches: out.map(view) }, 201))
  }

  /** Null for paths this does not own, so the caller can fall through. */
  async function handle(req: Request): Promise<Response | null> {
    const { pathname } = new URL(req.url)
    const one = /^\/api\/babysit\/([\w-]{1,64})$/.exec(pathname)
    if (pathname !== '/api/babysit' && !one) return null
    try {
      if (!one) {
        if (req.method === 'GET') return json({ watches: watches.filter(here).map(view) })
        if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405)
        return await propose(((await req.json()) ?? {}) as Record<string, unknown>)
      }
      const w = find(one[1]!)
      if (!w || !here(w)) return json({ error: 'unknown watch' }, 404)
      if (req.method === 'DELETE') { watches = watches.filter((x) => x !== w); return saved(json({ ok: true })) }
      if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405)
      const body = ((await req.json()) ?? {}) as Record<string, unknown>
      if (body.days !== undefined && body.days !== 1 && body.days !== 3 && body.days !== 7) return json({ error: 'days must be 1, 3 or 7' }, 400)
      if (body.start === true && w.state !== 'planned') return json({ error: 'This watch was already started.' }, 409)
      if (body.days !== undefined) w.days = body.days
      if (body.start === true) { w.state = 'waiting'; w.next = Math.max(w.openedAt + 3 * MIN, now()); w.step = 0; w.addedAt = now() }
      return saved(json(view(w)))
    } catch {
      return json({ error: 'bad request' }, 400)
    }
  }

  return { handle, tick }
}
