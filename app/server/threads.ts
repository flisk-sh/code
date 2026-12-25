// Threads kept on disk, one file per task under <dataDir>/threads, so closing or restarting Flisk Code loses
// nothing (ADR-131). Written on every transcript change. A file that cannot be read is logged, skipped and left in place.
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Allowance, TurnUse } from './task-usage'
import type { Tokens } from './usage'
import type { Goal } from '../../packages/core/src/goal'
import { writeAtomic } from '../../packages/core/src/journal'
import { INTERRUPTED, type Message } from '../../packages/core/src/session'
import { checkMessages } from '../../packages/core/src/session-store'

export interface Thread {
  id: string
  /** The real path of the project it belongs to. Only that project brings it back. */
  root: string
  goal: Goal
  messages: Message[]
  /** Claude Code's session, so the next message resumes it. */
  /** `seen`: how many transcript messages that session already holds. Absent in older files. */
  claude: { id: string; started: boolean; seen?: number; used?: Record<string, Tokens> }
  /** A turn was running when this was written. */
  running: boolean
  createdAt: number
  /** The name the person gave it. */
  title?: string
  archived?: boolean
  /** Why the last turn stopped for a reason outside the work (ADR-160). Cleared by the next turn. */
  failure?: string
  /** Kept at the top of the task list. */
  pinned?: boolean
  /** Content from outside the project reached this task (ADR-132). */
  outside?: boolean
  /** The step whose approval card expired and was not asked again yet (ADR-167). */
  unasked?: string
  /** Steps whose approval card was open at the last save. */
  asking?: string[]
  /** Tokens this task has spent, as its providers reported them. Absent in older files. */
  usage?: Tokens
  /** One record per turn, newest last, and where the token ceilings count from (ADR-166). */
  turns?: TurnUse[]
  limit?: Allowance
  /** The provider and model this task started with. A later switch of the active provider does not change it. */
  pin?: { provider: string; model: string }
  /** Autopilot, when the person left the task in it. Absent: Co-pilot (ADR-163). */
  mode?: 'ask' | 'autopilot'
  /** Whether the last turn said the task reached its goal (ADR-164). */
  outcome?: Outcome
  /** The task's own git worktree (ADR-146). Absent: it works in the project folder. */
  worktree?: { path: string; branch: string; base: string; shared?: boolean }
}

export interface Outcome {
  state: 'done' | 'not done' | 'needs owner'
  note: string
}

const outcomeIn = (o: Outcome | undefined) => (['done', 'not done', 'needs owner'].includes(o?.state ?? '') && typeof o?.note === 'string' ? { state: o.state, note: o.note } : undefined)

const n = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0)
const sane = (u: Partial<Tokens> | undefined) => ({ input: n(u?.input), output: n(u?.output), cacheRead: n(u?.cacheRead), cacheWrite: n(u?.cacheWrite) })
const ID = /^[\w-]{1,64}$/
const folder = (dataDir: string) => join(dataDir, 'threads')

/** Which version of a thread's file is on disk, or null when there is none. Every save makes a new file. */
export function threadStamp(dataDir: string, id: string): string | null {
  const s = statSync(join(folder(dataDir), `${id}.json`), { throwIfNoEntry: false })
  return s ? `${s.ino}:${s.mtimeMs}:${s.size}` : null
}

export function saveThread(dataDir: string, t: Thread): void {
  if (!ID.test(t.id)) return
  mkdirSync(folder(dataDir), { recursive: true, mode: 0o700 })
  writeAtomic(join(folder(dataDir), `${t.id}.json`), JSON.stringify(t), 0o600)
}

export function deleteThread(dataDir: string, id: string): void {
  if (ID.test(id)) rmSync(join(folder(dataDir), `${id}.json`), { force: true })
}

export function loadThreads(dataDir: string, root: string): (Thread & { stamp: string | null })[] {
  let names: string[]
  try {
    names = readdirSync(folder(dataDir))
  } catch {
    return []
  }
  const out: (Thread & { stamp: string | null })[] = []
  for (const name of names.filter((n) => n.endsWith('.json'))) {
    try {
      // Taken before the read, so a write in between is noticed at the next save.
      const stamp = threadStamp(dataDir, name.slice(0, -5))
      const t = JSON.parse(readFileSync(join(folder(dataDir), name), 'utf8')) as Thread
      const messages = checkMessages(t.messages)
      // Another project's thread is expected. Anything else that does not load is said.
      if (typeof t.root === 'string' && t.root !== root) continue
      if (t.root !== root || !messages || name !== `${t.id}.json` || !ID.test(t.id) || typeof t.goal?.text !== 'string' || typeof t.claude?.id !== 'string') throw new Error('not a thread')
      // A goal without a usable checklist must not break the task list.
      const checklist = Array.isArray(t.goal.checklist) ? t.goal.checklist.filter((i) => typeof i?.label === 'string') : []
      // Whatever was running died with the app.
      if (t.running) {
        messages.forEach((m, i) => {
          if (m.call && m.detail === undefined) messages[i] = { ...m, content: `${m.content} Failed`, detail: 'Stopped before it finished.' }
        })
        const ended = new Set(messages.filter((m) => m.done).map((m) => m.parent))
        for (const m of [...messages]) if (m.spawn && !ended.has(m.spawn)) messages.push({ role: 'tool', content: '', parent: m.spawn, done: 'error', detail: 'Stopped before it answered.' })
        messages.push({ role: 'assistant', content: `${INTERRUPTED} Send a message to continue.` })
      }
      // Closed while a card was open: the card is gone, so the thread names the step.
      const asked = [...new Set([...(Array.isArray(t.asking) ? t.asking : []), t.unasked])].filter((a) => typeof a === 'string')
      const last = messages.at(-1)
      if (asked.length && last?.role === 'assistant' && last.content.startsWith(INTERRUPTED)) messages[messages.length - 1] = { ...last, content: last.content.replace(INTERRUPTED, () => `${INTERRUPTED} This was waiting for your OK and was not run: ${asked.join('; ')}.`) }
      out.push({ ...t, stamp, goal: { ...t.goal, checklist }, messages, running: false, asking: undefined, outcome: t.running ? undefined : outcomeIn(t.outcome), title: typeof t.title === 'string' ? t.title : undefined, archived: t.archived === true, failure: typeof t.failure === 'string' && t.failure ? t.failure.slice(0, 120) : undefined, pinned: t.pinned === true, outside: t.outside === true, mode: t.mode === 'autopilot' ? 'autopilot' : 'ask', unasked: typeof t.unasked === 'string' ? t.unasked : undefined, usage: sane(t.usage), turns: Array.isArray(t.turns) ? t.turns.map((u) => ({ ...sane(u), at: n(u?.at), steps: n(u?.steps) })) : undefined, limit: typeof t.limit?.base === 'number' ? { base: n(t.limit.base), stopped: t.limit.stopped === true } : undefined, pin: typeof t.pin?.provider === 'string' && typeof t.pin.model === 'string' ? { provider: t.pin.provider, model: t.pin.model } : undefined })
    } catch {
      // The name only: a parse error can quote the content.
      console.error(`could not load ${join(folder(dataDir), name)}: it is left in place`)
    }
  }
  return out.sort((a, b) => a.createdAt - b.createdAt)
}
