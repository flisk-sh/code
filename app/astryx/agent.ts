// @ts-nocheck
// Data layer for the Astryx UI: one hook that polls the same API the vanilla UI used (api.js, model.js,
// git-panel-view.js) and exposes state plus actions. No rendering here.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { autopilotState, call, createTask, describeTurnError, FAILED_TURN, forkTask, getBranchChanges, getBranchDiff, getUndoPlan, getFileText, getChanges, gitUrl, getDiff, listApprovals, listMessages, listTasks, lostServer, lostServerMessage, openTaskFolder, pinMessage, sendMessage, setTaskMode, stopTask, undoTask, updateTask, deleteTask } from '../web/api.js'
import { approvalCards, changeSummaryCard, followUps, goalCard, parallelRuns, sidebarTasks, transcriptRows, undoCard, undoQuestion, wasInterrupted } from '../web/model.js'
import { groupSteps } from '../web/step-groups.js'
import { buildGitPanelView } from '../web/git-panel-view.js'
import { DEMO_ACTIVE_ID, DEMO_BRANCH_CHIP, DEMO_CHANGES, DEMO_COMPOSER, DEMO_DOC, DEMO_GIT, DEMO_MESSAGES, demoTasks } from '../web/demo.js'
import { describeError } from '../web/dom.js'
import { startNewTask } from '../web/task-start.js'
import { startMode } from './default-mode'
import { dequeue, drain, enqueue, hold, isWaiting, putBack, release, takeNow, wouldQueue } from './queue'

const REFRESH_MS = 3000
const NONE = []
export const DEMO = new URLSearchParams(location.search).get('demo') === '1'

const fetchImpl = (url, init = {}) => fetch(url, { ...init, credentials: 'same-origin' })

// The Mac app shows the approvals page in a window of its own. This page never sees that link (ADR-105).
const nativeApprovals = (window as any).webkit?.messageHandlers?.openApprovals
export const openApprovals = nativeApprovals ? () => nativeApprovals.postMessage('') : null
// Its web view shows no leave-page prompt, so the app is told while messages wait, and asks itself (ADR-142).
const nativeChooser = (window as any).webkit?.messageHandlers?.chooseProject
// Only the Mac app has a folder chooser (its menu's Choose Project Folder); a plain browser tab gets no row.
export const chooseFolder = nativeChooser ? () => nativeChooser.postMessage('') : null
const nativeUnsent = (window as any).webkit?.messageHandlers?.unsent
// The Mac app fits its Code | Browser switch before the sidebar's right edge, so it is told where that is (0: no sidebar).
const nativeSidebar = (window as any).webkit?.messageHandlers?.sidebar
if (nativeSidebar) {
  // fl-native marks the Mac app.
  document.documentElement.classList.add('fl-native')
  let sent = -1
  let queued = false
  let late: ReturnType<typeof setTimeout> | undefined
  const report = () => {
    queued = false
    clearTimeout(late)
    const zoom = Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1
    const side = document.querySelector('.fl-sidehead')?.closest('nav,aside,[class*=SideNav]')
    const right = side ? Math.round(side.getBoundingClientRect().right * zoom) : 0
    if (right !== sent) { sent = right; nativeSidebar.postMessage(right) }
  }
  // WebKit runs no animation frame while the window is behind another one, so a timer reports there.
  const soon = () => {
    if (queued) return
    queued = true
    requestAnimationFrame(() => { if (queued) report() })
    late = setTimeout(report, 200)
  }
  const resizes = new ResizeObserver(soon)
  resizes.observe(document.documentElement)
  // A resize or a toggle moves the sidebar without moving the page: watch its own box and the page's markup.
  new MutationObserver(() => {
    const side = document.querySelector('.fl-sidehead')?.closest('nav,aside,[class*=SideNav]')
    if (side) resizes.observe(side)
    // The sidebar's first appearance is reported before it is painted, so the title never starts under the switch.
    if (side && sent <= 0) report()
    else soon()
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'data-collapsed', 'aria-expanded'] })
  window.addEventListener('resize', soon)
  window.addEventListener('load', soon)
  soon()
}

// Exchange the one-time launch token (URL fragment) for the HttpOnly session cookie, then drop it from the URL.
export async function exchangeLaunchToken() {
  const token = location.hash.slice(1)
  if (DEMO || token === '') return
  history.replaceState(null, '', location.pathname)
  await fetch('/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
    credentials: 'same-origin',
  }).catch(() => null)
}

// Preview document for a real task: its latest assistant reply.
function docFromMessages(task, messages) {
  const last = [...(messages ?? [])].reverse().find((m) => m.role === 'assistant' && String(m.content ?? '').trim() !== '')
  if (!last) return null
  const title = task?.title || 'Reply'
  return { title, sub: 'Document · Latest reply', markdown: `# ${title}\n\n${String(last.content)}` }
}

function demoMarkdown(doc) {
  const out = []
  for (const b of doc.blocks) {
    if (b.type === 'h1') out.push(`# ${b.text}`)
    else if (b.type === 'h2') out.push(`## ${b.text}`)
    else if (b.type === 'p') out.push(b.text)
    else if (b.type === 'ul') out.push(b.items.map((i) => `- ${i}`).join('\n'))
    else if (b.type === 'ol') out.push(b.items.map((i, n) => `${n + 1}. ${i}`).join('\n'))
  }
  return out.join('\n\n')
}

const troubles = (b) => ({ setAside: b?.setAside ?? [], keyProblem: b?.keyProblem, unconfirmed: b?.unconfirmed, autopilot: b?.autopilot })

export function useAgent() {
  const [tasks, setTasks] = useState([])
  const [activeId, setActiveId] = useState(DEMO ? DEMO_ACTIVE_ID : null)
  const [messages, setMessages] = useState([])
  const [pending, setPending] = useState([])
  const [changes, setChanges] = useState(null)
  // The task the three above belong to. Another task never shows them, also when its own cannot be loaded.
  const [shown, setShown] = useState(null)
  const [git, setGit] = useState(null)
  // The task the composer made last, so a choice made before it existed (Babysit PRs) can follow it.
  const [made, setMade] = useState(null)
  const [undo, setUndo] = useState(null)
  const [status, setStatus] = useState({ project: '', model: '', provider: '', hasKey: true })
  // An error belongs to the thread it happened in, and does not follow the person to another one.
  const [notices, setNotices] = useState({})
  // Set while the server this page belongs to is gone. Nothing on screen about modes or running work holds then.
  const [lost, setLost] = useState('')
  const [retry, setRetry] = useState({})
  // The tasks a message from this page is on its way to. The ref decides; the state draws.
  const flights = useRef(new Set())
  const [flying, setFlying] = useState(NONE)
  // Counts messages leaving and answered: a task list asked for before either says nothing about the queue.
  const epoch = useRef(0)
  // Messages waiting for their task (ADR-142). The ref is written first, so one message is never taken twice.
  const queuesRef = useRef({})
  const [queues, setQueues] = useState({})
  const setQueue = useCallback((next) => {
    queuesRef.current = next
    setQueues(next)
  }, [])
  const tasksRef = useRef([])
  const postRef = useRef(null)
  const queueKey = useRef(0)
  // "Work in" for the next new task (ADR-146): a worktree of its own, or the project folder. Remembered.
  const [workIn, setWorkIn] = useState(() => { try { return localStorage.getItem('fl-work-in') === 'folder' ? 'folder' : 'worktree' } catch { return 'worktree' } })
  const pickWorkIn = useCallback((v) => { setWorkIn(v); try { localStorage.setItem('fl-work-in', v) } catch { /* not remembered */ } }, [])
  // The mode for the next new task. A task that exists shows the mode the server holds for it.
  const [newMode, setNewMode] = useState(DEMO ? DEMO_COMPOSER.mode : 'ask')
  // The saved default mode (Settings). A new task starts on it; a pick in the menu changes only that task.
  const [defaultMode, setDefaultMode] = useState('ask')
  const defaultRef = useRef('ask')
  // Set while the saved default is Autopilot or Babysit and its confirmation is still owed: asked before the first task is made.
  const owedRef = useRef(false)
  const pickedRef = useRef(false)
  const startOn = useCallback((saved, on) => {
    const start = startMode(saved, on)
    defaultRef.current = start.value
    owedRef.current = start.confirm
    pickedRef.current = false
    setNewMode(start.mode)
  }, [])
  // Set while an Autopilot pick waits for its confirmation on the approvals page: { id } of the task, or null for a new one.
  const [confirming, setConfirming] = useState(null)
  const confirmRef = useRef(null)
  confirmRef.current = confirming
  const [effort, setEffort] = useState(DEMO ? DEMO_COMPOSER.effortValue : 'medium')
  const activeRef = useRef(activeId)
  activeRef.current = activeId
  // What the transcript holds and which task it belongs to, so a poll asks only for what came after.
  const heldRef = useRef({ id: null, messages: [] })
  heldRef.current = { id: shown, messages }
  // Set after a pin: a poll asks only for the end of the transcript, so an older message would keep its old mark.
  const wholeRef = useRef(false)
  const lostRef = useRef(false)
  lostRef.current = lost !== ''
  const setNotice = useCallback((text, task = activeRef.current) => setNotices((n) => ({ ...n, [task ?? '']: text })), [])
  const busy = useRef(false)
  const again = useRef(false)
  // Last serialized value per polled slice; a setter only runs when the data actually changed.
  const lastRef = useRef({})
  // Coarse clock so relative times ("3 min ago") and approval expiry refresh without a per-poll re-render.
  const [clock, setClock] = useState(0)
  const commit = useCallback((key, value, setter) => {
    const json = JSON.stringify(value)
    if (lastRef.current[key] === json) return
    lastRef.current[key] = json
    setter(value)
  }, [])

  const refresh = useCallback(async (idle = false) => {
    if (DEMO) {
      setTasks(demoTasks())
      const active = activeRef.current === DEMO_ACTIVE_ID
      setMessages(active ? DEMO_MESSAGES[DEMO_ACTIVE_ID] : [])
      setChanges(active ? DEMO_CHANGES : null)
      setShown(activeRef.current)
      setGit(buildGitPanelView({ ok: true, branch: DEMO_GIT.branch, files: DEMO_GIT.changes.map((c) => { const f = DEMO_CHANGES.files.find((x) => x.path === c.path); return { path: c.path, status: 'modified', added: f?.added, deleted: f?.removed } }), totals: { added: DEMO_CHANGES.added, deleted: DEMO_CHANGES.removed } }))
      return
    }
    if (busy.current) {
      again.current = true
      return
    }
    busy.current = true
    try {
      const waiting = confirmRef.current
      if (waiting) {
        const now = await autopilotState(fetchImpl)
        if (now !== 'pending' && confirmRef.current === waiting) {
          confirmRef.current = null
          setConfirming(null)
          if (now !== 'on') setNotice('Autopilot was not turned on.')
          else if (waiting.id) await setTaskMode(fetchImpl, waiting.id, 'autopilot')
          else setNewMode('autopilot')
        }
      }
      const before = activeRef.current
      const asked = epoch.current
      const list = await listTasks(fetchImpl)
      setLost('')
      // An idle tick asks only for the list: with no task at work and nothing changed in it, there is nothing more to read.
      if (idle && lastRef.current.tasks === JSON.stringify(list) && !list.some((t) => t.working) && !isWaiting(queuesRef.current)) return
      const gitRes = await call(fetchImpl, gitUrl(activeRef.current))
      commit('git', buildGitPanelView(gitRes.ok ? gitRes.body : { ok: false, reason: gitRes.body?.error }), setGit)
      tasksRef.current = list
      // Every task, not only the one on screen: the next message of each turn that ended well goes now.
      if (asked === epoch.current) {
        const next = drain(queuesRef.current, list, flights.current)
        if (next.queues !== queuesRef.current) setQueue(next.queues)
        for (const { id: to, item } of next.send) postRef.current(to, item, true)
      }
      let id = activeRef.current
      // A task opened while the list was on its way (a fork, a new one) may not be in that list yet.
      if (id && id === before && !list.some((t) => String(t.id) === id)) {
        id = null
        setActiveId(null)
      }
      if (!id) {
        commit('tasks', list, setTasks)
        commit('messages', [], setMessages)
        commit('pending', [], setPending)
        commit('changes', null, setChanges)
        commit('shown', null, setShown)
        return
      }
      const have = heldRef.current.id === id && !wholeRef.current ? heldRef.current.messages : []
      wholeRef.current = false
      const [m, p, c] = await Promise.all([listMessages(fetchImpl, id, have), listApprovals(fetchImpl, id), getChanges(fetchImpl, id)])
      if (id !== activeRef.current) return
      // All in one render. A task that stops "working" before its reply is drawn shrinks the transcript and grows it
      // again before the scroll event arrives, which ChatLayout takes for the reader scrolling up.
      commit('tasks', list, setTasks)
      commit('messages', m, setMessages)
      commit('pending', p, setPending)
      commit('changes', c, setChanges)
      commit('shown', id, setShown)
    } catch (err) {
      if (!lostServer(err)) return setNotice(describeError(err))
      setLost(lostServerMessage(err, !!openApprovals))
      startOn(defaultRef.current, false)
      confirmRef.current = null
      setConfirming(null)
    } finally {
      busy.current = false
      if (again.current) {
        again.current = false
        refresh()
      }
    }
  }, [])

  useEffect(() => {
    if (DEMO) {
      refresh()
      return undefined
    }
    refresh()
    void (async () => {
      try {
        const r = await call(fetchImpl, '/api/status')
        if (r?.ok) {
          setStatus({ project: String(r.body?.project ?? ''), model: String(r.body?.model ?? ''), provider: String(r.body?.active ?? ''), hasKey: r.body?.hasKey !== false, terminal: String(r.body?.terminal ?? ''), gitRepo: r.body?.gitRepo === true, ...troubles(r.body) })
          const saved = startMode(r.body?.defaultMode, false).value
          const on = await autopilotState(fetchImpl).then((v) => v === 'on', () => false)
          setDefaultMode(saved)
          if (!pickedRef.current) startOn(saved, on)
          else defaultRef.current = saved
        }
      } catch {
        /* keep defaults */
      }
    })()
    // Poll only while the page is visible, or a queued message waits; catch up once when it becomes visible again.
    let ticks = 0
    const tick = () => {
      // Files the person edits outside the app are still seen, on every fifth tick.
      if (!document.hidden || isWaiting(queuesRef.current)) refresh(++ticks % 5 !== 0)
    }
    const onVisible = () => {
      if (!document.hidden) refresh()
    }
    const t = setInterval(tick, REFRESH_MS)
    const c = setInterval(() => setClock((n) => n + 1), 60000)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(t)
      clearInterval(c)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [refresh])

  // The composer's model label. Read again whenever the person changes the provider or the model.
  const refreshStatus = useCallback(async () => {
    if (DEMO) return
    try {
      const r = await call(fetchImpl, '/api/status')
      if (r?.ok) setStatus((s) => ({ ...s, project: String(r.body?.project ?? ''), model: String(r.body?.model ?? ''), provider: String(r.body?.active ?? ''), ...troubles(r.body) }))
    } catch {
      /* the label stays as it was */
    }
  }, [])

  // A person who leaves for a mode that does not use Autopilot stops waiting for its confirmation.
  const dropConfirm = useCallback(() => { confirmRef.current = null; setConfirming(null) }, [])

  // Co-pilot applies at once, to a running turn too. Autopilot waits for one confirmation per launch (ADR-126).
  const setMode = useCallback(
    async (value) => {
      const id = activeRef.current
      if (DEMO) return setNewMode(value)
      if (!id) { pickedRef.current = true; owedRef.current = false }
      try {
        setNotice('')
        confirmRef.current = null
        setConfirming(null)
        if (value === 'autopilot' && (await autopilotState(fetchImpl, { request: true })) !== 'on') {
          confirmRef.current = { id }
          setConfirming(confirmRef.current)
          openApprovals?.()
          return
        }
        if (!id) return setNewMode(value)
        await setTaskMode(fetchImpl, id, value)
        await refresh()
      } catch (err) {
        setNotice(describeError(err))
      }
    },
    [refresh],
  )

  const select = useCallback(
    (id) => {
      setActiveId(id == null ? null : String(id))
      setUndo(null)
      activeRef.current = id == null ? null : String(id)
      refresh()
    },
    [refresh],
  )

  // One message to the server. The task is in flight from here to the answer: this page sends it nothing else meanwhile.
  const postToTask = useCallback(async (id, content, effort, images) => {
    const flight = (on) => {
      epoch.current++
      flights.current[on ? 'add' : 'delete'](id)
      setFlying([...flights.current])
    }
    flight(true)
    const sentAt = Date.now()
    try {
      await sendMessage(fetchImpl, id, content, effort, images)
    } catch (err) {
      // A browser gives up on a request that stays quiet for minutes while a long run goes on. If the server says
      // the task is still working, the message was delivered: do not offer to send it again.
      if (err?.name !== 'ApiError') {
        const list = await listTasks(fetchImpl).catch(() => null)
        if (list?.some((t) => t.id === id && t.canStop)) return
        // Nothing answers any more. A message the thread already shows was delivered; about any other, nobody knows.
        if (!list && heldRef.current.id === id && heldRef.current.messages.some((m) => m.role === 'user' && m.at >= sentAt && m.content === content)) {
          setQueue(hold(queuesRef.current, id))
          return
        }
        if (!list) err.unknown = true
      }
      // Anything but "busy" is a turn that did not end well: what is queued behind it waits for the person.
      if (err?.code !== 'busy') setQueue(hold(queuesRef.current, id))
      throw err
    } finally {
      flight(false)
    }
  }, [])

  const startTask = useCallback(
    (text, images) => {
      if (DEMO) return Promise.resolve(false)
      let made = null
      return (async () => {
      let use = newMode
      // A saved Autopilot or Babysit default still needs its one confirmation per launch: ask it before the task is made.
      if (owedRef.current && !pickedRef.current && text.trim() !== '') {
        await setMode('autopilot')
        // setMode keeps a failed request to itself, so the confirmation is read again: nothing but "on" goes on.
        if (confirmRef.current || (await autopilotState(fetchImpl).catch(() => 'off')) !== 'on') return false
        use = 'autopilot'
      }
      return startNewTask(text, {
        // Autopilot is picked per task, never carried to the next one.
        create: (goal) => createTask(fetchImpl, { text: goal, mode: use, effort, workIn: status.gitRepo ? workIn : undefined }).then((t) => {
          made = String(t.id)
          setMade(made)
          autopilotState(fetchImpl).then((v) => v === 'on', () => false).then((on) => startOn(defaultRef.current, on))
          setNotice('', null)
          // An Autopilot pick not confirmed yet was for this task, which started without it: it must not reach the next one.
          if (confirmRef.current && !confirmRef.current.id) {
            dropConfirm()
            setNotice('Autopilot was not turned on.', made)
          }
          return t
        }),
        select,
        // The poll that follows shows the task as working without waiting for the next tick.
        deliver: (id, goal) => (setTimeout(refresh, 300), postToTask(id, goal, effort, images)),
        // With no task made, the error is about the one that was asked for here.
        onNotice: (text) => setNotice(text, made ?? activeRef.current),
        // postToTask tracks that itself.
        onRunning: () => {},
        onDone: refresh,
        onFailed: (text, id, err) => setRetry((r) => ({ ...r, [String(id)]: { content: text, images, unknown: err?.unknown } })),
      })
      })()
    },
    [effort, newMode, setMode, startOn, dropConfirm, refresh, select, postToTask, workIn, status.gitRepo],
  )

  // One message into a task that is idle. `queued` says it came out of the queue, so a failure puts it back there.
  const post = useCallback(
    async (id, item, queued) => {
      try {
        setNotice('', id)
        // "Changes undone" is about the turns before this one.
        if (id === activeRef.current) setUndo(null)
        setTimeout(refresh, 300)
        await postToTask(id, item.content, item.effort, item.images)
        await refresh()
        return true
      } catch (err) {
        // Something else started a turn first. The message waits for it instead of failing.
        if (err?.code === 'busy') {
          setQueue(putBack(queuesRef.current, id, item, false))
          refresh()
          return true
        }
        // A lost server has its own line in the composer; the refresh below draws it.
        if (!lostServer(err)) setNotice(describeTurnError(err), id)
        // At once, not at the next tick: until then the old list says "working", and "try again" would be queued.
        refresh()
        // Not after a failed turn (502): the transcript keeps the message. Otherwise it goes back where it came from:
        // the queue, or this task's composer, even if the person has moved to another task meanwhile.
        if (err?.status !== 502) {
          if (queued) setQueue(putBack(queuesRef.current, id, item, true))
          else setRetry((r) => ({ ...r, [id]: { ...item, unknown: err?.unknown } }))
        }
        return false
      }
    },
    [refresh, postToTask],
  )
  postRef.current = post

  const workingNow = useCallback((id) => flights.current.has(id) || (!lostRef.current && tasksRef.current.some((t) => t.id === id && (t.working || t.canStop))), [])

  // `shown` is what the queue lists for this message: the words typed and the names of what was attached.
  const send = useCallback(
    async (content, images, shown) => {
      const text = content.trim()
      if (text === '' || DEMO) return false
      const id = activeRef.current
      if (!id) return startTask(text, images)
      const item = { key: ++queueKey.current, words: shown?.words ?? text, names: shown?.names ?? [], content: text, images, effort }
      if (!wouldQueue(queuesRef.current, id, workingNow(id))) return post(id, item, false)
      setNotice('', id)
      setQueue(enqueue(queuesRef.current, id, item))
      refresh()
      return true
    },
    [effort, post, refresh, startTask, workingNow],
  )

  const sendQueued = useCallback(
    (id) => {
      if (DEMO || workingNow(id)) return
      const [next, item] = release(queuesRef.current, id)
      if (!item) return
      setQueue(next)
      post(id, item, true)
    },
    [post, workingNow],
  )
  // "Send now": stops the run that is going and sends this queued message at once, ahead of the rest of the queue.
  const sendNow = useCallback(
    async (id, key) => {
      if (DEMO) return
      const [next, item] = takeNow(queuesRef.current, id, key)
      if (!item) return
      setQueue(next)
      try {
        await stopTask(fetchImpl, id)
        // The stopped run ends on the server and in this page's own request; send only when both are over.
        for (let i = 0; i < 50; i++) {
          // A failed read says nothing about the run: look again instead of sending into it.
          const list = await listTasks(fetchImpl).catch(() => null)
          const t = list?.find((x) => x.id === id)
          if (list && !flights.current.has(id) && !(t?.working || t?.canStop)) break
          await new Promise((r) => setTimeout(r, 300))
        }
      } catch (err) {
        setQueue(putBack(queuesRef.current, id, item, true))
        setNotice(describeError(err), id)
        return
      }
      post(id, item, true)
    },
    [post],
  )
  const removeQueued = useCallback((id, key) => setQueue(dequeue(queuesRef.current, id, key)), [])

  // The queue lives in this page only, so leaving it asks first.
  const unsent = Object.keys(queues).length > 0
  useEffect(() => {
    nativeUnsent?.postMessage(unsent)
    if (!unsent) return undefined
    const ask = (e) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', ask)
    return () => window.removeEventListener('beforeunload', ask)
  }, [unsent])

  // The question names the files before anything is undone. It is about the task that was open when it was asked.
  const askUndo = useCallback(async (scope, name) => {
    const id = activeRef.current
    if (!id || DEMO) return null
    try {
      const plan = await getUndoPlan(fetchImpl, id, scope)
      return { id, scope: { ...(plan.path === undefined ? {} : { path: plan.path }), ...(plan.turn === undefined ? {} : { turn: plan.turn }) }, ...undoQuestion(plan, name) }
    } catch (err) {
      setNotice(describeError(err))
      return null
    }
  }, [])

  const undoNow = useCallback(async (id, scope) => {
    try {
      const card = undoCard(await undoTask(fetchImpl, id, scope))
      if (id === activeRef.current) setUndo(card)
      await refresh()
    } catch (err) {
      setNotice(describeError(err))
    }
  }, [refresh])

  // Stopping ends the whole run of that thread: every subagent and command in it.
  const stopThread = useCallback(async (id) => {
    if (!id || DEMO) return
    // Before the request: nothing queued may follow a turn the person stopped.
    setQueue(hold(queuesRef.current, id))
    try {
      await stopTask(fetchImpl, id)
      // An undo refused with "Press Stop first" is out of date once it is stopped.
      if (id === activeRef.current) setUndo(null)
      await refresh()
    } catch (err) {
      setNotice(describeError(err))
    }
  }, [refresh])
  const stop = useCallback(() => stopThread(activeRef.current), [stopThread])

  // Resolves to why it failed, or ''.
  const update = useCallback(
    async (id, patch) => {
      if (DEMO) return ''
      try {
        await updateTask(fetchImpl, id, patch)
        // An archived task leaves the screen with its row.
        if (patch.archived === true && activeRef.current === id) select(null)
        else await refresh()
        return ''
      } catch (err) {
        setNotice(describeError(err))
        return describeError(err)
      }
    },
    [refresh, select],
  )
  // One at a time, so one that is refused (still working) does not stop the others.
  // `held` are the tasks whose worktree holds uncommitted files: they stay until the person agrees (`force`). `failed` is
  // why another one was refused, or ''.
  const remove = useCallback(async (ids, force = false) => {
    if (DEMO) return { held: [], failed: '' }
    let failed
    const held = []
    for (const id of ids) {
      try {
        await deleteTask(fetchImpl, id, force)
        const { [id]: _gone, ...rest } = queuesRef.current
        setQueue(rest)
        if (activeRef.current === id) select(null)
      } catch (err) {
        if (err?.code === 'worktree-dirty') held.push({ id, message: err.message })
        else failed = err
      }
    }
    await refresh()
    if (failed) setNotice(describeError(failed))
    return { held, failed: failed ? describeError(failed) : '' }
  }, [refresh, select])
  // Fork opens the new task; Pin shows with the next poll. `index` is the message's place in the transcript.
  const mark = useCallback(async (change) => {
    const id = activeRef.current
    if (!id || DEMO) return
    try {
      setNotice('', id)
      await change(id)
    } catch (err) {
      if (lostServer(err)) refresh()
      else setNotice(describeError(err), id)
    }
  }, [refresh])
  const fork = useCallback((index) => mark(async (id) => select((await forkTask(fetchImpl, id, index)).id)), [mark, select])
  const pin = useCallback((index, on) => mark(async (id) => { await pinMessage(fetchImpl, id, index, on); wholeRef.current = true; await refresh() }), [mark, refresh])
  const fileDiff = useCallback((path) => (DEMO || !activeRef.current ? Promise.resolve('') : getDiff(fetchImpl, activeRef.current, path)), [])
  // Everything the branch changed, for the Changes tab. The demo page never asks the server.
  const branchChanges = useCallback(() => (DEMO ? Promise.resolve({ ok: false, reason: 'The demo has no repository to compare.' }) : getBranchChanges(fetchImpl, activeRef.current)), [])
  const branchDiff = useCallback((path) => (DEMO ? Promise.resolve({ path, note: '' }) : getBranchDiff(fetchImpl, path, activeRef.current)), [])

  const fileText = useCallback((path) => (DEMO ? Promise.resolve({ path, note: 'The demo has no files to read.' }) : getFileText(fetchImpl, path, activeRef.current)), [])

  const clearNotice = useCallback(() => setNotice(''), [])
  const clearRetry = useCallback((id) => setRetry((r) => { const { [id]: _gone, ...rest } = r; return rest }), [])
  const active = useMemo(() => tasks.find((t) => String(t.id) === activeId) ?? null, [tasks, activeId])
  const mode = lost ? 'ask' : activeId ? (active?.mode ?? 'ask') : newMode
  // A lost server leaves the old task list behind, so no row in it still runs or waits for the person.
  const sidebar = useMemo(() => sidebarTasks(tasks, activeId).map((t) => (lost ? { ...t, working: false, waiting: false } : t)), [tasks, activeId, lost, clock])
  const here = shown === activeId
  const said = here ? messages : NONE
  const flat = useMemo(() => transcriptRows(said), [said])
  const grouped = useMemo(() => groupSteps(flat), [flat])
  // A failed turn stays in the thread until the next send, not only in the composer line.
  const threadNotice = notices[activeId ?? ''] || ''
  const rows = useMemo(() => (threadNotice && threadNotice !== FAILED_TURN && here && !DEMO ? [...grouped, { role: 'notice', key: 'turn-error', text: threadNotice }] : grouped), [grouped, threadNotice, here])
  // A lost server leaves the old task list behind, so nothing in it counts as running.
  const working = !DEMO && lost === '' && active?.working === true
  const sending = flying.includes(activeId)
  const occupied = sending || (!DEMO && lost === '' && (active?.working === true || active?.canStop === true))
  const queue = activeId ? queues[activeId] : undefined
  const willQueue = !DEMO && activeId !== null && wouldQueue(queues, activeId, occupied)
  // The app was closed in the middle of a turn: offer to carry on, so the request is not typed again.
  const interrupted = !DEMO && here && !occupied && wasInterrupted(said)
  const parallel = useMemo(() => parallelRuns(flat, { live: working }), [flat, working])
  const otherRunning = useMemo(
    () => (lost ? [] : tasks.filter((t) => t.working && String(t.id) !== activeId).map((t) => ({ id: String(t.id), title: t.title || 'Untitled task', canStop: t.canStop === true, waiting: t.waiting === true }))),
    [tasks, activeId, lost],
  )
  // With the server gone, nobody can answer a request any more.
  const approvals = useMemo(() => approvalCards(here && !lost ? pending : NONE, Date.now()), [here, lost, pending, clock])
  const changesCard = useMemo(() => changeSummaryCard(here ? changes : null), [here, changes])
  const goal = useMemo(() => {
    // The goal's own token count is never set; the task's reported usage is the real number (ADR-145).
    const u = active?.usage
    const total = u ? u.input + u.output : 0
    return goalCard(active?.goal && total > 0 ? { ...active.goal, tokens: total } : active?.goal, active?.state, followUps(said), active?.failure, active?.asked)
  }, [active?.goal, active?.state, active?.usage, said])
  const doc = useMemo(
    () => (DEMO ? (activeId === DEMO_ACTIVE_ID ? { title: DEMO_DOC.title, sub: DEMO_DOC.sub, markdown: demoMarkdown(DEMO_DOC) } : null) : docFromMessages(active, said)),
    [activeId, active, said],
  )
  const branch = DEMO ? DEMO_BRANCH_CHIP : git?.branchLabel ?? ''
  const modelLabel = DEMO ? DEMO_COMPOSER.modelLabel : status.model
  // Memoized so consumers get the same object between unchanged renders. App.tsx assigns agent.onUndo on it;
  // that mutation is harmless because App re-assigns it on every render.
  return useMemo(
    () => ({
      demo: DEMO,
      tasks: sidebar,
      rawTasks: tasks,
      active,
      activeId,
      rows,
      working,
      parallel,
      otherRunning,
      approvals,
      changes: changesCard,
      goal,
      git,
      undo,
      doc,
      status,
      notice: lost || notices[activeId ?? ''] || '',
      lost: lost !== '',
      // The transcript of this task never arrived, and cannot now.
      unread: !here && lost !== '',
      fork,
      pin,
      retry,
      clearRetry,
      running: sending,
      occupied,
      queue,
      willQueue,
      interrupted,
      sendQueued,
      sendNow,
      removeQueued,
      mode,
      setMode,
      dropConfirm,
      confirming: confirming !== null,
      defaultMode,
      refreshStatus,
      effort,
      setEffort,
      branch,
      workIn,
      setWorkIn: pickWorkIn,
      openFolder: () => activeRef.current && openTaskFolder(fetchImpl, activeRef.current).catch((err) => setNotice(describeError(err), activeRef.current)),
      modelLabel,
      select,
      made,
      startTask,
      send,
      askUndo,
      undoNow,
      stop,
      stopThread,
      update,
      remove,
      fileDiff,
      branchChanges,
      branchDiff,
      fileText,
      clearNotice,
    }),
    [defaultMode, sidebar, tasks, active, activeId, rows, working, parallel, otherRunning, approvals, changesCard, goal, git, undo, doc, status, notices, lost, here, fork, pin, retry, clearRetry, sending, occupied, queue, willQueue, interrupted, sendQueued, removeQueued, mode, confirming, dropConfirm, setMode, refreshStatus, effort, branch, workIn, pickWorkIn, modelLabel, select, made, startTask, send, askUndo, undoNow, stop, stopThread, update, remove, fileDiff, branchChanges, branchDiff, fileText, clearNotice],
  )
}
