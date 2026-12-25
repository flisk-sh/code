// Factory's decisions (ADR-158), all pure: what may be merged, what waits for the person, when a run stops, which issue
// is next, when a new check may block, and what a task's reply says. Nothing here reads a file, a clock or a network.

import { heldAs } from '../../../packages/core/src/path-class'
import type { Reviews } from '../pull-request-read'

export interface Check { name: string; app?: string; status?: string; conclusion?: string; state?: string }
export interface CheckName { name: string; app?: string }
export interface Change { status: string; path: string; /** Lines the change takes out, and lines it adds that skip a test. */ removed: number; skips: number; /** Removed lines that are a test, it, describe, expect or assert line. Missing means weak. */ weak?: number; /** Its own diff was too large to read: it is never hidden, and always needs a click. */ unread?: boolean }
export type Result = 'pass' | 'fail' | 'inconclusive'
export interface Predicate { id: string; argv: string[] }
export interface Verdict { head: string; patchId: string; pass: boolean; why: string; /** What it found for each review thread the owner said it fixed. */ threads?: Record<string, { answered: boolean; why: string; /** It was shown the thread whole. */ whole?: boolean }> }
/** An unresolved or resolved review thread. `key` changes when anything in it does, so an answer covers only what was read. */
export interface Thread { id: string; key: string; isResolved: boolean; path: string; line: number | null; /** Every comment in it was read and was written by a bot. */ bot: boolean; /** Each comment read is a bot's or a repository member's, so a task may read it. */ trusted: boolean; comments: { author: string; body: string }[] }
/** The owner's answer to a thread: fixed by a commit, or declined with a reason. `at` is the commit it was asked about. */
export interface Answer { id: string; fixed: boolean; why: string; at: string; /** The owner was shown the thread whole. */ whole: boolean }

export interface GateFacts {
  pr: { state: 'OPEN' | 'MERGED' | 'CLOSED'; head: string; draft: boolean; mergeable: string; more: boolean; checks: Check[]; threads: { isResolved: boolean; key?: string; path?: string }[]; reviews?: Reviews }
  /** By thread key. */
  answers?: Record<string, { fixed: boolean }>
  /** The commit the app pushed. */
  pushed: string
  behind: boolean
  required: CheckName[]
  optional: string[]
  changed: Change[]
  /** The paths the item declared it would touch. */
  files: string[]
  predicates: Predicate[]
  /** The project's own globs from .flisk/protected on the base branch. */
  guarded?: string[]
  results: Result[]
  verdict?: Verdict
  patchId: string
  /** The patch-id the person approved on a card. */
  clicked?: string
  co: boolean
  /** The check "gel / GEL guards" is green on the pushed commit. */
  gel?: boolean
  /** Factory opened the pull request as a draft and no person has taken that over. */
  madeDraft?: boolean
  /** Somebody else's commits are on the branch: the app took them in, and the person looks before a merge. */
  foreign?: boolean
  /** Milliseconds since the head was pushed. */
  age: number
}

export interface Gate { do: 'merged' | 'merge' | 'ready' | 'wait' | 'update' | 'fix' | 'answer' | 'verify' | 'settle' | 'changes' | 'review' | 'person' | 'stuck'; why: string }

/** Failures that come from outside the change. No check in the repository could make one impossible (no ratchet). */
export const EXTERNAL: ReadonlySet<string> = new Set(['a review thread is open', 'a review thread is not answered', 'it conflicts with its base'])
/** An item's own predicate is already the check that caught it: failing it means the work is not done. */
export const noRatchet = (cls: string): boolean => EXTERNAL.has(cls) || cls.startsWith('predicate ')

export const SILENT_CHECK_MS = 60 * 60_000
/** A check that runs longer than this hangs: GitHub ends its own jobs after six hours. */
export const HUNG_CHECK_MS = 7 * 60 * 60_000
/** Updates of one pull request from its base before the person is told that the base moves faster than the checks. */
export const MAX_UPDATES = 3
const RED = new Set(['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE', 'ERROR'])

/** How a check stands. `other` ended without being green or red. */
export const outcome = (c: Check): 'green' | 'red' | 'running' | 'other' => {
  const done = c.state ?? (c.status === 'COMPLETED' ? c.conclusion : undefined)
  if (done === 'SUCCESS') return 'green'
  if (RED.has(done ?? '')) return 'red'
  return done === undefined || done === 'PENDING' || done === 'EXPECTED' ? 'running' : 'other'
}

export const CLOSED = 'the pull request was closed without a merge: redo it on a new pull request, or drop it'
export const NEEDS_REVIEW = 'waiting for an approving review'
/** Somebody's last word on the pull request is "Request changes", or GitHub counts one that was not read. */
export const asksChanges = (r?: Reviews): boolean => !!r && (r.asks.length > 0 || r.decision === 'CHANGES_REQUESTED')

/** Every condition of ADR-158 point 7. Failures first; the person is asked only when nothing else is left. */
export function mergeGate(f: GateFacts): Gate {
  const no = (act: Gate['do'], why: string): Gate => ({ do: act, why })
  const late = (why: string) => no(f.age > SILENT_CHECK_MS ? 'stuck' : 'wait', why)
  const { pr } = f
  if (pr.state === 'MERGED') return no('merged', 'merged')
  if (pr.state === 'CLOSED') return no('stuck', CLOSED)
  if (pr.head !== f.pushed) return late('the pull request is not at the commit Factory pushed')
  if (pr.mergeable === 'CONFLICTING') return no('fix', 'it conflicts with its base')

  const waiting: string[] = []
  // Reported and still going: that is waiting, however long it takes.
  let running = ''
  if (pr.more) waiting.push('not every check and review thread could be read')
  if (!pr.checks.length) waiting.push('no check has reported')
  for (const r of f.required) if (!pr.checks.some((c) => c.name === r.name && (!r.app || c.app === r.app))) waiting.push(`required check "${r.name}" has not reported`)
  for (const c of pr.checks) {
    const got = outcome(c)
    const optional = f.optional.includes(c.name) && !f.required.some((r) => r.name === c.name)
    if (got === 'red') return no('fix', `check "${c.name}" failed`)
    if (got === 'running') running ||= `check "${c.name}" is running`
    // GitHub counts skipped and neutral as passing; cancelled is fine only for a check nothing requires.
    else if (got === 'other' && !(/^(SKIPPED|NEUTRAL)$/.test(c.conclusion ?? '') || (f.optional.includes(c.name) && optional))) waiting.push(`check "${c.name}" ended ${c.conclusion ?? c.state}, which is not green`)
  }
  const open = pr.threads.filter((t) => !t.isResolved)
  const answer = (t: { key?: string }) => f.answers?.[t.key ?? '']
  if (open.some((t) => !answer(t))) return no('answer', 'a review thread is open')
  if (f.results.includes('fail')) return no('fix', `predicate ${f.predicates[f.results.indexOf('fail')]?.id} fails`)
  if (f.results.length < f.predicates.length || f.results.includes('inconclusive')) return running ? no('wait', running) : late('a predicate could not be decided')
  if (running) return no('wait', running)
  if (waiting.length) return late(waiting[0]!)
  if (asksChanges(pr.reviews)) return no('changes', `${pr.reviews!.asks.map((a) => a.author).join(' and ') || 'a reviewer'} asked for changes in a review`)
  // While it waits for a reviewer it is not updated each time the base moves.
  const unreviewed = pr.reviews?.decision === 'REVIEW_REQUIRED' && !pr.draft
  if (f.behind && !unreviewed) return no('update', 'the base moved')
  if (pr.mergeable !== 'MERGEABLE') return late('GitHub has not worked out whether it can merge')

  const v = f.verdict
  const claimed = open.filter((t) => answer(t)!.fixed)
  if (!v || (v.head !== pr.head && v.patchId !== f.patchId) || claimed.some((t) => !v.threads?.[t.key!])) return no('verify', 'no verifier verdict covers this commit')
  const unmet = claimed.find((t) => !v.threads![t.key!]!.answered)
  if (unmet) return no('fix', `a review thread is not answered: ${unmet.path}: ${v.threads![unmet.key!]!.why}`)
  if (!v.pass) return no('fix', `the verifier refused it: ${v.why}`)
  if (open.length) return no('settle', 'a review thread waits to be resolved')

  // A draft Factory made is lifted once the verifier passed this very commit and patch; a person's draft is never.
  const ours = pr.draft && f.madeDraft === true
  if (ours && (v.head !== pr.head || v.patchId !== f.patchId)) return no('verify', 'no verifier verdict covers this commit')
  const held = [...needsPerson(f.changed, f.files, f.predicates, f.guarded), ...(pr.draft && !ours ? ['it is a draft'] : []), ...(f.co ? ['Co-Factory asks before every merge'] : []), ...(f.foreign ? ['somebody else pushed commits to it'] : [])]
  if (held.length && f.clicked !== f.patchId) {
    const onlyChange = (!pr.draft || ours) && !f.co && !f.foreign && f.gel === true && gelCovers(f.changed, f.files, f.predicates, f.guarded)
    return onlyChange ? (ours ? no('ready', 'the verifier passed this commit, so Factory takes the draft off') : unreviewed ? no('review', NEEDS_REVIEW) : no('merge', GEL_PROOF)) : no('person', held.join('; '))
  }
  if (ours) return no('ready', 'the verifier passed this commit, so Factory takes the draft off')
  return unreviewed ? no('review', NEEDS_REVIEW) : no('merge', 'every check is green')
}

export const GEL_PROOF = 'GEL proved the change is tested'
const FACTORY_DIR = 'app/server/factory/'

const EDITED_TEST = 'removes or changes existing test lines'

/** Whether one change's only reasons for the person are ones GEL's proof answers. */
function gelAnswers(c: Change, files: readonly string[], predicates: readonly Predicate[], guarded: readonly string[]): boolean {
  const why = needsPerson([c], files, predicates, guarded)
  if (!why.length) return true
  if (c.unread || why.length > 1) return false
  if (heldAs(c.path, guarded)) return c.path.startsWith(FACTORY_DIR)
  return TEST_FILE.test(c.path) && c.status !== 'A' && c.skips === 0 && why[0]?.endsWith(EDITED_TEST) === true
}

/** Every reason for the person is an edited existing test file or a protected file under app/server/factory, and no test file loses a test or assertion line. */
export function gelCovers(changed: readonly Change[], files: readonly string[], predicates: readonly Predicate[], guarded: readonly string[] = []): boolean {
  if (!changed.length || changed.some((c) => TEST_FILE.test(c.path) && (c.weak ?? 1) > 0)) return false
  return changed.every((c) => gelAnswers(c, files, predicates, guarded))
}

/** Test files of JS/TS, Swift, Go, Python, Ruby, Java/Kotlin, C# and PHP. */
export const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)(tests?|__tests__|spec)\/|(^|\/)[^/]*\.Tests?\/|Tests?\.(swift|java|kt|cs|php)$|_test\.(go|py|rb|exs?)$|(^|\/)test_[^/]*\.py$|_spec\.rb$|Specs?\.(cs|kt)$/

/** An added line that switches a test off: JS/TS, Swift, Python, Go, JUnit, RSpec and xUnit/NUnit forms. */
export const TEST_SKIP = /^\+\s*skip\b|^\+.*(\b(?:test|it|describe)\.(?:skip|skipIf|todo|only)\b|\b(?:xit|xdescribe|xtest|fit|fdescribe|pending)\s*\(|XCTSkip|@(?:pytest\.mark\.(?:skip|skipif|xfail)|unittest\.(?:skip|skipIf|skipUnless|expectedFailure)|Disabled|Ignore)\b|\bpytest\.(?:skip|xfail)\s*\(|\bself\.skipTest\s*\(|\bt\.Skip(?:f|Now)?\s*\(|\[(?:Fact|Theory)\s*\([^\])]*Skip\s*=|\[Ignore\b|\bAssume\.\w+\(|\bmarkTestSkipped\s*\()/

export function inPaths(path: string, files: readonly string[]): boolean {
  return files.some((f) => path === f || path.startsWith(f.replace(/\/?$/, '/')) || (f.includes('*') && new RegExp(`^${f.replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/\*\*\/?|\*/g, (m) => (m === '*' ? '[^/]*' : '.*'))}$`).test(path)))
}

/** Programs that read the files they are given and never run them. */
const READERS = new Set(['test', '[', 'grep', 'egrep', 'fgrep', 'rg', 'cat', 'diff', 'cmp', 'wc', 'jq', 'head', 'tail', 'ls', 'stat', 'file', 'sort', 'uniq', 'cut'])
/** The predicate that runs this file, if any. Anything but a known reader counts as running every file it names, and so does a reader that takes its pattern or program from a file. */
function runBy(path: string, predicates: readonly Predicate[]): Predicate | undefined {
  return predicates.find(({ argv }) => {
    const reads = READERS.has(argv[0] ?? '') && !argv.some((a) => /^(-[a-zA-Z]*f|--(from-)?file(=.*)?)$/.test(a) && argv[0] !== 'test' && argv[0] !== '[')
    return (reads ? argv.slice(0, 1) : argv).some((a) => a.replace(/^\.\//, '') === path)
  })
}

/** Why a change may not merge without a click (ADR-158 points 7 and 8). */
export function needsPerson(changed: readonly Change[], files: readonly string[], predicates: readonly Predicate[], guarded: readonly string[] = []): string[] {
  const out: string[] = []
  if (!changed.length) out.push('the change could not be read')
  for (const c of changed) if (c.unread) out.push(`${c.path} was too large to read`)
  for (const c of changed) {
    const held = heldAs(c.path, guarded)
    if (held) out.push(`${c.path} is ${held}`)
    // Changing a file a check runs could weaken the check. A new one inside the item's paths is the item's own test.
    else if (runBy(c.path, predicates) && !(c.status === 'A' && inPaths(c.path, files))) out.push(`${c.path} is run by the check \`${runBy(c.path, predicates)!.argv.join(' ').slice(0, 200)}\``)
    else if (TEST_FILE.test(c.path) && c.status !== 'A' && c.removed > 0) out.push(`${c.path} ${EDITED_TEST}`)
    else if (c.skips > 0) out.push(`${c.path} adds a skipped test`)
    else if (!inPaths(c.path, files)) out.push(`${c.path} is outside the item's paths`)
  }
  return out.slice(0, 8)
}

export interface Limits { wallMs: number; tokens: number; openPrs: number; attempts: number; stallMs: number }
export const LIMITS: Limits = { wallMs: 3 * 86_400_000, tokens: 50_000_000, openPrs: 5, attempts: 3, stallMs: 24 * 3_600_000 }

/** Why a run must stop, or null. `quiet` is awake time since the last verified progress. */
export function overLimit(l: Limits, used: { wallMs: number; tokens: number; quietMs: number }): string | null {
  if (used.wallMs >= l.wallMs) return `the time limit of ${Math.round(l.wallMs / 86_400_000)} days is reached`
  if (used.tokens >= l.tokens) return `the token cap of ${l.tokens.toLocaleString('en-US')} is reached`
  return used.quietMs >= l.stallMs ? `no verified progress for ${Math.round(l.stallMs / 3_600_000)} hours` : null
}

export interface Issue { number: number; title: string; body: string; labels: string[]; createdAt: number }
export interface Rated { number: number; title: string; score: number; why: string[] }

/** Words that say "the open bugs" and name no subject. */
const GENERIC = new Set(['bugs', 'issue', 'issues', 'most', 'important', 'urgent', 'critical', 'priority', 'priorities', 'open', 'next', 'some', 'every', 'solve', 'resolve', 'fixes', 'please'])
const ASKS_ISSUES = /\b(bugs?|issues?|priorit\w*|urgent|critical|p[0-3])\b/i

/** Deterministic: the same issues, goal and time give the same order. An issue that shares no word with the goal is left out, unless the goal asks for bugs or issues and its labels say it is one. */
export function rateIssues(issues: readonly Issue[], goal: string, now: number): Rated[] {
  const words = [...new Set(goal.normalize('NFC').toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [])].filter((w) => !['make', 'work', 'with', 'that', 'this', 'from', 'flisk', 'should'].includes(w) && !GENERIC.has(w))
  const byLabel = ASKS_ISSUES.test(goal)
  return issues.map((i) => {
    const why: string[] = []
    let score = 0
    const add = (n: number, reason: string) => { score += n; why.push(`${reason} +${n}`) }
    const labels = i.labels.join(' ').toLowerCase()
    const text = `${i.title}\n${i.body}\n${labels}`.normalize('NFC').toLowerCase()
    const hits = words.filter((w) => text.includes(w.replace(/s$/, '')))
    if (hits.length) add(10 * Math.min(hits.length, 4), `mentions ${hits.slice(0, 4).join(', ')}`)
    const p = /\bp([0-3])\b/.exec(labels)
    if (p) add((4 - Number(p[1])) * 5, `label p${p[1]}`)
    const bug = /\bbug\b/.test(labels)
    if (bug) add(5, 'bug')
    if (/steps to reproduce|repro/.test(text)) add(4, 'has a reproduction')
    if (/needs a test|add a test/.test(text)) add(3, 'names a test')
    if (/\bblocks #\d+/.test(text)) add(6, 'blocks another')
    const weeks = Math.min(4, Math.floor((now - i.createdAt) / (7 * 86_400_000)))
    if (weeks > 0) add(weeks, 'age')
    return { number: i.number, title: i.title.slice(0, 200), score: hits.length || (byLabel && (p || bug)) ? score : 0, why }
  }).filter((r) => r.score > 0).sort((a, b) => b.score - a.score || a.number - b.number)
}

export interface Ratchet { rule: string; runs: number; real: number; false: number; level: 'report' | 'block' }

/** GEL's thresholds: block at 20 runs, 5 labelled findings and 95% precision; back to report when a false alarm takes it under. */
export function promote(r: Ratchet): 'report' | 'block' {
  const labelled = r.real + r.false
  const precise = labelled > 0 && r.real / labelled >= 0.95
  if (r.level === 'block') return r.false > 0 && !precise ? 'report' : 'block'
  return r.runs >= 20 && labelled >= 5 && precise ? 'block' : 'report'
}

/** The last ```factory fenced block that carries this turn's key, as an object; anything else is no answer. */
export function reply(text: string, key: string): Record<string, unknown> | null {
  const blocks = [...text.matchAll(/```factory[ \t]*\n([\s\S]*?)\n```/g)].reverse()
  for (const b of blocks) {
    try {
      const v = JSON.parse(b[1]!) as Record<string, unknown>
      if (v && typeof v === 'object' && v.key === key) return v
    } catch { /* not this one */ }
  }
  return null
}

export interface PlanItem { id: string; title: string; what: string; deps: string[]; files: string[]; predicates: Predicate[]; issue?: number; /** The planner says the item fixes its issue. Only this makes the pull request close it. */ closes?: boolean }
export interface Plan { predicates: Predicate[]; items: PlanItem[]; questions: string[]; choices: string[][]; optional: string[] }

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
/** An answer option: one line, cut by characters (never inside one), so it can neither forge a line of the answer nor leave half an emoji. */
const oneLine = (v: unknown, max: number) => (typeof v === 'string' ? Array.from(v.replace(/\s+/g, ' ').trim()).slice(0, max).join('') : '')
const list = <T,>(v: unknown, max: number, one: (x: unknown) => T | null): T[] => (Array.isArray(v) ? v.slice(0, max).map(one).filter((x): x is T => x !== null) : [])
const predicate = (v: unknown): Predicate | null => {
  const o = (v ?? {}) as Record<string, unknown>
  const argv = list(o.argv, 30, (a) => (typeof a === 'string' && a.length <= 500 ? a : null))
  return str(o.id, 60) && argv.length && argv.length === (o.argv as unknown[]).length ? { id: str(o.id, 60), argv } : null
}

/**
 * Why a check can never pass whatever the code says, or ''. Such a check also "fails before the work", so nothing else
 * would notice. Scripts given to bun or node are parsed, never run.
 */
export function brokenCheck(p: Predicate): string {
  const [program, flag, script] = p.argv
  if (!/(^|\/)(bun|node)$/.test(program ?? '') || !['-e', '--eval', '-p', '--print'].includes(flag ?? '') || script === undefined) return ''
  try {
    new Bun.Transpiler({ loader: 'ts' }).transformSync(script)
    return ''
  } catch (err) {
    const first = (err as { errors?: { message: string }[] }).errors?.[0]?.message ?? (err as Error).message
    return `the check ${p.id} cannot run: ${first}`
  }
}

/** One question: a string, or {q, options}. Options are trimmed, at most 120 characters, deduped, at most 4. */
function question(x: unknown): { q: string; options: string[] } | null {
  if (typeof x === 'string') return str(x, 500) ? { q: str(x, 500), options: [] } : null
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null
  const o = x as Record<string, unknown>
  const q = str(o.q, 500)
  if (!q) return null
  const options = Array.isArray(o.options) ? [...new Set(o.options.slice(0, 40).map((n) => oneLine(n, 120)).filter(Boolean))].slice(0, 4) : []
  return { q, options }
}

export const PLAN_LIMITS = { items: 30, predicates: 12, files: 30, itemPredicates: 8, optional: 10 } as const

/** What the plan reply lost to a limit or a validator, one line per loss, so nothing is cut without being said. */
function planLosses(v: Record<string, unknown>, plan: Plan): string[] {
  const out: string[] = []
  const n = (x: unknown) => (Array.isArray(x) ? x.length : 0)
  const over = (what: string, got: number, max: number) => { if (got > max) out.push(`${what}: the plan has ${got}, the limit is ${max}`) }
  over('items', n(v.items), PLAN_LIMITS.items)
  over('goal predicates', n(v.predicates), PLAN_LIMITS.predicates)
  over('optional lines', n(v.optional), PLAN_LIMITS.optional)
  const kept = new Set(plan.items.map((i) => i.id))
  const raw = (Array.isArray(v.items) ? v.items : []).slice(0, PLAN_LIMITS.items) as Record<string, unknown>[]
  raw.forEach((o, at) => {
    const id = str(o?.id, 40).replace(/[^\w-]/g, '-')
    const name = id || `#${at + 1}`
    if (!kept.has(id)) { out.push(`item ${name} is not usable (it needs an id, a title and the files it may touch)`); return }
    over(`files of item ${name}`, n(o.files), PLAN_LIMITS.files)
    over(`predicates of item ${name}`, n(o.predicates), PLAN_LIMITS.itemPredicates)
    const mine = plan.items.find((i) => i.id === id)!
    if (mine.files.length < Math.min(n(o.files), PLAN_LIMITS.files)) out.push(`item ${name} has a file entry that is empty`)
    if (mine.predicates.length < Math.min(n(o.predicates), PLAN_LIMITS.itemPredicates)) out.push(`item ${name} has a predicate that is not valid (each needs an id and an argv of strings)`)
  })
  const goal = (Array.isArray(v.predicates) ? v.predicates : []).slice(0, PLAN_LIMITS.predicates)
  if (plan.predicates.length < goal.length) out.push('a goal predicate is not valid (each needs an id and an argv of strings)')
  return out
}

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh', 'eval', 'source', 'exec'])
const NETWORK = new Set(['curl', 'wget', 'nc', 'ncat', 'netcat', 'ssh', 'scp', 'sftp', 'ftp', 'telnet', 'socat', 'rsync'])
/** Programs that run the next word as a command. */
const WRAPPERS = new Set(['env', 'command', 'xargs', 'sudo', 'nohup', 'time', 'nice', 'timeout', 'builtin', 'doas'])
const NET_SCRIPT = /child_process|\bfetch\s*\(|node:(net|http|https|dgram|tls)|require\(\s*['"](net|http|https|child_process)|Bun\.(spawn|\$)|\$`|XMLHttpRequest|WebSocket/

/** Why a check may not be run unattended, or ''. A check proves a goal; it is no shell and no network client. */
export function unsafeCheck(p: Predicate): string {
  const words = p.argv
  for (let at = 0; at < words.length; at++) {
    const w = words[at]!
    if (w.startsWith('-') || w.includes('=')) { if (at === 0) break; continue }
    const name = w.replace(/^.*\//, '')
    if (SHELLS.has(name)) return `the check ${p.id} runs ${name}, a shell: give it the program and its arguments`
    if (NETWORK.has(name)) return `the check ${p.id} runs ${name}, a network client: a check may only look at the working tree`
    if (/^(python[\d.]*|ruby|perl|php)$/.test(name) && words.slice(at + 1).some((a) => /^-[a-zA-Z]*[ceE]$/.test(a))) return `the check ${p.id} runs ${name} with an inline script: put the script in a file`
    if (/^(node|bun|deno)$/.test(name)) {
      const script = words.slice(at + 1).find((_, i, rest) => ['-e', '--eval', '-p', '--print'].includes(rest[i - 1] ?? ''))
      if (script !== undefined && NET_SCRIPT.test(script)) return `the check ${p.id} runs a script that starts a process or reaches the network`
    }
    if (!WRAPPERS.has(name)) break
  }
  return ''
}

/** Why a file scope is not allowed, or ''. It must be a path inside the repository, and not git's own folder. */
export function unsafePath(f: string): string {
  if (/^([/~\\]|[a-zA-Z]:)/.test(f) || f.includes('\0')) return `${f} is not a path inside the repository`
  const parts = f.split(/[\\/]+/)
  if (parts.includes('..')) return `${f} leaves the repository`
  if (parts.includes('.git')) return `${f} is git's own folder`
  return ''
}

/** A plan from a planning turn's record, or why it cannot be used. */
export function planFrom(v: Record<string, unknown>): Plan | string {
  const items = list(v.items, 30, (x): PlanItem | null => {
    const o = (x ?? {}) as Record<string, unknown>
    const id = str(o.id, 40).replace(/[^\w-]/g, '-')
    const files = list(o.files, 30, (f) => str(f, 200) || null)
    if (!id || !str(o.title, 120) || !files.length) return null
    return { id, title: str(o.title, 120), what: str(o.what, 3000), deps: list(o.deps, 10, (d) => str(d, 40) || null), files, predicates: list(o.predicates, 8, predicate), ...(Number.isInteger(o.issue) ? { issue: o.issue as number } : {}), ...(o.closes === true ? { closes: true } : {}) }
  })
  const asked = list(v.questions, 8, question)
  const plan = { predicates: list(v.predicates, 12, predicate), items, questions: asked.map((a) => a.q), choices: asked.map((a) => a.options), optional: list(v.optional, 10, (n) => str(n, 120) || null) }
  if (plan.questions.length) return plan
  if (!plan.predicates.length) return 'the plan has no predicate: nothing would say when the goal is met'
  if (!items.length) return 'the plan has no usable item (each needs an id, a title and the files it may touch)'
  const lost = planLosses(v, plan)
  if (lost.length) return `the plan would lose part of what was written, so it is refused: ${lost.join('; ')}`
  const outside = items.flatMap((i) => i.files.map(unsafePath)).find(Boolean)
  if (outside) return `a file scope is refused: ${outside}`
  const unsafe = [...plan.predicates, ...items.flatMap((i) => i.predicates)].map(unsafeCheck).find(Boolean)
  if (unsafe) return unsafe
  const bare = items.find((i) => !i.predicates.length)
  if (bare) return `item ${bare.id} has nothing to prove it: give it at least one predicate`
  const broken = [...plan.predicates, ...items.flatMap((i) => i.predicates)].map(brokenCheck).find(Boolean)
  if (broken) return broken
  const ids = new Set<string>()
  // Dependencies only point backwards, so there is no cycle to find.
  for (const i of items) {
    if (ids.has(i.id)) return `item id ${i.id} is used twice`
    const missing = i.deps.find((d) => !ids.has(d))
    if (missing) return `item ${i.id} depends on ${missing}, which does not come before it`
    ids.add(i.id)
  }
  return plan
}

const GIT_WRITES = new Set(['push', 'remote', 'config', 'update-ref', 'send-pack', 'credential', 'lfs'])
/** The forms of `git remote` and `git config` that only read. */
const readsGit = (sub: string, rest: readonly string[]): boolean =>
  sub === 'remote' ? !rest.length || /^(-v|--verbose|show|get-url)$/.test(rest[0]!)
    : sub === 'config' && rest.some((w) => /^(--get|--get-all|--get-regexp|--list|-l)$/.test(w)) || (sub === 'config' && /^(get|list)$/.test(rest[0] ?? ''))
/** Git options whose value is the next word. */
const GIT_VALUED = new Set(['-c', '-C', '--git-dir', '--work-tree', '--namespace', '--config-env'])

// A command line as words, read twice: quoted text as one word (`git -c "a=b c" push`), and quotes as spaces (`bash -c "git push"`).
const readings = (cmd: string): string[][] =>
  cmd.split(/[;&|\n()`]/).flatMap((part) => [part.match(/"[^"]*"|'[^']*'|[^\s'"]+/g) ?? [], part.split(/[\s'"]+/).filter(Boolean)])

/** Whether a git in this command line has one of those as its subcommand. Word by word, so no input can make it slow. */
const gitWrites = (words: string[]): boolean => words.some((word, at) => {
  // The programs behind the subcommands, and the keychain git reads its password from.
  if (/(^|\/)git-(push|send-pack|credential[\w-]*|lfs)$/.test(word)) return true
  // The keychain tool, but not a folder or a word that happens to be called security.
  if (/(^|\/)security$/.test(word) && words.slice(at + 1).some((w) => /^(-i|find-(generic|internet)-password|dump-keychain|unlock-keychain|export)$/.test(w))) return true
  if (word !== 'git' && !word.endsWith('/git')) return false
  let i = at + 1
  for (; words[i]?.startsWith('-'); i += GIT_VALUED.has(words[i]!) ? 2 : 1) {
    // Settings given on the line can rename a push to anything (`-c alias.p=push`).
    if (words[i] === '-c' || words[i]!.startsWith('--config-env')) return true
  }
  const sub = words[i] ?? ''
  return GIT_WRITES.has(sub) && !readsGit(sub, words.slice(i + 1))
})

/** Words that can stand before a program: options, settings, numbers, shells, wrappers and the shell's own words. */
const BEFORE = (w: string) => /^[-<{!$]|=|^\d+\w?$|^(then|do|else|if|while|until)$/.test(w) || SHELLS.has(w.replace(/^.*\//, '')) || WRAPPERS.has(w.replace(/^.*\//, ''))
/** Whether `gh` is run, and not only a word in a search or a sentence. */
const runsGh = (words: string[]): boolean => words.some((w, at) => /^["']?(?:.*\/)?gh["']?$/.test(w) && (words.slice(0, at).every(BEFORE) || /^-(exec|execdir|ok|okdir)$/.test(words[at - 1]!)))

/** Commands an owner task never runs under a grant. A guardrail, not a sandbox (ADR-158). */
export function refusedCall(tool: string, args: unknown): string | null {
  if (/^(WebFetch|WebSearch|web_fetch|add_folder)$|^(mcp__|maps_|weather_)/.test(tool)) return `${tool} is not part of a Factory run's grant.`
  const a = (args ?? {}) as { command?: unknown; argv?: unknown }
  const cmd = [a.command, a.argv].flat().filter((x) => typeof x === 'string').join(' ')
  return /\.git\/(config|hooks)|\bGIT_CONFIG/.test(cmd) || readings(cmd).some((words) => runsGh(words) || gitWrites(words))
    ? 'A Factory task does not push, run gh or change git settings; the app does that after the checks.' : null
}

/** Rewrites every closing keyword GitHub acts on (close, fix, resolve in every form and case, before an issue number or link) to "Part of", so only Factory decides what closes. */
export function defuse(text: string): string {
  return text.replace(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*(?::\s*)?(?=(?:[\w.-]+\/[\w.-]+)?#\d+|https?:\/\/(?:www\.)?github\.com\/[^\s/]+\/[^\s/]+\/issues\/\d+)/gi, 'Part of ')
}

/** What a check shows, and nothing more. */
function describeCheck(argv: readonly string[]): string {
  const [a = '', b = ''] = argv
  if (['grep', 'rg', 'egrep', 'fgrep'].includes(a)) {
    const inverted = argv.some((x) => x === '--invert-match' || x === '--files-without-match' || (/^-[^-]/.test(x) && /[vL]/.test(x)))
    return inverted ? 'it exited 0' : 'text is present'
  }
  if (a === 'test' && /^-[efdsrwx]$/.test(b)) return 'the path exists'
  if (['bun', 'npm', 'pnpm', 'yarn'].includes(a) && argv.includes('test')) return 'those tests pass'
  if (a === 'pytest' || (a === 'go' && b === 'test') || (a === 'cargo' && b === 'test')) return 'those tests pass'
  return 'it exited 0'
}

const PLAN_CUT = 1500

export function prBody(o: { title: string; what: string; issue?: number; closes?: boolean; changed: readonly string[]; predicates: readonly Predicate[]; /** The repository's pull request template. */ template?: string }): string {
  const cut = o.what.length > PLAN_CUT
  let plan = defuse(o.what.slice(0, PLAN_CUT))
  if ((plan.match(/^ {0,3}(`{3,}|~{3,})/gm) ?? []).length % 2) plan += '\n```' // a cut inside a fence must not swallow what follows
  const files = o.changed.length ? o.changed.map((f) => `- \`${f}\``).join('\n') : '- no changed file read'
  const issue = o.issue ? `${o.closes ? 'Closes' : 'Part of'} #${o.issue}\n\n` : ''
  const checks = o.predicates.length ? o.predicates.map((p) => `\`${p.argv.join(' ')}\` (${describeCheck(p.argv)})`).join(', ') : 'no item check'
  const body = `${defuse(o.title).replace(/\s+/g, ' ').trim()}\n\n## Changed files\n\n${files}\n\n## Plan given to the coder\n\n${plan}${cut ? `\n\n(Cut at ${PLAN_CUT} of ${o.what.length} characters.)` : ''}\n\n${issue}Checked by Factory before opening: ${checks}.`
  return o.template?.trim() ? fillTemplate(o.template, body, `Checked by Factory before opening: ${checks}.`) : body
}

// ---- the pull request's title and body as the repository wants them (ADR-177) ----

const CONVENTIONAL = /^(build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test)(\([^)]+\))?!?: \S/
const TICKET = /^\[?([A-Z][A-Z0-9]+-\d+)\]?[: ]/
export type TitleStyle = 'conventional' | 'ticket'
/** The style most of the last merged pull requests share, if they share one. */
export function titleStyle(titles: readonly string[]): TitleStyle | undefined {
  const most = (re: RegExp) => titles.length >= 3 && titles.filter((t) => re.test(t)).length >= titles.length * 0.7
  return most(CONVENTIONAL) ? 'conventional' : most(TICKET) ? 'ticket' : undefined
}
/** The item's title in that style. A ticket is only ever one the goal names. */
export function styledTitle(title: string, style: TitleStyle | undefined, o: { goal: string; files: readonly string[] }): string {
  if (style === 'ticket') {
    const ticket = /\b[A-Z][A-Z0-9]+-\d+\b/.exec(o.goal)?.[0]
    return ticket && !title.includes(ticket) ? `${ticket}: ${title}` : title
  }
  if (style !== 'conventional' || CONVENTIONAL.test(title)) return title
  const all = (re: RegExp) => o.files.length > 0 && o.files.every((f) => re.test(f))
  const kind = all(/\.(md|mdx|txt|rst)$|(^|\/)docs?\//i) ? 'docs' : all(TEST_FILE) ? 'test' : /^(fix|repair|correct|stop|prevent)\b/i.test(title) ? 'fix' : 'feat'
  const words = title.replace(/^fix(?:es)?\s+/i, (m) => (kind === 'fix' ? '' : m))
  return `${kind}: ${words[0]!.toLowerCase()}${words.slice(1)}`
}
/** A check that reads the pull request's own text: a commit cannot turn it green. */
export const readsTitle = (check: string): boolean => /\btitle\b|semantic[-_ ]?(pr|pull)|conventional[-_ ]?commit|\bpr[-_ ]?(lint|description|body|template)/i.test(check)

/** Factory's text put under the headings of the repository's template. The summary goes under the first heading that fits; a heading Factory has nothing for says so. */
export function fillTemplate(template: string, body: string, checks: string): string {
  // Until none is left: taking one comment out can join the halves of another. One never closed hides the rest, as on GitHub.
  let text = template
  for (let before = ''; before !== text;) {
    before = text
    text = text.replace(/<!--[\s\S]*?(?:-->|$)/g, '')
  }
  text = text.trim()
  const parts = text.split(/^(?=#{1,4} )/m).filter((p) => p.trim())
  const heads = parts.filter((p) => /^#{1,4} /.test(p))
  if (!heads.length) return `${body}${text ? `\n\n${text}` : ''}`
  const head = (p: string) => p.split('\n')[0]!
  const summary = heads.find((p) => /summary|what|descri|change|overview|why/i.test(head(p))) ?? heads[0]!
  const tests = heads.find((p) => p !== summary && /test|verif|valid|check(?!list)/i.test(head(p)))
  return parts.map((p) => {
    if (p === summary) return `${head(p)}\n\n${body}`
    if (p === tests) return `${head(p)}\n\n${checks || 'No check was planned for this item.'}`
    return !/^#{1,4} /.test(p) || p.split('\n').slice(1).join('').trim() ? p.trim() : `${head(p)}\n\nNot filled in by Factory.`
  }).join('\n\n')
}

/** The host and repository of a git address, or null when it is neither a URL nor `user@host:path`. */
export function parseRemote(url: string): { host: string; name: string } | null {
  const scp = /^(?:[\w.-]+@)?([\w.-]+):(?!\/)([^?#]+)$/.exec(url)
  let host = scp?.[1] ?? '', path = scp?.[2] ?? ''
  if (!scp) {
    try {
      const u = new URL(url)
      if (!/^(https?|ssh|git):$/.test(u.protocol)) return null
      host = u.hostname
      path = u.pathname
    } catch {
      return null
    }
  }
  const name = path.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '')
  // GitHub's own second address for SSH on port 443.
  return /^[\w.-]+\/[\w.-]+$/.test(name) ? { host: host.toLowerCase().replace(/^(?:ssh|www)\.github\.com$/, 'github.com'), name } : null
}
