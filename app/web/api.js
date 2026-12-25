import { stripAttachments } from './routines.js'
// Fetch wrappers for the agent routes (app/server/routes-agent.ts) and adapters that turn the
// server's response shapes into the inputs model.js expects. No DOM access, no inner HTML.
// The fetch implementation is injected so tests can run without a network.

export const GOAL_BUDGET = { unit: 'steps', ceiling: 20 }

export class ApiError extends Error {
  constructor(message, status, detail) {
    super(message)
    this.detail = detail
    this.name = 'ApiError'
    this.status = status
  }
}

// Maps a goal state (goal.ts) onto the task states the sidebar shows (model.js TASK_STATES).
export function taskState(goalState) {
  if (goalState === 'running' || goalState === 'verifying') return 'running'
  if (goalState === 'done') return 'done'
  if (typeof goalState === 'string' && goalState.startsWith('stopped')) return 'stopped'
  return 'idle'
}

// Task summary from GET /api/tasks is { id, mode, goal, messages }. Returns the sidebar input shape.
// Takes the project name and updatedAt when the payload carries them (project may be a string or { name }).
export function toTask(summary) {
  const goal = summary?.goal ?? null
  const project = typeof summary?.project === 'string' ? summary.project : summary?.project?.name
  return {
    id: String(summary?.id ?? ''),
    title: stripAttachments(summary?.title || goal?.text),
    // A finished turn leaves the goal 'running'. The server says whether anything is still working on it.
    // A failed turn is stopped whatever the goal says: a failed first turn puts the goal back to idle (ADR-160).
    state: summary?.working === false && summary.failure ? 'stopped' : summary?.working === false && goal?.state === 'running' ? 'idle' : taskState(goal?.state),
    ...(typeof summary?.failure === 'string' && summary.failure ? { failure: summary.failure } : {}),
    ...(typeof summary?.dir === 'string' ? { dir: summary.dir } : {}),
    ...(typeof summary?.asked === 'string' && summary.asked ? { asked: summary.asked } : {}),
    ...(['done', 'not done', 'needs owner'].includes(summary?.outcome?.state) && typeof summary.outcome.note === 'string' ? { outcome: summary.outcome } : {}),
    ...(summary?.mode === 'ask' || summary?.mode === 'autopilot' ? { mode: summary.mode } : {}),
    goal,
    updatedAt: Number(summary?.updatedAt) || 0,
    ...(typeof project === 'string' && project ? { project } : {}),
    ...(summary?.canStop === true ? { canStop: true } : {}),
    ...(summary?.working === true ? { working: true } : {}),
    ...(summary?.waiting === true ? { waiting: true } : {}),
    ...(summary?.archived === true ? { archived: true } : {}),
    ...(summary?.pinned === true ? { pinned: true } : {}),
    ...(summary?.usage && typeof summary.usage === 'object' ? { usage: summary.usage } : {}),
    ...(Array.isArray(summary?.turns) ? { turns: summary.turns } : {}),
    ...(typeof summary?.tokenWarning === 'string' ? { tokenWarning: summary.tokenWarning } : {}),
    ...(summary?.ended ? { ended: String(summary.ended) } : {}),
    ...(Array.isArray(summary?.pullRequests) && summary.pullRequests.length ? { pullRequests: summary.pullRequests } : {}),
    ...(summary?.cancelled === true ? { cancelled: true } : {}),
    // The branch the task itself last created or pushed, not the one the shared checkout is on.
    ...(typeof summary?.madeBranch === 'string' ? { madeBranch: summary.madeBranch } : {}),
    ...(typeof summary?.worktreeError === 'string' ? { worktreeError: summary.worktreeError } : {}),
    // The task's own git worktree: { path, name, branch, base, detached?, missing?, shared? }.
    ...(summary?.worktree && typeof summary.worktree === 'object' ? { worktree: summary.worktree } : {}),
  }
}

// Approval rows from GET /api/approvals are { id, tool, args, payloadSha256, expiresAt, status }.
// The card shows the exact arguments so the user sees what they are asked to allow.
export function toApproval(row) {
  const args = row?.args && typeof row.args === 'object' ? row.args : {}
  return {
    id: String(row?.id ?? ''),
    call: { name: String(row?.tool ?? 'unknown'), args },
    expiresAt: Number(row?.expiresAt) || 0,
  }
}

// True once this page got an answer from the server: it had a session at some point.
let answered = false

// One round trip. Never throws on HTTP errors: the caller reads status and body.
export async function call(fetchImpl, url, init = {}) {
  const headers = { accept: 'application/json', ...(init.body ? { 'content-type': 'application/json' } : {}) }
  const res = await fetchImpl(url, { ...init, headers: { ...headers, ...(init.headers ?? {}) } })
  if (res.ok) answered = true
  let body = null
  try {
    body = await res.json()
  } catch {
    body = null
  }
  return { ok: res.ok, status: res.status, body }
}

// Throws ApiError on HTTP errors and on a 2xx whose body did not parse as JSON (call sets body to null).
function must(result) {
  // The server's guard answers a stale session with a plain-text 403: the app restarted under this page.
  if (result.status === 403 && !result.body?.error) throw Object.assign(new ApiError('This page is signed out.', 403), { signedOut: true, hadSession: answered })
  // `code` tells refusals with the same status apart: 'busy' and 'no-key' are both 409.
  if (!result.ok) throw Object.assign(new ApiError(result.body?.error ?? `HTTP ${result.status}`, result.status, result.body?.detail), { code: result.body?.code })
  if (result.body === null || typeof result.body !== 'object') {
    throw new ApiError('invalid JSON response', result.status)
  }
  return result.body
}

export function listTasks(fetchImpl) {
  return call(fetchImpl, '/api/tasks').then((r) => (must(r).tasks ?? []).map(toTask))
}

// The ids of the tasks whose name, goal or messages hold `q`.
export function searchTasks(fetchImpl, q) {
  return call(fetchImpl, `/api/tasks?q=${encodeURIComponent(q)}`).then((r) => must(r).matches ?? [])
}

export function createTask(fetchImpl, { text, mode, effort, workIn }) {
  const body = { goal: { text, budget: GOAL_BUDGET }, mode, ...(effort === undefined ? {} : { effort }), ...(workIn ? { workIn } : {}) }
  return call(fetchImpl, '/api/tasks', { method: 'POST', body: JSON.stringify(body) }).then(must)
}

// `have` is the transcript already held: only messages after its second-to-last are asked for (one overlap, so a
// message still being finished is refreshed), and the reply is merged onto it. A shrunk transcript comes back whole.
export function listMessages(fetchImpl, taskId, have = []) {
  const since = Math.max(0, have.length - 1)
  const url = `/api/tasks/${encodeURIComponent(taskId)}/messages${since > 0 ? `?since=${since}` : ''}`
  return call(fetchImpl, url).then((r) => {
    const b = must(r)
    const got = b.messages ?? []
    return b.from > 0 && b.from <= have.length ? [...have.slice(0, b.from), ...got] : got
  })
}

// effort is optional ('low' | 'medium' | 'high'). The server passes it to Claude.
// images (ADR-141) are pasted screenshots: { name, mediaType, base64 }, at most 4, each under the server's cap.
export function sendMessage(fetchImpl, taskId, content, effort, images) {
  const url = `/api/tasks/${encodeURIComponent(taskId)}/messages`
  const body = { content, ...(effort === undefined ? {} : { effort }), ...(images?.length ? { images } : {}) }
  return call(fetchImpl, url, { method: 'POST', body: JSON.stringify(body) }).then(must)
}

// Prettify prompt: the server rewrites the typed text into a clearer one. Resolves to the new text.
export function enhancePrompt(fetchImpl, text) {
  return call(fetchImpl, '/api/enhance', { method: 'POST', body: JSON.stringify({ text }) }).then(must).then((b) => String(b.text ?? ''))
}

// Renames ({ title }) or archives ({ archived }) a task.
export function updateTask(fetchImpl, taskId, patch) {
  return call(fetchImpl, `/api/tasks/${encodeURIComponent(taskId)}`, { method: 'POST', body: JSON.stringify(patch) }).then(must)
}

// Deletes a task and its saved thread. Files the task changed stay as they are.
// `force` also removes the task's worktree when it holds uncommitted files (the server answers 409 worktree-dirty first).
export function deleteTask(fetchImpl, taskId, force = false) {
  return call(fetchImpl, `/api/tasks/${encodeURIComponent(taskId)}${force ? '?force=1' : ''}`, { method: 'DELETE' }).then(must)
}

// Unified diff of one file the task changed: before the task, against now.
export function getDiff(fetchImpl, taskId, path) {
  return call(fetchImpl, `/api/diff?task=${encodeURIComponent(taskId)}&path=${encodeURIComponent(path)}`).then((r) => String(must(r).diff ?? ''))
}

// Everything the branch changed against its base, then one file's diff (GET /api/changes). A server started before
// this page was built does not know the route and says "not found" until Flisk Code is restarted.
const RESTART_FOR_CHANGES = 'Restart Flisk Code to see changes'
const outdated = (r) => r.status === 404 && r.body?.error === 'not found'

// The git routes read the task's own worktree when `task` has one, else the project.
const forTask = (url, task) => (task ? `${url}${url.includes('?') ? '&' : '?'}task=${encodeURIComponent(task)}` : url)

export function getBranchChanges(fetchImpl, task) {
  return call(fetchImpl, forTask('/api/changes', task)).then((r) => (outdated(r) ? { ok: false, reason: RESTART_FOR_CHANGES } : must(r)))
}

export function getBranchDiff(fetchImpl, path, task) {
  return call(fetchImpl, forTask(`/api/changes?path=${encodeURIComponent(path)}`, task)).then((r) => (outdated(r) ? { path, note: RESTART_FOR_CHANGES } : must(r)))
}

// The file as it is now, or for a very large one its diff with a note. A server from before this answers with the diff alone.
export function getFileText(fetchImpl, path, task) {
  return call(fetchImpl, forTask(`/api/changes?path=${encodeURIComponent(path)}&view=text`, task)).then((r) => {
    if (outdated(r)) return { path, note: RESTART_FOR_CHANGES }
    const got = must(r)
    return got.diff === undefined || got.note ? got : { path, note: RESTART_FOR_CHANGES }
  })
}

// Fork and Pin are routes such an older server does not have either.
const post = (fetchImpl, url, body) => call(fetchImpl, url, { method: 'POST', body: JSON.stringify(body) }).then((r) => {
  if (outdated(r)) throw new ApiError('Restart Flisk Code to use this.', 404)
  return must(r)
})

// A new task holding the transcript up to and including message `upTo`.
export const gitUrl = (task) => forTask('/api/git', task)

export function openTaskFolder(fetchImpl, taskId) {
  return post(fetchImpl, `/api/tasks/${encodeURIComponent(taskId)}/open-folder`, {})
}

export function forkTask(fetchImpl, taskId, upTo) {
  return post(fetchImpl, `/api/tasks/${encodeURIComponent(taskId)}/fork`, { upTo })
}

export function pinMessage(fetchImpl, taskId, index, pinned) {
  return post(fetchImpl, `/api/tasks/${encodeURIComponent(taskId)}/pin`, { index, pinned })
}

// Who answers the approval step for this task from now on, a running turn included.
export function setTaskMode(fetchImpl, taskId, mode) {
  const url = `/api/tasks/${encodeURIComponent(taskId)}/mode`
  return call(fetchImpl, url, { method: 'POST', body: JSON.stringify({ mode }) }).then(must)
}

// 'off', 'pending' or 'on'. This origin can ask for Autopilot; only the approval origin can turn it on.
export function autopilotState(fetchImpl, { request = false } = {}) {
  const init = request ? { method: 'POST', body: '{}' } : {}
  return call(fetchImpl, '/api/autopilot', init).then((r) => String(must(r).state ?? 'off'))
}

// Takes the confirmation back: every task goes to Co-pilot, and Autopilot has to be confirmed again.
export const withdrawAutopilot = (fetchImpl) => call(fetchImpl, '/api/autopilot', { method: 'DELETE' }).then(must)

// Stops a long run (Claude on this computer).
export function stopTask(fetchImpl, taskId) {
  return call(fetchImpl, `/api/tasks/${encodeURIComponent(taskId)}/stop`, { method: 'POST', body: '{}' }).then(must)
}

// True when the request shows that this page lost its server: signed out by a restart, or nothing answers.
export function lostServer(err) {
  return err?.signedOut === true || err?.name === 'TypeError'
}

// A launch link opened in a tab that is already open only changes the fragment, which does not reload the page:
// take the new key and reload, so a banner and failing requests from the old one do not stay. Any other fragment is a
// place on the page ("Skip to content"), and a reload there would lose what the person typed.
export function reloadOnLaunchLink(win, exchange) {
  win.addEventListener('hashchange', async () => {
    if (!/^#[0-9a-f]{32,}$/i.test(win.location.hash)) return
    await exchange()
    win.location.reload()
  })
}

let linkUsed = false
/** The page's launch link was refused because an earlier page already used it. */
export const markLinkUsed = () => { linkUsed = true }

export function lostServerMessage(err, native) {
  if (err?.signedOut && !err.hadSession && linkUsed) return 'This link was already used. Restart flisk-code.'
  const how = native ? 'Choose Flisk Code, then Restart, in the menu bar.' : 'Open the new link printed in your terminal.'
  // The server answers the same 403 for a restart and for a page that never had a key, so only this page can tell them apart.
  if (err?.signedOut && !err.hadSession) return `This page has no sign-in link. ${native ? how : 'Open the link printed in your terminal when Flisk Code started.'}`
  return err?.signedOut ? `Flisk Code restarted, so this page no longer works. ${how}` : `Flisk Code is not answering. If it stopped or restarted: ${how}`
}

// Scheduled routines (ADR-144). A server from before this does not know the routes, so say what to do.
const routes = (fetchImpl, url, init) => call(fetchImpl, url, init).then((r) => {
  if (outdated(r)) throw new ApiError('Restart Flisk Code to use Scheduled.', 404)
  return must(r)
})
const json = (method, body) => ({ method, body: JSON.stringify(body ?? {}) })

// { routines, dismissed }: each routine carries nextRun (ms, or null when paused) and running.
export const listRoutines = (fetchImpl) => routes(fetchImpl, '/api/routines')
export const createRoutine = (fetchImpl, routine) => routes(fetchImpl, '/api/routines', json('POST', routine))
export const updateRoutine = (fetchImpl, id, patch) => routes(fetchImpl, `/api/routines/${encodeURIComponent(id)}`, json('POST', patch))
export const deleteRoutine = (fetchImpl, id) => routes(fetchImpl, `/api/routines/${encodeURIComponent(id)}`, { method: 'DELETE' })
export const runRoutine = (fetchImpl, id) => routes(fetchImpl, `/api/routines/${encodeURIComponent(id)}/run`, json('POST'))
// "Do not offer this again." The key is the normalized prompt from findRepeat.
export const dismissRepeat = (fetchImpl, key) => routes(fetchImpl, '/api/routines/dismiss', json('POST', { key }))

// Token usage (ADR-145): { rows, totals, limits } for range 'today' | 'week' | 'all'.
export const getUsage = (fetchImpl, range) => call(fetchImpl, `/api/usage?range=${encodeURIComponent(range)}`).then((r) => {
  if (outdated(r)) throw new ApiError('Restart Flisk Code to see Usage.', 404)
  return must(r)
})

// Lists pending approvals for a task. Decisions are made on the approval origin, never here.
export function listApprovals(fetchImpl, taskId) {
  const url = `/api/approvals?task=${encodeURIComponent(taskId)}`
  return call(fetchImpl, url).then((r) =>
    (must(r).approvals ?? []).filter((a) => a.status === undefined || a.status === 'pending').map(toApproval),
  )
}

// Change summary for a task (ChangeSummary from undo.ts).
export function getChanges(fetchImpl, taskId) {
  const url = `/api/undo?task=${encodeURIComponent(taskId)}`
  return call(fetchImpl, url).then(must)
}

/** What Undo would do to each file, asked before the person agrees. */
export function getUndoPlan(fetchImpl, taskId, scope = {}) {
  const only = `${scope.path === undefined ? '' : `&path=${encodeURIComponent(scope.path)}`}${scope.turn ? '&turn=1' : ''}`
  return call(fetchImpl, `/api/undo?task=${encodeURIComponent(taskId)}&preview=1${only}`).then(must)
}

// Undo returns an UndoResult. A refusal comes back as HTTP 409 with a body, so both are returned.
// `scope`: { path } for one file, { turn } for the last turn, or nothing for the whole task.
export async function undoTask(fetchImpl, taskId, scope = {}) {
  const r = await call(fetchImpl, '/api/undo', { method: 'POST', body: JSON.stringify({ task: taskId, ...scope }) })
  if (r.body && typeof r.body === 'object' && 'status' in r.body) return r.body
  throw new ApiError(r.body?.error ?? `HTTP ${r.status}`, r.status)
}

/** The banner after a turn that failed once it had started: the thread already holds the reason, so nothing repeats it (ADR-174). */
export const FAILED_TURN = 'This turn failed. The reason is at the end of the thread.'

// A short sentence for a message that did not get its answer.
export function describeTurnError(err) {
  if (err?.name === 'ApiError' && err.status === 502) return FAILED_TURN
  return err?.message ?? String(err)
}
