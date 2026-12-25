// Panel renderers. Each takes a view model from model.js and replaces the children of one container.
// Markup follows the ZCode-style layout: sidebar project groups, a top bar with chips, tool-activity
// lines, a files-changed card, and a git / goal / progress card. Icons are <svg><use> references to the
// sprite in the page shell. Every string goes in as a text node, never as HTML.
import {
  approvalCards,
  changeSummaryCard,
  goalCard,
  gitPanel,
  sidebarTasks,
  transcriptKey,
  transcriptRows,
  truncate,
  undoCard,
} from './model.js'
import { $, el, icon, setStatus } from './dom.js'
import { groupSteps } from './step-groups.js'
import { buildTaskList, pullRequestLinks } from './tasks-list.js'

// updatedAt arrives as epoch milliseconds (0 when unknown). Returns ISO 8601 for tasks-list.js, or '' when unknown.
export function isoOrEmpty(ms) {
  const n = Number(ms)
  if (!(n > 0)) return ''
  const d = new Date(n)
  return Number.isFinite(d.getTime()) ? d.toISOString() : ''
}

// Verbs the agent uses at the start of a tool-activity line, with the icon each one shows.
const VERB_ICON = {
  Explored: 'search',
  Listed: 'folder',
  Read: 'folder',
  Searched: 'search',
  Ran: 'terminal',
  Fetched: 'branch',
  Wrote: 'pencil',
  Created: 'pencil',
  Updated: 'pencil',
  Edited: 'pencil',
  Renamed: 'pencil',
  Moved: 'pencil',
  Deleted: 'pencil',
  Removed: 'pencil',
}

const FILE_KIND = { js: 'JS', mjs: 'JS', cjs: 'JS', jsx: 'JS', ts: 'TS', tsx: 'TS', json: 'JSON', md: 'MD', css: 'CSS', html: 'HTML', yml: 'YML', yaml: 'YML' }

// Splits prose or activity text into plain text, inline code, +N / -N counts, "Failed" and file paths.
// The capture group is the whole token, so split() puts tokens at odd indexes.
const TOKEN =
  /(`[^`\n]+`|(?<!\S)[+-]\d+(?=[,;:)]?(?:\s|$))|(?<!\S)Failed(?=[,;:)]?(?:\s|$))|(?<!\S)(?:[\w.@~-]+\/)+[\w.@~-]+(?=[,;:)]?(?:\s|$))|(?<!\S)[\w-]+\.(?:jsx?|tsx?|mjs|cjs|json|md|css|html|ya?ml|toml|lock)(?=[,;:)]?(?:\s|$)))/

// Relative age of a task such as "2m", "9m", "1h", "3d". Empty when the time is unknown.
export function relativeTime(ts, now = Date.now()) {
  const t = Number(ts) || 0
  if (t <= 0) return ''
  const sec = Math.max(0, Math.floor((now - t) / 1000))
  if (sec < 60) return 'now'
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min}m`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr}h`
  return `${Math.floor(hr / 24)}d`
}

// Epoch ms for the sidebar label. The task's own "time" field wins when present (epoch ms or a date string),
// otherwise updatedAt is used.
export function taskStamp(t) {
  const raw = t?.time
  if (raw === undefined || raw === null || raw === '') return Number(t?.updatedAt) || 0
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0
  const text = String(raw).trim()
  const n = Number(text)
  return text !== '' && Number.isFinite(n) ? n : Date.parse(text) || 0
}

function fileChip(path) {
  const ext = (path.split('.').pop() ?? '').toLowerCase()
  const kind = FILE_KIND[ext] ?? 'FILE'
  return el(
    'span',
    { class: 'file-chip' },
    el('span', { class: `file-type kind-${kind.toLowerCase()}`, 'aria-hidden': 'true' }, kind),
    el('span', { class: 'file-name' }, path),
  )
}

function tokenNode(part, mode) {
  if (part.startsWith('`')) return el('code', { class: 'inline-code' }, part.slice(1, -1))
  if (mode === 'prose') return part
  if (/^\+\d/.test(part)) return el('span', { class: 'stat-add' }, part)
  if (/^-\d/.test(part)) return el('span', { class: 'stat-del' }, part)
  if (part === 'Failed') return el('span', { class: 'failed' }, part)
  return fileChip(part)
}

// Returns child nodes for text. mode 'prose' keeps only inline code; 'activity' adds counts and file chips.
function richNodes(text, mode = 'prose') {
  return String(text ?? '')
    .split(TOKEN)
    .map((part, i) => (i % 2 === 1 ? tokenNode(part, mode) : part))
    .filter((node) => node !== '')
}

function activityLine(text) {
  const match = /^\s*([A-Za-z]+)\s([\s\S]*)$/.exec(text)
  const verb = match && VERB_ICON[match[1]] ? match[1] : null
  const detail = verb ? match[2].trimStart() : text
  const body = verb === 'Ran' ? el('code', { class: 'inline-code command' }, detail) : richNodes(detail, 'activity')
  return el(
    'div',
    { class: 'activity-line' },
    icon(verb ? VERB_ICON[verb] : 'dots', 'icon activity-icon'),
    verb ? el('strong', { class: 'activity-verb' }, verb) : null,
    el('span', { class: 'activity-detail' }, body),
  )
}

// Project name for the sidebar group. Tasks carry no project yet, so they fall into one "Tasks" group.
let serverProject = ''
export function setProjectName(name) {
  serverProject = typeof name === 'string' ? name.trim() : ''
}

function projectName(task) {
  return typeof task?.project === 'string' && task.project.trim() !== '' ? task.project.trim() : serverProject || 'Tasks'
}

function prBadge(pr) {
  const label = `${pr.count} linked pull request${pr.count === 1 ? '' : 's'}${pr.state === 'linked' ? '' : `, ${pr.state}`}`
  return el('span', { class: `task-pr pr-${pr.state}`, title: label, role: 'img', 'aria-label': label }, icon('git-pull-request', 'icon task-pr-icon'))
}

function taskRow(t) {
  const classes = ['task-item', `state-${t.state}`]
  if (t.active) classes.push('active')
  if (t.pinned) classes.push('pinned')
  return el(
    'li',
    { class: 'task-row' },
    el(
      'button',
      {
        type: 'button',
        class: classes.join(' '),
        'data-id': t.id,
        'aria-current': t.active ? 'true' : false,
        'aria-label': `${t.title}, ${t.stateLabel}`,
      },
      el('span', { class: 'task-lead', 'aria-hidden': 'true' }, t.active ? el('span', { class: 'task-dot' }) : null, icon('pin', 'icon task-pin')),
      el('span', { class: 'task-title' }, t.title),
      t.pinned ? el('span', { class: 'task-pinned-label sr-only' }, 'Pinned') : null,
      t.pr ? prBadge(t.pr) : null,
      el(
        'span',
        { class: 'task-trail' },
        relativeTime(t.time) !== '' ? el('span', { class: 'task-age muted small' }, relativeTime(t.time)) : null,
        el('span', { class: 'task-half', 'aria-hidden': 'true' }),
        icon('archive-up', 'icon task-archive'),
        el('span', { class: `task-status status-${t.state}`, 'aria-hidden': 'true' }),
      ),
    ),
  )
}

// Top bar state. renderTasks sets the project and active flag, renderGit sets the branch; both repaint.
const topbar = { hasTask: false, project: null, branch: null }

function iconButton(name, label, extraClass = '') {
  return el(
    'button',
    { type: 'button', class: `icon-button ${extraClass}`.trim(), title: label, 'aria-label': label, disabled: true },
    icon(name),
  )
}

// The top bar is built next to the title, which app.js still owns. Created once, then repainted.
function paintTopbar() {
  const title = $('active-title')
  if (!title) return
  let nav = $('topbar-nav')
  if (!nav) {
    nav = el('div', { id: 'topbar-nav', class: 'topbar-nav' })
    title.before(nav)
  }
  nav.replaceChildren(
    iconButton('sidebar', 'Toggle sidebar'),
    iconButton('back', 'Back'),
    iconButton('forward', 'Forward'),
    iconButton('new-chat', 'New chat'),
  )

  let chips = $('topbar-chips')
  if (!chips) {
    chips = el('div', { id: 'topbar-chips', class: 'topbar-chips' })
    title.after(chips)
  }
  const left = []
  if (topbar.hasTask) {
    left.push(el('span', { class: 'chip folder-chip' }, icon('folder'), topbar.project ?? 'Tasks'))
    if (topbar.branch) left.push(el('span', { class: 'chip branch-chip' }, icon('branch'), topbar.branch, icon('chevron')))
    left.push(iconButton('dots', 'More', 'chip-round'))
  }
  const right = el(
    'div',
    { class: 'topbar-actions' },
    el('button', { type: 'button', class: 'icon-button open-in', title: 'Open in', disabled: true }, icon('finder'), icon('chevron')),
    iconButton('changes', 'Changes', 'active'),
    iconButton('terminal', 'Terminal'),
    iconButton('panel-right', 'Side panel'),
  )
  chips.replaceChildren(el('div', { class: 'topbar-chip-group' }, left), right)
}

// Last rendered keys. A refresh that changes nothing returns early, so focused controls and
// screen-reader position inside the list and transcript are not torn down every tick.
let lastTranscriptKey = undefined
const lastKeys = new Map()

// True when this panel already shows `key` inside `box`. Keys are per container, so a new container always renders.
function unchanged(name, box, key) {
  const prev = lastKeys.get(name)
  if (prev && prev.box === box && prev.key === key) return true
  lastKeys.set(name, { box, key })
  return false
}

// The data-id of the task button that holds focus inside the list, or null.
function focusedTaskId(box) {
  const active = document.activeElement
  return active && box.contains(active) ? active.getAttribute('data-id') : null
}

// flags is { [id]: {pinned, archived} } from the tasks-meta sidecar. Pinned rows sort first, archived rows stay hidden.
export function renderTasks(tasks, activeId, flags = {}) {
  // Ids reach the page as strings (data-id), so compare as strings: 5 and '5' are the same task.
  const key = activeId == null ? null : String(activeId)
  const stampOf = new Map(tasks.map((t) => [String(t.id), taskStamp(t)]))
  const viewOf = new Map(
    sidebarTasks(
      tasks.map((t) => ({ ...t, id: String(t.id) })),
      key,
    ).map((row) => [row.id, { ...row, time: stampOf.get(row.id) ?? 0 }]),
  )
  const ordered = buildTaskList(
    tasks.map((t) => ({
      id: String(t.id),
      goal: viewOf.get(String(t.id))?.title ?? '',
      updatedAt: isoOrEmpty(t.updatedAt),
    })),
    flags,
    { now: Date.now() },
  )
  const rows = ordered
    .filter((r) => viewOf.has(r.id))
    .map((r) => ({ ...viewOf.get(r.id), pinned: r.pinned }))
  const projectOf = new Map(tasks.map((t) => [String(t.id), projectName(t)]))
  const groups = new Map()
  for (const row of rows) {
    const name = projectOf.get(row.id) ?? 'Tasks'
    if (!groups.has(name)) groups.set(name, [])
    groups.get(name).push(row)
  }
  const box = $('task-list')
  // Equal painted content means nothing to rebuild; skipping keeps a focused row focused across ticks.
  const shown = JSON.stringify(
    [...groups].map(([name, groupRows]) => [
      name,
      groupRows.map((r) => [r.id, r.title, r.state, r.stateLabel, r.active, r.pinned, r.pr, relativeTime(r.time)]),
    ]),
  )
  if (!unchanged('tasks', box, shown)) {
    const focusedId = focusedTaskId(box)
    box.replaceChildren(
      ...[...groups].map(([name, groupRows]) =>
        el(
          'li',
          { class: 'project-group' },
          el('div', { class: 'project-row' }, icon('folder-open', 'icon project-icon'), el('span', { class: 'project-name' }, name), icon('chevron-up', 'icon project-chevron')),
          el('ul', { class: 'project-tasks' }, groupRows.map(taskRow)),
        ),
      ),
    )
    // Rebuilding drops focus to body; give it back to the row for the same task.
    if (focusedId != null) {
      const again = [...box.querySelectorAll('button[data-id]')].find((b) => b.getAttribute('data-id') === focusedId)
      again?.focus()
    }
  }
  setStatus('sidebar-status', rows.length === 0 ? 'No tasks yet.' : '')

  const active = tasks.find((t) => String(t.id) === String(activeId))
  topbar.hasTask = Boolean(active)
  topbar.project = active ? projectOf.get(String(active.id)) : null
  paintTopbar()
}


// One collapsible block per run of tool steps. groupSteps splits the run by category; a sub-label only shows
// when there is more than one category, so a single-category run keeps the plain list.
// The "Worked for" header of a turn that opens with prose; see renderTranscript.
function workedHeader(row) {
  return el('div', { class: 'steps-summary worked-lead' }, row.label, icon('chevron', 'icon chevron'))
}

function stepsBlock(row) {
  const groups = groupSteps([row])
  return el(
    'details',
    { class: row.folded ? 'steps worked-folded' : 'steps', open: true },
    el('summary', { class: 'steps-summary' }, row.label, icon('chevron', 'icon chevron')),
    el(
      'div',
      { class: 'steps-body' },
      groups.map((g) =>
        el(
          'div',
          { class: `step-group ${g.category}` },
          groups.length > 1 ? el('div', { class: 'step-group-label muted small' }, g.label) : null,
          g.items.map((item) => activityLine(item.text)),
        ),
      ),
    ),
  )
}

// #transcript is the aria-live="polite" container, so a render must not rebuild it. Row nodes are kept between
// renders: a new row is appended, and a changed row is updated in place. Screen readers then announce only the
// new or changed text, not the whole conversation again.
let transcriptBox = null
let transcriptEntries = [] // { key, sig, node } in DOM order

function rowNode(row) {
  if (row.kind === 'steps') return stepsBlock(row)
  return el(
    'div',
    { class: row.role === 'user' ? 'message user' : 'message' },
    row.role === 'user' ? el('div', { class: 'message-label' }, row.label) : null,
    el('div', { class: 'message-text' }, richNodes(row.text, 'prose')),
  )
}

// Swaps a row for a freshly built node in the same spot, so its place in the transcript is kept.
function replaceRowNode(entry, row) {
  const fresh = rowNode(row)
  // A steps group keeps its node (and its open/closed state) and only takes the new content.
  if (entry.node.tagName?.toLowerCase() === 'details' && fresh.tagName?.toLowerCase() === 'details') {
    entry.node.replaceChildren(...[...fresh.children])
    return
  }
  entry.node.replaceWith(fresh)
  entry.node = fresh
}

const SUGGESTIONS = [
  ['pencil', 'Writing'],
  ['commit', 'Coding'],
  ['search', 'Research'],
  ['sparkles', 'Creative'],
]

// Zero state: greeting, headline and suggestion chips. A chip fills the composer; it never sends.
function landing() {
  return el(
    'div',
    { class: 'landing' },
    el('p', { class: 'landing-hi' }, icon('sparkles', 'icon'), 'Hi there'),
    el('h2', { class: 'landing-title' }, 'Where should we start?'),
    el(
      'div',
      { class: 'landing-chips' },
      SUGGESTIONS.map(([glyph, label]) =>
        el('button', { type: 'button', class: 'landing-chip', 'data-prompt': label }, icon(glyph, 'icon'), label),
      ),
    ),
  )
}

// Right panel document: { title, sub, blocks: [{ type: 'h1'|'h2'|'p'|'ul'|'ol', text | items }] }. Text only, no HTML.
export function renderPreview(doc) {
  const title = $('preview-title')
  const sub = $('preview-sub')
  const box = $('preview-doc')
  if (!box) return
  if (!doc) {
    title.textContent = 'Preview'
    sub.textContent = 'Nothing to preview yet'
    box.replaceChildren(el('p', { class: 'muted' }, 'Replies from the agent appear here as a document.'))
    return
  }
  title.textContent = doc.title
  sub.textContent = doc.sub
  box.replaceChildren(
    ...doc.blocks.map((b) => {
      if (b.type === 'ul' || b.type === 'ol') return el(b.type, {}, b.items.map((i) => el('li', {}, richNodes(i, 'prose'))))
      return el(b.type, {}, richNodes(b.text, 'prose'))
    }),
  )
}

export function renderTranscript(messages, hasTask) {
  const box = $('transcript')
  const key = hasTask ? transcriptKey(messages) : null
  if (key === lastTranscriptKey) return
  lastTranscriptKey = key
  if (box !== transcriptBox) {
    transcriptBox = box
    transcriptEntries = []
  }
  if (!hasTask) {
    transcriptEntries = []
    box.replaceChildren(landing())
    return
  }
  const rows = transcriptRows(messages)
  if (rows.length === 0) {
    transcriptEntries = []
    box.replaceChildren(el('p', { class: 'muted' }, 'No messages yet.'))
    return
  }
  const previous = new Map(transcriptEntries.map((e) => [e.key, e]))
  // Reference: a turn that opens with prose shows its "Worked for" header above that prose, not under it.
  // The header is its own entry; the steps block it summarises keeps its body and drops its own summary row.
  const lead = rows.length > 1 && rows[0].kind === 'message' && rows[0].role === 'assistant' && rows[1].kind === 'steps' ? rows[1] : null
  if (lead) lead.folded = true
  const leadKey = lead ? `worked-${lead.key}` : null
  const leadOld = leadKey ? previous.get(leadKey) : null
  let leadEntry = null
  if (lead && !leadOld) leadEntry = { key: leadKey, sig: lead.label, node: workedHeader(lead) }
  else if (lead && leadOld.sig !== lead.label) {
    const fresh = workedHeader(lead)
    leadOld.node.replaceWith(fresh)
    leadOld.node = fresh
    leadOld.sig = lead.label
    leadEntry = leadOld
  } else if (lead) leadEntry = leadOld
  const next = rows.map((row) => {
    const sig = JSON.stringify(row)
    const old = previous.get(row.key)
    if (!old) return { key: row.key, sig, node: rowNode(row) }
    if (old.sig !== sig) {
      replaceRowNode(old, row)
      old.sig = sig
    }
    return old
  })
  if (leadEntry) next.unshift(leadEntry)
  const kept = Array.from(box.children)
  const prefixKept = kept.length <= next.length && kept.every((node, i) => node === next[i].node)
  transcriptEntries = next
  if (prefixKept) box.append(...next.slice(kept.length).map((e) => e.node))
  else box.replaceChildren(...next.map((e) => e.node))
}

// Goal card (#goal-panel) and Progress card (#progress-panel). The checklist lives in the Progress card.
// Without a #progress-panel, the checklist stays under the goal in #goal-panel, with its own heading.
export function renderGoal(goal, taskState = null) {
  const card = goalCard(goal ?? null, taskState)
  const box = $('goal-panel')
  const progressBox = $('progress-panel') ?? box
  const split = progressBox !== box
  if (!card) {
    box.replaceChildren(el('p', { class: 'muted' }, 'No goal for this task.'))
    if (split) progressBox.replaceChildren(el('p', { class: 'muted' }, 'No checklist for this task.'))
    return
  }
  const goalNodes = [
    card.statusLabel
      ? el('div', { class: 'goal-head' }, el('span', { class: `goal-state tone-${card.tone}` }, card.statusLabel))
      : null,
    card.text || card.meta
      ? el(
          'div',
          { class: 'goal-card' },
          icon('target', 'icon goal-icon'),
          el(
            'div',
            { class: 'goal-body' },
            card.text ? el('p', { class: 'goal-title' }, card.text) : null,
            card.meta ? el('p', { class: 'goal-meta muted small' }, card.meta) : null,
          ),
        )
      : null,
    card.budget.ceiling > 0
      ? el('p', { class: 'muted small' }, `Budget: ${card.budget.used} of ${card.budget.ceiling} ${card.budget.unit}`)
      : null,
    card.lastVerify
      ? el('p', { class: 'small' }, card.lastVerify.detail ? `${card.lastVerify.label}: ${card.lastVerify.detail}` : card.lastVerify.label)
      : null,
  ].filter(Boolean)
  // No checklist yet: a hint instead of an empty 0 of 0 bar.
  const progressNodes = card.progress.total === 0
    ? [el('p', { class: 'muted small' }, 'No checklist items yet. The agent adds them as it plans the goal.')]
    : [
        el('progress', { value: card.progress.done, max: card.progress.total, 'aria-label': 'Checklist progress' }),
          el(
          'ul',
          { class: 'checklist' },
          card.checklist.map((i) =>
            el(
              'li',
              { class: i.done ? 'done' : 'todo' },
              el('span', { class: 'check-mark', 'aria-hidden': 'true' }, i.done ? icon('check', 'icon check-icon') : null),
              el('span', { class: 'check-label' }, i.label),
            ),
          ),
        ),
      ]
  if (split) {
    box.replaceChildren(...goalNodes)
    progressBox.replaceChildren(...progressNodes)
  } else {
    box.replaceChildren(...goalNodes, el('hr', { class: 'hairline' }), el('p', { class: 'sub-heading' }, 'Progress'), ...progressNodes)
  }
}

// Last git data passed to renderGit, and the added/removed totals from the changes summary. renderChanges
// stores the totals and repaints the git card, so the Changes row always matches the files-changed card.
let lastGit = null
let changeTotals = { added: 0, removed: 0 }
let changesFilesOpen = false

// Git data has no endpoint yet, so callers pass null and the panel shows a placeholder.
// Takes raw git data (branch, changes, commits) or the buildGitPanelView output from git-panel-mount.js.
// The view model is the one with a rows array; both paint in the restyled rows.
export function renderGit(git) {
  const box = $('git-panel')
  lastGit = git ?? null
  if (git && Array.isArray(git.rows)) return paintGitView(git)
  topbar.branch = git ? gitPanel(git).branch : null
  paintTopbar()
  if (!git) {
    box.replaceChildren(el('p', { class: 'muted small' }, 'No git data for this task.'))
    return
  }
  const p = gitPanel(git)
  const latest = p.commits[0]?.subject ?? '...'
  box.replaceChildren(
    el(
      'div',
      { class: 'git-row' },
      icon('doc-pm', 'icon git-icon'),
      el('span', { class: 'git-label' }, 'Changes'),
      el(
        'span',
        { class: 'git-trail' },
        el('span', { class: 'stat-add' }, `+${changeTotals.added}`),
        el('span', { class: 'stat-del' }, `-${changeTotals.removed}`),
      ),
    ),
    el(
      'div',
      { class: 'git-row' },
      icon('branch', 'icon git-icon'),
      el('span', { class: 'git-label' }, p.branch),
      icon('chevron', 'icon git-chevron'),
    ),
    el(
      'div',
      { class: 'git-row' },
      icon('commit', 'icon git-icon'),
      el('span', { class: 'git-label' }, 'Commit'),
      el('span', { class: 'git-trail muted' }, latest),
    ),
    el('hr', { class: 'hairline' }),
  )
}

// Paints the buildGitPanelView output with the same restyled rows. The view has no commit list, so the
// commit row reads the latest subject from the raw git data when present, else the sync state.
function paintGitView(v) {
  const box = $('git-panel')
  topbar.branch = v.error ? null : v.branchLabel || null
  paintTopbar()
  if (v.error) {
    box.replaceChildren(el('p', { class: 'small' }, v.title), el('p', { class: 'muted small' }, v.error), ...(v.hint ? [el('p', { class: 'muted small' }, v.hint)] : []))
    return
  }
  box.replaceChildren(...[
    el(
      'div',
      { class: 'git-row' },
      icon('doc-pm', 'icon git-icon'),
      el('span', { class: 'git-label' }, 'Changes'),
      el(
        'span',
        { class: 'git-trail' },
        el('span', { class: 'stat-add' }, `+${changeTotals.added}`),
        el('span', { class: 'stat-del' }, `-${changeTotals.removed}`),
      ),
    ),
    el(
      'div',
      { class: 'git-row' },
      icon('branch', 'icon git-icon'),
      el('span', { class: 'git-label' }, v.branchLabel),
      icon('chevron', 'icon git-chevron'),
    ),
    el(
      'div',
      { class: 'git-row' },
      icon('commit', 'icon git-icon'),
      el('span', { class: 'git-label' }, 'Commit'),
      el('span', { class: 'git-trail muted' }, lastGit?.commits?.[0]?.subject || v.syncLabel || '···'),
    ),
  ].filter(Boolean))
}

// Change counts default to 0 when the summary leaves them out, so the card never prints "undefined".
const count = (n) => Number(n) || 0

// A card without a usable expiry says so instead of printing NaN.
function approvalExpiry(c) {
  if (c.expired) return 'Expired'
  if (!Number.isFinite(c.remainingMs)) return 'Expiry unknown'
  return `Expires in ${Math.ceil(c.remainingMs / 1000)} s`
}

export function renderApprovals(pending) {
  const cards = approvalCards(pending, Date.now())
  const box = $('approval-cards')
  // With nothing waiting the whole Approvals block is hidden, as in the reference card.
  const section = box?.closest?.('.approvals-block')
  if (section) section.hidden = cards.length === 0
  const a = $('approvals-hint')
  if (a) {
    const n = cards.filter((c) => !c.expired).length
    a.hidden = n === 0
    a.textContent = `${n} action${n === 1 ? '' : 's'} waiting - open the approvals link printed in your terminal`
  }
  if (unchanged('approvals', box, JSON.stringify(cards.map((c) => [c.id, c.title, c.summary, c.expired, Math.ceil(c.remainingMs / 1000)])))) return
  if (cards.length === 0) {
    box.replaceChildren(el('p', { class: 'muted small' }, 'Nothing waiting for approval.'))
    return
  }
  box.replaceChildren(
    ...cards.map((c) =>
      el(
        'div',
        { class: c.expired ? 'approval expired' : 'approval' },
        el('strong', {}, c.title),
        el('code', {}, c.summary),
        el('span', { class: 'muted small' }, approvalExpiry(c)),
        el('span', { class: 'muted small' }, 'Decide on the approvals page (the “approvals:” line printed in your terminal).'),
      ),
    ),
  )
}

// Files-changed card. The Undo button stays the page's #undo-button (app.js wires it), so it is moved
// into the card rather than replaced; it is always re-attached so the id keeps resolving.
export function renderChanges(summary) {
  const card = changeSummaryCard(summary)
  changeTotals = { added: count(card?.added), removed: count(card?.removed) }
  if (lastGit) renderGit(lastGit)
  const undo = $('undo-button')
  undo.hidden = !card || card.empty
  if (!undo.querySelector('svg')) undo.prepend(icon('undo', 'icon undo-icon'))
  const box = $('change-summary')
  if (unchanged('changes', box, JSON.stringify(card))) return
  if (!card) {
    box.replaceChildren(el('p', { class: 'muted small' }, 'No changes recorded.'), undo)
    return
  }
  box.replaceChildren(
    el(
      'div',
      { class: 'changes-card' },
      el(
        'div',
        { class: 'changes-head' },
        el('span', { class: 'changes-title' }, card.title),
        el('span', { class: 'stat-add' }, `+${count(card.added)}`),
        el('span', { class: 'stat-del' }, `-${count(card.removed)}`),
        undo,
      ),
      // Collapsed by default; the choice is kept across repaints of the same page.
      el(
        'details',
        { class: 'changes-files', open: changesFilesOpen, ontoggle: (e) => { changesFilesOpen = e.target.open === true } },
        el('summary', { class: 'changes-files-summary muted small' }, el('span', { class: 'when-closed' }, 'Show files'), el('span', { class: 'when-open' }, 'Hide files'), icon('chevron', 'icon chevron')),
        el(
          'ul',
          { class: 'file-list changes-list' },
          card.files.map((f) =>
            el('li', { class: 'change-row' }, fileChip(f.path), el('span', { class: 'stat-add' }, `+${count(f.added)}`), el('span', { class: 'stat-del' }, `-${count(f.removed)}`)),
          ),
        ),
      ),
    ),
  )
}

// Only the two outcomes the server reports get a card; any other status is not shown as "refused".
export function renderUndoResult(result) {
  const card = result && ['undone', 'partial', 'refused'].includes(result.status) ? undoCard(result) : null
  $('undo-result').replaceChildren(
    ...(card
      ? [
          el(
            'div',
            { class: card.status === 'refused' ? 'result refused' : 'result' },
            el('strong', {}, card.title),
            card.reason ? el('p', { class: 'small' }, truncate(card.reason, 300)) : null,
            card.note ? el('p', { class: 'small' }, truncate(card.note, 600)) : null,
            ...card.skipped.slice(0, 20).map((k) => el('p', { class: 'small' }, truncate(`${k.path}: ${k.reason}`, 300))),
          ),
        ]
      : []),
  )
}

// PR badges in the task details: one icon link per linked pull request. Empty when the task has none.
export function renderPrBadges(task) {
  const box = $('active-prs')
  if (!box) return
  const links = pullRequestLinks(task).map((pr) =>
    el('a', { class: 'pr-badge', href: pr.url, target: '_blank', rel: 'noopener noreferrer', title: pr.title, 'aria-label': pr.title }, icon('pull-request', 'icon pr-icon'), el('span', {}, pr.label)),
  )
  box.replaceChildren(...links)
}
