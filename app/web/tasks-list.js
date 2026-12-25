// Pure view-model for the task sidebar (plan v0.4 M1). No DOM, no network, no clock: now is always a parameter.

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const OFF = Object.freeze({ pinned: false, archived: false })

function toMs(now) {
  if (now instanceof Date) return now.getTime()
  if (typeof now === 'number') return now
  throw new TypeError('now must be a Date or a number of milliseconds')
}

// Age of an ISO timestamp relative to now: "just now", "5m", "3h", "2d". Empty string for an unparseable time.
export function ageLabel(iso, now) {
  const nowMs = toMs(now)
  const then = Date.parse(iso)
  if (Number.isNaN(then) || Number.isNaN(nowMs)) return ''
  const ms = nowMs - then
  if (ms < MINUTE) return 'just now'
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)}m`
  if (ms < DAY) return `${Math.floor(ms / HOUR)}h`
  return `${Math.floor(ms / DAY)}d`
}

// Rows for the sidebar. flags is { [id]: {pinned, archived} }; a missing id means both off.
// Order: pinned first, then most recently updated, then id. Archived rows are hidden unless includeArchived.
// Age is measured from updatedAt.
export function buildTaskList(tasks, flags = {}, options = {}) {
  if (options.now === undefined) throw new TypeError('buildTaskList needs an explicit now')
  const includeArchived = options.includeArchived === true
  const rows = tasks.map((t) => {
    const f = Object.hasOwn(flags, t.id) ? flags[t.id] : OFF
    return {
      id: t.id,
      goal: t.goal,
      pinned: f.pinned === true,
      archived: f.archived === true,
      updatedAt: t.updatedAt,
      age: ageLabel(t.updatedAt, options.now),
    }
  })
  return rows
    .filter((r) => includeArchived || !r.archived)
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    )
}

// Pull requests linked to a task, for the PR badge in the task details. A task carries `pullRequests`: an array of
// URLs or { url, number?, title? }. Only https URLs count; duplicates collapse. Label is "#123" when the URL ends in a number.
export function pullRequestLinks(task) {
  const list = Array.isArray(task?.pullRequests) ? task.pullRequests : []
  const out = []
  const seen = new Set()
  for (const item of list) {
    const raw = typeof item === 'string' ? item : item?.url
    let url
    try {
      url = new URL(String(raw))
    } catch {
      continue
    }
    if (url.protocol !== 'https:' || seen.has(url.href)) continue
    seen.add(url.href)
    const num = (typeof item === 'object' && item?.number) || url.pathname.match(/\/pull\/(\d+)\/?$/)?.[1]
    const title = typeof item === 'object' && typeof item?.title === 'string' ? item.title : ''
    const branch = typeof item === 'object' && typeof item?.branch === 'string' ? item.branch : ''
    out.push({ url: url.href, label: num ? `#${num}` : 'PR', title: title || `Open pull request ${num ? `#${num}` : url.href}`, ...(branch ? { branch } : {}) })
  }
  return out
}

// Whether the server refuses to delete this task until it is archived (ADR-162): it has a worktree folder on disk that no
// other task uses.
export function keepsWorktree(id, tasks) {
  const task = tasks.find((t) => String(t.id) === id)
  const wt = task?.worktree
  return !!wt && !wt.missing && task.archived !== true && !tasks.some((t) => t !== task && t.worktree?.path === wt.path)
}
