// Per-task agent runtime: wires session.ts (mode, transcript), the executor (tools/executor.ts), the agent
// loop (loop.ts) and the provider chat into the object routes-agent.ts expects. Approvals are minted on the
// approval origin (approval.ts, the only minter); this module only waits for the decision and reads status.
import { fromRemote, loadSkills } from './skills'
import { deleteThread, loadThreads, saveThread, threadStamp, type Thread } from './threads'
import type { ChecklistItem, Goal } from '../../packages/core/src/goal'
import type { Effort } from '../../packages/core/src/policy'
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import type { Mode } from '../../packages/core/src/gate'
import { runAgent, type ChatFn } from '../../packages/core/src/loop'
import { isConnector } from '../../packages/core/src/connectors'
import { pinnedFetch } from '../../packages/core/src/tools/web-fetch'
import { appendDecision } from '../../packages/core/src/journal'
import { loadKey } from '../../packages/core/src/keystore'
import { redact } from '../../packages/core/src/redact'
import { textOf, type ImagePart, type Msg, type ToolCall as ProviderCall } from '../../packages/core/src/provider'
import { TOOLS, SUBAGENT_TOOLS, CLEAN, afterResult, type TaintState } from '../../packages/core/src/modes'
import { Session, type Message, type PendingApproval, type ToolCall as SessionCall } from '../../packages/core/src/session'
import { createExecutor } from '../../packages/core/src/tools/executor'
import { listChanges, taskDiff, undoTask } from '../../packages/core/src/undo'
import { planOf, type ClaudeTurn } from './claude-agent'
import type { AgentSession } from './routes-agent'

// A command result is JSON for the model; the person reads what it printed.
export function printed(result: string): { text: string; failed: boolean } {
  try {
    const r = JSON.parse(result) as { ok?: boolean; error?: unknown; reason?: unknown; code?: number | null; stdout?: string; stderr?: string; timedOut?: boolean }
    if (r.ok === false) return { text: String(r.error ?? r.reason ?? result), failed: true }
    if (typeof r.stdout !== 'string') return { text: result, failed: false }
    const exit = r.timedOut ? 'timed out' : r.code === 0 ? '' : `exit ${r.code}`
    return { text: [r.stdout, r.stderr, exit].filter(Boolean).join('\n').trimEnd(), failed: exit !== '' }
  } catch {
    return { text: result, failed: result.startsWith('error:') }
  }
}

const VERB: Record<string, string> = { read_file: 'Read', list_dir: 'Explored', search: 'Explored', git_read: 'Explored', write_file: 'Wrote', edit_file: 'Updated', run_command: 'Ran', subagents: 'Agents', workflow: 'Workflow' }

type WireCall = { id: string; function: { name: string; arguments: string } }

function targetOf(args: unknown): string {
  const a = (args ?? {}) as Record<string, unknown>
  return String(Array.isArray(a.argv) ? a.argv.join(' ') : (a.argv ?? a.path ?? a.pattern ?? a.url ?? a.q ?? a.near ?? a.name ?? a.from ?? (Array.isArray(a.args) ? a.args.join(' ') : (a.args ?? '')))).replace(/\s+/g, ' ').slice(0, 200)
}

// The transcript says what each call did, in the same words for every model. The model history keeps the raw result.
function resultRow(call: WireCall['function'], result: string): Message {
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
  if (call.name === 'run_command' && a.argv !== undefined) return JSON.stringify([call.name, a.argv, root])
  if (call.name === 'Bash' && typeof a.command === 'string') return JSON.stringify([call.name, a.command, a.cwd ?? root])
  return null
}

export interface ApprovalPort {
  /** `exact`: the page may offer "Allow this exact command for this task". */
  open(payload: unknown, exact?: boolean): string
  extra?(id: string): { note?: string; always?: boolean }
  status(id: string): string
  cancel?(id: string): void
  /** 'on' once the person confirmed Autopilot on the approval origin (ADR-126). */
  autopilot?(): string
}

/** An outside agent that runs the whole turn itself, behind the same approval cards. Returns its answer text. */
export type ExternalTurn = (turn: ClaudeTurn) => Promise<string>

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
  maxSteps?: number
  /** Non-null when the active provider is an outside agent. Read at the start of every turn. */
  external?: () => ExternalTurn | null
  /** Keep threads on disk and bring them back at the next start (ADR-131). */
  keepThreads?: boolean
}

// The exact object the approval page must hash and echo back. Keys are canonicalised by approval.ts.
export function approvalPayload(taskId: string, call: { name: string; args: unknown }) {
  return { task: taskId, tool: call.name, args: call.args }
}

const MAX_STEPS = 50
const MAX_EARLIER_CHARS = 40_000
const MAX_SUBAGENTS = 16
const SUBAGENT_STEPS = 6
const SUBAGENT_SYSTEM = [
  'You are one of several agents working at the same time. Only what you answer is returned to the agent that asked.',
  'Use the read tools you have (project files, git, maps, weather). You cannot write, run commands or start more agents.',
  'Find the answer from the tools, keep it under 200 words, and do not repeat the question.',
].join(' ')
const MAX_WORKFLOW_CHARS = 20_000
const MAX_WORKFLOW_AGENTS = 100
const MAX_WORKFLOW_ACTIVE = 5
const WORKFLOW_TIMEOUT_MS = 10 * 60 * 1000
// eslint-disable-next-line @typescript-eslint/no-implied-eval -- the workflow body is plain JavaScript, run with only
// the hooks it was given; the call is a 'write', so a person approves the script before this executes.
const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor as new (...args: string[]) => (...a: unknown[]) => Promise<unknown>

// The workflow-authoring skill's scripts start with `export const meta`. An AsyncFunction body cannot parse `export`,
// so those statements are turned into plain declarations (or dropped) before compiling.
function stripWorkflowExports(source: string): string {
  return source
    .replace(/^\s*export\s+default\s+/m, '')
    .replace(/^\s*export\s+const\s+(meta|workflow)\b/gm, 'const $1')
    .replace(/^\s*export\s+(async\s+)?function\s+/gm, '$1function ')
    .replace(/^\s*export\s*\{[^}]*\}\s*;?\s*$/gm, '')
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return String(value)
  }
}
const STOP_NOTES = {
  stopped: 'Stopped by you.',
  max_steps: `Paused at the limit of ${MAX_STEPS} steps for one message. Send "continue" to go on.`,
  cut: "The model's reply hit its output limit and was cut off. Nothing from a half-written tool call was run. Ask for a smaller step.",
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

interface Card { call: ProviderCall; expiresAt: number }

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
  // Files the person put back with Undo that the outside agent has not been told about.
  private readonly undonePaths = new Set<string>()
  private readonly cards = new Map<string, Card>()
  private queue: Promise<void> = Promise.resolve()
  // Task-scoped and sticky (ADR-115 T1/T2): carried across turns, cleared only by a UI action.
  private taint: TaintState = CLEAN
  private readonly claudeSession = { id: randomUUID() as string, started: false }
  // How much of the history Claude's session already holds.
  private claudeSeen = 0
  // The same in transcript messages: this is what is saved, because the history is rebuilt at a restart.
  private claudeRows = 0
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
  private deleted = false
  // Exact commands the person allowed for this task. In memory only: a restart forgets them.
  private readonly grants = new Set<string>()
  // Content from outside the project reached this task. Sticky, and no command is allowed by itself after it.
  private outside = false
  // Other folders the person allowed for this task (ADR-135). Never saved: a command could write the thread file.
  private readonly folders: string[] = []
  // Folders of local skills the person loaded in this task (ADR-140): read-only, and only their own files.
  private readonly skillFolders = new Set<string>()

  constructor(o: RuntimeOpts, id: string, mode: Mode, goal?: Goal, saved?: Thread & { stamp?: string | null }) {
    this.goal = goal
    this.o = o
    this.id = id
    // tokenCeiling is 0 because provider.chat returns no usage; the ceiling is not charged yet (see report).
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
    const skillRoots = () => [...this.skillFolders]
    this.exec = createExecutor({
      // Read when a command starts, so Stop ends it.
      env: {
        root: o.root,
        dataDir: o.dataDir,
        webFetch: { fetch: pinnedFetch },
        get signal() { return stopSignal() },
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
    this.outside = saved.outside === true
    this.stamp = saved.stamp ?? null
    Object.assign(this.claudeSession, { id: saved.claude.id, started: saved.claude.started })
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
        if (!m.parent && m.content) steps.push(m.content)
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
      saveThread(this.o.dataDir, { id: this.fileId, root: realpathSync(this.o.root), goal, messages, claude: { ...this.claudeSession, seen: this.claudeRows }, running: this.running, createdAt: this.createdAt, archived: this.archived, pinned: this.pinnedTask, outside: this.outside, ...(this.title ? { title: clean(this.title, true) } : {}) })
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
    const { images, ...plain } = msg
    this.session.append(msg.role === 'user' ? { ...plain, at: Date.now() } : plain)
    // The transcript keeps what was typed; the model gets the skill's text (ADR-129).
    const skipped: string[] = []
    const skill = msg.role === 'user' && this.o.skillsDir ? loadSkills(msg.content, this.o.skillsDir, (name, why) => skipped.push(`Skill ${name} not loaded: ${why}`)) : null
    for (const name of skill?.names ?? []) this.session.append({ role: 'tool', content: `Skill ${name} loaded` })
    for (const content of skipped) this.session.append({ role: 'tool', content })
    if (skill?.outside) this.outside = true
    // The skill's own references and scripts stay reachable for the rest of the task (ADR-140).
    for (const folder of skill?.folders ?? []) this.skillFolders.add(folder)
    this.pendingUser.push({ role: msg.role, content: skill?.prompt ?? msg.content, ...(images?.length ? { images } : {}) })
    this.keep()
  }

  // Approval cards still waiting for a decision on the approval origin.
  pending(): readonly PendingApproval[] {
    const out: PendingApproval[] = []
    for (const [id, c] of this.cards) {
      if (this.o.approvals.status(id) !== 'pending') continue
      const call: SessionCall = { id: c.call.id, name: c.call.name, args: (c.call.args ?? {}) as Record<string, unknown> }
      out.push({ id, call, expiresAt: c.expiresAt })
    }
    return out
  }

  // One turn at a time per task: concurrent POSTs queue behind the running loop.
  // False: the turn ended without finishing (Stop, the step limit, a cut reply).
  run(): Promise<boolean> {
    const next = this.queue.then(async () => {
      this.running = true
      // The step in progress belonged to the last turn: none is marked until this turn's own list says so.
      if (this.goal) this.goal = { ...this.goal, checklist: this.goal.checklist.map(({ active: _, ...item }) => item) }
      this.keep()
      try {
        return await this.runOnce()
      } catch (err) {
        const e = err as { code?: unknown; name?: string; hint?: unknown }
        // With no key nothing ran, and the caller takes the message back.
        const hint = e.name === 'AgentError' && typeof e.hint === 'string' ? ` ${e.hint}` : ''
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
  }

  setEffort(effort: Effort): void {
    this.effort = effort
  }

  // The thread's file goes for good, and nothing writes it again.
  remove(): void {
    this.deleted = true
    deleteThread(this.o.dataDir, this.fileId)
  }

  meta(): { title?: string; archived: boolean; pinned?: boolean } {
    return { ...(this.title ? { title: this.title } : {}), archived: this.archived, ...(this.pinnedTask ? { pinned: true } : {}) }
  }

  // An empty title takes the name away.
  setMeta(patch: { title?: string; archived?: boolean; pinned?: boolean }): void {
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
  // and Claude a session of its own. What came from outside the project came along, so those marks do too.
  forkInto(id: string, upTo: number, goal: Goal): TaskAgent {
    const messages = this.session.messages.slice(0, upTo + 1).map((m) => ({ ...m }))
    const copy = new TaskAgent(this.o, id, 'ask', goal, { id, root: this.o.root, goal, messages, claude: { id: randomUUID(), started: false, seen: 0 }, running: false, createdAt: Date.now(), outside: this.outside })
    copy.taint = this.taint
    copy.keep()
    return copy
  }

  checklist(): readonly ChecklistItem[] | undefined {
    return this.goal?.checklist.length ? this.goal.checklist : undefined
  }

  private say(m: Message): void {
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

  private async runExternal(external: ExternalTurn): Promise<boolean> {
    let finished = true
    const turn = this.pendingUser.splice(0)
    this.stopper = new AbortController()
    // Claude's own session still believes its edits are on disk.
    const told = [...this.undonePaths]
    const note = told.length ? [`Note from Flisk Code: the person used Undo. These files are back as they were before your changes (a file you created is gone): ${told.join(', ')}`] : []
    try {
      const text = await external({
        taskId: this.id,
        session: this.claudeSession,
        // Claude Code gets no images from here; say so rather than let the text promise one (ADR-141).
        prompt: [
          ...this.earlier(),
          ...note,
          ...turn.map((m) => {
            const images = m.images?.length ?? 0
            return images ? `${textOf(m.content)}\n\n[${images} attached image${images === 1 ? '' : 's'} not passed to this model]` : textOf(m.content)
          }),
        ].join('\n\n'),
        mode: this.session.mode,
        effort: this.effort,
        folders: this.folders,
        say: (m) => this.say(m),
        changed: () => this.keep(),
        plan: (checklist) => {
          if (this.goal) this.goal = { ...this.goal, checklist }
          this.keep()
        },
        approve: (call, gone) => this.awaitApproval(call, gone),
        signal: this.stopper.signal,
        halt: () => { finished = false },
      })
      // Words only: an image was never passed on this path, so it must not linger on a history entry either.
      this.history.push(...turn.map((m) => ({ role: m.role, content: textOf(m.content) })), { role: 'assistant', content: text })
      this.claudeSeen = this.history.length
      this.claudeRows = this.session.messages.length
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

  private async runOnce(): Promise<boolean> {
    const external = this.o.external?.()
    if (external) return this.runExternal(external)
    const snapshot = [...this.history]
    this.history.push(...this.pendingUser.splice(0).map(wire))
    let turnTaint: TaintState = CLEAN
    let replied = false
    const calls = new Map<string, WireCall['function']>()
    const commands = new Map<string, Message>() // rows of commands that are running
    const stopper = (this.stopper = new AbortController())
    let result: Awaited<ReturnType<typeof runAgent>>
    try {
      result = await runAgent({
        chat: this.o.chat,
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
        messages: [...this.history],
        maxSteps: this.o.maxSteps ?? MAX_STEPS,
        tools: TOOLS,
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
    this.history = result.messages
    if (result.stopReason === 'done') return true
    const note = { role: 'assistant' as const, content: STOP_NOTES[result.stopReason] }
    this.history.push(note)
    this.say(note)
    return false
  }

  // Fan-out for every provider (ADR-137): each task is its own loop over the same chat function, with read-only
  // tools, the same Stop, and the spawn/parent/done rows Parallel execution already draws for Claude's subagents.
  private async runSubagents(call: ProviderCall, signal: AbortSignal): Promise<string> {
    const args = (call.args ?? {}) as { tasks?: unknown }
    const asked = Array.isArray(args.tasks) ? args.tasks : []
    if (asked.length > MAX_SUBAGENTS) {
      return JSON.stringify({ ok: false, error: `at most ${MAX_SUBAGENTS} tasks in one call; ${asked.length} were asked. Use the workflow tool for more, or send several calls.` })
    }
    const wanted = asked
      .map((t, i) => ({
        prompt: String((t as { prompt?: unknown })?.prompt ?? '').trim().slice(0, 4000),
        label: String((t as { label?: unknown })?.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) || `Agent ${i + 1}`,
      }))
      .filter((t) => t.prompt !== '')
    if (wanted.length === 0) return JSON.stringify({ ok: false, error: 'tasks: at least one prompt is required' })
    const agents = await Promise.all(wanted.map((task, i) => this.runSubagent(task, call.id, i, signal)))
    return JSON.stringify({ ok: true, agents })
  }

  // One nested agent: its own context, read-only tools, rows under `batch` so the page groups it with its siblings.
  private async runSubagent(task: { prompt: string; label: string }, batch: string, index: number, signal: AbortSignal): Promise<{ label: string; answer: string }> {
    const id = `${batch}-${index}`
    this.say({ role: 'tool', content: `Agent: ${task.label}`, spawn: id, detail: task.prompt, batch })
    const uses = new Map<string, WireCall['function']>()
    try {
      const result = await runAgent({
        chat: this.o.chat,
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
      const answer = result.text.trim().slice(0, 4000)
      this.say({ role: 'tool', parent: id, done: result.stopReason === 'done' ? 'ok' : 'error', detail: answer || `stopped: ${result.stopReason}` })
      return { label: task.label, answer }
    } catch (err) {
      const why = (err instanceof Error ? err.message : String(err)).slice(0, 1000)
      this.say({ role: 'tool', parent: id, done: 'error', detail: why })
      return { label: task.label, answer: `error: ${why}` }
    }
  }

  // A dynamic workflow (ADR-138): the model writes a short script using the hooks the workflow-authoring skill
  // describes, and this runs it. The plan lives in the script, so a 25-agent workflow is ~20 lines of tool call
  // instead of a huge JSON blob that a model's output limit can cut in half. The call is class 'write', so a person
  // approves the script before it runs (Autopilot may answer that card, per ADR-126).
  private async runWorkflow(call: ProviderCall, signal: AbortSignal): Promise<string> {
    const args = (call.args ?? {}) as { script?: unknown }
    const script = typeof args.script === 'string' ? args.script : ''
    if (script.trim() === '') return JSON.stringify({ ok: false, error: 'script: a JavaScript body is required' })
    if (script.length > MAX_WORKFLOW_CHARS) return JSON.stringify({ ok: false, error: `script: at most ${MAX_WORKFLOW_CHARS} characters` })
    const source = stripWorkflowExports(script)
    let fn: (...a: unknown[]) => Promise<unknown>
    try {
      fn = new AsyncFunction('agent', 'parallel', 'pipeline', 'phase', 'log', 'args', 'budget', source) as typeof fn
    } catch (err) {
      return JSON.stringify({ ok: false, error: `script does not compile: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}` })
    }
    let made = 0
    let running = 0
    const waiting: (() => void)[] = []
    const slot = async <T>(work: () => Promise<T>): Promise<T> => {
      if (running >= MAX_WORKFLOW_ACTIVE) await new Promise<void>((go) => waiting.push(go))
      running++
      try { return await work() } finally { running--; waiting.shift()?.() }
    }
    const agent = async (prompt: unknown, opts: { label?: unknown } = {}): Promise<string> => {
      if (signal.aborted) throw new Error('stopped')
      if (made >= MAX_WORKFLOW_AGENTS) throw new Error(`at most ${MAX_WORKFLOW_AGENTS} agents in one workflow`)
      const task = {
        prompt: String(prompt ?? '').trim().slice(0, 4000),
        label: String(opts?.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) || `Agent ${made + 1}`,
      }
      if (task.prompt === '') throw new Error('agent(): a prompt is required')
      const index = made++
      return slot(() => this.runSubagent(task, call.id, index, signal)).then((r) => r.answer)
    }
    const parallel = async (thunks: unknown): Promise<unknown[]> => {
      if (!Array.isArray(thunks)) return []
      return Promise.all(thunks.map(async (t) => {
        try { return await (t as () => unknown)() } catch { return null }
      }))
    }
    const pipeline = async (items: unknown, ...stages: Array<(value: unknown, item: unknown, index: number) => unknown>): Promise<unknown[]> => {
      const list = Array.isArray(items) ? items : []
      return Promise.all(list.map(async (item, i) => {
        let value: unknown = item
        for (const stage of stages) {
          try { value = await stage(value, item, i) } catch { return null }
        }
        return value
      }))
    }
    const phase = (title: unknown) => this.say({ role: 'tool', content: `Phase: ${String(title ?? '').replace(/\s+/g, ' ').slice(0, 120)}` })
    const log = (message: unknown) => this.say({ role: 'tool', content: String(message ?? '').replace(/\s+/g, ' ').slice(0, 300) })
    const budget = { total: null as number | null, spent: () => 0, remaining: () => Infinity }
    const timer = new Promise<never>((_, fail) => setTimeout(() => fail(new Error('the workflow ran over 10 minutes')), WORKFLOW_TIMEOUT_MS))
    try {
      const result = await Promise.race([fn(agent, parallel, pipeline, phase, log, undefined, budget), timer])
      const text = typeof result === 'string' ? result : safeJson(result)
      return JSON.stringify({ ok: true, agents: made, result: text.slice(0, 4000) })
    } catch (err) {
      return JSON.stringify({ ok: false, agents: made, error: (err instanceof Error ? err.message : String(err)).slice(0, 500) })
    }
  }

  // Takes the message back when there was no key to send it with (routes-agent.ts).
  truncate(length: number): void {
    this.session.truncate(length)
    this.claudeRows = Math.min(this.claudeRows, length)
    this.keep()
  }

  // Mints an approval on the approval origin and polls its status until a decision or expiry.
  // In Autopilot Code answers itself. The mode is read live, so switching back stops the next call of a running turn.
  // web_fetch, connector calls, the person's MCP server and another folder are still asked about
  // (ADR-113, ADR-128, ADR-133, ADR-135).
  private async awaitApproval(call: ProviderCall, gone?: AbortSignal): Promise<boolean | 'auto' | { note: string }> {
    // A tool of the person's own MCP server, or another folder, brings in content from outside the project.
    if (call.name.startsWith('mcp__') || call.name === 'add_folder') this.outside = true
    if (this.session.mode === 'autopilot' && call.name !== 'web_fetch' && call.name !== 'add_folder' && !isConnector(call.name) && !call.name.startsWith('mcp__') && !this.session.messages.some(fromRemote) && this.o.approvals.autopilot?.() === 'on') {
      return gone?.aborted ? false : 'auto'
    }
    const key = this.outside ? null : exactKey(call, this.o.root)
    if (key !== null && this.grants.has(key)) {
      if (gone?.aborted) return false
      // Written first: if the log cannot be written, this throws and nothing runs.
      appendDecision(this.o.dataDir, 'exact-command-allow', { task: this.id, tool: call.name, call: call.id, decision: 'allow', auto: true, detail: redact(key, this.knownKeys()).slice(0, 500) })
      return true
    }
    const approvalId = this.o.approvals.open(approvalPayload(this.id, call), key !== null)
    this.cards.set(approvalId, { call, expiresAt: Date.now() + (this.o.approvalTtlMs ?? 10 * 60 * 1000) })
    // The asker gave up (stopped, or Claude Code no longer waits): expire the card at once.
    const drop = () => this.o.approvals.cancel?.(approvalId)
    gone?.addEventListener('abort', drop, { once: true })
    if (gone?.aborted) drop()
    try {
      for (;;) {
        const st = this.o.approvals.status(approvalId)
        const extra = st === 'pending' ? undefined : this.o.approvals.extra?.(approvalId)
        if (st === 'approved') {
          if (extra?.always && key !== null) this.grants.add(key)
          return true
        }
        if (st !== 'pending') return extra?.note ? { note: extra.note } : false
        await sleep(this.o.pollMs ?? 250)
      }
    } finally {
      gone?.removeEventListener('abort', drop)
      this.cards.delete(approvalId)
    }
  }
}

export interface AgentRuntime {
  openSession(taskId: string, mode: Mode, goal?: Goal): TaskAgent
  /** Threads from earlier runs. Each comes back in the asking mode (ADR-126). */
  restore(): { id: string; goal: Goal; session: TaskAgent }[]
  fork(from: string, taskId: string, upTo: number, goal: Goal): TaskAgent
  runTurn(taskId: string): Promise<boolean | void>
  undo: { listChanges: typeof listChanges; undoTask: typeof undoTask; taskDiff: typeof taskDiff }
}

export function createAgentRuntime(o: RuntimeOpts): AgentRuntime {
  const agents = new Map<string, TaskAgent>()
  return {
    openSession: (taskId, mode, goal) => {
      const agent = new TaskAgent(o, taskId, mode, goal)
      agents.set(taskId, agent)
      return agent
    },
    restore: () =>
      (o.keepThreads ? loadThreads(o.dataDir, realpathSync(o.root)) : []).map((t) => {
        const session = new TaskAgent(o, t.id, 'ask', t.goal, t)
        agents.set(t.id, session)
        return { id: t.id, goal: t.goal, session }
      }),
    fork: (from, taskId, upTo, goal) => {
      const agent = agents.get(from)!.forkInto(taskId, upTo, goal)
      agents.set(taskId, agent)
      return agent
    },
    runTurn: async (taskId) => agents.get(taskId)?.run(),
    undo: { listChanges, undoTask, taskDiff },
  }
}
