// Per-task agent runtime: wires session.ts (mode, transcript), the executor (tools/executor.ts), the agent
// loop (loop.ts) and the provider chat into the object routes-agent.ts expects. Approvals are minted on the
// approval origin (approval.ts, the only minter); this module only waits for the decision and reads status.
import { Meter, type Ceilings, type TurnUse } from './task-usage'
import type { Tokens } from './usage'
import { askList, whyAsk } from '../../packages/core/src/destructive'
import { commandLine } from '../../packages/core/src/task-git'
import { argvLine } from '../../packages/core/src/command'
import { fromRemote, loadSkills } from './skills'
import { copyImages, deleteImages, readImage, saveImages, type Pic } from './images'
import { deleteThread, loadThreads, saveThread, threadStamp, type Thread, type Outcome } from './threads'
import type { ChecklistItem, Goal } from '../../packages/core/src/goal'
import type { Effort } from '../../packages/core/src/policy'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, statfsSync } from 'node:fs'
import { join } from 'node:path'
import type { Mode } from '../../packages/core/src/gate'
import { DEFAULT_TOKEN_BUDGET, REPEAT_NOTE, runAgent, type ChatFn } from '../../packages/core/src/loop'
import { ASK } from '../../packages/core/src/claude-code'
import { isConnector } from '../../packages/core/src/connectors'
import { pinnedFetch } from '../../packages/core/src/tools/web-fetch'
import { appendDecision } from '../../packages/core/src/journal'
import { loadKey } from '../../packages/core/src/keystore'
import { isSecretPath, linkedRoots } from '../../packages/core/src/paths'
import { maskOwnLinks, redact } from '../../packages/core/src/redact'
import { explainInference, textOf, type ImagePart, type Msg, type ToolCall as ProviderCall } from '../../packages/core/src/provider'
import { TOOLS, SUBAGENT_TOOLS, CLEAN, afterResult, type TaintState, type ToolDef } from '../../packages/core/src/modes'
import { Session, type Message, type PendingApproval, type ToolCall as SessionCall } from '../../packages/core/src/session'
import { createExecutor } from '../../packages/core/src/tools/executor'
import { gitRead } from '../../packages/core/src/git'
import { parseStatus } from '../../packages/core/src/git-panel'
import { forgetTask, listChanges, planUndo, taskDiff, tidyJournal, undoTask } from '../../packages/core/src/undo'
import { AgentError, planOf, type ClaudeTurn, type StopWhy } from './claude-agent'
import { missingParts, removeWorktree, restoreWorktree, trusted, view, type Kept, type Worktree } from './worktrees'
import { CARD_MAX_CHARS } from './approval'
import type { AgentSession } from './routes-agent'
import type { Cabinet } from './cabinet'

// A command result is JSON for the model; the person reads what it printed.
export function printed(result: string): { text: string; failed: boolean } {
  try {
    const r = JSON.parse(result) as { ok?: boolean; error?: unknown; reason?: unknown; code?: number | null; stdout?: string; stderr?: string; timedOut?: boolean }
    if (r.ok === false) return { text: String(r.error ?? r.reason ?? result), failed: true }
    if (typeof r.stdout !== 'string') return { text: result, failed: false }
    const exit = r.timedOut ? 'timed out' : r.code === 0 ? '' : `exit ${r.code}`
    const both = exit !== '' && r.stdout && r.stderr
    return { text: [both ? '[stdout]' : '', r.stdout, both ? '[stderr]' : '', r.stderr, exit].filter(Boolean).join('\n').trimEnd(), failed: exit !== '' }
  } catch {
    return { text: result, failed: result.startsWith('error:') }
  }
}

const VERB: Record<string, string> = { read_file: 'Read', list_dir: 'Listed', search: 'Explored', git_read: 'Git read', write_file: 'Wrote', edit_file: 'Updated', run_command: 'Ran', subagents: 'Agents', workflow: 'Workflow' }

type WireCall = { id: string; function: { name: string; arguments: string } }

// The same words twice, with nothing answered between them, are one request.
const same = (a: Turn | undefined, b: Turn): boolean => a?.role === 'user' && JSON.stringify([a.content, a.images]) === JSON.stringify([b.content, b.images])

function targetOf(args: unknown): string {
  const a = (args ?? {}) as Record<string, unknown>
  return commandLine(String(Array.isArray(a.argv) ? argvLine(a.argv) : (a.argv ?? a.path ?? a.pattern ?? a.url ?? a.q ?? a.near ?? a.name ?? a.from ?? (Array.isArray(a.args) ? a.args.join(' ') : (a.args ?? '')))))
}

// The transcript says what each call did, in the same words for every model. The model history keeps the raw result.
function resultRow(call: WireCall['function'], answer: string): Message {
  const result = answer.split(REPEAT_NOTE)[0]!
  const target = targetOf(JSON.parse(call.arguments))
  if (/^(denied|declined):/.test(result)) return { role: 'tool', content: `Not done: ${`${call.name} ${target}`.trim()} (${result.slice(0, 200)})` }
  const ran = call.name === 'run_command'
  const out = printed(result)
  // Only a command's exit code counts; every tool says it failed with ok: false or 'error:'.
  const failed = (ran || /^\{"ok":false\b/.test(result)) ? out.failed : result.startsWith('error:')
  return {
    role: 'tool',
    content: `${VERB[call.name] ?? call.name} ${target}`.trim() + (failed ? ' Failed' : ''),
    ...(failed || ran ? { detail: out.text.slice(0, 8000) } : {}),
  }
}

// What "Allow this exact command for this task" matches: the argv (or Claude's command line) and the folder.
// Null for every other tool, so web_fetch can never be allowed this way (ADR-132).
function exactKey(call: ProviderCall, root: string): string | null {
  const a = (call.args ?? {}) as Record<string, unknown>
  if (call.name === 'run_command' && a.argv !== undefined) return JSON.stringify([call.name, a.argv, root, ...(a.timeout_seconds === undefined ? [] : [a.timeout_seconds])])
  if (call.name === 'Bash' && typeof a.command === 'string') return JSON.stringify([call.name, a.command, a.cwd ?? root])
  return null
}

export interface ApprovalPort {
  /** `exact`: the page may offer "Allow this exact command for this task". */
  /** `task`: the asking task's title, shown on the card beside the payload (not part of what is hashed). */
  open(payload: unknown, exact?: boolean, task?: string): string
  extra?(id: string): { note?: string; always?: boolean }
  status(id: string): string
  cancel?(id: string): void
  /** 'on' once the person confirmed Autopilot on the approval origin (ADR-126). */
  autopilot?(): string
}

/** An outside agent that runs the whole turn itself, behind the same approval cards. Returns its answer text. */
export type ExternalTurn = (turn: ClaudeTurn) => Promise<string>

export interface Pin { provider: string; model: string }

export interface RuntimeOpts {
  /** The person's own skills folder (ADR-129). Unset: /name is sent as typed. */
  skillsDir?: string | string[]
  chat: ChatFn
  root: string
  dataDir: string
  /** Paste-key file. Defaults to <dataDir>/key, the same default index.ts uses. */
  keyPath?: string
  /** Other providers' key files, masked too. */
  moreKeyPaths?: readonly string[]
  approvals: ApprovalPort
  approvalTtlMs?: number
  pollMs?: number
  /** A Factory run's grant (ADR-158): allow without a card, refuse with a reason, or null to leave it to the card. */
  unattended?: (taskId: string, call: { name: string; args: unknown }) => 'allow' | { note: string } | null
  /** Token warning and stop ceilings of a task (ADR-166); 0 is off. Read when asked. Absent: both off. */
  ceilings?: () => Ceilings
  /** Why nothing may be sent now, for example settings that could not be read (ADR-172). */
  blocked?: (pin?: Pin) => string | undefined
  maxSteps?: number
  /** The person's MCP servers (ADR-188): their tools join every turn, except a Factory run's. */
  cabinet?: Pick<Cabinet, 'ready' | 'has' | 'asks' | 'call' | 'allow' | 'entries'>
  /** Non-null when the active provider is an outside agent. Read at the start of every turn. */
  external?: (pin?: Pin) => ExternalTurn | null
  /** The provider and model a new task starts with. The task keeps them for its whole life. */
  pinNow?: () => Pin
  /** The chat function for a pinned provider and model. Without it `chat` is used. */
  chatFor?: (pin: Pin) => ChatFn
  /** Variable names from Settings that commands may see (ADR-175). */
  allowEnv?: () => readonly string[]
  /** Estimated tokens of history one request may carry, for a pinned provider and model (ADR-174). */
  tokenBudget?: (pin?: Pin) => number
  /** The gh program. Defaults to `gh`. */
  gh?: string
  /** Keep threads on disk and bring them back at the next start (ADR-131). */
  keepThreads?: boolean
  /** The pre-prompt from Settings, sent first as a system message at each turn and never kept in history (ADR-152). */
  prePrompt?: () => string
  /** Free bytes on the volume of the data folder; undefined when unknown. Defaults to statfs. */
  freeBytes?: (dir: string) => number | undefined
}

/** Below this much free space on the data volume no turn starts (ADR-162). */
const MIN_FREE_BYTES = 500 * 1048576
function freeBytes(dir: string): number | undefined {
  try { const s = statfsSync(dir); return s.bavail * s.bsize } catch { return undefined }
}

// The exact object the approval page must hash and echo back. Keys are canonicalised by approval.ts.
// `why`: what made Autopilot ask (ADR-183).
export function approvalPayload(taskId: string, call: { name: string; args: unknown }, why?: string | null) {
  return { task: taskId, tool: call.name, args: call.args, ...(why ? { why } : {}) }
}

const overCard = (v: unknown): boolean =>
  typeof v === 'string' ? v.length > CARD_MAX_CHARS
    : Array.isArray(v) ? v.some(overCard)
    : v !== null && typeof v === 'object' && Object.values(v).some(overCard)

const MAX_STEPS = 50
const MAX_EARLIER_CHARS = 40_000
const MAX_SUBAGENTS = 16
const SUBAGENT_STEPS = 6
const SUBAGENT_LAST = 'You are out of steps. Without any more tools, answer now with what you found, and say what you did not get to.'
const SUBAGENT_SYSTEM = [
  'You are one of several agents working at the same time. Only what you answer is returned to the agent that asked.',
  'Use the read tools you have (project files, git, maps, weather). You cannot write, run commands or start more agents.',
  'Find the answer from the tools, keep it under 200 words, and do not repeat the question.',
].join(' ')
const MAX_WORKFLOW_CHARS = 20_000
const MAX_WORKFLOW_AGENTS = 100
const MAX_WORKFLOW_ACTIVE = 5
const WORKFLOW_TIMEOUT_MS = 10 * 60 * 1000
// The script runs in a Worker, so a loop that never ends cannot freeze the app: the timeout terminates the thread.
// It reaches the app only through agent()/phase()/log() messages. Not a security boundary (a person approves every
// script, even in Autopilot); the Worker is for liveness.
const WORKFLOW_WORKER = `
const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor
let n = 0
const waiting = new Map()
const ask = (op, a, b) => new Promise((ok, no) => { waiting.set(++n, { ok, no }); postMessage({ id: n, op, a, b }) })
const parallel = async (t) => Array.isArray(t) ? Promise.all(t.map(async (f) => { try { return await f() } catch { return null } })) : []
const pipeline = async (items, ...stages) => Promise.all((Array.isArray(items) ? items : []).map(async (item, i) => {
  let v = item
  for (const s of stages) { try { v = await s(v, item, i) } catch { return null } }
  return v
}))
onmessage = async (e) => {
  const m = e.data
  if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); return m.error === undefined ? w.ok(m.value) : w.no(new Error(m.error)) }
  try {
    const fn = new AsyncFunction('agent', 'parallel', 'pipeline', 'phase', 'log', 'args', 'budget', m.source)
    const r = await fn((p, o) => ask('agent', p, o && o.label), parallel, pipeline, (t) => ask('phase', t), (t) => ask('log', t), undefined, { total: null, spent: () => 0, remaining: () => Infinity })
    postMessage({ done: typeof r === 'string' ? r : JSON.stringify(r) ?? '' })
  } catch (err) { postMessage({ fail: String(err && err.message || err) }) }
}`

// The workflow-authoring skill's scripts start with `export const meta`. An AsyncFunction body cannot parse `export`,
// so those statements are turned into plain declarations (or dropped) before compiling.
function stripWorkflowExports(source: string): string {
  return source
    .replace(/^[ \t]*export\s+default\s+/m, '')
    .replace(/^[ \t]*export\s+const\s+(meta|workflow)\b/gm, 'const $1')
    .replace(/^[ \t]*export\s+(async\s+)?function\s+/gm, '$1function ')
    .replace(/^[ \t]*export\s*\{[^}]*\}[ \t]*;?[ \t]*$/gm, '')
}

const STOP_NOTES = {
  stopped: 'Stopped by you.',
  max_steps: `Paused at the limit of ${MAX_STEPS} steps for one message. Send "continue" to go on.`,
  cut: "The model's reply hit its output limit and was cut off. Nothing from a half-written tool call was run. Ask for a smaller step.",
  filtered: "The provider's content filter ended this reply early. Say it in other words, or pick another model.",
  repeat: 'Paused: the model kept making the same call and got the same result each time. Say what to do differently, or pick another model.',
}
const LEFT_OUT = 'This thread is longer than what is sent to the model, so the oldest tool output, and then the oldest replies, are left out of each request.'
const WAITS: Record<string, string> = { 'rate-limit': 'Rate limited by the provider', server: 'The provider had an error', network: 'The provider could not be reached' }

const SUBAGENT_CHARS = 20_000
const cutTo = (text: string, most = SUBAGENT_CHARS) => (text.length > most ? `${text.slice(0, most)}\n[cut here: over ${most.toLocaleString('en')} characters]` : text)

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

interface Card { call: ProviderCall; expiresAt: number; why?: string | null }

// A user turn on its way in: the text, plus any pasted images until the provider call is built (ADR-141).
type Turn = Msg & { images?: readonly ImagePart[] }

// OpenAI vision shape: one text part, then one image_url part per image, as a data URL. Called once, on the way out:
// history then holds the wire form, so a later turn sends the images again without keeping them anywhere else.
const wire = (m: Turn): Msg => {
  if (!m.images?.length) return { role: m.role, content: m.content }
  const text = textOf(m.content)
  return {
    role: m.role,
    content: [
      ...(text ? [{ type: 'text' as const, text }] : []),
      ...m.images.map((i) => ({ type: 'image_url' as const, image_url: { url: `data:${i.mediaType};base64,${i.base64}` } })),
    ],
  }
}

export class TaskAgent implements AgentSession {
  readonly id: string
  readonly session: Session
  private history: Msg[] = []
  // User messages accepted but not yet in history. Drained at the start of the next queued run, so a run in
  // flight never overwrites history with a snapshot that predates them.
  private pendingUser: Turn[] = []
  // Why the last turn ended early (shown in the task summary). Cleared when a turn starts, so a refused one never shows an older reason.
  private lastStop?: StopWhy
  // Files the person put back with Undo that the outside agent has not been told about.
  private readonly undonePaths = new Set<string>()
  /** Time cards waited for the person that no row carries yet, and since when one waits. Cards open together count once. */
  private waited = 0
  private waitingFrom = 0
  /** The step whose approval card expired, until the person's next message asks it again (ADR-167). */
  private unasked?: string
  /** The model that was picked when a turn last failed. Another one now is the person's answer to that. */
  private pickedThen?: string
  /** Steps whose approval card is open now, saved so that a restart can name them. */
  private asking: string[] = []
  private readonly cards = new Map<string, Card>()
  private queue: Promise<void> = Promise.resolve()
  // Task-scoped and sticky (ADR-115 T1/T2): carried across turns, cleared only by a UI action.
  private taint: TaintState = CLEAN
  private readonly claudeSession: ClaudeTurn['session'] = { id: randomUUID() as string, started: false }
  // How much of the history Claude's session already holds.
  private claudeSeen = 0
  // The same in transcript messages: this is what is saved, because the history is rebuilt at a restart.
  private claudeRows = 0
  // Pixels of a turn Claude's session never kept (stopped before it answered): they go again with the next message (ADR-141). Memory only.
  private unkept: readonly ImagePart[] = []
  // The file this task is saved in, and the version of it this window last read or wrote.
  private fileId: string
  private stamp: string | null = null
  private unsaved = false
  // Set while an outside agent runs a turn: it can take minutes, so it can be stopped.
  private stopper: AbortController | null = null
  private readonly exec: ReturnType<typeof createExecutor>
  private readonly knownKeys: () => string[]
  private readonly o: RuntimeOpts

  private goal: Goal | undefined
  private createdAt = Date.now()
  private running = false
  private effort: Effort | undefined
  private title: string | undefined
  private archived = false
  private pinnedTask = false
  private outcome?: Outcome
  private failure?: string
  private startedWith: Pin | undefined
  private deleted = false
  private static all = new WeakMap<RuntimeOpts, Set<TaskAgent>>()
  // Exact commands the person allowed for this task. In memory only: a restart forgets them.
  private readonly fits = new Map<string, number>()
  private readonly grants = new Set<string>()
  // Content from outside the project reached this task. Sticky, and no command is allowed by itself after it.
  private outside = false
  // Tokens this task has spent, as reported (ADR-145). Saved with the thread.
  private meter: Meter
  // Other folders the person allowed for this task (ADR-135). Never saved: a command could write the thread file.
  private readonly folders: string[] = []
  // Folders of local skills the person loaded in this task (ADR-140): read-only, and only their own files.
  private readonly skillFolders = new Set<string>()
  private linked: string[] | null = null
  // The task's own worktree (ADR-146): the root of every tool, when it has one. `lost` says why a saved one cannot be used.
  private wt: Worktree | undefined
  private lost: string | undefined
  /** How the last turn stopped, when it was not done. */
  private stopped: string | undefined

  constructor(o: RuntimeOpts, id: string, mode: Mode, goal?: Goal, saved?: Thread & { stamp?: string | null }) {
    this.goal = goal
    this.o = o
    this.id = id
    TaskAgent.all.set(o, (TaskAgent.all.get(o) ?? new Set()).add(this))
    this.meter = new Meter(o.ceilings ?? (() => ({ warn: 0, stop: 0 })), saved)
    // tokenCeiling is 0: the goal budget is in steps. Real usage is counted per task in `meter`, not charged to a ceiling.
    this.session = new Session({ id, mode, tokenCeiling: 0, executor: async () => ({ output: '' }) })
    // The loop's gate is authoritative; the executor re-checks it and runs only what the loop allowed.
    // The stored paste key is masked by exact value in every tool output (ADR-106, ADR-114 point 7), read per call.
    const keyPath = o.keyPath ?? join(o.dataDir, 'key')
    this.fileId = id
    this.knownKeys = () => {
      const keys = [loadKey(keyPath)]
      for (const path of o.moreKeyPaths ?? []) {
        // Not the key in use: a file that cannot be read must not stop the task.
        try { keys.push(loadKey(path)) } catch { /* skipped */ }
      }
      return keys.filter((k): k is string => !!k)
    }
    const stopSignal = () => this.stopper?.signal
    // The skill folders with the targets of their links, read once and again only when a message loads another skill.
    const skillRoots = () => (this.linked ??= linkedRoots([...this.skillFolders]))
    const cwd = () => this.cwd
    this.exec = createExecutor({
      // Read when a command starts, so Stop ends it.
      env: {
        get root() { return cwd() },
        dataDir: o.dataDir,
        webFetch: {
          // Written before the connection is made (ADR-113, ADR-118): a hop that is not in the log is not fetched.
          fetch: (to) => {
            appendDecision(o.dataDir, 'web-fetch-hop', { task: this.id, url: redact(to.url.href, this.knownKeys()).slice(0, 500), ip: to.ip })
            return pinnedFetch(to)
          },
        },
        get signal() { return stopSignal() },
        get allowEnv() { return o.allowEnv?.() },
        // Read on every call: a skill loaded by the latest message is readable at once.
        get readRoots() { return skillRoots() },
      },
      state: () => ({ taint: this.taint }),
      taskId: id,
      knownKeys: this.knownKeys,
    })
    if (!saved) return
    this.createdAt = saved.createdAt
    this.title = saved.title
    this.archived = saved.archived === true
    this.pinnedTask = saved.pinned === true
    this.outcome = saved.outcome
    this.failure = saved.failure
    this.startedWith = saved.pin
    this.outside = saved.outside === true
    this.unasked = saved.unasked
    if (saved.worktree) {
      this.wt = trusted(o.root, o.dataDir, saved.worktree) ?? undefined
      if (!this.wt) this.lost = 'This task\'s worktree is not in a folder Flisk Code makes worktrees in, so it is not used. Delete the task, or start a new one.'
    }
    this.stamp = saved.stamp ?? null
    Object.assign(this.claudeSession, { id: saved.claude.id, started: saved.claude.started, ...(saved.claude.used ? { used: saved.claude.used } : {}) })
    // Older files do not say: a started session is taken to hold everything.
    this.claudeRows = saved.claude.seen ?? (saved.claude.started ? saved.messages.length : 0)
    for (const m of saved.messages) this.session.append(m)
    // Tool results were never written to disk, so a model gets the words and one line for each step.
    let steps: string[] = []
    const noteSteps = () => {
      if (steps.length) this.history.push({ role: 'user', content: `Steps already taken: ${steps.join('; ')}. Check before repeating any.` })
      steps = []
    }
    for (const [i, m] of saved.messages.entries()) {
      if (i === this.claudeRows) {
        noteSteps()
        this.claudeSeen = this.history.length
      }
      if (m.role === 'tool') {
        // The line only: a command's output stays out.
        if (!m.parent && m.content && !m.notice) steps.push(m.content)
        continue
      }
      noteSteps()
      this.history.push({ role: m.role, content: m.content })
    }
    noteSteps()
    if (this.claudeRows >= saved.messages.length) this.claudeSeen = this.history.length
  }

  // Writes the thread. A save that fails does not end the turn, and the thread says so.
  private keep(): void {
    if (!this.o.keepThreads || !this.goal || this.deleted) return
    try {
      // Another window on the same data folder wrote this task. Its file stays; this copy gets its own.
      const onDisk = threadStamp(this.o.dataDir, this.fileId)
      if (onDisk !== null && onDisk !== this.stamp) {
        this.fileId = `${this.id.slice(0, 50)}-copy-${randomUUID().slice(0, 6)}`
        this.title = `${(this.title ?? this.goal.text).slice(0, 150)} (second copy)`
        this.session.append({ role: 'tool', content: 'Another Flisk Code window changed this task. This one is now saved as a second copy; both are listed after a restart.' })
      }
      const keys = this.knownKeys()
      // The person's own words are not guessed at: `token: string` stays as typed.
      const clean = (s: string, own = false) => redact(s, keys, { guess: !own })
      const messages = this.session.messages.map((m) => ({ ...m, content: clean(m.content, m.role === 'user'), ...(m.detail ? { detail: clean(m.detail) } : {}) }))
      const goal = { ...this.goal, text: clean(this.goal.text, true), checklist: this.goal.checklist.map((i) => ({ ...i, label: clean(i.label, true) })) }
      saveThread(this.o.dataDir, { id: this.fileId, root: realpathSync(this.o.root), goal, messages, claude: { ...this.claudeSession, seen: this.claudeRows }, running: this.running, createdAt: this.createdAt, archived: this.archived, pinned: this.pinnedTask, ...(this.failure ? { failure: this.failure } : {}), outside: this.outside, mode: this.session.mode === 'autopilot' ? 'autopilot' : 'ask', ...this.meter.saved(), ...(this.outcome ? { outcome: { ...this.outcome, note: clean(this.outcome.note) } } : {}), ...(this.unasked ? { unasked: this.unasked } : {}), ...(this.asking.length ? { asking: this.asking } : {}), ...(this.startedWith ? { pin: this.startedWith } : {}), ...(this.wt ? { worktree: this.wt } : {}), ...(this.title ? { title: clean(this.title, true) } : {}) })
      this.stamp = threadStamp(this.o.dataDir, this.fileId)
      this.unsaved = false
    } catch (e) {
      console.error(`could not save thread ${this.id}: ${(e as Error).message}`)
      if (!this.unsaved) this.session.append({ role: 'tool', content: `Not saved to disk (${(e as Error).message}). Until saving works again, what follows is lost when Flisk Code closes.` })
      this.unsaved = true
    }
  }

  get messages(): readonly Message[] {
    return this.session.messages
  }

  // Called by routes-agent for user messages. Keeps the loop history and the transcript in step.
  append(msg: Message): void {
    // The transcript row keeps the text; image bytes stay in memory and never reach the thread on disk (ADR-141).
    const { images, model, ...plain } = { ...msg, content: maskOwnLinks(msg.content) }
    const asked = maskOwnLinks(model ?? msg.content)
    // The bytes are saved beside the thread (owner-only, capped); the row keeps only their ids (ADR-141, item 7).
    let pics: Pic[] = []
    if (images?.length && this.o.keepThreads) {
      try {
        pics = saveImages(this.o.dataDir, this.id, images)
      } catch (e) {
        console.error(`could not save images of task ${this.id}: ${(e as Error).message}`)
      }
    }
    const row = pics.length ? { ...plain, pics } : plain
    this.session.append(msg.role === 'user' ? { ...row, at: Date.now() } : row)
    // The transcript keeps what was typed; the model gets the skill's text (ADR-129).
    const skipped: string[] = []
    const skill = msg.role === 'user' && this.o.skillsDir ? loadSkills(asked, this.o.skillsDir, (name, why) => skipped.push(`Skill ${name} not loaded: ${why}`)) : null
    for (const name of skill?.names ?? []) this.session.append({ role: 'tool', content: `Skill ${name} loaded` })
    for (const content of skipped) this.session.append({ role: 'tool', content })
    if (skill?.outside) this.outside = true
    // The skill's own references and scripts stay reachable for the rest of the task (ADR-140).
    for (const folder of skill?.folders ?? []) this.skillFolders.add(folder)
    this.linked = null
    const turn: Turn = { role: msg.role, content: skill?.prompt ?? asked, ...(images?.length ? { images } : {}) }
    if (same(this.pendingUser.at(-1), turn)) this.pendingUser.pop()
    this.pendingUser.push(turn)
    this.keep()
  }

  // Approval cards still waiting for a decision on the approval origin.
  pending(): readonly PendingApproval[] {
    const out: PendingApproval[] = []
    for (const [id, c] of this.cards) {
      if (this.o.approvals.status(id) !== 'pending') continue
      const call: SessionCall = { id: c.call.id, name: c.call.name, args: (c.call.args ?? {}) as Record<string, unknown> }
      out.push({ id, call, expiresAt: c.expiresAt, ...(c.why ? { why: c.why } : {}) })
    }
    return out
  }

  // One turn at a time per task: concurrent POSTs queue behind the running loop.
  // False: the turn ended without finishing (Stop, the step limit, a cut reply).
  run(): Promise<boolean> {
    const next = this.queue.then(async () => {
      this.running = true
      this.lastStop = undefined
      this.meter.begin()
      // The step in progress belonged to the last turn: none is marked until this turn's own list says so.
      if (this.goal) this.goal = { ...this.goal, checklist: this.goal.checklist.map(({ active: _, ...item }) => item) }
      this.keep()
      try {
        // A step is done only when the agent's own list says so. A turn often ends mid-step, to ask the person something:
        // ticking that step here showed work as finished that was not, and counted it in "N of M done".
        return await this.runOnce()
      } catch (err) {
        const e = err as { code?: unknown; name?: string; hint?: unknown; kind?: unknown; status?: unknown }
        // With no key nothing ran, and the caller takes the message back. The cause stays in the row: the page's notice is gone after the next message.
        const hint = e.name === 'AgentError' && typeof e.hint === 'string' ? ` ${e.hint}` : e.name === 'InferenceError' ? ` ${explainInference(e)}` : ''
        this.pickedThen = JSON.stringify(this.o.pinNow?.())
        if (e.code !== 'no-key') this.say({ role: 'assistant', content: `This turn failed. What is above is kept. Send a message to continue.${hint}` })
        throw err
      } finally {
        this.running = false
        this.keep()
      }
    })
    this.queue = next.then(() => undefined, () => undefined)
    return next
  }

  setMode(mode: Mode): void {
    this.session.setMode(mode)
    this.keep()
  }

  setGoal(goal: Goal): void {
    this.goal = { ...goal, checklist: this.goal?.checklist ?? goal.checklist }
    this.keep()
  }

  setEffort(effort: Effort): void {
    this.effort = effort
  }

  /** The folder the task's tools work in. */
  private get cwd(): string {
    return this.wt?.path ?? this.o.root
  }

  workRoot(): string | undefined {
    return this.wt?.path ?? (this.lost ? join(this.o.dataDir, 'worktrees', 'unusable') : undefined)
  }

  // A new task's worktree, or the note that there is none. The first row of the transcript says where it works.
  useWorktree(wt?: Worktree, note?: string): void {
    this.wt = wt
    const text = wt ? `Worktree ${view(wt).name}: branch ${wt.branch}, cut from ${wt.base === 'HEAD' ? "the checkout's HEAD (no default branch found)" : wt.base}. Folder: ${wt.path}${note ? `\n${note}` : ''}` : note
    if (text) this.say({ role: 'tool', notice: true, content: text })
  }

  expiredAsk(): string | undefined {
    return this.unasked
  }

  /** Why the last turn failed, saved with the thread so a restart still shows the task as stopped (ADR-160). */
  setFailure(why: string | undefined): void {
    if (why === this.failure) return
    this.failure = why?.slice(0, 120)
    this.keep()
  }

  stopReason(): string | undefined {
    return this.stopped
  }

  worktreeError(): string | undefined {
    return this.problem()
  }

  // Why this task cannot run in its folder, if it cannot.
  private problem(): string | undefined {
    if (this.lost) return this.lost
    if (this.wt && !existsSync(this.wt.path)) {
      if (this.noRestore?.gone) return `The worktree folder of this task is gone (${this.wt.path}) and its branch ${this.wt.branch} is gone too, so there is nothing to restore. Delete this task.`
      if (this.noRestore) return `The worktree folder of this task is gone (${this.wt.path}) and could not be restored: ${this.noRestore.reason}`
    }
    if (this.wt && !existsSync(this.wt.path)) return `The worktree folder of this task is gone (${this.wt.path}). Its branch ${this.wt.branch} is still in the repository: git worktree add can bring the folder back, or delete this task.`
  }

  // Takes this task's worktree away before the task is deleted. Null: nothing left, or the person agreed; else why not.
  async release(force: boolean): Promise<Kept | { error: string } | null> {
    if (!this.wt) return null
    // Forks share the folder: only the last task that uses it takes it away.
    for (const a of TaskAgent.all.get(this.o) ?? []) if (a !== this && !a.deleted && a.wt?.path === this.wt.path) return null
    // Only an archived task gives up its folder (ADR-162). A folder that is already gone has nothing to keep.
    if (!this.archived && existsSync(this.wt.path)) return { error: 'Archive this task first. A task that is not archived keeps its worktree, so no work is lost.' }
    return removeWorktree(this.o.root, this.o.dataDir, this.wt, force, this.o.gh)
  }

  /** The bytes of a picture this task's messages hold, with its type. Null for anything else. */
  image(id: string): { bytes: Uint8Array; mediaType: string } | null {
    const pic = this.session.messages.flatMap((m) => m.pics ?? []).find((p) => p.id === id)
    const bytes = pic ? readImage(this.o.dataDir, this.id, id) : null
    return pic && bytes ? { bytes, mediaType: pic.mediaType } : null
  }

  // The thread's file goes for good, and nothing writes it again.
  remove(): void {
    this.deleted = true
    deleteThread(this.o.dataDir, this.fileId)
    // A second copy (another window) shares the id; the file that kept the id owns the pictures and the undo history.
    if (this.fileId !== this.id) return
    deleteImages(this.o.dataDir, this.id)
    forgetTask(this.o.dataDir, this.id)
  }

  /** Nobody works in it now, so its undo history may go when space or time runs out (ADR-178). */
  finished(): boolean {
    return this.archived || this.deleted
  }

  meta(): { lastStop?: StopWhy; title?: string; archived: boolean; pinned?: boolean; outcome?: Outcome; usage: Tokens; turns: TurnUse[]; tokenWarning?: string; failure?: string; worktree?: ReturnType<typeof view> } {
    return { ...this.meter.meta(), ...(this.lastStop ? { lastStop: this.lastStop } : {}), ...(this.failure ? { failure: this.failure } : {}), ...(this.wt ? { worktree: view(this.wt) } : {}), ...(this.title ? { title: this.title } : {}), archived: this.archived, ...(this.pinnedTask ? { pinned: true } : {}), ...(this.outcome ? { outcome: this.outcome } : {}) }
  }

  // An empty title takes the name away.
  setMeta(patch: { title?: string; archived?: boolean; pinned?: boolean; outcome?: Outcome | null }): void {
    if (patch.outcome !== undefined) this.outcome = patch.outcome ?? undefined
    if (patch.pinned !== undefined) this.pinnedTask = patch.pinned
    if (patch.title !== undefined) this.title = patch.title || undefined
    if (patch.archived !== undefined) this.archived = patch.archived
    this.keep()
  }

  // A fork carries old times, and is as new as the day it was made.
  updatedAt(): number {
    return Math.max(this.createdAt, this.session.messages.findLast((m) => m.at)?.at ?? 0)
  }

  pin(index: number, on: boolean): void {
    const m = this.session.messages[index] as { pinned?: boolean } | undefined
    if (!m) return
    if (on) m.pinned = true
    else delete m.pinned
    this.keep()
  }

  // A new task with this transcript up to `upTo`. The model gets what it gets after a restart (words and step lines),
  // and Claude a session of its own. The provider and model stay: another one would be sent the whole history. What came from outside the project came along, so those marks do too.
  forkInto(id: string, upTo: number, goal: Goal): TaskAgent {
    const messages = this.session.messages.slice(0, upTo + 1).map((m) => ({ ...m }))
    const copy = new TaskAgent(this.o, id, 'ask', goal, { id, root: this.o.root, goal, messages, claude: { id: randomUUID(), started: false, seen: 0 }, running: false, createdAt: Date.now(), outside: this.outside, pin: this.startedWith, ...(this.wt ? { worktree: { ...this.wt, shared: true } } : {}) })
    copy.taint = this.taint
    copyImages(this.o.dataDir, this.id, id, messages.flatMap((m) => m.pics ?? []))
    copy.keep()
    return copy
  }

  checklist(): readonly ChecklistItem[] | undefined {
    return this.goal?.checklist.length ? this.goal.checklist : undefined
  }

  private say(m: Message): void {
    // How long cards waited for the person since the row before: the page takes it off the time the turn worked.
    if (m.role !== 'user' && this.waited > 0) {
      m = Object.assign(m, { waited: this.waited })
      this.waited = 0
    }
    // A tool row is stamped in place: a command's row is updated when it ends, so the transcript must hold that object.
    if (m.role === 'tool') this.session.append(Object.assign(m, { at: Date.now() }))
    else this.session.append(m.role === 'assistant' ? { ...m, at: Date.now() } : m)
    this.keep()
  }

  undone(paths: readonly string[]): void {
    for (const p of paths) this.undonePaths.add(p.replace(/\s+/g, ' '))
  }

  busy(): boolean {
    return this.stopper !== null
  }

  stop(): boolean {
    this.stopper?.abort()
    return this.stopper !== null
  }

  // What was said before Claude took over, or while another model had the task. Words only, newest kept.
  private earlier(): string[] {
    const said = this.history.slice(this.claudeSession.started ? this.claudeSeen : 0)
      .filter((m) => (m.role === 'user' || m.role === 'assistant') && textOf(m.content))
      .map((m) => `${m.role === 'user' ? 'Person' : 'Assistant'}: ${redact(textOf(m.content), this.knownKeys(), { guess: m.role !== 'user' })}`)
    if (!said.length) return []
    const text = said.join('\n\n').slice(-MAX_EARLIER_CHARS)
    return [`Earlier in this task, not in your session (another model, or a turn that did not finish). What the person asked there still holds:\n\n${text}\n\nThe new message:`]
  }

  // The servers of the cabinet for this turn. One that is left out is named in the thread, once in a row.
  private async servers(): Promise<{ tools: ToolDef[]; names: string[] }> {
    if (!this.o.cabinet || this.o.unattended?.(this.id, { name: 'mcp__cabinet__any', args: {} })) return { tools: [], names: [] }
    const { tools, notes, servers } = await this.o.cabinet.ready()
    for (const content of notes) if (this.messages.findLast((m) => m.notice)?.content !== content) this.say({ role: 'tool', notice: true, content })
    return { tools, names: servers }
  }

  private async runExternal(external: ExternalTurn, askAgain: string): Promise<boolean> {
    let finished = true
    let unsent = false
    const { names } = await this.servers()
    const turn = this.pendingUser.splice(0)
    const images = [...this.unkept, ...turn.flatMap((m) => m.images ?? [])].slice(-4)
    this.stopper = new AbortController()
    // Claude's own session still believes its edits are on disk.
    const told = [...this.undonePaths]
    const note = [...(askAgain ? [askAgain] : []), ...(told.length ? [`Note from Flisk Code: the person used Undo. These files are back as they were before your changes (a file you created is gone): ${told.join(', ')}`] : [])]
    try {
      const text = await external({
        taskId: this.id,
        session: this.claudeSession,
        // The words already name each image ("Attached image: name"); claude-agent sends the pixels, or says it could not (ADR-141).
        prompt: [...this.earlier(), ...note, ...turn.map((m) => textOf(m.content))].join('\n\n'),
        images,
        mode: this.session.mode,
        effort: this.effort,
        root: this.cwd,
        folders: this.folders,
        skillFolders: [...this.skillFolders],
        ...(names.length ? { mcp: this.o.cabinet!.entries(names) } : {}),
        say: (m) => this.say(m),
        changed: () => this.keep(),
        plan: (checklist) => {
          if (this.goal) this.goal = { ...this.goal, checklist }
          this.keep()
        },
        approve: async (call, gone) => {
          const answer = await this.awaitApproval(call, gone)
          if ((answer === true || answer === 'auto') && this.o.cabinet?.has(call.name)) this.o.cabinet.allow(call.name, JSON.parse(String((call.args as { arguments?: unknown }).arguments ?? '{}')))
          return answer
        },
        signal: this.stopper.signal,
        halt: () => { finished = false },
        stopped: (why) => { this.lastStop = why },
        notSent: () => { unsent = true },
        onUsage: (u, steps = 0) => this.spend(u, steps),
        checkpoint: () => { this.stopAtCeiling() },
      })
      if (unsent) {
        this.pendingUser.unshift(...turn)
        return false
      }
      // Words only: Claude Code keeps the pixels in its own session, so the bytes must not linger on a history entry.
      this.history.push(...turn.map((m) => ({ role: m.role, content: textOf(m.content) })), { role: 'assistant', content: text })
      this.claudeSeen = this.history.length
      this.claudeRows = this.session.messages.length
      this.unkept = this.claudeSession.started ? [] : images
      // A turn that failed throws before this line, so the note goes with the retry.
      for (const p of told) this.undonePaths.delete(p)
      return finished
    } catch (err) {
      // The next message must carry this one too.
      this.pendingUser.unshift(...turn)
      throw err
    } finally {
      this.stopper = null
    }
  }

  // The folder is gone but the branch may not be: `git worktree add` brings it back, and the turn runs (ADR-160).
  private noRestore?: { gone: boolean; reason: string }
  private async restoreFolder(): Promise<void> {
    const wt = this.wt
    if (!wt || this.lost || existsSync(wt.path)) return
    this.noRestore = (await restoreWorktree(this.o.root, wt)) ?? undefined
    if (this.noRestore) return
    const missing = await missingParts(wt.path)
    this.say({ role: 'tool', content: `The worktree folder was gone. Restored it on branch ${wt.branch}: ${wt.path}${missing ? `\n${missing}` : ''}` })
  }

  // The message after an expired approval card asks that step again (ADR-167). A turn that throws keeps it for the retry.
  private async runOnce(): Promise<boolean> {
    const asked = this.unasked
    this.unasked = undefined
    try {
      return await this.runAsking(asked ? `Note from Flisk Code: the approval card for this step expired, so it was not run: ${asked}. A new message has come since. Unless it says otherwise, ask for that step again.` : '')
    } catch (err) {
      this.unasked ??= asked
      this.keep()
      throw err
    }
  }

  private repin(): void {
    const from = JSON.stringify(this.startedWith)
    this.startedWith = this.o.pinNow?.()
    // One model's thinking means nothing to another, and some refuse the field.
    if (from !== JSON.stringify(this.startedWith)) this.history = this.history.map(({ reasoning_content: _, ...m }) => m)
    this.keep()
  }

  private async runAsking(askAgain: string): Promise<boolean> {
    // A full disk fails commands and saves with no visible reason (ADR-162): do not start, and say so.
    const free = (this.o.freeBytes ?? freeBytes)(this.o.dataDir)
    if (free !== undefined && free < MIN_FREE_BYTES) throw new AgentError(`The disk is almost full (${Math.floor(free / 1048576)} MB free), so this turn did not start. Free some space, then send your message again.`)
    await this.restoreFolder()
    // Another model was picked after the last turn failed: that is the answer to it, whatever the failure was.
    if (this.pickedThen && this.o.pinNow && this.pickedThen !== JSON.stringify(this.o.pinNow())) this.repin()
    const stuck = this.problem() ?? this.o.blocked?.(this.startedWith)
    if (stuck) throw new AgentError(stuck)
    // Pinned at the first turn. A model that refused for its limit is left for the picked one, or every resend meets it again.
    if (this.o.pinNow && (!this.startedWith || this.messages.slice(-3).some((m) => m.role === 'assistant' && /^This turn failed.*(this task moves to it|hit your .*limit)/s.test(m.content)))) this.repin()
    this.pickedThen = undefined
    const external = this.o.external?.(this.startedWith)
    if (external) return this.runExternal(external, askAgain)
    const { tools: outside } = await this.servers()
    const snapshot = [...this.history]
    // A resend after a turn that produced nothing: the unanswered copy is already there.
    for (const m of this.pendingUser.splice(0).map(wire)) if (!same(this.history.at(-1), m)) this.history.push(m)
    let turnTaint: TaintState = CLEAN
    let replied = false
    const calls = new Map<string, WireCall['function']>()
    const commands = new Map<string, Message>() // rows of commands that are running
    const stopper = (this.stopper = new AbortController())
    const said = [ASK, this.o.prePrompt?.(), askAgain].filter(Boolean).join('\n\n')
    const pre: Msg[] = said ? [{ role: 'system', content: said }] : []
    let result: Awaited<ReturnType<typeof runAgent>>
    try {
      result = await runAgent({
        chat: this.counted,
        ...this.fitting(true),
        signal: stopper.signal,
        execute: async (call) => {
          // Here and not from the result, so a turn that fails later stays tainted.
          turnTaint = afterResult(turnTaint, call.name)
          // Fan-out works with any provider: it is a loop over the same chat function, not a Claude-only tool.
          if (call.name === 'update_plan') {
            const checklist = planOf(call.args, (s) => redact(s, this.knownKeys()))
            if (this.goal) this.goal = { ...this.goal, checklist }
            this.keep()
            return JSON.stringify({ ok: true, steps: checklist.length })
          }
          if (call.name === 'subagents') return this.runSubagents(call, stopper.signal)
          if (call.name === 'workflow') return this.runWorkflow(call, stopper.signal)
          if (this.o.cabinet?.has(call.name)) {
            const r = await this.o.cabinet.call(call.name, call.args, stopper.signal)
            return redact(JSON.stringify(r.ok ? { ok: true, result: r.text } : { ok: false, error: r.text }), this.knownKeys())
          }
          const out = await this.exec({ id: call.id, name: call.name, args: call.args as Record<string, unknown> })
          if (call.name === 'web_fetch' || out.outsideRoot) this.outside = true
          return out.output
        },
        onRun: (call) => {
          if (call.name !== 'run_command') return
          const row: Message = { role: 'tool', content: redact(`Ran ${targetOf(call.args)}`.trim(), this.knownKeys()), call: call.id }
          commands.set(call.id, row)
          this.say(row)
        },
        onMessage: (m) => {
          replied = true
          this.history.push(m)
          for (const c of (m as { tool_calls?: WireCall[] }).tool_calls ?? []) calls.set(c.id, c.function)
          const id = m.tool_call_id ?? ''
          const call = m.role === 'tool' ? calls.get(id) : undefined
          // An assistant step that only called tools has no words, and its empty row would split the tool group.
          if (!call) {
            if (m.content) this.say({ role: m.role as Message['role'], content: m.content })
            return
          }
          // The plan has its own card; a step line for each update would only repeat it.
          if (call.name === 'update_plan') return
          const running = commands.get(id)
          commands.delete(id)
          if (!running) return this.say(resultRow(call, m.content))
          Object.assign(running, resultRow(call, m.content), { endedAt: Date.now() })
          this.keep()
        },
        approve: async (call) => {
          const answer = await this.awaitApproval(call, stopper.signal)
          // The decision log must show what ran without a person (ADR-118). If it cannot be written, nothing runs.
          if (answer === 'auto') {
            const detail = redact(JSON.stringify(call.args), this.knownKeys()).slice(0, 500)
            appendDecision(this.o.dataDir, 'autopilot-tool', { task: this.id, tool: call.name, call: call.id, decision: 'allow', auto: true, detail })
          }
          return answer === 'auto' ? true : answer
        },
        messages: [...pre, ...this.history],
        maxSteps: this.o.maxSteps ?? MAX_STEPS,
        tools: [...TOOLS, ...outside],
      })
    } catch (err) {
      // A failed turn stays in the history: the model must know what it already did.
      if ((err as { code?: unknown }).code === 'no-key') {
        // Nothing ran: the caller takes the message back. After a step, it must not.
        if (!replied) this.history = snapshot
        else delete (err as { code?: unknown }).code
      }
      // The endpoint refuses a tool call without a result.
      const answered = new Set(this.history.map((m) => m.tool_call_id))
      for (const id of calls.keys()) if (!answered.has(id)) this.history.push({ role: 'tool', tool_call_id: id, content: 'error: the turn failed before this finished' })
      throw err
    } finally {
      // runAgent starts each turn CLEAN: keep a taint from an earlier turn.
      if (turnTaint.tainted) this.taint = turnTaint
      this.stopper = null
    }
    this.history = result.messages.slice(pre.length)
    this.stopped = result.stopReason === 'done' ? undefined : result.stopReason
    if (result.stopReason === 'done') return true
    const note = { role: 'assistant' as const, content: this.meter.stopped ? this.meter.stopNote() : STOP_NOTES[result.stopReason] }
    // These two notes say to pick another model.
    if (result.stopReason === 'filtered' || result.stopReason === 'repeat') this.pickedThen = JSON.stringify(this.o.pinNow?.())
    this.history.push(note)
    this.say(note)
    return false
  }

  // How much history one run sends. What a provider refused as too long is remembered for this task and model.
  private fitting(say: boolean) {
    const pin = this.startedWith ?? this.o.pinNow?.()
    const key = `${pin?.provider} ${pin?.model}`
    const most = this.o.tokenBudget?.(this.startedWith) ?? DEFAULT_TOKEN_BUDGET
    return {
      tokenBudget: Math.min(most, this.fits.get(key) ?? most),
      onLeftOut: (budget: number, refused: boolean) => {
        if (refused) this.fits.set(key, budget)
        if (say && !this.messages.some((m) => m.notice && m.content === LEFT_OUT)) this.say({ role: 'tool', notice: true, content: LEFT_OUT })
      },
    }
  }

  private spend(u: Tokens, steps: number): void {
    this.meter.add(u, steps)
    this.keep()
  }

  // Past the stop ceiling: ends the running turn the way Stop does, with the reason (ADR-166). Asked before each
  // further model request, so a reply that finishes the work is kept.
  private stopAtCeiling(): boolean {
    if (!this.stopper || this.stopper.signal.aborted || !this.meter.over()) return false
    this.meter.stopped = true
    this.stopper.abort(this.meter.stopNote())
    this.keep()
    return true
  }

  // The chat function, adding what each reply reports to this task. A reply with no usage adds nothing.
  private readonly counted: ChatFn = async (req) => {
    // One row per request, updated in place. It is not a reply and never enters the history.
    let row: Message | undefined
    if (this.stopAtCeiling()) {
      // Answered a tick later, so the loop sees the stop first.
      await new Promise((r) => setTimeout(r, 0))
      return { text: '', toolCalls: [], model: '' }
    }
    let why = ''
    let waited = 0
    const onWait = (ms: number, kind = 'rate-limit') => {
      why = WAITS[kind] ?? WAITS.server!
      waited += ms
      const now = { content: `${why}, trying again`, waitUntil: Date.now() + ms }
      if (row) Object.assign(row, now), this.keep()
      else this.say((row = { role: 'tool', notice: true, ...now }))
    }
    const r = await (this.startedWith && this.o.chatFor ? this.o.chatFor(this.startedWith) : this.o.chat)({ ...req, session: this.id, onWait }).finally(() => {
      if (!row) return
      Object.assign(row, { content: `${why}. Waited ${Math.ceil(waited / 1000)} s.`, waitUntil: undefined })
      this.keep()
    })
    if (r.usage) this.spend({ input: r.usage.input, output: r.usage.output, cacheRead: r.usage.cached ?? 0, cacheWrite: 0 }, 1)
    return r
  }

  // Fan-out for every provider (ADR-137): each task is its own loop over the same chat function, with read-only
  // tools, the same Stop, and the spawn/parent/done rows Background tasks already draws for Claude's subagents.
  private async runSubagents(call: ProviderCall, signal: AbortSignal): Promise<string> {
    const args = (call.args ?? {}) as { tasks?: unknown }
    const asked = Array.isArray(args.tasks) ? args.tasks : []
    if (asked.length > MAX_SUBAGENTS) {
      return JSON.stringify({ ok: false, error: `at most ${MAX_SUBAGENTS} tasks in one call; ${asked.length} were asked. Use the workflow tool for more, or send several calls.` })
    }
    const wanted = asked
      .map((t, i) => ({
        prompt: cutTo(String((t as { prompt?: unknown })?.prompt ?? '').trim()),
        label: String((t as { label?: unknown })?.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) || `Agent ${i + 1}`,
      }))
      .filter((t) => t.prompt !== '')
    if (wanted.length === 0) return JSON.stringify({ ok: false, error: 'tasks: at least one prompt is required' })
    const agents = await Promise.all(wanted.map((task, i) => this.runSubagent(task, call.id, i, signal)))
    return JSON.stringify({ ok: true, agents })
  }

  // One nested agent: its own context, read-only tools, rows under `batch` so the page groups it with its siblings.
  private async runSubagent(task: { prompt: string; label: string }, batch: string, index: number, signal: AbortSignal): Promise<{ label: string; answer: string; finished?: false }> {
    const id = `${batch}-${index}`
    this.say({ role: 'tool', content: `Agent: ${task.label}`, spawn: id, detail: task.prompt, batch })
    const uses = new Map<string, WireCall['function']>()
    try {
      const result = await runAgent({
        chat: this.counted,
        ...this.fitting(false),
        lastStep: SUBAGENT_LAST,
        signal,
        messages: [{ role: 'system', content: SUBAGENT_SYSTEM }, { role: 'user', content: task.prompt }],
        maxSteps: SUBAGENT_STEPS,
        tools: SUBAGENT_TOOLS,
        execute: async (c) => (await this.exec({ id: c.id, name: c.name, args: c.args as Record<string, unknown> })).output,
        onMessage: (m) => {
          if (m.role === 'assistant') {
            for (const c of (m as { tool_calls?: WireCall[] }).tool_calls ?? []) uses.set(c.id, c.function)
            if (m.content) this.say({ role: 'assistant', content: m.content, parent: id })
          } else if (m.role === 'tool' && m.tool_call_id) {
            const f = uses.get(m.tool_call_id)
            if (f) this.say({ ...resultRow(f, m.content), parent: id })
          }
        },
      })
      const text = cutTo(result.text.trim())
      const done = result.stopReason === 'done'
      const why = result.stopReason === 'max_steps' ? `This agent ran out of steps (${SUBAGENT_STEPS}) and did not finish.` : result.stopReason === 'stopped' ? 'This agent was stopped before it finished.' : STOP_NOTES[result.stopReason as keyof typeof STOP_NOTES]
      const answer = done ? text : [why, text].filter(Boolean).join('\n\n')
      this.say({ role: 'tool', content: '', parent: id, done: done ? 'ok' : 'error', detail: answer })
      return { label: task.label, answer, ...(done ? {} : { finished: false }) }
    } catch (err) {
      const why = (err instanceof Error ? err.message : String(err)).slice(0, 1000)
      this.say({ role: 'tool', content: '', parent: id, done: 'error', detail: why })
      return { label: task.label, answer: `error: ${why}` }
    }
  }

  // A dynamic workflow (ADR-138): the model writes a short script using the hooks the workflow-authoring skill
  // describes, and this runs it. The plan lives in the script, so a 25-agent workflow is ~20 lines of tool call
  // instead of a huge JSON blob that a model's output limit can cut in half. The call is class 'write', so in Co-pilot a
  // person approves the script before it runs; Autopilot runs it without asking (ADR-148).
  private async runWorkflow(call: ProviderCall, signal: AbortSignal): Promise<string> {
    const args = (call.args ?? {}) as { script?: unknown }
    const script = typeof args.script === 'string' ? args.script : ''
    if (script.trim() === '') return JSON.stringify({ ok: false, error: 'script: a JavaScript body is required' })
    if (script.length > MAX_WORKFLOW_CHARS) return JSON.stringify({ ok: false, error: `script: at most ${MAX_WORKFLOW_CHARS} characters` })
    const source = stripWorkflowExports(script)
    try {
      new Bun.Transpiler({ loader: 'js' }).transformSync(`async () => {${source}\n}`) // a syntax error is reported before a thread starts
    } catch (err) {
      const why = (err as { errors?: { message?: string }[] }).errors?.[0]?.message ?? (err instanceof Error ? err.message : String(err))
      return JSON.stringify({ ok: false, error: `script does not compile: ${why.slice(0, 300)}` })
    }
    let made = 0
    let running = 0
    const waiting: (() => void)[] = []
    const slot = async <T>(work: () => Promise<T>): Promise<T> => {
      if (running >= MAX_WORKFLOW_ACTIVE) await new Promise<void>((go) => waiting.push(go))
      running++
      try { return await work() } finally { running--; waiting.shift()?.() }
    }
    // One signal for every sub-agent: Stop (the task's signal) and the timeout both abort it.
    const stop = new AbortController()
    const link = () => stop.abort()
    if (signal.aborted) stop.abort()
    signal.addEventListener('abort', link, { once: true })
    const agent = async (prompt: unknown, label: unknown): Promise<string> => {
      if (stop.signal.aborted) throw new Error('stopped')
      if (made >= MAX_WORKFLOW_AGENTS) throw new Error(`at most ${MAX_WORKFLOW_AGENTS} agents in one workflow`)
      const task = {
        prompt: cutTo(String(prompt ?? '').trim()),
        label: String(label ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) || `Agent ${made + 1}`,
      }
      if (task.prompt === '') throw new Error('agent(): a prompt is required')
      const index = made++
      return slot(() => this.runSubagent(task, call.id, index, stop.signal)).then((r) => r.answer)
    }
    const url = URL.createObjectURL(new Blob([WORKFLOW_WORKER], { type: 'text/javascript' }))
    const worker = new Worker(url)
    let timer: ReturnType<typeof setTimeout> | undefined
    let notes = 0 // a script cannot flood the thread with log() calls
    try {
      const done = new Promise<string>((ok, no) => {
        timer = setTimeout(() => no(new Error('the workflow ran over 10 minutes')), WORKFLOW_TIMEOUT_MS)
        stop.signal.addEventListener('abort', () => no(new Error('stopped')), { once: true })
        worker.onerror = (e) => no(new Error(e.message || 'the script crashed'))
        worker.onmessage = (e: MessageEvent) => {
          const m = e.data as { id?: number; op?: string; a?: unknown; b?: unknown; done?: string; fail?: string }
          if (m.done !== undefined) return ok(m.done)
          if (m.fail !== undefined) return no(new Error(m.fail))
          const reply = (value: unknown, error?: string) => { try { worker.postMessage({ id: m.id, value, error }) } catch { /* the worker is gone */ } }
          if (m.op === 'agent') agent(m.a, m.b).then((v) => reply(v), (err: unknown) => reply(undefined, err instanceof Error ? err.message : String(err)))
          else {
            const text = String(m.a ?? '').replace(/\s+/g, ' ')
            if (++notes <= 500) this.say({ role: 'tool', content: m.op === 'phase' ? `Phase: ${text.slice(0, 120)}` : text.slice(0, 300) })
            reply(undefined)
          }
        }
        worker.postMessage({ source })
      })
      const text = await done
      return JSON.stringify({ ok: true, agents: made, result: cutTo(text) })
    } catch (err) {
      return JSON.stringify({ ok: false, agents: made, error: (err instanceof Error ? err.message : String(err)).slice(0, 500) })
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', link)
      stop.abort() // sub-agents still running when the script ended, timed out or was stopped
      worker.terminate()
      URL.revokeObjectURL(url)
    }
  }

  // Takes the message back when there was no key to send it with (routes-agent.ts).
  truncate(length: number): void {
    this.session.truncate(length)
    this.claudeRows = Math.min(this.claudeRows, length)
    this.keep()
  }

  // The commands this project adds to the list that asks in Autopilot (ADR-183). No file, or one that cannot be read: none.
  private ownAsks(): string[][] {
    try { return askList(readFileSync(join(this.cwd, '.flisk', 'ask'), 'utf8')) } catch { return [] }
  }

  // Mints an approval on the approval origin and polls its status until a decision or expiry.
  // In Autopilot Code answers itself. The mode is read live, so switching back stops the next call of a running turn.
  // Autopilot allows every call, including web_fetch, connectors, the person's MCP server, another folder and a
  // loaded skill's text (ADR-148), except a short list of destructive commands (ADR-183); each one is still written
  // to the decision log by the caller.
  private async awaitApproval(call: ProviderCall, gone?: AbortSignal): Promise<boolean | 'auto' | { note: string; system?: true; expired?: true }> {
    // A tool of the person's own MCP server, or another folder, brings in content from outside the project.
    if (call.name.startsWith('mcp__') || call.name === 'add_folder') this.outside = true
    // Claude's WebFetch and WebSearch always ask, also in Autopilot: an address or a query built from injected text can carry what was read out of the machine.
    const sendsOut = call.name === 'WebFetch' || call.name === 'WebSearch'
    const step = redact([call.name, commandLine(String((call.args as { command?: unknown; file_path?: unknown } | undefined)?.command ?? (call.args as { file_path?: unknown } | undefined)?.file_path ?? targetOf(call.args))).slice(0, 120)].filter(Boolean).join(': '), this.knownKeys())
    // Asked again, so it is no longer waiting from before.
    if (this.unasked === step) this.unasked = undefined
    const granted = this.o.unattended?.(this.id, call)
    if (granted) return gone?.aborted ? false : granted === 'allow' ? 'auto' : { note: granted.note, system: true }
    const autopilot = this.session.mode === 'autopilot' && this.o.approvals.autopilot?.() === 'on'
    // A server of the cabinet that uses the person's account asks too: what it changes there cannot be undone here (ADR-188).
    const why = autopilot ? (this.o.cabinet?.asks(call.name) ?? whyAsk(call.name, call.args, this.ownAsks())) : null
    if (autopilot && !sendsOut && !why) {
      return gone?.aborted ? false : 'auto'
    }
    // The card shows at most CARD_MAX_CHARS of a string, so a call with a longer one could be approved partly unseen.
    if (overCard(call.args)) return { note: `A value in it is over ${CARD_MAX_CHARS} characters, more than the approval card can show. Send it in smaller pieces.`, system: true }
    const key = this.outside ? null : exactKey(call, this.cwd)
    if (key !== null && this.grants.has(key)) {
      if (gone?.aborted) return false
      // Written first: if the log cannot be written, this throws and nothing runs.
      appendDecision(this.o.dataDir, 'exact-command-allow', { task: this.id, tool: call.name, call: call.id, decision: 'allow', auto: true, detail: redact(key, this.knownKeys()).slice(0, 500) })
      return true
    }
    const approvalId = this.o.approvals.open(approvalPayload(this.id, call, why), key !== null, redact(String(this.title ?? this.goal?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 100), this.knownKeys()) || undefined)
    this.cards.set(approvalId, { call, why, expiresAt: Date.now() + (this.o.approvalTtlMs ?? 10 * 60 * 1000) })
    // The asker gave up (stopped, or Claude Code no longer waits): expire the card at once.
    const drop = () => this.o.approvals.cancel?.(approvalId)
    gone?.addEventListener('abort', drop, { once: true })
    if (gone?.aborted) drop()
    if (!this.asking.length) this.waitingFrom = Date.now()
    this.asking.push(step)
    this.keep()
    try {
      for (;;) {
        const st = this.o.approvals.status(approvalId)
        const extra = st === 'pending' ? undefined : this.o.approvals.extra?.(approvalId)
        if (st === 'approved') {
          if (extra?.always && key !== null) this.grants.add(key)
          return true
        }
        if (st === 'expired') {
          // Stop also expires the card; the person who pressed it is not being waited for.
          if (!this.stopper?.signal.aborted) {
            this.unasked = step
            this.keep()
          }
          return { note: 'the approval card expired before anyone answered it, so nothing was run', expired: true }
        }
        if (st !== 'pending') return extra?.note ? { note: extra.note } : false
        await sleep(this.o.pollMs ?? 250)
      }
    } finally {
      gone?.removeEventListener('abort', drop)
      this.cards.delete(approvalId)
      this.asking.splice(this.asking.indexOf(step), 1)
      if (!this.asking.length) this.waited += Date.now() - this.waitingFrom
      this.keep()
    }
  }
}

export interface AgentRuntime {
  openSession(taskId: string, mode: Mode, goal?: Goal, worktree?: Worktree, note?: string): TaskAgent
  /** Threads from earlier runs. Each comes back in the mode it was left in (ADR-163). */
  restore(): { id: string; goal: Goal; mode: Mode; session: TaskAgent }[]
  fork(from: string, taskId: string, upTo: number, goal: Goal): TaskAgent
  runTurn(taskId: string): Promise<boolean | void>
  /** The folder a task works in when it is not the project's: its worktree, even when that folder is gone. */
  rootOf(taskId: string): string | undefined
  undo: { listChanges: typeof listChanges; planUndo: typeof planUndo; undoTask: typeof undoTask; taskDiff: typeof taskDiff; gitChanged(dir: string): Promise<string[]> }
}

export function createAgentRuntime(o: RuntimeOpts): AgentRuntime {
  const agents = new Map<string, TaskAgent>()
  // Another project's task, or another window's, is known only by its file. One that cannot be read may still be open.
  const finished = (taskId: string): boolean => {
    const agent = agents.get(taskId)
    if (agent) return agent.finished()
    try {
      return JSON.parse(readFileSync(join(o.dataDir, 'threads', `${taskId}.json`), 'utf8')).archived === true
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'ENOENT'
    }
  }
  return {
    openSession: (taskId, mode, goal, worktree, note) => {
      const agent = new TaskAgent(o, taskId, mode, goal)
      agent.useWorktree(worktree, note)
      agents.set(taskId, agent)
      return agent
    },
    restore: () =>
      (o.keepThreads ? loadThreads(o.dataDir, realpathSync(o.root)) : []).map((t) => {
        const mode: Mode = t.mode === 'autopilot' ? 'autopilot' : 'ask'
        const session = new TaskAgent(o, t.id, mode, t.goal, t)
        agents.set(t.id, session)
        return { id: t.id, goal: t.goal, mode, session }
      }),
    fork: (from, taskId, upTo, goal) => {
      const agent = agents.get(from)!.forkInto(taskId, upTo, goal)
      agents.set(taskId, agent)
      return agent
    },
    runTurn: async (taskId) => agents.get(taskId)?.run(),
    rootOf: (taskId) => agents.get(taskId)?.workRoot(),
    undo: {
      listChanges: (dir, task, since) => {
        tidyJournal(dir, finished)
        return listChanges(dir, task, since)
      },
      planUndo,
      undoTask,
      taskDiff,
      // What Git shows as changed in a folder, by name. Nothing when it is no repository or Git cannot say.
      gitChanged: async (dir) => {
        const r = await gitRead(dir, { sub: 'status', flags: ['-s', '--untracked-files=all'] }).catch(() => null)
        return r?.ok ? parseStatus(r.stdout).entries.map((f) => f.path).filter((p) => !p.startsWith('../') && !isSecretPath(p)) : []
      },
    },
  }
}
