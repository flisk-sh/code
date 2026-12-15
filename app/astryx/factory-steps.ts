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


// ---- The question card (ADR-158, "Update: the question card") ----

/** Most options one question shows, and the longest one: the server holds the same limits, this is the second check. */
export const MAX_OPTIONS = 4
export const OPTION_LIMIT = 120

/** One question's options as shown: text only, trimmed, no empty, no repeat, none too long to be a short answer, at most 4. */
export const optionsOf = (list) => {
  const seen = new Set()
  const out = []
  for (const raw of Array.isArray(list) ? list : []) {
    const text = typeof raw === 'string' ? raw.trim() : ''
    if (!text || text.length > OPTION_LIMIT || seen.has(text)) continue
    seen.add(text)
    out.push(text)
    if (out.length === MAX_OPTIONS) break
  }
  return out
}

/** The questions of an asking run with their options, in order. `choices` may be missing (an older run), shorter or
 * longer than `questions`: option i belongs to question i and nothing else. A blank question is not shown. */
export const questionsOf = (run) =>
  (run?.state === 'asking' && Array.isArray(run.questions) ? run.questions : [])
    .map((q, i) => ({ q: typeof q === 'string' ? q.trim() : '', options: optionsOf(run.choices?.[i]) }))
    .filter((x) => x.q)

/** The card above the composer: what it asks, which option is picked per question, and what Send may do. `picks` maps a
 * question's index to its picked option; `typed` is what the composer holds. null when nothing is asked. */
export const cardOf = (run, picks = {}, typed = '') => {
  const items = questionsOf(run).map((x, i) => ({ ...x, picked: x.options.includes(picks[i]) ? picks[i] : null }))
  if (!items.length) return null
  const single = items.length === 1
  return {
    name: 'Factory question',
    items,
    single,
    // A click on an option sends at once when there is only one question; with several it picks, and Send answers.
    clickSends: single,
    ready: items.every((x) => x.picked) || typed.trim() !== '',
  }
}

/** Every way the person can answer this card: each option, and typing their own, which is always there. */
export const waysToAnswer = (card) => (card ? card.items.reduce((n, x) => n + x.options.length, 0) + 1 : 0)

/** The one message that answers the card. One question and a pick: the option itself. Several: "Q: ... A: ..." per
 * answered question, then the typed text on its own line when there is some. Only typed text: the text itself. */
export const answerMessage = (card, typed = '') => {
  const text = typed.trim()
  const answered = card ? card.items.filter((x) => x.picked) : []
  if (!answered.length) return text
  if (card.single && !text) return answered[0].picked
  const one = (s, n) => { const t = String(s).replace(/\s+/g, ' ').trim(); return t.length > n ? `${Array.from(t).slice(0, n - 1).join('')}…` : t }
  // A question is cut, not its answer: eight answered questions stay under the 2000-character limit of a message.
  const lines = answered.map((x) => `Q: ${one(x.q, 60)} A: ${one(x.picked, 120)}`)
  return (text ? [...lines, `A: ${text}`] : lines).join('\n')
}

/** The composer's words for an asking run: shorter when the card is on screen. */
export const waitsOnCard = (run, card) => (card && run?.state === 'asking' ? 'Pick an answer or type your own.' : waitsOn(run))

/** Remove fenced blocks labelled `factory` whose body is a JSON object with a `key` (the plan data), and with `goalLine`
 * the trailing `GOAL:` protocol line. Everything else, including an unclosed fence, stays as it was. */
export const stripFactoryData = (text, { goalLine = false } = {}) => {
  const lines = String(text ?? '').split('\n')
  const out = []
  let changed = false
  for (let i = 0; i < lines.length; i++) {
    const open = /^ {0,3}(`{3,}|~{3,})[ \t]*factory[ \t]*$/i.exec(lines[i])
    if (open) {
      let end = -1
      for (let j = i + 1; j < lines.length && end < 0; j++) if (new RegExp(`^ {0,3}\\${open[1][0]}{${open[1].length},}[ \\t]*$`).test(lines[j])) end = j
      if (end > 0 && isFactoryData(lines.slice(i + 1, end).join('\n'))) { i = end; changed = true; continue }
    }
    out.push(lines[i])
  }
  if (goalLine) {
    let last = out.length - 1
    while (last >= 0 && !out[last].trim()) last--
    // The same line the server reads as a turn's outcome (ADR-164): a sentence that only starts with "goal:" stays.
    if (last >= 0 && /^[ \t>*_-]*GOAL:[ \t*_]*(done|not done|needs owner)[ \t*_.]*(?:[-–—:]+[ \t*_]*(.*))?$/i.test(out[last])) { out.length = last; changed = true }
  }
  return changed ? out.join('\n').replace(/\n{3,}/g, '\n\n').trim() : String(text ?? '')
}

const isFactoryData = (body) => {
  try { const v = JSON.parse(body); return v !== null && typeof v === 'object' && !Array.isArray(v) && 'key' in v } catch { return false }
}

/** The thread's rows without the plan data of a Factory task: an assistant message left empty is dropped.
 * `planning` is true in the run's own planning task, where the GOAL: line is protocol too. */
export const hideFactoryData = (rows, planning = false) =>
  rows.flatMap((r) => {
    if (r.kind !== 'message' || r.role !== 'assistant' || typeof r.text !== 'string') return [r]
    const text = stripFactoryData(r.text, { goalLine: planning })
    return text === r.text.trim() || text === r.text ? [r] : text ? [{ ...r, text }] : []
  })
