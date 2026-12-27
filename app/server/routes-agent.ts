// Agent route handler factory for /api/tasks, /api/tasks/:id/messages, /mode and /stop, /api/autopilot, /api/approvals /api/undo and /api/diff.
// Mounted by index.ts behind guard(). Every dependency is injected as a narrow port, so this module never
// imports the executor and never touches the filesystem directly. GET /api/approvals is the ADR-109 Decision 6 re-plan.
// Approval decisions are NOT made here: they happen on the approval origin (ADR-105).
import { goalLine } from '../../packages/core/src/goal-line'
import type { Outcome } from './threads'
import { parseAsk } from '../astryx/factory-steps'
import { taskGit } from '../../packages/core/src/task-git'
import { randomUUID } from 'node:crypto'
import { readState } from '../../packages/core/src/journal'
import { existsSync, mkdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Mode } from '../../packages/core/src/gate'
import type { Effort } from '../../packages/core/src/policy'
import type { ChecklistItem, Goal, GoalInput } from '../../packages/core/src/goal'
import type { ChangeSummary, PlannedFile, UndoResult, UndoScope } from '../../packages/core/src/undo'
import type { Message, PendingApproval } from '../../packages/core/src/session'
import { explainInference, type ImagePart } from '../../packages/core/src/provider'
import { payloadHash } from './approval'
import type { PullRequest } from './pull-requests'
import type { Kept, Worktree } from './worktrees'

// Same as stripAttachments in app/web/routines.js. Not imported from there: web-files.ts embeds that file as an
// asset, and `bun build --compile` cannot bundle one file both as code and as a file, so the release build fails.
const stripAttachments = (text: unknown): string => String(text ?? '').split(/Attached (?:image|file): /)[0].trim()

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
  /** The step whose approval card expired and was not run, until the next message asks it again (ADR-167). */
  expiredAsk?(): string | undefined
  /** True while a turn that can be stopped is running. */
  busy?(): boolean
  /** Stops that turn. False when there was nothing to stop. */
  stop?(): boolean
  /** The permission mode of the turns from now on. Set by the UI only. */
  setMode?(mode: Mode): void
  /** How hard the model should think, from now on. */
  setEffort?(effort: Effort): void
  /** The goal as the routes moved it, so it is saved with the task. */
  setGoal?(goal: Goal): void
  /** The person's own name for the task, and whether they put it away. */
  meta?(): { lastStop?: string; title?: string; archived: boolean; pinned?: boolean; outcome?: Outcome; usage?: { input: number; output: number; cacheRead: number; cacheWrite: number }; turns?: unknown[]; tokenWarning?: string; failure?: string }
  /** Saves why the last turn failed with the thread; undefined clears it (ADR-160). */
  setFailure?(why: string | undefined): void
  setMeta?(patch: { title?: string; archived?: boolean; pinned?: boolean; outcome?: Outcome | null }): void
  /** A saved picture of one of this task's messages (ADR-141). */
  image?(id: string): { bytes: Uint8Array; mediaType: string } | null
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
  /** The folder of the task's own worktree (ADR-146); absent when it works in the project folder. */
  workRoot?(): string | undefined
  /** Why the last turn stopped before it was done (a STOP_NOTES key), or absent. */
  stopReason?(): string | undefined
  /** Why the task cannot run in its folder (a lost or gone worktree), or absent. */
  worktreeError?(): string | undefined
  /** Removes that worktree. Null: done or nothing to do. `dirty`: uncommitted files, kept unless forced. */
  release?(force: boolean): Promise<Kept | { error: string } | null>
}

export interface GoalOps {
  createGoal(input: GoalInput): Goal
  start(g: Goal): Goal
}

export interface UndoOps {
  listChanges(dir: string, task: string, since?: number): ChangeSummary
  /** What Undo would do to each file, before anything is touched. */
  planUndo?(dir: string, task: string, scope?: UndoScope): PlannedFile[]
  undoTask(dir: string, task: string, scope?: UndoScope): UndoResult
  /** Names of the files Git shows as changed in a folder. */
  gitChanged?(dir: string): Promise<string[]>
  taskDiff?(dir: string, task: string, path: string, keys?: readonly string[]): string | null
}

export interface AgentRouteDeps {
  /** Builds a Session for a task. The caller supplies the executor here, not this module. */
  openSession(taskId: string, mode: Mode, goal: Goal, worktree?: Worktree, note?: string): AgentSession
  /** Makes a git worktree and branch for a new task, or throws why not. Absent: tasks work in the project folder. */
  newWorktree?: (title: string) => Promise<Worktree>
  /** Opens a folder in the file manager. */
  openFolder?: (path: string) => void
  /** Tasks kept from earlier runs. */
  restore?: () => readonly { id: string; goal: Goal; mode?: Mode; session: AgentSession }[]
  /** Builds the session of a new task that holds another's transcript up to and including message `upTo`. */
  fork?: (from: string, taskId: string, upTo: number, goal: Goal) => AgentSession
  goal: GoalOps
  undo: UndoOps
  /** Read-only lookup of an approval's state on the approval origin. */
  approvals: { status(id: string): string }
  /** Autopilot on the approval origin: its state, and a request for the person to confirm it there. Absent: off. */
  autopilot?: { state(): string; request(): string; /** Forgets the confirmation, on disk too. */ withdraw?(): void }
  /** Writes one line to the decision log (ADR-118). */
  decision?: (type: string, payload: unknown) => void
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
  /** Rewrites a typed prompt into a clearer one (Prettify prompt). Absent: the button says it is not available. */
  enhance?: (text: string) => Promise<string>
  /** Pull requests of a task (shown as the PR icon). Absent: none. */
  pullRequests?: (taskId: string, messages: readonly Message[], dir?: string) => readonly PullRequest[]
  /** A skill or the model asked for something to repeat (a `Schedule: every 10 minutes: task` line in a reply). Returns a note to show, or nothing. */
  schedule?: (text: string) => string | void
  /** A `/loop` message: makes its routine and says what to tell the model, or why it is refused. `undo` takes the routine back when nothing was sent. */
  loop?: (content: string) => { note: string; undo(): void } | { refused: string } | null
  /** Tells the person on their desktop that a task waits for them or has ended (ADR-167). `after`: how long a card waits, and a turn runs, first. */
  notify?: { tell: (text: string) => void; after?: { card: number; turn: number } }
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
  /** Why the last turn failed for a reason outside the work (ADR-160). Cleared when the next turn starts. */
  failure?: string
  goal: Goal
  readonly session: AgentSession
  /** Why the task has no worktree of its own although one was asked for; it works in the shared project folder. */
  worktreeError?: string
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

/** Stops that say nothing about the work: Factory, Babysit and routines ask again later (turnEnd). */
const STOP_KINDS: Record<string, { kind: string }> = { limit: { kind: 'rate-limit' }, 'not-started': { kind: 'not-started' } }

/** A few words for why a failed turn stopped, shown beside "Stopped" in the task list and by list_tasks (ADR-160). */
// What the task list says about a failed model request. The thread has the whole sentence.
const FAILURES: Record<string, string> = {
  credit: 'no credit left', quota: 'usage limit used up', free: 'free use is used up', plan: 'usage limit used up', account: 'provider account paused',
  key: 'API key refused', auth: 'API key refused', access: 'no access to this model', 'plan-off': 'no access to this model', signin: 'signed out',
  model: 'model not found', 'no-model': 'no model chosen', context: 'thread too long', size: 'request too large', timeout: 'model too slow',
  'rate-limit': 'rate limited', server: 'provider error', network: 'provider not reached',
}
export function failureOf(err: unknown): string {
  const e = err as { code?: unknown; message?: unknown; hint?: unknown; name?: unknown; kind?: unknown; reason?: unknown } | null
  const text = String(e?.hint ?? e?.message ?? '')
  if (e?.code === 'ENOSPC' || /\bENOSPC\b|no space left on device/i.test(text)) return 'disk full'
  const low = text.match(/disk is almost full \((\d+ MB) free\)/)
  if (low) return `disk almost full, ${low[1]} free`
  if (/worktree folder of this task is gone/.test(text)) return 'worktree folder gone'
  if (/did not load the approval hooks/.test(text)) return 'approval hooks not loaded'
  if (/\b(?:hit|reached) your .{0,24}limit\b|limit is used up/.test(text)) {
    const at = text.match(/\bresets (?:at )?(.+?)(?:\.(?:\s|$)|$)/)?.[1]
    return `Claude limit used up${at ? `, resets ${at.slice(0, 40)}` : ''}`
  }
  if (/^Claude Code did not answer/.test(text)) return 'Claude Code did not answer'
  if (e?.name === 'InferenceError') return FAILURES[String(e.reason)] ?? FAILURES[String(e.kind)] ?? 'turn failed'
  return e?.name === 'AgentError' ? text.replace(/\.$/, '').slice(0, 80) : 'turn failed'
}

// The turn's last "GOAL: done|not done|needs owner - why" line (ADR-164). null: it has none.
function outcomeOf(reply: string): Outcome | null {
  const line = reply.split(/\r?\n/).map(goalLine).filter((hit) => hit !== null).at(-1)
  return line ? { state: line.state as Outcome['state'], note: line.note.trim().slice(0, MAX_TITLE_CHARS) } : null
}

function describeError(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err)
}

// The question an idle chat task ended on (ADR-168): it waits for the person, whatever its GOAL line says. A Factory task has its own card.
function questionOf(t: TaskRecord): Outcome | undefined {
  if (t.turns > 0 || t.goal.text.startsWith('[factory:')) return undefined
  const last = t.session.messages.findLast((m) => m.role !== 'tool' && !m.parent)
  const q = last?.role === 'assistant' ? parseAsk(last.content)?.questions[0]?.q : undefined
  return q === undefined ? undefined : { state: 'needs owner', note: q.slice(0, MAX_TITLE_CHARS) }
}

function summary(t: TaskRecord, pullRequests: readonly PullRequest[] = [], dir?: string) {
  const madeBranch = taskGit(t.session.messages).branches.at(-1)
  const checklist = t.session.checklist?.()
  const goal = checklist ? { ...t.goal, checklist } : t.goal
  const question = questionOf(t)
  return { id: t.id, mode: t.mode, working: t.turns > 0, waiting: t.session.pending().length > 0 || (t.turns === 0 && !!t.session.expiredAsk?.()), ...(t.session.expiredAsk?.() && t.turns === 0 ? { asked: t.session.expiredAsk() } : {}), archived: false, ...t.session.meta?.(), ...(question ? { outcome: question } : {}), goal, messages: t.session.messages.length, ...(dir ? { dir } : {}), ...(t.session.stopReason?.() ? { lastStop: t.session.stopReason() } : {}), ...((t.worktreeError ?? t.session.worktreeError?.()) ? { worktreeError: t.worktreeError ?? t.session.worktreeError?.() } : {}), ...(pullRequests.length ? { pullRequests } : {}), ...(madeBranch ? { madeBranch } : {}), updatedAt: t.session.updatedAt?.(), ...(t.session.busy?.() ? { canStop: true } : {}), ...(t.ended && t.turns === 0 ? { ended: t.ended } : {}), ...(t.failure && t.turns === 0 ? { failure: t.failure } : {}), ...(t.stopped && t.turns === 0 ? { cancelled: true } : {}) }
}

export function createAgentRoutes(deps: AgentRouteDeps) {
  const tasks = new Map<string, TaskRecord>()
  const newId = deps.newId ?? randomUUID
  for (const t of deps.restore?.() ?? []) tasks.set(t.id, { ...t, mode: t.mode ?? 'ask', turns: 0 })

  // Message drafts (/api/drafts): the text in a task's box, kept in drafts.json beside the journal. The page's own
  // storage is per port, and the app takes a new port on each start. Key 'new' is the box with no task open.
  const draftFile = join(deps.journalDir, 'drafts.json')
  type StoredDraft = { text: string; files: number }
  const loadDrafts = (): Record<string, StoredDraft> => {
    const raw = readState(draftFile, (v) => (v === null || typeof v !== 'object' || Array.isArray(v) ? undefined : (v as object)))
    const out: Record<string, StoredDraft> = {}
    for (const [k, v] of Object.entries(raw ?? {})) {
      const d = v as Partial<StoredDraft> | null
      if (d && typeof d.text === 'string' && typeof d.files === 'number' && (d.text !== '' || d.files > 0)) out[k] = { text: d.text, files: d.files }
    }
    return out
  }
  const saveDrafts = (all: Record<string, StoredDraft>) => {
    try {
      mkdirSync(deps.journalDir, { recursive: true })
      const tmp = `${draftFile}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 })
      renameSync(tmp, draftFile)
    } catch (err) {
      deps.log?.(`draft not saved: ${describeError(err)}`)
    }
  }
  // `files` is only how many files or pictures were attached: they are not kept, and the page says so.
  const setDraft = (key: string, text: string, files = 0) => {
    const all = loadDrafts()
    const old = all[key]
    if (text === '' && files === 0 ? !old : old?.text === text && old.files === files) return
    if (text === '' && files === 0) delete all[key]
    else all[key] = { text, files }
    saveDrafts(all)
  }
  async function draftsRoute(req: Request): Promise<Response> {
    if (req.method === 'GET') {
      const all = loadDrafts()
      return json({ drafts: Object.fromEntries(Object.entries(all).filter(([k]) => k === 'new' || tasks.has(k))) })
    }
    if (req.method !== 'PUT') return notAllowed()
    const body = await readJson(req)
    if (typeof body.key !== 'string' || (body.key !== 'new' && !tasks.has(body.key))) throw new InputError('key must be new or a task id')
    if (typeof body.text !== 'string') throw new InputError('text must be a string')
    if (body.text.length > MAX_MESSAGE_CHARS * 2) throw new InputError('text is too long')
    const files = body.files === undefined ? 0 : Number(body.files)
    if (!Number.isInteger(files) || files < 0) throw new InputError('files must be a count')
    setDraft(body.key, body.text, Math.min(files, 99))
    return json({ ok: true })
  }

  const sum = (t: TaskRecord) => summary(t, deps.pullRequests?.(t.id, t.session.messages, t.session.workRoot?.()), t.session.workRoot?.() ?? deps.projectRoot)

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
    switchMode(task, mode)
    return json(sum(task))
  }

  function switchMode(task: TaskRecord, mode: Mode): void {
    if (task.mode === mode) return
    deps.decision?.('mode', { task: task.id, mode })
    task.mode = mode
    task.session.setMode?.(mode)
  }

  async function editTask(task: TaskRecord, req: Request): Promise<Response> {
    const { title, archived, pinned } = await readJson(req)
    if (title === undefined && archived === undefined && pinned === undefined) throw new InputError('title, archived or pinned is required')
    if (pinned !== undefined && typeof pinned !== 'boolean') throw new InputError('pinned must be true or false')
    if (title !== undefined && (typeof title !== 'string' || title.length > MAX_TITLE_CHARS)) throw new InputError(`title must be text of at most ${MAX_TITLE_CHARS} characters`)
    if (archived !== undefined && typeof archived !== 'boolean') throw new InputError('archived must be true or false')
    task.session.setMeta?.({ title: title?.trim(), archived, pinned })
    return json(sum(task))
  }

  async function deleteTask(task: TaskRecord, force: boolean): Promise<Response> {
    if (task.turns > 0 || task.session.busy?.()) return json({ error: 'This task is still working. Press Stop first.', code: 'busy' }, 409)
    // Its worktree goes with it. A folder with uncommitted work stays until the person says to remove it anyway.
    const kept = await task.session.release?.(force)
    if (kept && 'dirty' in kept) {
      const files = kept.dirty ? `Its worktree has ${kept.dirty} uncommitted or ignored file${kept.dirty === 1 ? '' : 's'}${kept.ignored ? ` (ignored, not rebuildable: ${kept.ignored.join(', ')})` : ''}. Deleting the task removes them from disk; the branch stays.` : ''
      const commits = kept.unpushed ? `Its branch ${kept.branch} has ${kept.unpushed} commit${kept.unpushed === 1 ? '' : 's'} that ${kept.unpushed === 1 ? 'is' : 'are'} only on this computer. Deleting the task deletes the folder and keeps the branch, with ${kept.unpushed === 1 ? 'that commit' : 'those commits'}, in the repository.` : ''
      return json({ error: [files, commits].filter(Boolean).join(' '), code: 'worktree-dirty', dirty: kept.dirty, ...(kept.unpushed ? { unpushed: kept.unpushed } : {}) }, 409)
    }
    if (kept) return json({ error: kept.error, code: 'worktree-kept' }, 409)
    task.session.remove?.()
    tasks.delete(task.id)
    setDraft(task.id, '')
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
    // Work in: 'worktree' gives the task a folder and branch of its own. When that cannot be made it works in the project folder, and says so.
    let worktree: Worktree | undefined, note: string | undefined, worktreeError: string | undefined
    if (body.workIn !== undefined && body.workIn !== 'worktree' && body.workIn !== 'folder') throw new InputError('workIn must be worktree or folder')
    if (body.workIn === 'worktree' && deps.newWorktree) {
      try {
        note = (worktree = await deps.newWorktree(goal.text)).note
      } catch (err) {
        const where = (err as { branch?: string }).branch
        worktreeError = `${(err as Error).message.slice(0, 300)} (working in the shared project folder${where ? ` on branch ${where}` : ''})`
        note = `WARNING, no worktree was made: ${worktreeError}. This task works in the SHARED project folder, so its edits land in your own checkout.`
      }
    }
    const session = deps.openSession(id, mode, goal, worktree, note)
    if (effort) session.setEffort?.(effort)
    const task: TaskRecord = { id, mode, turns: 0, goal, session, worktreeError }
    tasks.set(id, task)
    return json(sum(task), 201)
  }

  async function enhanceRoute(req: Request): Promise<Response> {
    if (req.method !== 'POST') return notAllowed()
    const body = await readJson(req)
    if (typeof body.text !== 'string' || body.text.trim() === '') throw new InputError('text must be a non-empty string')
    if (body.text.length > MAX_MESSAGE_CHARS) throw new InputError('text is too long')
    if (!deps.enhance) return json({ error: 'Prettify is not available with this model. Choose a model with a key.', code: 'enhance-unavailable' }, 409)
    try {
      return json({ text: await deps.enhance(body.text) })
    } catch (err) {
      const code = (err as { code?: unknown }).code
      if (code === 'enhance-unavailable') return json({ error: (err as Error).message, code }, 409)
      if (code === 'no-key') return json({ error: 'Add a key for the chosen model first.', code }, 409)
      const e = err as { name?: string; hint?: unknown }
      if (e.name === 'InferenceError') return json({ error: explainInference(e), code: 'enhance-failed' }, 502)
      if (e.name === 'AgentError' && typeof e.hint === 'string') return json({ error: e.hint, code: 'enhance-failed' }, 502)
      throw err
    }
  }

  // The one place a goal changes: the session saves what the list shows, so a restart reads the same.
  function setGoal(task: TaskRecord, goal: Goal): void {
    task.goal = goal
    task.session.setGoal?.(goal)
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
      switchMode(task, mode)
    }
    if (effort) task.session.setEffort?.(effort)
    const looped = deps.loop?.(body.content)
    if (looped && 'refused' in looped) return json({ error: looped.refused, code: 'loop-refused' }, 400)
    const transcriptBefore = task.session.messages.length
    const goalBefore = task.goal
    task.session.append({ role: 'user', content: body.content, ...(looped ? { model: looped.note } : {}), ...(images.length ? { images } : {}) })
    if (task.goal.state === 'idle') setGoal(task, deps.goal.start(task.goal))
    setDraft(task.id, '')
    task.turns++
    task.stopped = false
    task.failure = undefined
    task.session.setFailure?.(undefined)
    const told = watchTurn(task)
    try {
      const finished = deps.runTurn ? await deps.runTurn(task.id) : true
      task.ended = finished === false || task.stopped ? 'halted' : 'ok'
      // Cut at the cap, which does not throw: still not "idle" (ADR-161).
      if (task.session.meta?.().lastStop === 'timeout-cap') task.failure = 'turn time limit reached'
    } catch (err) {
      task.ended = 'halted'
      // The transcript is kept: it shows what was done. The goal goes back, so it can start again.
      setGoal(task, goalBefore)
      deps.log?.(`turn failed for task ${task.id}: ${describeError(err)}`)
      // Not "idle": nothing finished, and the person has to know to come back (ADR-160).
      task.failure = failureOf(err)
      task.session.setFailure?.(task.failure)
      // No key saved: say what to do, instead of the generic retry message.
      if ((err as { code?: unknown }).code === 'no-key') {
        // Nothing ran, and the text goes back to the composer.
        task.session.truncate?.(transcriptBefore)
        task.failure = undefined
        task.session.setFailure?.(undefined)
        looped?.undo()
        return json({ error: 'No API key is saved. Add one in Settings, then send your message again.', code: 'no-key' }, 409)
      }
      const e = err as { name?: string; status?: unknown; kind?: unknown; reason?: unknown; hint?: unknown }
      if (task.failure?.startsWith('disk almost full') && e.name === 'AgentError' && typeof e.hint === 'string') return json({ error: e.hint, code: 'disk-full' }, 502)
      if (task.failure === 'disk full') return json({ error: 'The disk is full, so the turn could not run. Free some space, then send your message again.', code: 'disk-full' }, 502)
      // An outside agent's failure carries its own safe sentence (never a token or a credential).
      if (e?.name === 'AgentError' && typeof e.hint === 'string') return json({ error: e.hint, code: 'agent-failed', detail: { agent: true, ...(STOP_KINDS[task.session.meta?.().lastStop ?? ''] ?? {}) } }, 502)
      const detail = e?.name === 'InferenceError' ? { ...(typeof e.status === 'number' ? { status: e.status } : {}), kind: String(e.kind ?? ''), ...(e.reason ? { reason: String(e.reason) } : {}) } : undefined
      return json({ error: e?.name === 'InferenceError' ? explainInference(e) : 'agent turn failed, send a message to continue', code: 'turn-failed', ...(detail ? { detail } : {}) }, 502)
    } finally {
      task.turns--
      // Also after a stopped or failed turn. A no-key rollback has removed the rows by now.
      const replies = task.session.messages.slice(transcriptBefore).filter((m) => m.role === 'assistant' && !m.parent).map((m) => m.content).join('\n')
      nameFromReply(task, replies)
      scheduleFromReply(replies)
      // Every turn that ran replaces the outcome, so an old "done" never outlives it.
      const outcome = outcomeOf(replies)
      if (task.session.messages.length > transcriptBefore && (outcome || task.session.meta?.().outcome)) task.session.setMeta?.({ outcome })
      told()
    }
    return json(sum(task), 201)
  }

  // Notifications of one turn (ADR-167). A person who is looking answers a card at once and sees a short turn end, so only a card
  // that has waited and a turn that took a while are told. Factory tells about its own tasks. Returns what to call at the end.
  function watchTurn(task: TaskRecord): () => void {
    if (!deps.notify || task.goal.text.startsWith('[factory:')) return () => {}
    const { tell, after = { card: 20_000, turn: 60_000 } } = deps.notify
    const say = (what: string) => tell(`${(task.session.meta?.().title ?? task.goal.text).replace(/\s+/g, ' ').slice(0, 80)}: ${what}`)
    const began = Date.now()
    const seen = new Map<string, number>()
    const timer = setInterval(() => {
      const waiting = task.session.pending()
      for (const { id } of waiting) if (!seen.has(id)) seen.set(id, Date.now())
      // One card says it for all that wait with it.
      if (!waiting.some(({ id }) => Date.now() - seen.get(id)! >= after.card)) return
      for (const { id } of waiting) seen.set(id, Infinity)
      say('waits for your approval')
    }, Math.min(after.card, 5000))
    timer.unref?.()
    return () => {
      clearInterval(timer)
      if (task.stopped || Date.now() - began < after.turn) return
      const s = sum(task)
      const { outcome } = s
      say(s.failure ? `stopped, ${s.failure}` : s.waiting ? 'waits for your approval' : outcome ? `${{ done: 'goal done', 'not done': 'goal not done', 'needs owner': 'needs you' }[outcome.state]}${outcome.note ? `, ${outcome.note}` : ''}` : task.ended === 'halted' ? 'stopped before it was done' : 'finished')
    }
  }

  // A line "Schedule: every 10 minutes: task" (or "/loop 10m task") in the reply makes a routine, so what a skill repeats is on Scheduled.
  function scheduleFromReply(reply: string): void {
    if (!deps.schedule) return
    const lines = [...reply.matchAll(/^[ \t>*_-]*(?:schedule:?|\/loop)[ \t*_](.+)$/gim)].slice(0, 3)
    for (const [, rest] of lines) deps.schedule(rest!.replace(/[*_`]+/g, '').trimStart())
  }

  // The reply's "Suggested session title:" line names a task nobody has named. A name the person typed is never replaced.
  // Factory names its own tasks ("Factory: <item>"; the marker is in the goal): that is the app's name, so a suggestion replaces it.
  function nameFromReply(task: TaskRecord, reply: string): void {
    const now = task.session.meta?.().title
    if (!task.session.setMeta || (now && !(/^(\[factory:|Factory( plan| review)?: )/.test(now) && task.goal.text.startsWith('[factory:')))) return
    const line = /^[ \t>*_-]*(?:suggested )?session title:(.+)$/im.exec(reply)?.[1]?.replace(/^[ \t*_]+/, '').trimEnd()
    const arrow = line === undefined ? null : /(?:→|->)\s*[A-Z0-9_]{3,40}$/.exec(line)
    const title = (arrow ? line!.slice(0, arrow.index).trimEnd() : line)?.replace(/[*_`]+/g, '').trim().slice(0, MAX_TITLE_CHARS)
    if (title) task.session.setMeta({ title })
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
    return json(sum(task), 201)
  }

  async function pinMessage(task: TaskRecord, req: Request): Promise<Response> {
    const { index, pinned } = await readJson(req)
    if (typeof pinned !== 'boolean') throw new InputError('pinned must be true or false')
    task.session.pin?.(messageAt(task, index), pinned)
    return json({ ok: true })
  }

  // Paths are shown relative to the folder the task works in: its worktree, else the project.
  const rootOf = (t: TaskRecord) => t.session.workRoot?.() ?? deps.projectRoot

  // Journal paths are real paths; the project root may be a symlinked form of it (macOS /var -> /private/var).
  function shorten(root = deps.projectRoot): (path: string) => string {
    const prefixes = root ? [...new Set([root, realpathOrSelf(root)])].map((r) => (r.endsWith('/') ? r : `${r}/`)) : []
    return (path) => path.slice(prefixes.find((pre) => path.startsWith(pre))?.length ?? 0)
  }
  function relative(summaryOut: ChangeSummary, root = deps.projectRoot): ChangeSummary {
    const short = shorten(root)
    const { turn, gone } = summaryOut
    return { ...summaryOut, files: summaryOut.files.map((f) => ({ ...f, path: short(f.path) })), ...(turn ? { turn: turn.map(short) } : {}), ...(gone ? { gone: gone.map(short) } : {}) }
  }

  // What to undo: one file, named as the page shows it, the last turn, or the whole task. Null: no such file here.
  function scopeOf(t: TaskRecord, path: unknown, turn: boolean, changed: ChangeSummary): UndoScope | null {
    const since = lastTurn(t)
    if (turn && since === undefined) throw new InputError('this task has no turn with a time')
    if (path === undefined) return turn ? { since } : {}
    const real = [...changed.files.map((f) => f.path), ...(changed.gone ?? [])].find((p) => shorten(rootOf(t))(p) === path)
    return real === undefined ? null : { path: real, ...(turn ? { since } : {}) }
  }

  // An undo answer for the page: project paths made relative, also inside the reasons, which name the file.
  function undoShown(result: UndoResult, root = deps.projectRoot): UndoResult {
    const summary = relative(result.summary, root)
    if (!root || result.status === 'undone') return { ...result, summary }
    const prefixes = [...new Set([root, realpathOrSelf(root)])].map((r) => (r.endsWith('/') ? r : `${r}/`))
    const text = (t: string) => prefixes.reduce((out, pre) => out.split(pre).join(''), t)
    const skipped = result.skipped?.map((k) => ({ path: text(k.path), reason: text(k.reason), ...(k.partly ? { partly: k.partly } : {}) }))
    return result.status === 'partial' ? { ...result, summary, skipped: skipped ?? [] } : { ...result, summary, reason: text(result.reason), ...(skipped ? { skipped } : {}) }
  }

  /** When the last turn began: the time of the last message the person sent. */
  const lastTurn = (t: TaskRecord) => t.session.messages.findLast((m) => m.role === 'user')?.at

  // Undo covers the edit tools only. When commands ran too, the page says so, with what Git shows beside the task's own files.
  async function byCommands(t: TaskRecord, scope: UndoScope): Promise<{ commands?: string[] }> {
    const rows = t.session.messages
    const from = scope.since === undefined ? 0 : rows.findLastIndex((m) => m.role === 'user')
    if (scope.path !== undefined || !rows.slice(Math.max(0, from)).some((m) => m.role === 'tool' && m.content.startsWith('Ran '))) return {}
    const root = rootOf(t)
    const own = new Set(relative(deps.undo.listChanges(deps.journalDir, t.id), root).files.map((f) => f.path))
    const seen = root ? ((await deps.undo.gitChanged?.(root)) ?? []) : []
    return { commands: seen.filter((p) => !own.has(p)).slice(0, 200) }
  }

  async function undoRoute(req: Request, searchParams: URLSearchParams): Promise<Response> {
    if (req.method === 'GET') {
      const task = searchParams.get('task') ?? ''
      if (task === '') throw new InputError('task query parameter required')
      const found = lookup(task)
      if (!found) return json({ error: 'unknown task' }, 404)
      const summaryOut = deps.undo.listChanges(deps.journalDir, task, lastTurn(found))
      const shown = relative(summaryOut, rootOf(found))
      if (searchParams.get('preview') !== '1') return json(shown)
      const scope = scopeOf(found, searchParams.get('path') ?? undefined, searchParams.has('turn'), summaryOut)
      if (!scope) return json({ error: 'this task did not change that file' }, 404)
      const short = shorten(rootOf(found))
      const files = (deps.undo.planUndo?.(deps.journalDir, task, scope) ?? []).map((f) => ({ ...f, path: short(f.path) }))
      return json({ files, ...(scope.since === undefined ? {} : { turn: scope.since }), ...(scope.path === undefined ? {} : { path: shorten(rootOf(found))(scope.path) }), ...(await byCommands(found, scope)) })
    }
    if (req.method === 'POST') {
      const body = await readJson(req)
      if (typeof body.task !== 'string' || body.task === '') throw new InputError('task must be a non-empty string')
      const task = lookup(body.task)
      if (!task) return json({ error: 'unknown task' }, 404)
      if (task.session.busy?.()) {
        return json({ status: 'refused', reason: 'This task is still working. Press Stop first.', summary: relative(deps.undo.listChanges(deps.journalDir, body.task), rootOf(task)) }, 409)
      }
      const changed = deps.undo.listChanges(deps.journalDir, body.task)
      // The page sends the turn it asked about: a turn that ran since then is not what the person agreed to undo.
      if (typeof body.turn === 'number' && body.turn !== lastTurn(task)) {
        return json({ status: 'refused', reason: 'Another turn ran since you were asked. Press Undo again.', summary: relative(changed, rootOf(task)) }, 409)
      }
      const scope = scopeOf(task, body.path, body.turn !== undefined && body.turn !== false, changed)
      if (!scope) return json({ error: 'this task did not change that file' }, 404)
      const result = deps.undo.undoTask(deps.journalDir, body.task, scope)
      const skipped = result.status === 'undone' ? [] : (result.skipped ?? [])
      const left = new Set(skipped.filter((k) => !k.partly).map((k) => k.path))
      const short = shorten(rootOf(task))
      if (result.status !== 'refused') task.session.undone?.(result.summary.files.filter((f) => !left.has(f.path)).map((f) => short(f.path) + (scope.since === undefined ? '' : ' (only what your last turn changed)')))
      return json({ ...undoShown(result, rootOf(task)), ...(result.status === 'refused' ? {} : await byCommands(task, scope)) }, result.status === 'refused' ? 409 : 200)
    }
    return notAllowed()
  }

  function diffRoute(req: Request, searchParams: URLSearchParams): Response {
    if (req.method !== 'GET') return notAllowed()
    const task = searchParams.get('task') ?? ''
    const path = searchParams.get('path') ?? ''
    if (task === '' || path === '') throw new InputError('task and path query parameters required')
    const found = lookup(task)
    if (!found) return json({ error: 'unknown task' }, 404)
    // Only a file in this task's own change list: the path asked for is never opened as given.
    const changed = deps.undo.listChanges(deps.journalDir, task)
    const at = relative(changed, rootOf(found)).files.findIndex((f) => f.path === path)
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
      payloadSha256: payloadHash({ task: task.id, tool: p.call.name, args: p.call.args, ...(p.why ? { why: p.why } : {}) }),
      expiresAt: p.expiresAt,
      status: deps.approvals.status(p.id),
    }))
    return json({ approvals })
  }

  async function taskMessages(task: TaskRecord, req: Request): Promise<Response> {
    if (req.method === 'GET') {
      // ?since=N sends only messages from index N on, so a poll does not repeat the whole transcript. `from` says where the slice starts.
      const all = task.session.messages
      const raw = new URL(req.url).searchParams.get('since')
      const since = raw !== null && /^\d+$/.test(raw) && Number(raw) <= all.length ? Number(raw) : 0
      return json({ messages: since > 0 ? all.slice(since) : all, from: since, total: all.length })
    }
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
    const picMatch = /^\/api\/tasks\/([^/]+)\/images\/([a-f0-9]{32})$/.exec(pathname)
    const markMatch = /^\/api\/tasks\/([^/]+)\/(fork|pin|open-folder)$/.exec(pathname)
    const taskMatch = /^\/api\/tasks\/([^/]+)$/.exec(pathname)
    const owned = pathname === '/api/tasks' || picMatch !== null || taskMatch !== null || pathname === '/api/diff' || msgMatch !== null || stopMatch !== null || modeMatch !== null || markMatch !== null || pathname === '/api/autopilot' || pathname === '/api/approvals' || pathname === '/api/undo' || pathname === '/api/enhance' || pathname === '/api/drafts'
    if (!owned) return null
    try {
      if (pathname === '/api/tasks') {
        if (req.method === 'GET') {
          const list = [...tasks.values()]
          const q = (searchParams.get('q') ?? '').trim().toLowerCase()
          // A search: the ids of the tasks whose name, goal or any message holds the words (case ignored).
          const hit = (t: TaskRecord) => [t.session.meta?.().title ?? '', t.goal.text, ...t.session.messages.map((m) => m.content)].some((x) => stripAttachments(x).toLowerCase().includes(q))
          return json({ tasks: list.map(sum), ...(q ? { matches: list.filter(hit).map((t) => t.id) } : {}) })
        }
        if (req.method === 'POST') return await createTask(req)
        return notAllowed()
      }
      if (taskMatch) {
        // One task's summary, read-only (the agent key may use it).
        if (req.method === 'GET') {
          const one = lookup(taskMatch[1])
          return one ? json(sum(one)) : json({ error: 'unknown task' }, 404)
        }
        if (req.method !== 'POST' && req.method !== 'DELETE') return notAllowed()
        const task = lookup(taskMatch[1])
        if (!task) return json({ error: 'unknown task' }, 404)
        if (req.method === 'DELETE') return await deleteTask(task, searchParams.get('force') === '1')
        return await editTask(task, req)
      }
      if (pathname === '/api/diff') return diffRoute(req, searchParams)
      if (msgMatch) {
        const task = lookup(msgMatch[1])
        if (!task) return json({ error: 'unknown task' }, 404)
        return await taskMessages(task, req)
      }
      if (picMatch) {
        if (req.method !== 'GET') return notAllowed()
        const pic = lookup(picMatch[1]!)?.session.image?.(picMatch[2]!)
        if (!pic) return json({ error: 'unknown image' }, 404)
        // The type comes from the saved row (an allow-listed image type), and the browser may not guess another.
        return new Response(pic.bytes, { headers: { ...HEADERS, 'content-type': pic.mediaType, 'content-disposition': 'inline', 'cache-control': 'private, max-age=3600' } })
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
        if (markMatch[2] === 'open-folder') {
          const dir = task.session.workRoot?.()
          if (!dir || !existsSync(dir) || !deps.openFolder) return json({ error: 'this task has no folder of its own to open' }, 404)
          deps.openFolder(dir)
          return json({ ok: true })
        }
        return await (markMatch[2] === 'fork' ? forkTask : pinMessage)(task, req)
      }
      if (pathname === '/api/autopilot') {
        if (req.method === 'GET') return json({ state: deps.autopilot?.state() ?? 'off' })
        if (req.method === 'POST') return json({ state: deps.autopilot?.request() ?? 'off' })
        // Taking it back needs no card: it only makes the app ask more.
        if (req.method === 'DELETE') {
          deps.autopilot?.withdraw?.()
          for (const task of tasks.values()) switchMode(task, 'ask')
          deps.decision?.('autopilot-withdrawn', {})
          return json({ state: 'off' })
        }
        return notAllowed()
      }
      if (pathname === '/api/approvals') return approvalsRoute(req, searchParams)
      if (pathname === '/api/drafts') return await draftsRoute(req)
      if (pathname === '/api/enhance') return await enhanceRoute(req)
      return await undoRoute(req, searchParams)
    } catch (err) {
      const code = clientCode(err)
      if (code !== null) return json({ error: (err as Error).message, code }, 400)
      deps.log?.(`request failed: ${describeError(err)}`)
      return json({ error: 'internal error' }, 500)
    }
  }
}
