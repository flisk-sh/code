// Static UI wiring for the agent shell: state, refresh cycle and event handlers.
// Rendering lives in panels.js, DOM helpers in dom.js, server calls in api.js, view models in model.js.
import { call, createTask, describeTurnError, getChanges, listApprovals, listMessages, listTasks, sendMessage, undoTask } from './api.js'
import { $, describeError, el, icon, setStatus } from './dom.js'
import { DEMO_ACTIVE_ID, DEMO_BRANCH_CHIP, DEMO_CHANGES, DEMO_COMPOSER, DEMO_GIT, DEMO_MESSAGES, demoAvatar, demoTasks } from './demo.js'
import { isEffort } from './effort.js'
import { createKeyScreen } from './key-screen.js'
import { bindModeControl } from './mode-control.js'
import { wireKeyboard } from './keyboard-wire.js'
import { mountGitPanel } from './git-panel-mount.js'
import {
  renderApprovals,
  renderChanges,
  renderGit,
  renderGoal,
  renderTasks,
  renderTranscript,
  renderUndoResult,
  setProjectName,
} from './panels.js'

const REFRESH_MS = 3000
// ?demo=1 renders the fixtures in demo.js through the same render functions and makes no network call.
const DEMO = new URLSearchParams(location.search ?? '').get('demo') === '1'
// Exchange the one-time launch token (URL fragment) for the HttpOnly session cookie, then drop it from the URL.
const launchToken = location.hash.slice(1)
if (!DEMO && launchToken !== '') {
  history.replaceState(null, '', location.pathname)
  await fetch('/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: launchToken }),
    credentials: 'same-origin',
  }).catch(() => null)
}
const fetchImpl = (url, init = {}) => fetch(url, { ...init, credentials: 'same-origin' })

const state = { tasks: [], activeId: null, busy: false, rerunRequested: false }
const refreshGit = DEMO ? null : mountGitPanel(fetchImpl)

async function refreshTasks() {
  state.tasks = await listTasks(fetchImpl)
  if (state.activeId && !state.tasks.some((t) => String(t.id) === state.activeId)) state.activeId = null
  renderTasks(state.tasks, state.activeId)
}

// Loads the active task's transcript, approvals, changes and goal in one pass.
async function refreshActive() {
  const task = state.tasks.find((t) => String(t.id) === state.activeId)
  $('active-title').textContent = task ? task.title || 'Untitled task' : 'No task selected'
  renderGoal(task?.goal, task?.state)
  if (!state.activeId) {
    renderTranscript([], false)
    renderApprovals([])
    renderChanges(null)
    return
  }
  const id = state.activeId
  const [messages, pending, changes] = await Promise.all([
    listMessages(fetchImpl, id),
    listApprovals(fetchImpl, id),
    getChanges(fetchImpl, id),
  ])
  // The user selected another task while these requests were in flight: drop them, the rerun renders the new one.
  if (id !== state.activeId) return
  renderTranscript(messages, true)
  renderApprovals(pending)
  renderChanges(changes)
}

// A refresh that is requested while another one is in flight is queued and runs once the first finishes,
// so a task selected mid-refresh is rendered right away instead of on the next tick.
// Demo render: same render functions as refreshAll, fed from demo.js. Only the active task has a transcript.
function renderDemo() {
  state.tasks = demoTasks()
  if (!state.activeId) state.activeId = DEMO_ACTIVE_ID
  renderTasks(state.tasks, state.activeId)
  const task = state.tasks.find((t) => t.id === state.activeId)
  const active = Boolean(task) && task.id === DEMO_ACTIVE_ID
  $('active-title').textContent = task ? task.title : 'No task selected'
  renderGoal(task?.goal)
  renderTranscript(active ? DEMO_MESSAGES[DEMO_ACTIVE_ID] : [], Boolean(task))
  renderGit(DEMO_GIT)
  renderApprovals([])
  renderChanges(active ? DEMO_CHANGES : null)
  decorateDemo()
  // Reference: the transcript is shown scrolled to its last rows, with the files-changed card under them.
  const panel = document.querySelector('.transcript-panel')
  if (panel) panel.scrollTop = panel.scrollHeight
}

// Reference prose shows plain file names as bold underlined links; wrap them in the demo transcript only.
function linkifyDemoFiles() {
  const names = /(index\.html|styles\.css|app\.js)/
  for (const block of document.querySelectorAll('.message-text')) {
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
    const texts = []
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (!n.parentElement.closest('code, a')) texts.push(n)
    for (const node of texts) {
      const parts = node.nodeValue.split(names)
      if (parts.length < 2) continue
      node.replaceWith(...parts.map((part, i) => (i % 2 === 1 ? el('a', { class: 'file-link', href: '#' }, part) : part)))
    }
  }
}

// Demo-only labels the shared render code does not carry: the top-bar branch chip, the composer model and
// effort names, a hidden backend badge, and the zcode-desktop project group, which has no tasks to render.
function decorateDemo() {
  document.body.classList.add('demo')
  // px:worked-header: the reference shows the first steps block as "Worked for 3m 1s".
  const worked = document.querySelector('.steps-summary')
  if (worked?.firstChild?.nodeType === Node.TEXT_NODE) worked.firstChild.nodeValue = 'Worked for 3m 1s'
  const chip = document.querySelector('.branch-chip')
  const label = chip ? [...chip.childNodes].find((n) => n.nodeType === Node.TEXT_NODE) : null
  if (label) label.nodeValue = DEMO_BRANCH_CHIP
  const model = $('model')
  if (model?.options[0]) model.options[0].textContent = DEMO_COMPOSER.modelLabel
  const effort = $('effort')
  const max = effort ? [...effort.options].find((o) => o.value === DEMO_COMPOSER.effortValue) : null
  if (max) max.textContent = DEMO_COMPOSER.effortLabel
  if (effort) effort.value = DEMO_COMPOSER.effortValue
  const badge = $('backend-badge')
  if (badge) badge.hidden = true
  // Reference sidebar order inside zcode-website: "Fix bottom pinning" (8m) sits above "Refresh hero visual work" (3m).
  const rows = [...document.querySelectorAll('.project-tasks .task-row')]
  const fix = rows.find((r) => r.textContent.includes('Fix bottom pinning'))
  const refresh = rows.find((r) => r.textContent.includes('Refresh hero visual'))
  if (fix && refresh && refresh.compareDocumentPosition(fix) & Node.DOCUMENT_POSITION_FOLLOWING) refresh.before(fix)
  linkifyDemoFiles()
  const account = $('project-name')
  if (account) account.textContent = 'Ryan Bot'
  const avatar = document.querySelector('.sidebar-footer .avatar')
  if (avatar && !avatar.querySelector('.demo-avatar')) avatar.replaceChildren(demoAvatar())
  const list = $('task-list')
  const names = [...list.querySelectorAll('.project-name')].map((n) => n.textContent)
  if (!names.includes('zcode-desktop')) {
    list.append(
      el(
        'li',
        { class: 'project-group' },
        el('div', { class: 'project-row' }, icon('folder', 'icon project-icon'), el('span', { class: 'project-name' }, 'zcode-desktop')),
      ),
    )
  }
}

async function refreshAll() {
  if (DEMO) {
    renderDemo()
    return
  }
  if (state.busy) {
    state.rerunRequested = true
    return
  }
  state.busy = true
  $('composer')?.classList?.add('running')
  try {
    await refreshGit()
    await refreshTasks()
    await refreshActive()
  } catch (err) {
    setStatus('composer-status', describeError(err))
  } finally {
    state.busy = false
    $('composer')?.classList?.remove('running')
    if (state.rerunRequested) {
      state.rerunRequested = false
      refreshAll()
    }
  }
}

function selectTask(id) {
  const next = id == null ? null : String(id)
  if (next !== state.activeId) renderUndoResult(null)
  state.activeId = next
}

// Ignores a submit while the previous one for the same form is still in flight, so a double Enter or
// double click cannot create the same task or message twice. The flag clears on failure too, so a retry works.
function singleFlight(handler) {
  let inFlight = false
  return async (event) => {
    event.preventDefault()
    if (inFlight) return
    inFlight = true
    try {
      await handler(event)
    } finally {
      inFlight = false
    }
  }
}

function wire() {
  $('task-list').addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-id]')
    if (!button) return
    selectTask(button.getAttribute('data-id'))
    await refreshAll()
  })

  // Demo: the forms and undo are visible but do nothing, and a submit never reloads the page.
  if (DEMO) {
    for (const id of ['new-task-form', 'composer']) $(id).addEventListener('submit', (event) => event.preventDefault())
    return
  }

  $('new-task-form').addEventListener('submit', singleFlight(async () => {
    const input = $('new-task-text')
    const text = input.value.trim()
    if (text === '') return
    try {
      const created = await createTask(fetchImpl, { text, mode: $('mode').value })
      input.value = ''
      selectTask(created.id)
      $('composer-text').value = ''
      try {
        await sendMessage(fetchImpl, String(created.id), text)
      } catch (err) {
        setStatus('composer-status', describeTurnError(err))
      }
      await refreshAll()
    } catch (err) {
      setStatus('sidebar-status', describeError(err))
    }
  }))

  $('composer').addEventListener('submit', singleFlight(async () => {
    const box = $('composer-text')
    const content = box.value.trim()
    if (content === '') return
    if (!state.activeId) {
      setStatus('composer-status', 'Start or pick a task first.')
      return
    }
    try {
      const effortValue = $('effort')?.value
      const effort = isEffort(effortValue) ? effortValue : undefined
      box.value = ''
      setStatus('composer-status', '')
      try {
        await sendMessage(fetchImpl, state.activeId, content, effort)
      } catch (err) {
        if (box.value === '') box.value = content
        throw err
      }
      await refreshAll()
    } catch (err) {
      setStatus('composer-status', describeTurnError(err))
    }
  }))

  $('undo-button').addEventListener('click', async () => {
    if (!state.activeId) return
    const task = state.tasks.find((t) => t.id === state.activeId)
    const name = task?.title || 'this task'
    if (!window.confirm(`Undo all recorded changes for "${name}"?`)) return
    try {
      renderUndoResult(await undoTask(fetchImpl, state.activeId))
      await refreshAll()
    } catch (err) {
      setStatus('composer-status', describeError(err))
    }
  })
}

// Shows the model the launcher was started with (GET /api/status). The select is read-only: the model comes from the launcher.
async function showServerModel() {
  try {
    const r = await call(fetchImpl, '/api/status')
    const option = $('model')?.options[0]
    if (r?.ok && option && typeof r.body?.model === 'string') option.value = option.textContent = r.body.model
    if (r?.ok && typeof r.body?.project === 'string') {
      $('project-name').textContent = r.body.project
      setProjectName(r.body.project)
    }
  } catch {
    // Keep the default label when the status call fails.
  }
}

wire()
bindModeControl($('mode'))
wireKeyboard(document)
if (DEMO) {
  $('mode').value = DEMO_COMPOSER.mode
  state.activeId = DEMO_ACTIVE_ID
  refreshAll()
} else {
  createKeyScreen(fetchImpl).refresh()
  showServerModel()
  refreshAll()
  setInterval(refreshAll, REFRESH_MS)
}
