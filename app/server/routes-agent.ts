// Agent route handler factory for /api/tasks, /api/tasks/:id/messages, /mode and /stop, /api/autopilot, /api/approvals /api/undo and /api/diff.
// Mounted by index.ts behind guard(). Every dependency is injected as a narrow port, so this module never
// imports the executor and never touches the filesystem directly. GET /api/approvals is the ADR-109 Decision 6 re-plan.
// Approval decisions are NOT made here: they happen on the approval origin (ADR-105).
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import type { Mode } from '../../packages/core/src/gate'
import type { Effort } from '../../packages/core/src/policy'
import type { ChecklistItem, Goal, GoalInput } from '../../packages/core/src/goal'
import type { ChangeSummary, UndoResult } from '../../packages/core/src/undo'
import type { Message, PendingApproval } from '../../packages/core/src/session'
import type { ImagePart } from '../../packages/core/src/provider'
import { payloadHash } from './approval'

function realpathOrSelf(p: string): string {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}

export interface AgentSession {
  readonly id: string
  readonly messages: readonly Message[]
  append(msg: Message): void
  /** Drops transcript entries after `length`; used only when there was no key to send with. */
  truncate?(length: number): void
  pending(): readonly PendingApproval[]
  /** True while a turn that can be stopped is running. */
  busy?(): boolean
  /** Stops that turn. False when there was nothing to stop. */
  stop?(): boolean
  /** The permission mode of the turns from now on. Set by the UI only. */
  setMode?(mode: Mode): void
  /** How hard the model should think, from now on. */
  setEffort?(effort: Effort): void
  /** The person's own name for the task, and whether they put it away. */
  meta?(): { title?: string; archived: boolean; pinned?: boolean }
  setMeta?(patch: { title?: string; archived?: boolean; pinned?: boolean }): void
  /** Deletes what was saved of the task. */
  remove?(): void
  /** When the last message was written, or when the task was made. */
  updatedAt?(): number
  /** The plan the agent keeps, when it has one. */
  checklist?(): readonly ChecklistItem[] | undefined
  /** The person put these files back with Undo. The agent is told with the next message. */
  undone?(paths: readonly string[]): void
  /** Pins or unpins one message of the transcript. */
  pin?(index: number, on: boolean): void
}

export interface GoalOps {
  createGoal(input: GoalInput): Goal
  start(g: Goal): Goal
}

export interface UndoOps {
  listChanges(dir: string, task: string): ChangeSummary
  undoTask(dir: string, task: string): UndoResult
  taskDiff?(dir: string, task: string, path: string, keys?: readonly string[]): string | null
}

export interface AgentRouteDeps {
  /** Builds a Session for a task. The caller supplies the executor here, not this module. */
  openSession(taskId: string, mode: Mode, goal: Goal): AgentSession
  /** Tasks kept from earlier runs. */
  restore?: () => readonly { id: string; goal: Goal; session: AgentSession }[]
  /** Builds the session of a new task that holds another's transcript up to and including message `upTo`. */
  fork?: (from: string, taskId: string, upTo: number, goal: Goal) => AgentSession
  goal: GoalOps
  undo: UndoOps
  /** Read-only lookup of an approval's state on the approval origin. */
  approvals: { status(id: string): string }
  /** Autopilot on the approval origin: its state, and a request for the person to confirm it there. Absent: off. */
  autopilot?: { state(): string; request(): string }
  /** Journal directory passed to undo.ts. */
  journalDir: string
  /** Project directory; change paths are shown relative to it. */
  projectRoot?: string
  /** Runs the agent loop for one user message. Awaited by the POST handler; absent means no loop (tests).
   *  False: it returned without finishing its work. */
  runTurn?: (taskId: string) => Promise<boolean | void>
  newId?: () => string
  /** Exact secret values to mask in a diff. */
  knownKeys?: () => readonly string[]
  /** Server-side log line for a failed request. The caller redacts it; this module never logs secrets itself. */
  log?: (line: string) => void
}

interface TaskRecord {
  readonly id: string
  mode: Mode
  /** Turns running or queued for this task. */
  turns: number
  /** How the last turn ended. The page sends a queued message only after 'ok' (ADR-142). */
  ended?: 'ok' | 'halted'
  /** The person pressed Stop on the turn that is running. */
  stopped?: boolean
  goal: Goal
  readonly session: AgentSession
}

const HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
const json = (v: unknown, status = 200) => Response.json(v, { status, headers: HEADERS })
const notAllowed = () => json({ error: 'method not allowed' }, 405)

class InputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InputError'
  }
}

// Domain errors that are safe to show to the client. Matches GoalError by name and code, without importing it.
// Largest user message the server accepts, in characters. Longer input is refused before any turn runs.
export const MAX_MESSAGE_CHARS = 20_000
// Pasted screenshots (ADR-141): at most this many per message, each up to ~4 MB of pixels once base64 is undone.
export const MAX_IMAGES = 4
export const MAX_IMAGE_CHARS = 5_600_000
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

// Each image is a data URL in the provider request: name, media type and base64 without the prefix.
function parseImages(v: unknown): ImagePart[] {
  if (v === undefined) return []
  if (!Array.isArray(v) || v.length > MAX_IMAGES) throw new InputError(`images must be an array of at most ${MAX_IMAGES}`)
  return v.map((x) => {
    const o = (typeof x === 'object' && x !== null ? x : {}) as Record<string, unknown>
    if (typeof o.name !== 'string' || o.name.trim() === '') throw new InputError('each image needs a name')
    if (typeof o.mediaType !== 'string' || !IMAGE_TYPES.has(o.mediaType)) throw new InputError('each image must be png, jpeg, webp or gif')
    if (typeof o.base64 !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(o.base64)) throw new InputError('each image must be base64')
    if (o.base64.length > MAX_IMAGE_CHARS) throw new InputError(`each image must be under ${MAX_IMAGE_CHARS} base64 characters`)
    return { name: o.name.slice(0, 120), mediaType: o.mediaType, base64: o.base64 }
  })
}

function clientCode(err: unknown): string | null {
  if (err instanceof InputError) return 'invalid-input'
  if (err instanceof Error && err.name === 'GoalError' && 'code' in err) return String((err as { code: unknown }).code)
  return null
}

async function readJson(req: Request): Promise<Record<string, unknown>> {
  let body: unknown
  try {
    body = await req.json()
  } catch {
    throw new InputError('body must be JSON')
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new InputError('body must be an object')
  return body as Record<string, unknown>
}

// 'plan' no longer exists: a task or page saved with it gets the asking mode.
function parseMode(v: unknown): Mode {
  if (v === undefined || v === 'plan' || v === 'ask') return 'ask'
  if (v === 'autopilot') return v
  throw new InputError('mode must be ask or autopilot')
}

function parseEffort(v: unknown): Effort | undefined {
  if (v === undefined || v === 'low' || v === 'medium' || v === 'high') return v
  throw new InputError('effort must be low, medium or high')
}

const MAX_TITLE_CHARS = 200

function describeError(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err)
}

function summary(t: TaskRecord) {
  const checklist = t.session.checklist?.()
  const goal = checklist ? { ...t.goal, checklist } : t.goal
  return { id: t.id, mode: t.mode, working: t.turns > 0, waiting: t.session.pending().length > 0, archived: false, ...t.session.meta?.(), goal, messages: t.session.messages.length, updatedAt: t.session.updatedAt?.(), ...(t.session.busy?.() ? { canStop: true } : {}), ...(t.ended && t.turns === 0 ? { ended: t.ended } : {}) }
}

export function createAgentRoutes(deps: AgentRouteDeps) {
  const tasks = new Map<string, TaskRecord>()
  const newId = deps.newId ?? randomUUID
  for (const t of deps.restore?.() ?? []) tasks.set(t.id, { ...t, mode: 'ask', turns: 0 })

  function lookup(id: string): TaskRecord | null {
    return tasks.get(id) ?? null
  }

  // The main page renders model output, so it cannot turn Autopilot on by itself (ADR-105, ADR-126).
  const unconfirmed = (mode: Mode): Response | null =>
    mode === 'autopilot' && deps.autopilot?.state() !== 'on'
      ? json({ error: 'Confirm Autopilot on the approvals page first.', code: 'autopilot-not-confirmed' }, 403)
      : null

  async function changeMode(task: TaskRecord, req: Request): Promise<Response> {
    const body = await readJson(req)
    if (body.mode === undefined) throw new InputError('mode is required')
    const mode = parseMode(body.mode)
    const refused = unconfirmed(mode)
    if (refused) return refused
    task.mode = mode
    task.session.setMode?.(mode)
    return json(summary(task))
  }

  async function editTask(task: TaskRecord, req: Request): Promise<Response> {
    const { title, archived, pinned } = await readJson(req)
    if (title === undefined && archived === undefined && pinned === undefined) throw new InputError('title, archived or pinned is required')
    if (pinned !== undefined && typeof pinned !== 'boolean') throw new InputError('pinned must be true or false')
    if (title !== undefined && (typeof title !== 'string' || title.length > MAX_TITLE_CHARS)) throw new InputError(`title must be text of at most ${MAX_TITLE_CHARS} characters`)
    if (archived !== undefined && typeof archived !== 'boolean') throw new InputError('archived must be true or false')
    task.session.setMeta?.({ title: title?.trim(), archived, pinned })
    return json(summary(task))
  }

  function deleteTask(task: TaskRecord): Response {
    if (task.turns > 0 || task.session.busy?.()) return json({ error: 'This task is still working. Press Stop first.', code: 'busy' }, 409)
    task.session.remove?.()
    tasks.delete(task.id)
    return json({ ok: true })
  }

  async function createTask(req: Request): Promise<Response> {
    const body = await readJson(req)
    if (body.goal === null || typeof body.goal !== 'object') throw new InputError('goal object required')
    const mode = parseMode(body.mode)
    const refused = unconfirmed(mode)
    if (refused) return refused
    const effort = parseEffort(body.effort)
    const goal = deps.goal.createGoal(body.goal as GoalInput)
    const id = newId()
    const session = deps.openSession(id, mode, goal)
    if (effort) session.setEffort?.(effort)
    const task: TaskRecord = { id, mode, turns: 0, goal, session }
    tasks.set(id, task)
    return json(summary(task), 201)
  }

  async function appendMessage(task: TaskRecord, req: Request): Promise<Response> {
    const body = await readJson(req)
    if (typeof body.content !== 'string' || body.content.trim() === '') throw new InputError('content must be a non-empty string')
    if (body.content.length > MAX_MESSAGE_CHARS) {
      return json({ error: `message is too long (${body.content.length} characters; the limit is ${MAX_MESSAGE_CHARS}). Shorten it or paste it as a file in the project.`, code: 'message-too-long' }, 413)
    }
    // Image bytes do not count against the text limit; they have their own cap.
    const images = parseImages(body.images)
    // A second turn would queue behind a long run, and a no-key rollback could cut that run's transcript.
    if (task.session.busy?.()) return json({ error: 'This task is still working. Wait for it, or press Stop.', code: 'busy' }, 409)
    const effort = parseEffort(body.effort)
    if (body.mode !== undefined) {
      const mode = parseMode(body.mode)
      const refused = unconfirmed(mode)
      if (refused) return refused
      task.mode = mode
      task.session.setMode?.(task.mode)
    }
    if (effort) task.session.setEffort?.(effort)
    const transcriptBefore = task.session.messages.length
    const goalBefore = task.goal
    task.session.append({ role: 'user', content: body.content, ...(images.length ? { images } : {}) })
    if (task.goal.state === 'idle') task.goal = deps.goal.start(task.goal)
    task.turns++
    task.stopped = false
    try {
      const finished = deps.runTurn ? await deps.runTurn(task.id) : true
      task.ended = finished === false || task.stopped ? 'halted' : 'ok'
    } catch (err) {
      task.ended = 'halted'
      // The transcript is kept: it shows what was done. The goal goes back, so it can start again.
      task.goal = goalBefore
      deps.log?.(`turn failed for task ${task.id}: ${describeError(err)}`)
      // No key saved: say what to do, instead of the generic retry message.
      if ((err as { code?: unknown }).code === 'no-key') {
        // Nothing ran, and the text goes back to the composer.
        task.session.truncate?.(transcriptBefore)
        return json({ error: 'No API key is saved. Add one in Settings, then send your message again.', code: 'no-key' }, 409)
      }
      const e = err as { name?: string; status?: unknown; kind?: unknown; hint?: unknown }
      // An outside agent's failure carries its own safe sentence (never a token or a credential).
      if (e?.name === 'AgentError' && typeof e.hint === 'string') return json({ error: e.hint, code: 'agent-failed', detail: { agent: true } }, 502)
      const detail = e?.name === 'InferenceError' && typeof e.status === 'number' ? { status: e.status, kind: String(e.kind ?? '') } : undefined
      return json({ error: 'agent turn failed, send a message to continue', code: 'turn-failed', ...(detail ? { detail } : {}) }, 502)
    } finally {
      task.turns--
    }
    return json(summary(task), 201)
  }

  // Fork and Pin name a message by its place in the transcript. Only what a person or the model said, never a step.
  function messageAt(task: TaskRecord, v: unknown): number {
    const role = Number.isInteger(v) ? task.session.messages[v as number]?.role : undefined
    if (role !== 'user' && role !== 'assistant') throw new InputError('no message at that place')
    return v as number
  }

  // The new task starts in the asking mode, whatever the old one was in (ADR-126).
  async function forkTask(from: TaskRecord, req: Request): Promise<Response> {
    const upTo = messageAt(from, (await readJson(req)).upTo)
    // The turn being written is not settled: a command in it may have no result yet.
    if (from.turns > 0 && upTo >= from.session.messages.findLastIndex((m) => m.role === 'user')) {
      return json({ error: 'This reply is still being written. Fork it when it ends.', code: 'busy' }, 409)
    }
    if (!deps.fork) return json({ error: 'not found' }, 404)
    const { unit, budget } = from.goal.budget
    const goal = deps.goal.start(deps.goal.createGoal({ text: from.goal.text, budget: { unit, ceiling: budget.ceiling } }))
    const id = newId()
    const session = deps.fork(from.id, id, upTo, goal)
    session.setMeta?.({ title: `${(from.session.meta?.().title ?? from.goal.text).slice(0, MAX_TITLE_CHARS - 7)} (fork)` })
    const task: TaskRecord = { id, mode: 'ask', turns: 0, goal, session }
    tasks.set(id, task)
    return json(summary(task), 201)
  }

  async function pinMessage(task: TaskRecord, req: Request): Promise<Response> {
    const { index, pinned } = await readJson(req)
    if (typeof pinned !== 'boolean') throw new InputError('pinned must be true or false')
    task.session.pin?.(messageAt(task, index), pinned)
    return json({ ok: true })
  }

  // Journal paths are real paths; the project root may be a symlinked form of it (macOS /var -> /private/var).
  function relative(summaryOut: ChangeSummary): ChangeSummary {
    const root = deps.projectRoot
    if (!root) return summaryOut
    const prefixes = [...new Set([root, realpathOrSelf(root)])].map((r) => (r.endsWith('/') ? r : `${r}/`))
    const files = summaryOut.files.map((f) => {
      const hit = prefixes.find((pre) => f.path.startsWith(pre))
      return hit ? { ...f, path: f.path.slice(hit.length) } : f
    })
    return { ...summaryOut, files }
  }

  async function undoRoute(req: Request, searchParams: URLSearchParams): Promise<Response> {
    if (req.method === 'GET') {
      const task = searchParams.get('task') ?? ''
      if (task === '') throw new InputError('task query parameter required')
      if (!lookup(task)) return json({ error: 'unknown task' }, 404)
      const summaryOut = deps.undo.listChanges(deps.journalDir, task)
      return json(relative(summaryOut))
    }
    if (req.method === 'POST') {
      const body = await readJson(req)
      if (typeof body.task !== 'string' || body.task === '') throw new InputError('task must be a non-empty string')
      const task = lookup(body.task)
      if (!task) return json({ error: 'unknown task' }, 404)
      if (task.session.busy?.()) {
        return json({ status: 'refused', reason: 'This task is still working. Press Stop first.', summary: deps.undo.listChanges(deps.journalDir, body.task) }, 409)
      }
      const result = deps.undo.undoTask(deps.journalDir, body.task)
      if (result.status === 'undone') task.session.undone?.(relative(result.summary).files.map((f) => f.path))
      return json(result, result.status === 'undone' ? 200 : 409)
    }
    return notAllowed()
  }

  function diffRoute(req: Request, searchParams: URLSearchParams): Response {
    if (req.method !== 'GET') return notAllowed()
    const task = searchParams.get('task') ?? ''
    const path = searchParams.get('path') ?? ''
    if (task === '' || path === '') throw new InputError('task and path query parameters required')
    if (!lookup(task)) return json({ error: 'unknown task' }, 404)
    // Only a file in this task's own change list: the path asked for is never opened as given.
    const changed = deps.undo.listChanges(deps.journalDir, task)
    const at = relative(changed).files.findIndex((f) => f.path === path)
    const diff = at < 0 ? null : deps.undo.taskDiff?.(deps.journalDir, task, changed.files[at]!.path, deps.knownKeys?.() ?? [])
    return diff == null ? json({ error: 'this task did not change that file' }, 404) : json({ path, diff })
  }

  function approvalsRoute(req: Request, searchParams: URLSearchParams): Response {
    if (req.method === 'POST') return json({ error: 'decisions are made on the approval origin' }, 405)
    if (req.method !== 'GET') return notAllowed()
    const task = lookup(searchParams.get('task') ?? '')
    if (!task) return json({ error: 'unknown task' }, 404)
    // Rows carry the exact arguments and the hash the approve page must echo, so the user sees what they allow.
    // The payload shape mirrors approvalPayload() in agent-runtime.ts; routes-agent.test pins the equality.
    const approvals = task.session.pending().map((p) => ({
      id: p.id,
      tool: p.call.name,
      args: p.call.args,
      payloadSha256: payloadHash({ task: task.id, tool: p.call.name, args: p.call.args }),
      expiresAt: p.expiresAt,
      status: deps.approvals.status(p.id),
    }))
    return json({ approvals })
  }

  async function taskMessages(task: TaskRecord, req: Request): Promise<Response> {
    if (req.method === 'GET') return json({ messages: task.session.messages })
    if (req.method === 'POST') return appendMessage(task, req)
    return notAllowed()
  }

  // Returns null for paths this factory does not own, so the caller can fall through to other routes.
  return async function handleAgentRoute(req: Request): Promise<Response | null> {
    const url = new URL(req.url)
    const { pathname, searchParams } = url
    const msgMatch = /^\/api\/tasks\/([^/]+)\/messages$/.exec(pathname)
    const stopMatch = /^\/api\/tasks\/([^/]+)\/stop$/.exec(pathname)
    const modeMatch = /^\/api\/tasks\/([^/]+)\/mode$/.exec(pathname)
    const markMatch = /^\/api\/tasks\/([^/]+)\/(fork|pin)$/.exec(pathname)
    const taskMatch = /^\/api\/tasks\/([^/]+)$/.exec(pathname)
    const owned = pathname === '/api/tasks' || taskMatch !== null || pathname === '/api/diff' || msgMatch !== null || stopMatch !== null || modeMatch !== null || markMatch !== null || pathname === '/api/autopilot' || pathname === '/api/approvals' || pathname === '/api/undo'
    if (!owned) return null
    try {
      if (pathname === '/api/tasks') {
        if (req.method === 'GET') return json({ tasks: [...tasks.values()].map(summary) })
        if (req.method === 'POST') return await createTask(req)
        return notAllowed()
      }
      if (taskMatch) {
        if (req.method !== 'POST' && req.method !== 'DELETE') return notAllowed()
        const task = lookup(taskMatch[1])
        if (!task) return json({ error: 'unknown task' }, 404)
        if (req.method === 'DELETE') return deleteTask(task)
        return await editTask(task, req)
      }
      if (pathname === '/api/diff') return diffRoute(req, searchParams)
      if (msgMatch) {
        const task = lookup(msgMatch[1])
        if (!task) return json({ error: 'unknown task' }, 404)
        return await taskMessages(task, req)
      }
      if (stopMatch) {
        if (req.method !== 'POST') return notAllowed()
        const task = lookup(stopMatch[1])
        if (!task) return json({ error: 'unknown task' }, 404)
        const stopped = task.session.stop?.() ?? false
        if (stopped) task.stopped = true
        return json({ stopped })
      }
      if (modeMatch) {
        if (req.method !== 'POST') return notAllowed()
        const task = lookup(modeMatch[1])
        if (!task) return json({ error: 'unknown task' }, 404)
        return await changeMode(task, req)
      }
      if (markMatch) {
        if (req.method !== 'POST') return notAllowed()
        const task = lookup(markMatch[1]!)
        if (!task) return json({ error: 'unknown task' }, 404)
        return await (markMatch[2] === 'fork' ? forkTask : pinMessage)(task, req)
      }
      if (pathname === '/api/autopilot') {
        if (req.method === 'GET') return json({ state: deps.autopilot?.state() ?? 'off' })
        if (req.method === 'POST') return json({ state: deps.autopilot?.request() ?? 'off' })
        return notAllowed()
      }
      if (pathname === '/api/approvals') return approvalsRoute(req, searchParams)
      return await undoRoute(req, searchParams)
    } catch (err) {
      const code = clientCode(err)
      if (code !== null) return json({ error: (err as Error).message, code }, 400)
      deps.log?.(`request failed: ${describeError(err)}`)
      return json({ error: 'internal error' }, 500)
    }
  }
}
