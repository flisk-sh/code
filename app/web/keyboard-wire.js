// Keyboard wiring for the app shell (backlog 2). Thin DOM glue: shortcuts.js maps a keydown event to an
// action name, and this file runs that action. Element lookups go through the injected document, so
// tests can pass a fake. Text is never written here; focus targets are ids owned by index.html.
import { toggleModeControl } from './mode-control.js'
import { resolve } from './shortcuts.js'

// Panel-focus actions and the element id each one moves focus to.
export const FOCUS_TARGETS = Object.freeze({
  focusTranscript: 'transcript',
  focusComposer: 'composer-text',
  focusSidebar: 'new-task-text',
  focusGitPanel: 'git-panel',
})

// The letter of a shortcut, lower case. With a Cyrillic, Greek or Hebrew layout `key` is a letter of that alphabet, so the
// Latin one on the same key counts, as in other apps. Layouts that write Latin letters keep their own places.
export const shortcutKey = (e) => (/^[^\x00-\x7f]$/.test(e.key) && /^Key[A-Z]$/.test(e.code ?? '') ? e.code[3] : String(e.key)).toLowerCase()

// Whether this key press belongs to an input method (Japanese, Chinese, Korean): its Enter picks a word and must not
// submit. Safari ends the composition before that Enter arrives and marks it with keyCode 229 only.
export const composing = (e) => (e.nativeEvent ?? e).isComposing === true || e.keyCode === 229

// UI zoom: a CSS zoom factor on the root element, kept in localStorage.
export const ZOOM_KEY = 'flisk.zoom'
export const ZOOM_MIN = 0.5
export const ZOOM_MAX = 2
export const ZOOM_STEP = 0.1

export function clampZoom(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 1
  return Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, n)) * 100) / 100
}

export function loadZoom(storage) {
  try {
    const raw = storage?.getItem?.(ZOOM_KEY)
    return raw == null ? 1 : clampZoom(raw)
  } catch {
    return 1
  }
}

// Applies and saves a zoom level. Returns the clamped value.
export function applyZoom(doc, storage, value) {
  const zoom = clampZoom(value)
  if (doc?.documentElement?.style) doc.documentElement.style.zoom = String(zoom)
  try {
    storage?.setItem?.(ZOOM_KEY, String(zoom))
  } catch {
    // Storage can be blocked; the zoom still applies for this session.
  }
  return zoom
}

function zoomStorage(doc) {
  try {
    return doc?.defaultView?.localStorage ?? globalThis.localStorage
  } catch {
    return undefined
  }
}

// Restores the saved zoom at startup.
export function restoreZoom(doc, storage = zoomStorage(doc)) {
  const zoom = loadZoom(storage)
  if (zoom !== 1 && doc?.documentElement?.style) doc.documentElement.style.zoom = String(zoom)
  return zoom
}

const ZOOM_DELTAS = { zoomIn: ZOOM_STEP, zoomOut: -ZOOM_STEP }

const FOCUSABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A'])

// Focuses the element with this id. Non-form containers get tabindex -1 so they can take focus.
// Returns true when focus moved.
export function focusById(doc, id) {
  const node = doc?.getElementById?.(id)
  if (!node || typeof node.focus !== 'function') return false
  if (!FOCUSABLE_TAGS.has(node.tagName) && node.getAttribute('tabindex') === null) {
    node.setAttribute('tabindex', '-1')
  }
  node.focus()
  return true
}

// Runs the default behaviour for one action. Returns false for an action with no behaviour here.
function runDefault(action, doc, handlers) {
  if (action === 'send') {
    const composer = doc.getElementById('composer')
    if (!composer || typeof composer.requestSubmit !== 'function') return false
    composer.requestSubmit()
    return true
  }
  if (action === 'cancel') {
    const active = doc.activeElement
    if (!active || typeof active.blur !== 'function') return false
    active.blur()
    return true
  }
  if (action === 'toggleMode') {
    const select = doc.getElementById('mode')
    toggleModeControl(select)
    // Setting .value fires nothing, and the app must hear of it: turning Autopilot on needs a confirmation.
    select?.dispatchEvent?.(new Event('change'))
    return true
  }
  if (action === 'zoomReset' || ZOOM_DELTAS[action] !== undefined) {
    const storage = zoomStorage(doc)
    applyZoom(doc, storage, action === 'zoomReset' ? 1 : loadZoom(storage) + ZOOM_DELTAS[action])
    return true
  }
  if (FOCUS_TARGETS[action]) return focusById(doc, FOCUS_TARGETS[action])
  return false
}

// Handles one keydown event. Returns the action name when a shortcut ran, otherwise null.
// handlers.<action> overrides the default behaviour for that action when given.
// A handled event gets preventDefault(); composing (IME) and already-handled events are left alone.
export function handleKey(event, doc, handlers = {}) {
  if (!event || event.defaultPrevented || event.isComposing) return null
  const action = resolve(event)
  if (action === null) return null
  const override = handlers[action]
  const ran = typeof override === 'function' ? (override(), true) : runDefault(action, doc, handlers)
  if (!ran) return null
  event.preventDefault?.()
  return action
}

// Listens for keydown on doc. Returns a function that removes the listener.
export function wireKeyboard(doc, handlers = {}) {
  restoreZoom(doc)
  const listener = (event) => {
    handleKey(event, doc, handlers)
  }
  doc.addEventListener('keydown', listener)
  return () => doc.removeEventListener('keydown', listener)
}

// Zoom keys only (Cmd+= / Cmd+- / Cmd+0), for a page that has its own other shortcuts. Restores the saved zoom first.
// Returns a function that removes the listener.
export function wireZoom(doc) {
  restoreZoom(doc)
  const listener = (event) => {
    if (event.defaultPrevented || event.isComposing) return
    const action = resolve(event)
    if (action !== 'zoomIn' && action !== 'zoomOut' && action !== 'zoomReset') return
    runDefault(action, doc, {})
    event.preventDefault?.()
  }
  doc.addEventListener('keydown', listener)
  return () => doc.removeEventListener('keydown', listener)
}

// Whether a dialog, menu or listbox is on screen. Closed dropdowns stay in the DOM with no size, so presence alone is not enough.
export function overlayOpen(doc) {
  const nodes = doc?.querySelectorAll?.('[role="dialog"], [role="menu"], [role="listbox"]') ?? []
  return Array.from(nodes).some((n) => {
    const r = n.getBoundingClientRect?.()
    return !!r && (r.width > 0 || r.height > 0)
  })
}

// What Esc does while a task runs: 'stop', 'confirm' (it already changed files), or null (not ours: focus is in a field, a menu is open).
export function escAction(e, { canStop, changed, menuOpen }) {
  if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || !canStop || menuOpen) return null
  const t = e.target
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || ''))) return null
  return changed ? 'confirm' : 'stop'
}
