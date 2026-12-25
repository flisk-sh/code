// Git panel view-model (backlog 4). Pure: no DOM access and no HTML strings. Every field is plain text or a number,
// so a renderer can set textContent and nothing else. Input is the GitPanelData shape from
// packages/core/src/git-panel.ts. That module is not imported here, because the browser cannot load it.
import { plural } from './model.js'

export const GIT_PANEL_TITLE = 'Git'
export const CLEAN_TEXT = 'Working tree clean'
export const DETACHED_TEXT = 'Detached HEAD'
export const BINARY_TEXT = 'binary'

const LABELS = new Map([
  ['modified', 'Modified'],
  ['added', 'Added'],
  ['deleted', 'Deleted'],
  ['renamed', 'Renamed'],
  ['copied', 'Copied'],
  ['conflicted', 'Conflicted'],
  ['type changed', 'Type changed'],
  ['untracked', 'Untracked'],
])

const count = (n) => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0)
const text = (v) => (v === null || v === undefined ? '' : String(v))

// Status word for a row. Unknown codes are shown as given, so nothing is hidden.
export function statusLabel(status) {
  const key = text(status)
  return LABELS.get(key) ?? (key || 'Unknown')
}

// "+3 −1" style stats text. Binary files have no line counts, so they say so.
export function statsText(added, deleted, binary = false) {
  if (binary) return BINARY_TEXT
  return `+${count(added)} −${count(deleted)}`
}

// Shapes one file row. Text fields only.
export function fileRow(file) {
  const path = text(file?.path)
  const binary = file?.binary === true
  const from = text(file?.from)
  return {
    key: path,
    path,
    ...(from ? { from } : {}),
    statusLabel: statusLabel(file?.status),
    // A new file whose lines were not counted says new, never +0.
    stats: file?.added === null && !binary ? 'new' : statsText(file?.added, file?.deleted, binary),
    added: count(file?.added),
    deleted: count(file?.deleted),
    binary,
    untracked: file?.untracked === true,
    conflicted: file?.status === 'conflicted',
  }
}

// Sync text such as "2 ahead, 1 behind". Empty when the branch is level or has no upstream counts.
export function syncText(ahead, behind) {
  const parts = []
  if (count(ahead) > 0) parts.push(`${count(ahead)} ahead`)
  if (count(behind) > 0) parts.push(`${count(behind)} behind`)
  return parts.join(', ')
}

export const NOT_REPO_TEXT = 'Not a git repository'
export const NOT_REPO_HINT = 'Changes are still tracked and can be undone'
export const GIT_UNAVAILABLE_TEXT = 'Git status is unavailable'
export const LFS_HINT = 'Git LFS filters run a program, so Flisk Code does not read git here. Git in a terminal still works.'
export const REMOVE_HINT = 'Remove the setting, or use git in a terminal.'

export const REQUEST_FAILED_TEXT = 'Could not reach the Flisk Code app. Check that it is running, then press Refresh.'
export const TOO_LARGE_TEXT = 'There are too many changes to show.'
// Flisk Code's own sentences (packages/core/src/git-panel.ts), shown word for word. Matched in full, never by part.
export const OWN_SENTENCES = new Set([
  'This repository has no commits yet.',
  'Open the repository root to see changes. git works on another folder here (core.worktree).',
])

// Maps raw git stderr to short human text. Never returns the raw reason. `kind: 'request'` means the request itself failed.
export function friendlyGitError(reason, kind = 'git') {
  if (kind === 'request') return { error: REQUEST_FAILED_TEXT, hint: '' }
  const whole = text(reason).trim()
  if (OWN_SENTENCES.has(whole)) return { error: whole, hint: '' }
  if (/^(?:(?:status|diff|branch): )?output too large$/.test(whole)) return { error: TOO_LARGE_TEXT, hint: '' }
  const r = text(reason).toLowerCase()
  if (r.includes('not a git repository')) return { error: NOT_REPO_TEXT, hint: NOT_REPO_HINT }
  if (r.includes('dubious ownership') || r.includes('permission denied')) return { error: 'Git cannot read this folder', hint: '' }
  // Flisk Code's own refusal (packages/core/src/git.ts): "refused: repo config sets a, b", maybe after a status:/diff:/branch:
  // prefix. Keys are read from that sentence only, so a key inside a path is never named. Nothing else of the reason is shown.
  const m = text(reason).trim().match(/^(?:(?:status|diff|branch): )?refused: repo config sets (.+)$/)
  const keys = m ? m[1].split(', ') : []
  if (keys.length && keys.every((k) => /^(?:\[[a-z][a-z0-9-]*\]|[a-z][a-z0-9-]*(?:\.[a-z0-9_-]+)+)$/i.test(k))) {
    return {
      error: `Git status is off: this repository sets ${keys.join(', ')}`,
      hint: keys.some((k) => k.toLowerCase() === 'filter.lfs') ? LFS_HINT : REMOVE_HINT,
    }
  }
  // A refusal naming a key with other characters: still said as a setting, without printing the key.
  // Each key must still look like section.name (no leading path, one line), so a path is never taken for a key.
  if (keys.length && keys.every((k) => /^[a-z][a-z0-9-]*\.[^\n\r]+$/i.test(k))) {
    return { error: 'Git status is off: this repository sets a setting that Flisk Code does not run git with', hint: REMOVE_HINT }
  }
  return { error: GIT_UNAVAILABLE_TEXT, hint: '' }
}

// Builds the whole panel. Accepts the core result as-is, including the failure shape.
export function buildGitPanelView(data) {
  if (!data || data.ok !== true) {
    return {
      title: GIT_PANEL_TITLE,
      ...(({ error, hint }) => ({ error, hint }))(friendlyGitError(data?.reason)),
      branchLabel: '',
      syncLabel: '',
      summary: '',
      empty: true,
      emptyText: '',
      rows: [],
      commitDraft: '',
      sensitive: Array.isArray(data?.sensitive) ? data.sensitive.map(text) : [],
    }
  }
  // Conflicted files first (stable), so a merge in progress is the first thing seen.
  const rows = (Array.isArray(data.files) ? data.files : []).map(fileRow).sort((a, b) => Number(b.conflicted) - Number(a.conflicted))
  const empty = rows.length === 0
  const added = count(data.totals?.added)
  const deleted = count(data.totals?.deleted)
  return {
    title: GIT_PANEL_TITLE,
    error: null,
    branchLabel: data.branch ? text(data.branch) : DETACHED_TEXT,
    syncLabel: syncText(data.ahead, data.behind),
    summary: empty ? '' : `${plural(rows.length, 'file')}, ${statsText(added, deleted)}`,
    empty,
    emptyText: empty ? CLEAN_TEXT : '',
    rows,
    commitDraft: text(data.commitDraft),
    sensitive: (Array.isArray(data.sensitive) ? data.sensitive : []).map(text),
  }
}
