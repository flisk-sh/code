// @ts-nocheck
// What a Factory run (ADR-158) looks like in a task: no imports, so it can be tested without a page.
/** The run a task belongs to: its planner, an item's owner or its verifier. */
export const runOfTask = (runs, id) =>
  id == null ? undefined : runs.find((r) => [r.planTask, ...r.items.flatMap((i) => [i.task, i.reviewTask])].some((t) => t && String(t) === String(id)))

const SAYS = { owning: 'working', proving: 'checking', pushing: 'publishing', checking: 'waiting for checks', verifying: 'in review', watching: 'merged, watching', person: 'needs you' }

/** A run's items as plan steps. */
export const stepsOf = (run) =>
  run.items.map((i) => ({
    id: i.id,
    label: [i.title, i.pr && `#${i.pr}`, i.state === 'person' ? `needs you: ${i.why ?? ''}` : SAYS[i.state]].filter(Boolean).join(' · '),
    done: i.state === 'done',
    active: !['ready', 'done', 'person'].includes(i.state),
  }))

/** The one thing a run waits on the person for, or ''. */
export const waitsOn = (run) =>
  run.state === 'stopped' || run.state === 'done' ? ''
    : run.state === 'approval' ? 'Factory waits for you: approve the plan.'
    : run.state === 'asking' ? (run.questions?.length ? 'Factory has a question. Your next message answers it.' : `Factory could not go on${run.why ? `: ${run.why}` : ''}. Your next message gives it more to go on, or press Stop.`)
      : run.items.some((i) => i.card) ? 'Factory waits for you on the approvals page.'
        : run.state === 'paused' ? `Factory is paused${run.why ? `: ${run.why}` : ''}.` : ''

/** Where the next message goes. A mode the person just picked wins over a run's waiting question. A run still being
 * planned keeps its mode picked, and a goal sent meanwhile goes to the server, which says why it cannot start another. */
export const routeOf = (chosen, run, pending) => (chosen === 'chat' ? (run?.state === 'asking' ? 'answer' : 'chat') : chosen ? 'goal' : run?.state === 'asking' ? 'answer' : pending ? 'goal' : 'chat')

/** The Factory mode the picker names, so it never names one the message will not go to. */
export const modeOf = (chosen, run, pending) => (chosen === 'chat' ? null : chosen) ?? (routeOf(chosen, run, pending) === 'answer' ? run.mode : chosen === 'chat' ? null : pending?.mode ?? null)

/** What a stopped Factory task offers next, or ''. */
export const stoppedNote = (run) => (run?.state === 'stopped' ? 'This run is stopped. Start a new run from a new task.' : '')

/** A stopped Factory task's transcript still ends with the generic "Send a message to continue": that is not what Factory offers. */
export const restateStopped = (rows, run) =>
  stoppedNote(run) ? rows.map((r) => (r.kind === 'message' && r.role !== 'user' && /Send a message to continue\.?/.test(r.text) ? { ...r, text: r.text.replace(/Send a message to continue\.?/, 'This Factory run is stopped; start a new run from a new task.') } : r)) : rows

/** What the server takes as a goal or an answer. */
export const TEXT_LIMIT = 2000

/** Only Babysit keeps watching for a length the person picks; Factory's runs have their own fixed limit. */
export const daysShown = (mode) => mode === 'babysit'

/** Why Factory cannot take this message whole, or ''. Nothing is dropped or cut without saying so. Images go with it. */
export const cannotTake = (route, message) =>
  route === 'chat' ? ''
    : message.length > TEXT_LIMIT ? `A Factory goal or answer is at most ${TEXT_LIMIT} characters. This one has ${message.length}.`
        : ''

/** The run that is still waiting for its plan to begin. Read from the list, so it survives a reload. */
export const pendingOf = (runs) => runs.find((r) => r.state === 'planning' && !r.planTask)

/** Every run still waiting for its plan to begin: Stop ends all of them, not one per press. */
export const pendingAll = (runs) => runs.filter((r) => r.state === 'planning' && !r.planTask)

const NAMES = { co: 'Co-Factory', auto: 'Auto-Factory' }

/** What the empty box says in a Factory mode: the message is a goal (or the answer to Factory's question), not a chat turn. */
export const placeholderFor = (route, mode) =>
  route === 'answer' ? 'Answer Factory’s question' : route === 'goal' && NAMES[mode] ? `Describe a goal for ${NAMES[mode]}` : ''

/** The send button's name when the message is not a chat turn, else ''. */
export const sendLabelFor = (route) => (route === 'goal' ? 'Start Factory' : route === 'answer' ? 'Answer Factory' : '')

/** The composer reports a box of only spaces as empty, so the box's own text is asked: spaces typed, nothing to send. */
export const onlySpaces = (boxText, value) => value === '' && boxText.length > 0 && !boxText.trim()

/** Shown under the box in a Factory mode as the text nears the limit, or when only spaces were typed. */
export const goalHint = (route, text, size = text.length, blank = false) =>
  route === 'chat' ? ''
    : blank || (text.length > 0 && !text.trim()) ? 'A goal needs words: spaces alone cannot be sent.'
      : size > TEXT_LIMIT ? `${size - TEXT_LIMIT} over the ${TEXT_LIMIT}-character limit of a Factory goal. Shorten it to send.`
        : size >= TEXT_LIMIT - 200 ? `${size} of ${TEXT_LIMIT} characters.` : ''

/** The Autopilot confirmation is only about Autopilot: a Factory mode does not use it. */
export const waitsOnAutopilot = (confirming, factoryMode) => confirming && !factoryMode

/** The row a key moves to in a list of `count` rows, or `at` when the key does not move. */
export const rovingNext = (key, at, count) =>
  key === 'ArrowDown' ? (at + 1) % count : key === 'ArrowUp' ? (at - 1 + count) % count : key === 'Home' ? 0 : key === 'End' ? count - 1 : at

/** Whether the side panel starts open: below this width it would leave the message box no room. */
export const PANEL_MIN_WINDOW = 900
export const panelStartsOpen = (windowWidth) => windowWidth >= PANEL_MIN_WINDOW

/** The sidebar row for a run that has no task yet: its goal, and what Factory is doing until the planning task appears. */
export const planningRow = (run) => run ? { label: `Factory: ${run.goal.replace(/\s+/g, ' ').slice(0, 60)}`, detail: 'Reading the repository to write a plan' } : null

