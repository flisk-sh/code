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

// Tasks are { id, title?, state?, updatedAt?, goal? }. Newest first; the active task is flagged.
export function sidebarTasks(tasks = [], activeId = null, now = Date.now()) {
  return tasks
    .map((t) => {
      const state = TASK_STATES.includes(t.state) ? t.state : 'idle'
      const updatedAt = Number(t.updatedAt) || 0
      return {
        id: String(t.id),
        title: truncate(t.title || t.goal?.text || 'Untitled task', 60),
        state,
        stateLabel: TASK_LABEL[state],
        active: t.id === activeId,
        working: t.working === true,
        waiting: t.waiting === true,
        archived: t.archived === true,
        pinned: t.pinned === true,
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

// Colour, cursor and title codes a program prints for a real terminal; a line redrawn with \r keeps its last state.
export const stripAnsi = (text) => String(text).replace(/\x1b(\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(\x07|\x1b\\)?|[@-_])/g, '').replace(/\r\n/g, '\n').replace(/^.*\r(?=.)/gm, '')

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
    if (m.role === 'tool') {
      if (steps === null) {
        steps = { kind: 'steps', key: `steps-${i}`, items: [] }
        rows.push(steps)
      }
      steps.items.push(toolItem(m, i))
      return
    }
    steps = null
    rows.push({ kind: 'message', key: `m-${i}`, role: m.role, label: ROLE_LABEL[m.role] ?? String(m.role), text, ...(m.at ? { at: m.at } : {}), ...(m.pinned ? { pinned: true } : {}) })
  })
  for (const r of rows) {
    if (r.role === 'assistant' && SESSION_NOTICE.test(r.text)) r.role = 'notice'
    if (r.kind === 'steps') r.label = plural(r.items.length, 'step')
  }
  return rows
}

const LINE_VERB = /^(Not done|Ran|Wrote|Updated|Explored|Edited|Read|Skill|Allowed)\b:?\s*/

// One tool line, taken apart for the renderer. `failed` is true however the line is then drawn, and a call that
// never ran ("Not done: ...") keeps those words instead of a file chip.
export function toolLineView(text, fallback = 'Other') {
  const s = String(text ?? '')
  const m = s.match(LINE_VERB)
  const verb = m?.[1] ?? fallback
  const rest = s.slice(m?.[0].length ?? 0).replace(/\s*Failed$/, '')
  const writes = verb === 'Wrote' || verb === 'Updated' || verb === 'Edited'
  const stat = writes ? (rest.match(/\+\d+(?: -\d+)?$/)?.[0] ?? '') : ''
  const path = writes ? rest.slice(0, rest.length - stat.length).trim() : ''
  const files = path ? path.split(', ') : []
  const [added, removed] = stat ? stat.split(' ') : []
  return { verb, rest, files, added, removed, failed: /\sFailed$/.test(s), refused: verb === 'Not done' }
}

// Tool lines as the call list Astryx ChatToolCalls draws. A call that failed or never ran is an error row.
export function toolCalls(items = [], fallback = 'Other') {
  return items.map((it) => {
    const { verb, rest, files, added, removed, failed, refused } = toolLineView(it.text, fallback)
    return {
      key: it.key,
      ...(it.detail ? { data: stripAnsi(it.detail) } : {}),
      ...(it.running ? { running: true, call: it.call, ...(it.about ? { about: it.about } : {}), ...(it.at ? { startedAt: it.at } : {}) } : {}),
      name: verb,
      target: files.length > 0 ? files.join(', ') : rest,
      status: failed || refused ? 'error' : 'complete',
      ...(added ? { additions: Number(added.slice(1)) } : {}),
      ...(removed ? { deletions: Number(removed.slice(1)) } : {}),
      ...(refused ? { errorMessage: rest } : failed ? { errorMessage: 'Failed' } : {}),
    }
  })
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

// Shell code blocks of a reply that are a single line, so each can be offered to the terminal.
export function shellLines(markdown = '') {
  return [...String(markdown).matchAll(/^[ \t]*```(?:sh|bash|zsh|shell)[ \t]*\n([\s\S]*?)\n[ \t]*```/gm)].map((m) => m[1].trim()).filter(pasteable)
}

// Cheap keys for skipping re-renders: equal keys mean the rendered DOM would be identical.
export function taskListKey(tasks = [], activeId = null) {
  return JSON.stringify(sidebarTasks(tasks, activeId).map((t) => [t.id, t.title, t.state, t.active]))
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
  if (Array.isArray(a.argv)) return a.argv.map(String).join(' ')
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
  }
}

// UndoResult is { status: 'undone' | 'refused', summary, reason? } from undo.ts.
export function undoCard(result) {
  if (!result) return null
  const summary = changeSummaryCard(result.summary)
  if (result.status === 'undone') return { status: 'undone', title: 'Changes undone', reason: null, summary }
  return { status: 'refused', title: 'Undo refused', reason: String(result.reason ?? ''), summary }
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
export function goalCard(goal, taskState = null) {
  if (!goal) return null
  const items = goal.checklist ?? []
  const done = items.filter((i) => i.done).length
  const total = items.length
  const ceiling = count(goal.budget?.budget?.ceiling)
  const used = count(goal.budget?.budget?.used)
  // A run that finished leaves the goal 'running'; the task being idle means nothing is working on it any more.
  const settled = goal.state === 'running' && taskState === 'idle'
  const known = settled ? { label: 'Idle', tone: 'idle' } : goal.state === null || goal.state === undefined ? null : GOAL_STATE[goal.state] ?? { label: String(goal.state), tone: 'idle' }
  const stateLabel = known?.label ?? ''
  const lv = goal.lastVerify
  const steps = total > 0 ? `${done}/${total}` : ''
  const elapsed = elapsedLabel(goal.elapsedMs)
  const tokens = tokensLabel(goal.tokens)
  return {
    text: goal.text === null || goal.text === undefined ? '' : String(goal.text),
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
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}

// Neighbouring calls of one kind become a group. Reading and searching are both exploring.
export function stepGroups(calls) {
  const out = []
  for (const c of calls) {
    const verb = c.name === 'Read' ? 'Explored' : c.name
    // A running command keeps a row of its own, so a folded group never hides it.
    if (out.at(-1)?.verb !== verb || c.running || out.at(-1).calls[0].running) out.push({ key: c.key, verb, calls: [] })
    out.at(-1).calls.push(c)
  }
  for (const g of out) {
    const reads = g.calls.filter((c) => c.name === 'Read').length
    const n = g.calls.length
    g.failed = g.calls.some((c) => c.status === 'error')
    g.summary =
      g.verb === 'Ran' ? plural(n, 'command')
      : g.verb === 'Wrote' || g.verb === 'Updated' ? plural(n, 'file')
      : g.verb === 'Explored' ? [reads && plural(reads, 'file'), n - reads && `${n - reads} ${n - reads === 1 ? 'search' : 'searches'}`].filter(Boolean).join(', ')
      : plural(n, 'step')
  }
  return out
}

// Finished steps fold into one muted line. What the person should see stays out of it: a failed or refused call, one
// still running, a skill that did not load, and a warning of the app's own (a tool line that names no tool).
const TOOL_NAME = /^[a-z][a-z0-9]*(?:_+[A-Za-z0-9-]+)+$/
const folds = (c) => c.status === 'complete' && !c.running && c.name !== 'Allowed' && !(c.name === 'Skill' && / not loaded: /.test(c.target)) && (c.name !== 'Other' || TOOL_NAME.test(c.target.split(' ')[0]))

// Neighbours that fold, and neighbours that do not, in the order they happened.
export function foldRuns(calls) {
  const out = []
  for (const c of calls) {
    const fold = folds(c)
    if (out.at(-1)?.fold !== fold) out.push({ key: c.key, fold, calls: [] })
    out.at(-1).calls.push(c)
  }
  return out
}

function phrase(tool, targets) {
  const n = targets.length
  const files = [...new Set(targets)]
  const file = (verb) => `${verb} ${files.length > 1 ? `${files.length} files` : files[0].split('/').pop() || 'a file'}`
  if (tool === 'Read') return file('read')
  if (tool === 'Wrote') return file('wrote')
  if (tool === 'Updated' || tool === 'Edited') return file('updated')
  if (tool === 'Ran') return n === 1 ? 'ran a command' : `ran ${n} commands`
  if (tool === 'Explored') return 'explored the project'
  if (tool === 'Skill') return n === 1 ? `loaded the ${targets[0].split(' ')[0]} skill` : `loaded ${n} skills`
  if (tool === 'web_fetch') return n === 1 ? 'fetched a page' : `fetched ${n} pages`
  return `used ${tool.startsWith('mcp__') ? tool.split('__')[1] : tool.replace(/_+/g, ' ')}`
}

// "Read 2 files, ran a command": one phrase for each kind of tool that ran, in the order they first ran.
export function stepSummary(calls) {
  const kinds = new Map()
  for (const c of calls) {
    const tool = c.name === 'Other' ? c.target.split(' ')[0] : c.name
    const targets = c.name === 'Wrote' || c.name === 'Updated' ? c.target.split(', ') : [c.target]
    kinds.set(tool, [...(kinds.get(tool) ?? []), ...targets])
  }
  const text = [...new Set([...kinds].map(([tool, targets]) => phrase(tool, targets)))].join(', ')
  return text.slice(0, 1).toUpperCase() + text.slice(1)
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
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^[ \t]*\|?[ \t:|-]+\|[ \t:|-]*$/gm, '')
    .replace(/^[ \t]*(#{1,6}|>|[-*+]|\d+\.)[ \t]+/gm, '')
    .replace(/\*+|`|~~|(?<!\w)_+|_+(?!\w)/g, '')
    .replace(/\|/g, ' ')
    .trim()
}

// A turn is: what the person asked, the work, and the last answer.
export function turns(rows) {
  const out = []
  for (const row of rows) {
    if (row.role === 'user' || out.length === 0) out.push({ key: row.key, ask: row.role === 'user' ? row : null, work: [], answer: [] })
    if (row.role !== 'user') out.at(-1).work.push(row)
  }
  for (const t of out) {
    while (t.work.length && t.work.at(-1).role === 'assistant') t.answer.unshift(t.work.pop())
    const end = t.answer.at(-1)?.at
    if (t.ask?.at && end) t.ms = end - t.ask.at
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

// A command that took less than this leaves no card behind once it ends.
export const KEEP_COMMAND_MS = 10_000

// A subagent with no result is running only while its task works; afterwards it never reported one.
export const agentState = (row, live) => (row.status === 'complete' ? 'done' : row.status === 'error' ? 'failed' : live ? 'running' : 'no-result')

// A time is given only when both its ends are known. Nothing is guessed.
export const timed = (startedAt, endedAt) => ({ ...(startedAt ? { startedAt } : {}), ...(startedAt && endedAt ? { ms: Math.max(0, endedAt - startedAt) } : {}) })

// Parallel execution: the subagents and commands of one thread, from transcriptRows() output (before groupSteps).
// `live` says the task is working now, so only its last turn can have anything running.
export function parallelRuns(rows = [], { live = false } = {}) {
  const all = turns(rows)
  let current = null
  const commands = []
  const finished = []
  all.forEach((turn, t) => {
    const now = live && t === all.length - 1
    // One group for each reply of Claude that started agents. An older server names no reply: neighbours are a group.
    const groups = []
    turn.work.forEach((row, i) => {
      if (row.kind === 'agent') {
        const before = turn.work[i - 1]
        let group = row.batch ? groups.find((g) => g.batch === row.batch) : before?.kind === 'agent' && !before.batch ? groups.at(-1) : undefined
        if (!group) groups.push((group = { key: row.key, batch: row.batch, agents: [] }))
        group.agents.push({ key: row.key, title: row.title, status: agentState(row, now), ...timed(row.startedAt, row.endedAt), steps: row.steps.length, latest: row.steps.at(-1)?.preview ?? '' })
      }
      for (const it of row.items ?? []) {
        if (!it.call) continue
        const { rest, failed, refused } = toolLineView(it.text)
        const status = it.running ? (now ? 'running' : 'no-result') : failed || refused ? 'failed' : 'done'
        const command = { type: 'command', key: it.key, command: rest, status, ...timed(it.at, it.endedAt) }
        if (status === 'running') commands.push(command)
        else if (command.ms >= KEEP_COMMAND_MS) finished.push(command)
      }
    })
    if (!groups.length) return
    const agents = groups.flatMap((g) => g.agents)
    const withStatus = (list, status) => list.filter((a) => a.status === status).length
    const run = {
      type: 'run',
      key: turn.key,
      ask: String(turn.ask?.text ?? '').trim().split('\n')[0],
      ...(turn.ask?.at ? { startedAt: turn.ask.at } : {}),
      ...(!now && turn.ms !== undefined ? { ms: turn.ms } : {}),
      groups: groups.map((g, i) => ({ key: g.key, label: `Group ${i + 1}`, done: withStatus(g.agents, 'done'), total: g.agents.length, agents: g.agents })),
      count: { running: withStatus(agents, 'running'), done: withStatus(agents, 'done'), failed: withStatus(agents, 'failed') },
    }
    if (now) current = run
    else finished.push(run)
  })
  finished.reverse()
  const broke = (card) => (card.type === 'run' ? card.count.failed > 0 : card.status === 'failed')
  return { current, commands, finished, failed: finished.filter(broke).length }
}

// What the turn being worked on is doing, for the Working line: the steps with no result yet (longest first), the one
// that finished last, and when anything was last recorded. Claude Code sends a start time for commands and agents
// only: any other step is written down when it ends.
export function liveWork(rows = []) {
  const running = []
  let last
  let activeAt = 0
  const seen = (...times) => (activeAt = Math.max(activeAt, ...times.filter(Boolean)))
  const finished = (name, failed, startedAt, endedAt) => {
    if (endedAt && endedAt >= (last?.endedAt ?? 0)) last = { name, failed, endedAt, ...(startedAt ? timed(startedAt, endedAt) : {}) }
  }
  for (const row of rows.slice(Math.max(0, rows.findLastIndex((r) => r.role === 'user')))) {
    seen(row.at, row.startedAt, row.endedAt)
    for (const it of row.steps ?? []) seen(it.at, it.endedAt)
    if (row.kind === 'agent') {
      if (row.status === 'running') running.push({ name: `Agent: ${row.title}`, startedAt: row.startedAt })
      else finished(`Agent: ${row.title}`, row.status === 'error', row.startedAt, row.endedAt)
    }
    for (const it of row.items ?? []) {
      seen(it.at, it.endedAt)
      const { verb, rest, failed, refused } = toolLineView(it.text)
      if (it.running) running.push({ name: rest, startedAt: it.at, ...(it.about ? { about: it.about } : {}) })
      else if (verb !== 'Allowed') finished(it.text.replace(/\s*Failed$/, ''), failed || refused, it.endedAt ? it.at : undefined, it.endedAt ?? it.at)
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
