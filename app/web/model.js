import { stripAttachments } from './routines.js'
// Pure UI view-model (backlog 7, part 1). Maps task, message, approval, change-summary and goal data
// (shapes from packages/core/src/session.ts, undo.ts and goal.ts) into render-ready plain objects.
// No DOM access and no HTML strings: every field is text or data for the renderer to place.
// Inputs are read, never mutated. Only Date.now() is read, and only when `now` is not passed.

export const PREVIEW_MAX = 160
export const TASK_STATES = ['idle', 'running', 'done', 'stopped']

const TASK_LABEL = { idle: 'Idle', running: 'Running', done: 'Done', stopped: 'Stopped' }
const ROLE_LABEL = { user: 'You', assistant: 'Assistant', tool: 'Tool' }
const GIT_LABEL = { M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', '??': 'Untracked' }
const GOAL_STATE = {
  idle: { label: 'Not started', tone: 'idle' },
  running: { label: 'Working', tone: 'busy' },
  verifying: { label: 'Verifying', tone: 'busy' },
  done: { label: 'Done', tone: 'ok' },
  'stopped-budget': { label: 'Stopped: budget used up', tone: 'stopped' },
  'stopped-user': { label: 'Stopped by you', tone: 'stopped' },
}
const GOAL_TERMINAL = ['done', 'stopped-budget', 'stopped-user']

// Cuts text to max characters, ending with an ellipsis when it had to cut.
export function truncate(text, max = PREVIEW_MAX) {
  const s = String(text ?? '')
  if (max <= 0) return ''
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`
}

// A task name from the first prompt: attachments dropped, the first sentence or line, cut at a word, never mid-word.
// The "[factory:<id>]" mark a Factory puts on its tasks is for the app, not for the reader.
export const unmarked = (text) => String(text ?? '').replace(/^\[factory:[^\]]+\]\s*/, '')
export const byFactory = (t) => /^\[factory:[^\]]+\]/.test(String(t?.goal?.text ?? t?.title ?? ''))

export function readableTitle(text, max = 60) {
  const all = unmarked(stripAttachments(text)).replace(/[ \t]+/g, ' ')
  if (all.length <= max && !all.includes('\n')) return all
  const s = all.split('\n').find((l) => l.trim())?.trim() ?? ''
  if (s.length <= max) return s
  const sentence = s.match(/^.*?[.!?](?=\s)/)?.[0] ?? s
  if (sentence.length <= max) return sentence
  const cut = sentence.slice(0, max - 1)
  const at = cut.lastIndexOf(' ')
  return `${trimEndWhile(at > max / 2 ? cut.slice(0, at) : cut, /[\s,;:.-]/)}…`
}

// The plan step a running task is on: the one Claude marked in progress, else the first not finished. A model that
// forgets to mark a step must not leave the list all dotted circles after 16 actions. Idle tasks show none.
export function planNow(items, busy) {
  if (!busy) return -1
  const marked = items.findIndex((i) => i.active && !i.done)
  return marked >= 0 ? marked : items.findIndex((i) => !i.done)
}

export function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

// Compact age of a timestamp in ms: now, 2m, 1h, 3d. Empty when there is no usable timestamp.
export function relativeTime(updatedAtMs, nowMs = Date.now()) {
  const at = Number(updatedAtMs)
  if (!Number.isFinite(at) || at <= 0) return ''
  const mins = Math.max(0, Math.floor(((Number(nowMs) - at) || 0) / 60_000))
  if (mins < 1) return 'now'
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`
}

// Linked pull requests are [{ url?, state? }] on a task. The row shows one icon: open wins, then merged, then closed.
export function prSummary(prs) {
  if (!Array.isArray(prs) || prs.length === 0) return null
  const states = prs.map((p) => (typeof p?.state === 'string' ? p.state.toLowerCase() : ''))
  const state = ['open', 'merged', 'closed'].find((s) => states.includes(s)) ?? 'linked'
  return { state, count: prs.length }
}

// Tasks are { id, title?, state?, updatedAt?, goal?, prs? }. Newest first; the active task is flagged.
export function sidebarTasks(tasks = [], activeId = null, now = Date.now()) {
  return tasks
    .map((t) => {
      const state = TASK_STATES.includes(t.state) ? t.state : 'idle'
      const updatedAt = Number(t.updatedAt) || 0
      // What the last turn said about the goal (ADR-164), shown while nothing runs.
      const goalSaid = state === 'idle' ? t.outcome : undefined
      const saidLabel = goalSaid && { done: 'Goal done', 'not done': 'Not done', 'needs owner': 'Needs you' }[goalSaid.state]
      return {
        id: String(t.id),
        title: readableTitle(t.title || t.goal?.text) || 'Untitled task',
        state,
        stateLabel: state === 'stopped' && t.failure ? `Stopped: ${t.failure}` : t.asked && !t.working ? `Waiting for you: ${t.asked}` : saidLabel ? `${saidLabel}${goalSaid.note && goalSaid.state !== 'done' ? `: ${goalSaid.note}` : ''}` : TASK_LABEL[state],
        ...(saidLabel ? { outcome: saidLabel } : {}),
        active: t.id === activeId,
        working: t.working === true,
        ...(t.failure ? { failure: String(t.failure) } : {}),
        ...(t.asked ? { asked: String(t.asked) } : {}),
        waiting: t.waiting === true,
        archived: t.archived === true,
        pinned: t.pinned === true,
        // A Factory run made this task and owns it (#273).
        factory: byFactory(t),
        pr: prSummary(t.pullRequests),
        updatedAt,
        time: relativeTime(updatedAt, now),
      }
    })
    .sort((a, b) => b.pinned - a.pinned || b.updatedAt - a.updatedAt)
}

// The sidebar's selection after a click. Shift takes every row from the anchor to this one, Cmd or Ctrl adds or
// drops one. `ids` are the rows in the order shown.
export function pickRows(ids, picked, anchor, id, { shift = false, toggle = false } = {}) {
  const from = ids.indexOf(anchor)
  if (shift && from >= 0) {
    const to = ids.indexOf(id)
    return { picked: ids.slice(Math.min(from, to), Math.max(from, to) + 1), anchor }
  }
  if (toggle) {
    const start = picked.length || from < 0 ? picked : [anchor]
    return { picked: start.includes(id) ? start.filter((p) => p !== id) : [...start, id], anchor: id }
  }
  return { picked: [], anchor: id }
}

// Messages are { role, content } from Session.messages. Consecutive tool messages fold into one steps group.
// The line claude-agent.ts says when a session starts. It is the app speaking, not the model.
const SESSION_NOTICE = /^Claude Code \S+ on this computer, [^\n]+ under your own account\.$/

// `text` without the trailing characters that `re` accepts, found by a scan from the end.
const trimEndWhile = (text, re) => {
  let end = text.length
  while (end > 0 && re.test(text[end - 1])) end--
  return text.slice(0, end)
}
// The text without a "Failed" the tool row ends with, and the blank before it.
// A command that Claude ran says its exit code too: "Failed (exit 1)".
const FAILED = /(?:^|\s)Failed(?: \(exit \d+\))?$/
const dropFailed = (text) => (FAILED.test(text) ? text.replace(FAILED, '').trimEnd() : text)
// A text cut mid-word loses that word and the blank before it; one word stays as it is.
const dropLastWord = (text) => {
  let at = text.length
  while (at > 0 && !/\s/.test(text[at - 1])) at--
  return at > 0 ? text.slice(0, at).trimEnd() : text
}

// Colour, cursor and title codes a program prints for a real terminal; a line redrawn with \r keeps its last state.
const ESC = String.fromCharCode(27)
const BEL = String.fromCharCode(7)
const ANSI = new RegExp(`${ESC}(\\[[0-?]*[ -/]*[@-~]|\\][^${BEL}${ESC}]*(${BEL}|${ESC}\\\\)?|[@-_])`, 'g')
export const stripAnsi = (text) => String(text).replace(ANSI, '').replace(/\r\n/g, '\n').replace(/^.*\r(?=.)/gm, '')

// What a tool row carries beyond its line. A command with a call id and no result yet is still running.
function toolItem(m, i) {
  const text = String(m.content ?? '')
  return {
    key: `m-${i}`,
    text,
    preview: truncate(text, 120),
    ...(m.detail ? { detail: String(m.detail) } : {}),
    ...(m.about ? { about: String(m.about) } : {}),
    ...(m.call ? { call: String(m.call), running: m.detail === undefined && text.startsWith('Ran ') } : {}),
    ...(m.at ? { at: m.at } : {}),
    ...(m.endedAt ? { endedAt: m.endedAt } : {}),
  }
}

// A task that could not get its own worktree edits the person's checkout: said in the thread, never inside a folded group.
const NO_WORKTREE = /^WARNING, no worktree was made: /
// Where a new task works. A thread saved before this line was marked as a notice holds it as a plain tool row.
const WORKTREE_LINE = /^Worktree \S+: branch /

export function transcriptRows(messages = []) {
  const rows = []
  let steps = null
  const agents = new Map()
  messages.forEach((m, i) => {
    const text = String(m.content ?? '')
    if (m.spawn) {
      const row = { kind: 'agent', key: `m-${i}`, title: text.replace(/^Agent:?\s*/, ''), status: 'running', steps: [], ...(m.detail ? { instructions: String(m.detail) } : {}), ...(m.batch ? { batch: String(m.batch) } : {}), ...(m.at ? { startedAt: m.at } : {}) }
      agents.set(m.spawn, row)
      rows.push(row)
      steps = null
      return
    }
    // Parallel subagents report in any order: each step goes to its own row.
    const agent = m.parent ? agents.get(m.parent) : undefined
    if (agent) {
      if (m.done) Object.assign(agent, { status: m.done === 'ok' ? 'complete' : 'error', result: String(m.detail ?? ''), ...(m.at ? { endedAt: m.at } : {}) })
      else agent.steps.push(toolItem(m, i))
      return
    }
    if (m.role === 'tool' && !m.notice && !NO_WORKTREE.test(text) && !WORKTREE_LINE.test(text)) {
      if (steps === null) {
        steps = { kind: 'steps', key: `steps-${i}`, items: [] }
        rows.push(steps)
      }
      steps.items.push(toolItem(m, i))
      if (m.waited) steps.waited = (steps.waited ?? 0) + m.waited
      return
    }
    steps = null
    rows.push({ kind: 'message', key: `m-${i}`, role: m.role, label: ROLE_LABEL[m.role] ?? String(m.role), text, ...(m.at ? { at: m.at } : {}), ...(m.waited ? { waited: m.waited } : {}), ...(m.pinned ? { pinned: true } : {}), ...(m.waitUntil ? { waitUntil: m.waitUntil } : {}), ...(Array.isArray(m.pics) && m.pics.length ? { pics: m.pics } : {}) })
  })
  for (const r of rows) {
    if ((r.role === 'assistant' && SESSION_NOTICE.test(r.text)) || (r.kind === 'message' && r.role === 'tool')) r.role = 'notice'
    if (r.kind === 'steps') r.label = plural(r.items.length, 'step')
  }
  return rows
}

const LINE_VERB = /^(Not done|Worktree|Ran|Wrote|Updated|Explored|Listed|Git read|Edited|Read|Skill|Allowed)\b:?\s*/

// One tool line, taken apart for the renderer. `failed` is true however the line is then drawn, and a call that
// never ran ("Not done: ...") keeps those words instead of a file chip.
export function toolLineView(text, fallback = 'Other') {
  const s = String(text ?? '')
  const m = s.match(LINE_VERB)
  const verb = m?.[1] ?? fallback
  const rest = dropFailed(s.slice(m?.[0].length ?? 0))
  const writes = verb === 'Wrote' || verb === 'Updated' || verb === 'Edited'
  const stat = writes ? (rest.match(/\+\d+(?: -\d+)?$/)?.[0] ?? '') : ''
  const path = writes ? rest.slice(0, rest.length - stat.length).trim() : ''
  const files = path ? path.split(', ') : []
  const [added, removed] = stat ? stat.split(' ') : []
  return { verb, rest, files, added, removed, failed: FAILED.test(s), refused: verb === 'Not done' }
}

// Tool lines as the call list Astryx ChatToolCalls draws. A call that failed or never ran is an error row.
export function toolCalls(items = [], fallback = 'Other') {
  return items.map((it) => {
    const { verb, rest, files, added, removed, failed, refused } = toolLineView(it.text, fallback)
    return {
      key: it.key,
      ...(it.detail ? { data: stripAnsi(it.detail) } : {}),
      ...(it.running ? { running: true, call: it.call, ...(it.at ? { startedAt: it.at } : {}) } : {}),
      // What a command is for, and how long it took: only a command's own start and end are real times.
      ...(it.about ? { about: it.about } : {}),
      ...(it.call ? timed(it.at, it.endedAt) : {}),
      name: verb,
      target: files.length > 0 ? files.join(', ') : verb === 'Listed' && ['', '.', './'].includes(rest) ? 'the project folder' : rest,
      status: failed || refused ? 'error' : 'complete',
      ...(added ? { additions: Number(added.slice(1)) } : {}),
      ...(removed ? { deletions: Number(removed.slice(1)) } : {}),
      ...(refused ? { errorMessage: rest } : failed ? { errorMessage: 'Failed' } : {}),
    }
  })
}

// What a failed command printed: its exit code with a plain cause, and stdout and stderr apart.
// Reads "Exit code N" above, "exit N" or "timed out" below, and [stdout] / [stderr] marker lines.
const EXIT_CAUSE = { 1: 'the command reported an error', 2: 'the command was used wrongly', 124: 'it timed out', 126: 'the command could not be run', 127: 'the command was not found', 130: 'it was interrupted', 137: 'it was killed, by the system or because Flisk Code was closed while it ran', 139: 'it crashed', 143: 'it was stopped' }
export function commandFailure(output = '') {
  const lines = String(output).split('\n')
  let code
  const head = /^Exit code (\d+)$/.exec(lines[0] ?? '')
  if (head) (code = Number(head[1]), lines.shift())
  const tail = /^(?:exit (\d+)|timed out)$/.exec(lines.at(-1) ?? '')
  if (tail) (code = tail[1] === undefined ? 124 : Number(tail[1]), lines.pop())
  if (code === undefined) return null
  const out = { stdout: [], stderr: [] }
  let into = 'stdout'
  for (const l of lines) {
    const mark = /^\[(stdout|stderr)\]$/.exec(l)
    if (mark) into = mark[1]
    else out[into].push(l)
  }
  const text = (a) => a.join('\n').replace(/^\n+/, '').trimEnd()
  return { code, cause: EXIT_CAUSE[code] ?? `the command exited with code ${code}`, stdout: text(out.stdout), stderr: text(out.stderr) }
}

// One plain line and nothing that could press a key: no Enter, escape, tab, line separator or text-direction mark.
export function pasteable(text) {
  return typeof text === 'string' && text.trim() !== '' && text.length <= 2000 && !/[\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/.test(text)
}

// The screen text of one command, without the echoed command line above or a decorated prompt below.
export function commandOutput(screen, command) {
  const lines = String(screen).split('\n')
  const echo = lines.findLastIndex((l) => l.trimEnd().endsWith(command.trimEnd().slice(-40)))
  const out = lines.slice(echo + 1)
  while (out.length && (out.at(-1).trim() === '' || /[\ue000-\uf8ff]|[\u{f0000}-\u{ffffd}]/u.test(out.at(-1)))) out.pop()
  return out.join('\n').trim()
}

const HELD = { 'routines.json': 'your scheduled routines', 'usage.json': 'your token history', 'provider.json': 'your provider settings', 'babysit.json': 'the watched pull requests', 'drafts.json': 'your message drafts', threads: 'task', journal: 'undo step', factory: 'Factory run' }
// The files that could not be read, in words: what each held, and the folder of the copies. Files of one folder are counted.
export function setAsideNote(files) {
  const by = Map.groupBy(files, (f) => (f.file.includes('/') ? f.file.split('/')[0] : f.file))
  const held = [...by].map(([k, list]) => (list[0].file.includes('/') ? plural(list.length, HELD[k] ?? 'file') : HELD[k] ?? k))
  const [first] = files
  return `Flisk Code could not read ${held.join(', ').replace(/, ([^,]*)$/, ' and $1')}. Nothing was deleted: ${files.length > 1 ? 'copies are' : 'a copy is'} in ${first.copy.slice(0, -first.copy.split(first.file).at(-1).length - first.file.length)}, with .corrupt- in the name.`
}

// A long text with its start and its end, and a line that says how much is missing between them: the first error of a
// build is at the top, its summary at the bottom.
export function keepEnds(text, max) {
  if (text.length <= max) return text
  const half = Math.floor(max / 2)
  return `${text.slice(0, half)}\n[... ${(text.length - 2 * half).toLocaleString('en')} characters cut here ...]\n${text.slice(-half)}`
}

// An argument list as a shell reads it back: an item with a space or a shell character is quoted. The server has the same
// function in packages/core/src/command.ts: this file is a page asset in the packed app, so server code cannot import it.
export const argvLine = (argv) => argv.map((a, i) => (/^[\w@%+:,./=-]+$/.test(a) && !(i === 0 && String(a).includes('=')) ? String(a) : `'${String(a).replaceAll("'", `'\\''`)}'`)).join(' ')

// Shell code blocks of a reply that are a single line, so each can be offered to the terminal.
export function shellLines(markdown = '') {
  return [...String(markdown).matchAll(/^[ \t]*```(?:sh|bash|zsh|shell)[ \t]*\n([\s\S]*?)\n[ \t]*```/gm)].map((m) => m[1].trim()).filter(pasteable)
}

// Cheap keys for skipping re-renders: equal keys mean the rendered DOM would be identical.
export function taskListKey(tasks = [], activeId = null) {
  return JSON.stringify(sidebarTasks(tasks, activeId).map((t) => [t.id, t.title, t.state, t.active, t.pr]))
}

export function transcriptKey(messages = []) {
  return JSON.stringify(
    transcriptRows(messages).map((r) => (r.kind === 'agent' ? [r.key, r.status, r.steps.length] : r.kind === 'steps' ? [r.key, r.items.map((i) => [i.key, i.text])] : [r.key, r.role, r.text])),
  )
}

// Short, human-readable summary of a tool call's arguments. Known keys win over raw JSON.
export function argsSummary(args = {}) {
  const a = args ?? {}
  if (typeof a.folder === 'string') return a.folder
  if (typeof a.path === 'string') return a.path
  if (typeof a.url === 'string') return a.url
  if (typeof a.command === 'string') return a.command
  if (Array.isArray(a.argv)) return argvLine(a.argv)
  let json
  try {
    json = JSON.stringify(a)
  } catch {
    json = '[unserializable arguments]'
  }
  return truncate(json ?? '{}', 400)
}

// PendingApproval is { id, call: { name, args }, expiresAt } from Session.pending().
export function approvalCards(pending = [], now = Date.now()) {
  return pending.map((p) => {
    const tool = String(p.call?.name ?? 'unknown')
    // An approval without a usable deadline has nothing left to approve, so it reads as expired.
    const expiresAt = Number(p.expiresAt)
    const known = Number.isFinite(expiresAt)
    return {
      id: String(p.id),
      tool,
      title: tool === 'add_folder' ? 'Allow another folder?' : `Approve ${tool}?`,
      summary: argsSummary(p.call?.args ?? {}),
      remainingMs: known ? Math.max(0, expiresAt - now) : 0,
      expired: !known || expiresAt <= now,
    }
  })
}

// Missing or non-numeric counts read as 0.
const count = (v) => Math.max(0, Number(v) || 0)

// ChangeSummary is { task, files: [{ path, added, removed }], added, removed } from undo.ts.
export function changeSummaryCard(summary) {
  if (!summary) return null
  const files = (summary.files ?? []).map((f) => {
    const added = count(f.added)
    const removed = count(f.removed)
    return { path: String(f.path), added, removed, stat: `+${added} -${removed}` }
  })
  const total = (key) => files.reduce((n, f) => n + f[key], 0)
  const added = summary.added == null ? total('added') : count(summary.added)
  const removed = summary.removed == null ? total('removed') : count(summary.removed)
  return {
    task: String(summary.task),
    files,
    added,
    removed,
    stat: `+${added} -${removed}`,
    title: plural(files.length, 'file') + ' changed',
    empty: files.length === 0,
    ...(summary.turn?.length ? { turn: summary.turn.map(String) } : {}),
    ...(summary.gone?.length ? { gone: summary.gone.map(String) } : {}),
  }
}

const NAMES_MAX = 12
const names = (list) => (list.length > NAMES_MAX ? `${list.slice(0, NAMES_MAX).join(', ')} and ${list.length - NAMES_MAX} more` : list.join(', '))
const withWhy = (f) => (f.reason ? `${f.path} (${f.reason})` : f.path)

// Undo covers the edit tools only (ADR-178). `commands`: the other files Git shows as changed, when the task ran commands.
function commandNote(commands) {
  if (!commands) return null
  return `This task also ran commands. What a command changed is not undone.${commands.length ? ` Git still shows changes in: ${names(commands.map(String))}.` : ''}`
}

/** The question before Undo: which files, and what happens to each. `plan` is GET /api/undo?preview=1. */
export function undoQuestion(plan, name) {
  const files = plan.files ?? []
  const of = (will) => files.filter((f) => f.will === will)
  const line = (title, list) => (list.length ? [`${title} (${list.length}): ${names(list.map(withWhy))}.`] : [])
  const nothing = files.length === of('kept').length
  const note = commandNote(plan.commands)
  return {
    nothing,
    title: nothing ? 'Nothing can be undone' : plan.path !== undefined ? `Undo the changes to ${plan.path}?` : plan.turn !== undefined ? `Undo the last turn of "${name}"?` : `Undo all changes of "${name}"?`,
    lines: [
      plan.path !== undefined ? 'This covers every change this task made to this one file.' : plan.turn !== undefined ? 'This covers only what the last turn changed.' : 'This covers the whole task, not only its last reply.',
      ...line('Restored', of('restored')),
      ...line('Removed, because the task created them', of('removed')),
      ...line('Left as they are', of('kept')),
      ...(note ? [note] : []),
    ],
  }
}

// UndoResult is { status: 'undone' | 'partial' | 'refused', summary, reason?, skipped?: [{ path, reason }] } from undo.ts.
export function undoCard(result) {
  if (!result) return null
  const summary = changeSummaryCard(result.summary)
  const all = result.skipped ?? []
  const skipped = all.map((k) => ({ path: String(k.path), reason: String(k.reason) }))
  const left = all.filter((k) => !k.partly)
  const back = result.status === 'refused' ? [] : (summary?.files ?? []).map((f) => f.path).filter((p) => !left.some((k) => k.path === p))
  const title = result.status === 'undone' ? 'Changes undone' : result.status !== 'partial' ? 'Undo refused' : left.length ? `Undone, ${plural(left.length, 'file')} skipped` : 'Undone, but not all the way back'
  // With a list of files the reason is already beside each of them, so it is not said twice.
  const reason = result.status === 'refused' && !skipped.length ? String(result.reason ?? '') : null
  const note = commandNote(result.commands)
  const text = [
    reason ? `${title}: ${reason}` : `${title}.`,
    ...(back.length ? [`Put back: ${names(back)}.`] : []),
    ...(skipped.length ? [`${left.length ? 'Not undone' : 'Partly undone'}: ${names(skipped.map(withWhy))}.`] : []),
    ...(note ? [note] : []),
  ].join(' ')
  return { status: result.status, title, reason, summary, skipped, note, text }
}

// Git panel from git_read output: { branch, changes: [{ path, status }], commits: [{ hash, subject }] }.
export function gitPanel(git = {}) {
  const changes = (git.changes ?? []).map((c) => ({
    path: String(c.path),
    status: String(c.status),
    label: GIT_LABEL[c.status] ?? String(c.status),
  }))
  return {
    branch: String(git.branch ?? 'detached'),
    clean: changes.length === 0,
    title: changes.length === 0 ? 'Working tree clean' : plural(changes.length, 'change'),
    changes,
    commits: (git.commits ?? []).map((c) => ({
      hash: String(c.hash ?? '').slice(0, 7),
      subject: truncate(c.subject, 100),
    })),
  }
}

const percent = (part, whole) => (whole <= 0 ? 100 : Math.min(100, Math.max(0, Math.round((part / whole) * 100) || 0)))

// Elapsed milliseconds as a compact age: 45s, 2m, 1h. Empty when there is no usable duration.
function elapsedLabel(ms) {
  const n = Number(ms)
  if (ms === null || ms === undefined || !Number.isFinite(n) || n <= 0) return ''
  const secs = Math.floor(n / 1000)
  if (secs < 60) return `${secs}s`
  const mins = Math.floor(secs / 60)
  return mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h`
}

// Token count as 89K tokens, or 950 tokens below one thousand. Empty when the count is not a number.
function tokensLabel(n) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return ''
  const v = Math.max(0, Math.round(Number(n)))
  return v >= 1000 ? `${Math.round(v / 1000)}K tokens` : `${v} tokens`
}

// Goal from goal.ts. Verify is offered only while running with every item ticked (requestVerify rules).
// Missing text, state, budget or counts never reach the view as "null" or "undefined": they come out empty or zero.
// What the person asked after the first message of a task, newest last: the Goal card shows the last three (ADR-149).
export const followUps = (messages) => (messages ?? []).filter((m) => m?.role === 'user').map((m) => String(m.content ?? '').split(/Attached (?:image|file): /)[0].trim()).slice(1).filter(Boolean)

// Web addresses in a goal, short enough to read past: "repo#12" for a GitHub pull request or issue, else the host.
export const shortLinks = (text) => String(text ?? '').replace(/https?:\/\/[^\s<>)\]]+/g, (all) => {
  let end = all.length
  while ('.,;:!?'.includes(all[end - 1])) end--
  const url = all.slice(0, end)
  const on = url.match(/^https?:\/\/github\.com\/[^/]+\/([^/]+)\/(?:pull|issues)\/(\d+)/)
  return (on ? `${on[1]}#${on[2]}` : url.replace(/^https?:\/\/(?:www\.)?/, '').split(/[/?#]/)[0]) + all.slice(end)
})

/** @param {*} goal @param {string | null} [taskState] @param {*} [asks] @param {string} [failure] @param {string} [asked] */
export function goalCard(goal, taskState = null, asks = [], failure = '', asked = '') {
  if (!goal) return null
  const items = goal.checklist ?? []
  const done = items.filter((i) => i.done).length
  const total = items.length
  const ceiling = count(goal.budget?.budget?.ceiling)
  const used = count(goal.budget?.budget?.used)
  // A run that finished leaves the goal 'running'; the task being idle means nothing is working on it any more.
  // With steps still open the turn ended mid-work, mostly to ask the person: "Idle" read as "nothing left" (ADR-149).
  // A failed turn puts the goal back to 'idle', but the steps it did are kept: that task has started.
  const state = goal.state === 'idle' && (taskState === 'running' || (taskState && total > 0)) ? 'running' : goal.state
  const settled = state === 'running' && (taskState === 'idle' || (goal.state === 'idle' && taskState !== 'running'))
  // A turn that failed for the machine (disk full, folder gone, limit) is not idle: say why (ADR-160).
  // A step nobody answered for is waiting, whatever the goal says (ADR-167).
  const known = asked && !(taskState === 'stopped' && failure) ? { label: `Waiting for you: ${asked}`, tone: 'idle' } : taskState === 'stopped' && failure ? { label: `Stopped: ${failure}`, tone: 'stopped' } : settled ? (done < total ? { label: 'Waiting for you', tone: 'idle' } : { label: 'Idle', tone: 'idle' }) : state === null || state === undefined ? null : GOAL_STATE[state] ?? { label: String(goal.state), tone: 'idle' }
  const stateLabel = known?.label ?? ''
  const lv = goal.lastVerify
  const steps = total > 0 ? `${done}/${total}` : ''
  const elapsed = elapsedLabel(goal.elapsedMs)
  const tokens = tokensLabel(goal.tokens)
  return {
    text: goal.text === null || goal.text === undefined ? '' : String(goal.text),
    followUps: asks.map((a) => truncate(a, 200)),
    state: goal.state ?? null,
    stateLabel,
    statusLabel: goal.state === 'done' ? 'Complete' : stateLabel,
    tone: known?.tone ?? 'idle',
    terminal: GOAL_TERMINAL.includes(goal.state),
    checklist: items.map((i) => ({
      id: String(i.id),
      label: i.label === null || i.label === undefined ? '' : String(i.label),
      done: Boolean(i.done),
      ...(i.active === true ? { active: true } : {}),
    })),
    progress: { done, total, percent: percent(done, total) },
    meta: [steps, elapsed, tokens].filter(Boolean).join(' · '),
    canRequestVerify: goal.state === 'running' && done === total,
    verifyArgv: goal.verify ? [...goal.verify] : null,
    lastVerify: lv
      ? { passed: Boolean(lv.passed), label: lv.passed ? 'Verify passed' : 'Verify failed', detail: truncate(lv.detail ?? '', 400) }
      : null,
    budget: {
      unit: goal.budget?.unit || 'steps',
      used,
      ceiling,
      remaining: Math.max(0, ceiling - used),
      percent: percent(used, ceiling),
    },
  }
}

export function duration(ms) {
  if (ms < 1000) return '<1s'
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}

// How a command ended when it did not just finish: killed on time, or stopped from outside (130 Ctrl-C, 137 KILL, 143 TERM).
export const endedOf = (data) => {
  const last = /(?:^|\n)(exit \d+|timed out)\s*$/.exec(String(data ?? ''))?.[1]
  return last === 'timed out' || last === 'exit 124' ? 'timed-out' : /^exit (130|137|143)$/.test(last ?? '') ? 'interrupted' : undefined
}

// Neighbouring calls of one kind become a group. Reading and searching are both exploring.
export function stepGroups(calls) {
  const out = []
  for (const c of calls) {
    const verb = ['Read', 'Listed', 'Git read'].includes(c.name) ? 'Explored' : c.name
    // A running command keeps a row of its own, so a folded group never hides it.
    if (out.at(-1)?.verb !== verb || c.running || out.at(-1).calls[0].running) out.push({ key: c.key, verb, calls: [] })
    out.at(-1).calls.push(c)
  }
  for (const g of out) {
    const count = (name) => g.calls.filter((c) => c.name === name).length
    const [reads, lists, gits, finds] = ['Read', 'Listed', 'Git read', 'Explored'].map(count)
    const n = g.calls.length
    g.failed = g.calls.some((c) => c.status === 'error')
    g.summary =
      g.verb === 'Ran' ? plural(n, 'command')
      : g.verb === 'Wrote' || g.verb === 'Updated' ? plural(n, 'file')
      : g.verb === 'Explored' ? [reads && plural(reads, 'file'), lists && plural(lists, 'folder'), gits && plural(gits, 'git read'), finds && `${finds} ${finds === 1 ? 'search' : 'searches'}`].filter(Boolean).join(', ')
      : plural(n, 'step')
  }
  return out
}

// Finished steps that name no tool are the app's own warnings. They are never folded into a count: a group shows them
// as a notice. A tool is a snake_case or mcp name, or one of the few plain names Claude Code sends.
const TOOL_NAME = /^(?:[a-z][a-z0-9]*(?:_+[A-Za-z0-9-]+)+|TaskStop|Workflow)$/
const notice = (c) => c.status === 'complete' && !c.running && (c.name === 'Allowed' || (c.name === 'Skill' && / not loaded: /.test(c.target)) || (c.name === 'Other' && !TOOL_NAME.test(c.target.split(' ')[0])))
const base = (path) => path.split('/').pop() || path
const ING = { read: 'reading', wrote: 'editing', edited: 'editing', ran: 'running', loaded: 'loading', fetched: 'fetching', searched: 'searching', explored: 'exploring', listed: 'listing', stopped: 'stopping', used: 'using' }

// One call, or one batch of subagents, in words: "edited a.js", and while it runs "editing a.js". Lower case.
export function say(c, live = false) {
  if (c.kind === 'agent') return c.title
  const other = c.name === 'Other'
  const tool = other ? c.target.split(' ')[0] : c.name
  const arg = other ? c.target.slice(tool.length + 1) : c.target
  const files = [...new Set(arg.split(', '))]
  const file = (verb) => `${verb} ${files.length > 1 ? `${files.length} files` : base(files[0]) || 'a file'}`
  const a = live ? 'a ' : ''
  const s =
    tool === 'Read' ? file('read')
    : tool === 'Wrote' ? file('wrote')
    : tool === 'Updated' || tool === 'Edited' ? file('edited')
    : tool === 'Ran' ? 'ran a command'
    : tool === 'Explored' ? (arg === '.' ? 'explored the project' : `searched for ${truncate(arg, 40)}`)
    : tool === 'Listed' ? `listed ${['', '.', './'].includes(arg) ? 'the project folder' : truncate(arg, 40)}`
    : tool === 'Git read' ? `read git ${truncate(arg, 40)}`.trimEnd()
    : tool === 'Skill' ? `loaded the ${arg.split(' ')[0]} skill`
    : tool === 'web_fetch' ? `fetched ${arg.replace(/^\w+:\/\//, '').split('/')[0] || 'a page'}`
    : tool === 'TaskStop' ? `stopped ${a}task`
    : tool === 'Workflow' ? `ran ${a}workflow`
    : tool === 'Not done' ? `skipped ${arg.split(' ')[0].toLowerCase()}`
    : tool.startsWith('mcp__') ? `used ${tool.split('__')[1]}${live ? `: ${(tool.split('__')[2] ?? '').replace(/_+/g, ' ')}` : ''}`
    : `used ${tool.replace(/_+/g, ' ')}`
  return live ? s.replace(/^\w+/, (w) => ING[w] ?? w) : s
}
const cap = (t) => t.slice(0, 1).toUpperCase() + t.slice(1)

// The one line a group of actions folds into: the first `limit` different things it did, in the order they began, and
// "+N" for the rest. Several files written read as one count ("Wrote 3 files"). A group with an action still running
// speaks in the present. Notices are not counted.
export function groupLine(parts, limit = 2, live = false) {
  const said = new Map()
  let total = 0
  for (const p of parts) {
    if (notice(p)) continue
    total++
    const t = say(p, live)
    const verb = t.match(/^(wrote|edited|writing|editing) /)?.[1]
    const e = said.get(verb ?? t) ?? { t, verb, n: 0, files: new Set() }
    said.set(verb ?? t, e)
    e.n++
    if (verb) for (const f of String(p.target).split(', ')) e.files.add(f)
  }
  const shown = [...said.values()].slice(0, limit)
  const rest = total - shown.reduce((n, e) => n + e.n, 0)
  const text = shown.map((e) => (e.files.size > 1 ? `${e.verb} ${e.files.size} files` : e.n > 1 && /^(ran|running) a command$/.test(e.t) ? e.t.replace('a command', `${e.n} commands`) : e.t)).join(', ')
  return (text ? cap(text) : plural(parts.length, 'notice')) + (rest ? ` +${rest}` : '')
}

// The title of a group while a call waits for approval: the tool and its target, "write_file NOTES.md". Without a
// waiting card, or one with nothing to name, the group keeps its usual line.
export function waitingLine(card, fallback = '') {
  if (!card?.tool) return fallback
  const target = truncate(String(card.summary ?? '').split('\n')[0].trim(), 60)
  return target ? `${card.tool} ${target}` : card.tool
}

// The two phrases of a turn's header line: `label` is drawn, `say` is read by a screen reader. While a call waits for
// approval (`ask` and its `card`) both name that call, never Thinking or a finished step; else the live line `text`.
export function workText({ busy = false, ask = false, card = null, text = '' } = {}) {
  if (busy && ask && card?.tool) {
    const line = waitingLine(card)
    return { label: line, say: line }
  }
  return { label: text, say: text }
}

// What needs the person, counted from calls (toolCalls output) and subagent rows. Header, group lines and the
// announcer all read this. `ask`: a request waits. `quiet`: ms of silence. `lost`: the server does not answer.
const WARN = { 'not-run': 'not run', 'timed-out': 'timed out', interrupted: 'interrupted', 'no-result': 'no result' }
export function attention(parts, { ask = false, alive = false, quiet = 0, lost = false } = {}) {
  const n = {}
  for (const p of parts) {
    const k = p.kind === 'agent' ? { error: 'failed', running: alive ? undefined : 'no-result' }[p.status] : p.name === 'Not done' ? 'not-run' : p.name === 'Ran' && endedOf(p.data) ? endedOf(p.data) : p.status === 'error' ? 'failed' : notice(p) ? 'notice' : undefined
    if (k) n[k] = (n[k] ?? 0) + 1
  }
  return { n, ask, quiet, lost }
}

// The marks for a group line (`turn` false: "Failed") or the turn header ("1 failed"), most urgent first.
export function marks({ n, ask, quiet, lost }, turn = false) {
  const out = []
  if (ask) out.push({ tone: 'ask', text: 'Needs your OK' })
  if (lost) out.push({ tone: 'bad', text: 'Connection lost' })
  if (n.failed) out.push({ tone: 'bad', text: turn ? `${n.failed} failed` : 'Failed' })
  for (const [k, w] of Object.entries(WARN)) if (n[k]) out.push({ tone: 'ask', text: n[k] > 1 ? `${n[k]} ${w}` : cap(w) })
  if (n.notice) out.push({ tone: 'ask', text: plural(n.notice, 'notice') })
  if (quiet) out.push({ tone: 'ask', text: `Quiet ${duration(quiet)}` })
  return out
}

// The first clause of what the model said, without Markdown, or '' when it says too little to be a line.
const clause = (text) => {
  const one = plainText(text).split(/\.(?=\s|$)|[:;\u2014\n]/)[0].trim().replace(/\s+/g, ' ')
  const cut = one.length > 60 ? dropLastWord(one.slice(0, 60)) : one
  return cut.length < 12 ? '' : cut
}

// A wait for the provider with the time left, counted down on the page.
export const waitText = (row, now = Date.now()) => (row.waitUntil > now ? `${row.text} in ${duration(row.waitUntil - now)}` : `${row.text} now`)

// The words of the live line of a working turn, from the model's own activity, first source that applies:
// 'about' (a command's own description), 'tool' (a phrase built from the call), 'say' (the first clause of what it
// last said), then 'thinking'. Several actions at once: the oldest one's words and "+N". Never a generic word.
export function liveLine(rows = [], now = Date.now()) {
  // Without the seconds: the thread counts them down, and a screen reader would hear every one.
  const wait = rows.at(-1)
  if (wait?.waitUntil) return { text: wait.text, source: 'wait' }
  const { running } = liveWork(rows)
  const [first] = running.filter((r) => r.about).concat(running)
  if (first) {
    const words = first.about ?? (first.name.startsWith('Agent: ') ? first.name.slice(7) : first.command ? `Running ${first.command.replace(/\s+/g, ' ').slice(0, 60)}` : 'Running a command')
    return { text: words + (running.length > 1 ? ` +${running.length - 1}` : ''), source: first.about ? 'about' : 'tool' }
  }
  let item
  let spoke = ''
  for (const row of rows.slice(Math.max(0, rows.findLastIndex((r) => r.role === 'user')))) {
    for (const it of row.items ?? []) if (toolLineView(it.text).verb !== 'Allowed') [item, spoke] = [it, '']
    if (row.role === 'assistant' && !/^Interrupted: /.test(row.text)) spoke = row.text
  }
  const age = item ? now - (item.endedAt ?? item.at ?? now) : Infinity
  if (item?.about && item.call && now - (item.at ?? now) < 10_000) return { text: item.about, source: 'about' }
  // What the model said after its last call is newer than the call: it wins over a call that already ended.
  const said = clause(spoke)
  if (said) return { text: said, source: 'say' }
  return age < 15_000 ? { text: cap(say(toolCalls([item])[0], true)), source: 'tool' } : { text: 'Thinking', source: 'thinking' }
}

// When a message was said, in words. Empty when the time was never written down: it is not guessed.
export function ago(at, now = Date.now()) {
  if (!Number.isFinite(at) || at <= 0) return ''
  const s = Math.max(0, now - at) / 1000
  const [word, size] = [['day', 86400], ['hour', 3600], ['minute', 60]].find(([, size]) => s >= size) ?? []
  return word ? `${plural(Math.floor(s / size), word)} ago` : 'just now'
}

// A reply as words to be read aloud: a code block is named, not spelled out, and Markdown marks are dropped.
export function plainText(markdown = '') {
  return String(markdown)
    .replace(/```[\s\S]*?(```|$)/g, ' Code block. ')
    .replace(/!?\[([^\][]*)\]\([^)(]*\)/g, '$1')
    .replace(/^[ \t:|-]+$/gm, (line) => (line.trimStart().indexOf('|', 1) > 0 ? '' : line))
    .replace(/^[ \t]*(#{1,6}|>|[-*+]|\d+\.)[ \t]+/gm, '')
    .replace(/\*+|`|~~/g, '')
    .replace(/_+/g, (run, at, all) => (/\w/.test(all[at - 1] ?? '') && /\w/.test(all[at + run.length] ?? '') ? run : ''))
    .replace(/\|/g, ' ')
    .trim()
}

// A turn is: what the person asked, the work, and the last answer. A turn that ended on a tool call (`live` false for
// it) keeps the model's last words as its answer, so they stay in sight outside the closed container.
export function turns(rows, live = true) {
  const out = []
  for (const row of rows) {
    if (row.role === 'user' || out.length === 0) out.push({ key: row.key, ask: row.role === 'user' ? row : null, work: [], answer: [] })
    if (row.role !== 'user') out.at(-1).work.push(row)
  }
  // What the app says before the first message, such as where the task works, goes under that message.
  if (out.length > 1 && !out[0].ask && out[0].work.every((r) => r.role === 'notice')) out[1].work.unshift(...out.shift().work)
  for (const t of out) {
    while (t.work.length && t.work.at(-1).role === 'assistant') t.answer.unshift(t.work.pop())
    const end = t.answer.at(-1)?.at
    // Time a card waited for the person is not work.
    t.waited = [...t.work, ...t.answer].reduce((n, r) => n + (r.waited ?? 0), 0)
    if (t.ask?.at && end) t.ms = Math.max(0, end - t.ask.at - t.waited)
    const i = t.answer.length || (live && t === out.at(-1)) ? -1 : t.work.findLastIndex((r) => r.role === 'assistant' && r.text?.trim() && !/^Interrupted: /.test(r.text))
    if (i >= 0) t.answer.push(...t.work.splice(i, 1))
  }
  return out
}

// Every command of the thread, subagents' included, for the Terminal panel. Keys match the thread's rows.
export function ranCommands(rows) {
  const lastAsk = rows.findLastIndex((r) => r.role === 'user')
  return rows.flatMap((row, i) =>
    (row.items ?? row.steps ?? []).flatMap((it) => {
      const { verb, rest, failed } = toolLineView(it.text)
      return verb === 'Ran' ? [{ key: it.key, cmd: rest, failed, out: it.detail && stripAnsi(it.detail), running: it.running === true && i > lastAsk }] : []
    }),
  )
}

// "Open in Files" may name a file without its folders.
export function matchPath(paths, name) {
  return paths.find((p) => p === name) ?? paths.find((p) => p.endsWith(`/${name}`)) ?? name
}

// Where a link in a reply leads inside the app: `id` for a heading, `path` for a file, or null for a web address.
// A file may be written with its full path, a leading "./" or a line number; `paths` are the files the app knows.
export function localLink(href, paths = []) {
  let to = String(href ?? '')
  try { to = decodeURIComponent(to) } catch { /* a stray %: as it is written */ }
  if (to.startsWith('#')) return { id: to.slice(1) }
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(to)) return null
  const name = to.replace(/[?#].*$/, '').replace(/:\d{1,7}(?::\d{1,7})?$/, '').replace(/^(?:\.\/)+/, '')
  const [known] = paths.filter((p) => `/${name}`.endsWith(`/${p}`)).sort((a, b) => b.length - a.length)
  return name ? { path: known ?? name } : null
}

// A command that took less than this leaves no card behind once it ends.
export const KEEP_COMMAND_MS = 10_000

// A subagent with no result is running only while its task works; afterwards it never reported one.
export const agentState = (row, live) => (row.status === 'complete' ? 'done' : row.status === 'error' ? 'failed' : live ? 'running' : 'no-result')

// A time is given only when both its ends are known. Nothing is guessed.
export const timed = (startedAt, endedAt) => ({ ...(startedAt ? { startedAt } : {}), ...(startedAt && endedAt ? { ms: Math.max(0, endedAt - startedAt) } : {}) })

// Background tasks: every command and subagent of one thread, from transcriptRows() output (before groupSteps), in the
// order they started. `live` says the task is working now, so only its last turn can have anything running.
export function parallelRuns(rows = [], { live = false } = {}) {
  const all = turns(rows)
  const tasks = []
  let fanout = false
  all.forEach((turn, t) => {
    const now = live && t === all.length - 1
    for (const row of turn.work) {
      if (row.kind === 'agent') {
        fanout ||= now
        tasks.push({ key: row.key, kind: 'agent', label: row.title, result: row.result, status: agentState(row, now), ...timed(row.startedAt, row.endedAt) })
      }
      for (const it of row.items ?? []) {
        const { verb, rest, failed } = toolLineView(it.text)
        if (verb !== 'Ran') continue
        const status = it.running ? (now ? 'running' : 'no-result') : failed ? 'failed' : 'done'
        tasks.push({ key: it.key, kind: 'command', label: it.about || truncate(rest.split('\n')[0], 80), command: rest, about: it.about, out: it.detail && stripAnsi(it.detail), status, ...timed(it.at, it.endedAt) })
      }
    }
  })
  const finished = tasks.filter((x) => x.status !== 'running').reverse()
  return { running: tasks.filter((x) => x.status === 'running'), finished, failed: finished.filter((x) => x.status === 'failed').length, fanout }
}

// What the turn being worked on is doing, for the Working line: the steps with no result yet (longest first), the one
// that finished last, and when anything was last recorded. Claude Code sends a start time for commands and agents
// only: any other step is written down when it ends.
/** True when the last thing in the thread is the note that Flisk Code was closed during a turn (nothing has run since). */
export const wasInterrupted = (messages) => {
  const last = messages[messages.length - 1]
  return last?.role === 'assistant' && String(last.content ?? '').startsWith('Interrupted: Flisk Code was closed.')
}

export function liveWork(rows = []) {
  const running = []
  let last
  let activeAt = 0
  const seen = (...times) => (activeAt = Math.max(activeAt, ...times.filter(Boolean)))
  const finished = (name, failed, startedAt, endedAt, more = {}) => {
    if (endedAt && endedAt >= (last?.endedAt ?? 0)) last = { name, failed, endedAt, ...more, ...(startedAt ? timed(startedAt, endedAt) : {}) }
  }
  for (const row of rows.slice(Math.max(0, rows.findLastIndex((r) => r.role === 'user')))) {
    seen(row.at, row.startedAt, row.endedAt, row.waitUntil)
    for (const it of row.steps ?? []) seen(it.at, it.endedAt)
    if (row.kind === 'agent') {
      if (row.status === 'running') running.push({ name: `Agent: ${row.title}`, startedAt: row.startedAt })
      else finished(`Agent: ${row.title}`, row.status === 'error', row.startedAt, row.endedAt)
    }
    for (const it of row.items ?? []) {
      seen(it.at, it.endedAt)
      const { verb, rest, failed, refused } = toolLineView(it.text)
      if (it.running) running.push({ name: rest, startedAt: it.at, ...(it.about ? { about: it.about } : {}), ...(verb === 'Ran' ? { command: rest } : {}) })
      else if (verb !== 'Allowed') finished(dropFailed(it.text), failed || refused, it.endedAt ? it.at : undefined, it.endedAt ?? it.at, verb === 'Ran' ? { command: rest, ...(it.about ? { about: it.about } : {}) } : {})
    }
  }
  running.sort((a, b) => (a.startedAt ?? Infinity) - (b.startedAt ?? Infinity))
  return { running, last, activeAt }
}

// A unified diff as pieces with their true line numbers: { gap } for each hunk header, { removed, start, lines } for a
// run numbered on the old side (removed) or the new side (kept and added), and { note } for words that are not a diff.
export function diffSegments(patch) {
  const text = String(patch ?? '')
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  if (!lines.some((l) => l.startsWith('@@'))) return text.trim() ? [{ note: text.trim() }] : []
  const out = []
  let oldAt = 0
  let newAt = 0
  let inside = false
  let run = null
  for (const line of lines) {
    const head = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (head) {
      out.push({ gap: line })
      oldAt = Number(head[1])
      newAt = Number(head[2])
      inside = true
      run = null
    } else if (line.startsWith('[diff cut') || line.startsWith('diff --git')) {
      if (line.startsWith('[')) out.push({ note: line })
      inside = false
    } else if (inside && !line.startsWith('\\')) {
      const removed = line.startsWith('-')
      if (run?.removed !== removed) out.push((run = { removed, start: removed ? oldAt : newAt, lines: [] }))
      run.lines.push(line)
      if (!line.startsWith('+')) oldAt++
      if (!removed) newAt++
    }
  }
  return out
}

const LANGUAGE_ALIAS = new Map([['mjs', 'js'], ['cjs', 'js'], ['mdx', 'md']])

// The syntax colouring a file's name asks for. A name the highlighter does not know shows as plain text.
export function langOf(path) {
  const ext = /\.([^./]+)$/.exec(String(path ?? ''))?.[1]?.toLowerCase() ?? ''
  return LANGUAGE_ALIAS.get(ext) ?? (ext || 'plaintext')
}

// Which changed-file lists and files a person opened, per task. Everything starts closed.
const OPEN_KEY = 'fl-files-open:'
export function readOpen(task, store = globalThis.localStorage) {
  try {
    const v = JSON.parse(store.getItem(OPEN_KEY + task))
    return v && typeof v === 'object' ? v : {}
  } catch {
    return {}
  }
}
export function writeOpen(task, open, store = globalThis.localStorage) {
  try {
    const keep = Object.fromEntries(Object.entries(open).filter(([, v]) => v === true))
    if (Object.keys(keep).length) store.setItem(OPEN_KEY + task, JSON.stringify(keep))
    else store.removeItem(OPEN_KEY + task)
  } catch {}
}

// On en-US: "Resets Sat, Dec 12, 1:00 PM". Other locales keep the browser's own order.
// The usage banner: at 100%, or from 80% while no turn works (while one does, the composer ring tints and holds the numbers).
export const bannerShows = (utilization, busy) => utilization >= 1 || (utilization >= 0.8 && !busy)

export const resetsLong = (sec) => {
  const t = new Date(sec * 1000)
  const day = { weekday: 'short', month: 'short', day: 'numeric' }
  const text = new Intl.DateTimeFormat().resolvedOptions().locale === 'en-US' ? `${t.toLocaleDateString([], day)}, ${t.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : t.toLocaleString([], { ...day, hour: 'numeric', minute: '2-digit' })
  return `Resets ${text.replace(/[\u202f\u00a0]/g, ' ')}`
}
