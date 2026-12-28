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
    label: [i.title, i.pr && `#${i.pr}`, i.dropped ? 'dropped' : i.state === 'person' ? `needs you: ${i.why ?? ''}` : SAYS[i.state]].filter(Boolean).join(' · '),
    done: i.state === 'done' && !i.dropped,
    active: !['ready', 'done', 'person'].includes(i.state),
  }))

/** Items that start only after this one, through any number of steps: dropping it drops them. */
export const dependentsOf = (run, id) => {
  const out = new Set([id])
  for (let n = -1; n !== out.size; ) { n = out.size; for (const i of run.items) if (i.state !== 'done' && i.deps?.some((d) => out.has(d))) out.add(i.id) }
  return run.items.filter((i) => i.id !== id && out.has(i.id))
}

/** States Pause works in. */
export const canPause = (run) => !run.stopped && ['planning', 'asking', 'approval', 'running'].includes(run.state)

/** Tokens a run used, as "1.2M of 50M tokens used" once it has a cap, or ''. */
export const tokensUsed = (run) => {
  const n = run.tokensUsed ?? 0
  return n ? `${n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : n}${run.limits?.tokens ? ` of ${Number((run.limits.tokens / 1e6).toFixed(1))}M` : ''} tokens used` : ''
}

/** Whether a card of this run still needs an answer. One already answered is `decided` until Factory's next pass reads it. */
export const asksCard = (run) => (run.state === 'paused' && run.extend ? !!run.card : run.state === 'approval' ? !run.decided : run.items.some((i) => i.card))
const DECIDED = 'Your answer is in. Factory reads it by itself within a minute.'
const decided = (run) => !asksCard(run) && (run.state === 'approval' || (run.state === 'paused' && run.extend && run.decided) || run.items.some((i) => i.decided))

/** Where the card is: the Mac app's own window ('shortcut'), the page behind the button ('button'), or only the link in the terminal. */
export const where = (by) => `on the approvals page${by === 'button' ? '' : by === 'shortcut' || by === true ? ' (⇧⌘A)' : ' (the “approvals:” link in your terminal)'}`
const since = (run) => (run.waitingSince ? ` Waiting since ${new Date(run.waitingSince).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}.` : '')

/** The one thing a run waits on the person for, or ''. */
export const waitsOn = (run, native = false) =>
  run.state === 'stopped' || run.state === 'done' ? ''
    : decided(run) ? DECIDED
    : run.state === 'approval' ? `Factory waits for you: approve the plan ${where(native)}, or ask for changes there.${since(run)}`
    : run.state === 'asking' ? (run.questions?.length ? `Factory has a question. Your next message answers it.${since(run)}` : `Factory could not go on${run.why ? `: ${run.why.replace(/\.$/, '')}` : ''}. Your next message gives it more to go on, or press Stop.`)
      : asksCard(run) ? `Factory waits for you ${where(native)}.${run.state === 'paused' && run.why ? ` It is paused: ${run.why}` : ''}`
        : run.state === 'paused' ? `Factory is paused${run.why ? `: ${run.why}` : ''}.` : ''

/** A run that goes on or waits for the person, other than with a question: its thread takes no new goal. */
const HELD = ['planning', 'approval', 'running', 'paused']

/** Of those, the ones whose tasks take no message at all, whatever is picked: the server refuses it. A paused run lets go. */
const OWNED = ['planning', 'approval', 'running']

/** Where the next message goes. In the thread of an asking run it is the answer, whatever mode is picked. With a Factory
 * mode picked in the thread of another live run it goes nowhere ('held'): a project has one run at a time, so it could
 * only be refused as a second goal, and the person meant this run. A run still being planned keeps its mode picked, and
 * a goal sent meanwhile goes to the server, which says why it cannot start another. */
export const routeOf = (chosen, run, pending) =>
  run?.state === 'asking' ? 'answer' : chosen === 'chat' ? 'chat' : chosen ? (HELD.includes(run?.state) ? 'held' : 'goal') : pending ? 'goal' : OWNED.includes(run?.state) && !run.stopped ? 'held' : 'chat'

/** What a message typed to a live run gets instead of being sent. Typing never approves a plan (ADR-105). */
export const heldNote = (run, native = false) => {
  const page = where(native)
  const kept = 'Your message was not sent.'
  if (decided(run)) return `${DECIDED} ${kept}`
  if (run.state === 'approval') return `The plan waits for your approval: press Start the run ${page}. ${kept}`
  if (asksCard(run)) return `Factory waits for your decision ${page}. ${kept}`
  if (run.state === 'paused') return `Factory is paused${run.why ? `: ${run.why}` : ''}. Press Resume in the Progress list to go on. ${kept}`
  if (run.state === 'planning') return `Factory is writing the plan. No reply is needed until it asks or the plan is ready. ${kept}`
  return `Factory is working on this goal: ${run.items.filter((i) => i.state === 'done' && !i.dropped).length} of ${run.items.length} merged. No reply is needed. ${kept}`
}

/** The Factory mode the picker names, so it never names one the message will not go to. */
export const modeOf = (chosen, run, pending) =>
  ['answer', 'held'].includes(routeOf(chosen, run, pending)) ? run.mode : chosen === 'chat' ? null : chosen ?? pending?.mode ?? null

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
export const cannotTake = (route, message, run, native) =>
  route === 'chat' ? '' : route === 'held' ? heldNote(run, native)
    : message.length > TEXT_LIMIT ? `A Factory goal or answer is at most ${TEXT_LIMIT} characters. This one has ${message.length}.`
        : ''

/** The run that is still waiting for its plan to begin. Read from the list, so it survives a reload. */
export const pendingOf = (runs) => runs.find((r) => r.state === 'planning' && !r.planTask)

/** Every run still waiting for its plan to begin: Stop ends all of them, not one per press. */
export const pendingAll = (runs) => runs.filter((r) => r.state === 'planning' && !r.planTask)

const NAMES = { co: 'Co-Factory', auto: 'Auto-Factory' }

/** What the empty box says in a Factory mode: the message is a goal (or the answer to Factory's question), not a chat turn. */
export const placeholderFor = (route, mode, run) =>
  route === 'answer' ? (run && !questionsOf(run).length ? 'Say “go on” to try again, or what to change' : 'Answer Factory’s question') : route === 'held' ? 'This Factory run takes no message now' : route === 'goal' && NAMES[mode] ? `Describe a goal for ${NAMES[mode]}` : ''

/** The send button's name when the message is not a chat turn, else ''. */
export const sendLabelFor = (route) => (route === 'goal' ? 'Start Factory' : route === 'answer' ? 'Answer Factory' : '')

/** The composer reports a box of only spaces as empty, so the box's own text is asked: spaces typed, nothing to send. */
export const onlySpaces = (boxText, value) => value === '' && boxText.length > 0 && !boxText.trim()

/** Shown under the box in a Factory mode as the text nears the limit, or when only spaces were typed. */
export const goalHint = (route, text, size = text.length, blank = false) =>
  route === 'chat' || route === 'held' ? ''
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

/** The card above the composer for a list of questions (a Factory run's, or a chat message's ask block): what it asks,
 * which option is picked per question, and what Send may do. `picks` maps a question's index to its picked option;
 * `typed` is what the composer holds. null when nothing is asked. */
export const cardFrom = (questions, name, sendLabel, picks = {}, typed = '') => {
  const items = questions.map((x, i) => ({ ...x, picked: x.options.includes(picks[i]) ? picks[i] : null }))
  if (!items.length) return null
  const single = items.length === 1
  return {
    name,
    sendLabel,
    items,
    single,
    // A click on an option sends at once when there is only one question; with several it picks, and Send answers.
    clickSends: single,
    ready: items.every((x) => x.picked) || typed.trim() !== '',
  }
}

/** The card for an asking Factory run. */
export const cardOf = (run, picks = {}, typed = '') => cardFrom(questionsOf(run), 'Factory question', 'Answer Factory', picks, typed)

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
export const waitsOnCard = (run, card, native = false) => (card && run?.state === 'asking' ? (card.items?.some((x) => x.options.length > 0) ? 'Pick an answer or type your own.' : 'Type your answer.') : waitsOn(run, native))

/** Remove fenced blocks labelled `factory` whose body is a JSON object with a `key` (the plan data), and with `goalLine`
 * the trailing `GOAL:` protocol line. Everything else, including an unclosed fence, stays as it was. */
export const stripFactoryData = (text, { goalLine = false } = {}) => {
  const lines = String(text ?? '').split('\n')
  const out = []
  let changed = false
  let i = 0
  while (i < lines.length) {
    const open = /^ {0,3}(`{3,}|~{3,})[ \t]*factory[ \t]*$/i.exec(lines[i])
    if (open) {
      let end = -1
      for (let j = i + 1; j < lines.length && end < 0; j++) if (new RegExp(`^ {0,3}\\${open[1][0]}{${open[1].length},}[ \\t]*$`).test(lines[j])) end = j
      if (end > 0 && isFactoryData(lines.slice(i + 1, end).join('\n'))) { i = end + 1; changed = true; continue }
    }
    out.push(lines[i])
    i++
  }
  if (goalLine) {
    let last = out.length - 1
    while (last >= 0 && !out[last].trim()) last--
    // The same line the server reads as a turn's outcome (ADR-164): a sentence that only starts with "goal:" stays.
    if (last >= 0 && isGoalLine(out[last])) { out.length = last; changed = true }
  }
  return changed ? out.join('\n').replace(/\n{3,}/g, '\n\n').trim() : String(text ?? '')
}

// The same line the server reads as a turn's outcome (goal-line.ts), written out because this file takes no imports.
const isGoalLine = (line) => {
  const hit = /^[ \t>*_-]*GOAL:[ \t*_]*(?:done|not done|needs owner)(.*)$/i.exec(line)
  if (!hit) return false
  const rest = hit[1].replace(/^[ \t*_.]+/, '')
  return rest === '' || /^[-–—:]/.test(rest)
}

const isFactoryData = (body) => {
  try { const v = JSON.parse(body); return v !== null && typeof v === 'object' && !Array.isArray(v) && 'key' in v } catch { return false }
}

/** The thread's rows of any of a run's tasks (its plan, an item, a verifier) without what is meant for the app: the plan
 * data and the GOAL: line a reply ends with. An assistant message left empty is dropped. */
export const hideFactoryData = (rows) =>
  rows.flatMap((r) => {
    if (r.kind !== 'message' || r.role !== 'assistant' || typeof r.text !== 'string') return [r]
    const text = stripFactoryData(r.text, { goalLine: true })
    return text === r.text.trim() || text === r.text ? [r] : text ? [{ ...r, text }] : []
  })


// ---- The ask block of a chat task (ADR-168) ----

/** At most this many questions in one ask block, the same as the server's clamp for a Factory plan's questions. */
export const MAX_QUESTIONS = 4
export const QUESTION_LIMIT = 500

const oneLine = (v, max) => (typeof v === 'string' ? Array.from(v.replace(/\s+/g, ' ').trim()).slice(0, max).join('') : '')

/** One question as the server's Factory clamp reads it (app/server/factory/gates.ts, `question`): a string, or {q, options}. */
const askQuestion = (x) => {
  if (typeof x === 'string') { const q = x.trim().slice(0, QUESTION_LIMIT); return q ? { q, options: [] } : null }
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null
  const q = typeof x.q === 'string' ? x.q.trim().slice(0, QUESTION_LIMIT) : ''
  if (!q) return null
  const options = Array.isArray(x.options) ? [...new Set(x.options.slice(0, 40).map((n) => oneLine(n, OPTION_LIMIT)).filter(Boolean))].slice(0, MAX_OPTIONS) : []
  return { q, options }
}

/** The ask block a message ends with, or null. Only a CLOSED fence labelled `ask` that is the last thing in the message
 * (a GOAL: line may follow it: a model asked for both writes both) counts, and only when its body is a JSON object with a `questions` array holding at least one usable question. An
 * earlier ask fence, text after the closing fence, an unclosed fence or another label is not an ask: the message is
 * shown as it is. Returns the questions (clamped) and the text without the block. Never throws. */
export const parseAsk = (text) => {
  if (typeof text !== 'string') return null
  const lines = text.split('\n')
  let end = lines.length - 1
  while (end >= 0 && (!lines[end].trim() || isGoalLine(lines[end]))) end--
  const close = end > 1 ? /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(lines[end]) : null
  if (!close) return null
  let open = -1
  for (let i = end - 1; i >= 0 && open < 0; i--) {
    const fence = /^ {0,3}(`{3,}|~{3,})[ \t]*(.*?)[ \t]*$/.exec(lines[i])
    if (!fence) continue
    // The nearest fence line above the closing one is its opening; it must be the same kind, no longer, and say `ask`.
    if (fence[1][0] === close[1][0] && fence[1].length <= close[1].length && fence[2].toLowerCase() === 'ask') open = i
    else return null
  }
  if (open < 0) return null
  let data
  try { data = JSON.parse(lines.slice(open + 1, end).join('\n')) } catch { return null }
  if (data === null || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.questions)) return null
  const questions = data.questions.slice(0, MAX_QUESTIONS).map(askQuestion).filter(Boolean)
  if (!questions.length) return null
  return { questions, text: lines.slice(0, open).join('\n').trimEnd() }
}

/** The thread's rows without the ask block of an assistant message (it is for the card, not for reading): a message that
 * was only the block is dropped. An answer to a greeting or a plain question loses its GOAL: line too: there was no goal. Not used in a Factory-owned task, where the Factory card logic decides what is shown. */
export const hideAsk = (rows) => {
  let chat = false
  return rows.flatMap((r) => {
    if (r.kind === 'message' && r.role === 'user') chat = isChat(String(r.text ?? ''))
    if (r.kind !== 'message' || r.role !== 'assistant') return [r]
    const said = parseAsk(r.text)?.text ?? r.text
    const text = chat ? stripFactoryData(said, { goalLine: true }) : said
    return text === r.text ? [r] : text ? [{ ...r, text }] : []
  })
}

/** The card for the open chat task, or null: only the LATEST message of the thread, only when it is the assistant's and ends
 * with a valid ask block (so a later message of the person's, or of nobody, leaves nothing to answer), never while the
 * task runs a turn, and never in a task Factory owns (its own card, or none, speaks for it). */
export const askCardOf = (rows, { hidden = false } = {}, picks = {}, typed = '') => {
  if (hidden) return null
  const last = rows.findLast((r) => r.kind === 'message')
  const ask = last && last.role === 'assistant' ? parseAsk(last.text) : null
  return ask ? cardFrom(ask.questions, 'Question', 'Send answer', picks, typed) : null
}

/** What a click on Skills does: leave any page (which mounts the Composer) and open the skill menu at once. */
export const skillsClick = (_page) => ({ page: null, skillsOpen: true })
/** What a key does to the row it stands on in the open skill list. `word` is the /word at the caret, or null when the list was opened by a button. */
export const skillKey = ({ key, shiftKey }, item, word) => {
  if (key === 'Tab' && !word) return 'leave'
  if (!item || item.unavailable) return null
  const query = word?.query ?? ''
  if (key === 'Tab') return 'choose'
  return key === 'Enter' && !shiftKey && (item.command ? item.name === query : item.name.toLowerCase().includes(query)) ? 'choose' : null
}

const GREETING = /^(hi+|hey+|hello+|hallo|hoi|yo|good (morning|afternoon|evening)|привіт|thanks?|thank you|thx|ok(ay)?|yes|no|test(ing)?|ping|are you (there|ok|working)|how are you|who are you|what can you do)( (there|all|again|claude|flisk|flisk code|how are you|are you there))?$/i
const QUESTION = /^(what(?! if\b)|why|how(?! about\b)|where|who|when|which)\b[^\n]*\?$/i

/** Words that name nothing to build: a greeting or a plain question. In a Factory mode they get an answer in chat, not a plan. */
export const isChat = (text) => {
  const said = text.trim()
  return QUESTION.test(said) || GREETING.test(said.replace(/[\s,.!?]+/g, ' ').trim())
}

/** Whether a run waits for the person: its row in the task list says so. */
export const needsYou = (run) => !run.stopped && ((run.state === 'asking') || asksCard(run))

/** A goal sent while a run is live (a Factory mode picked in its thread) is queued, not refused. */
export const queuesGoal = (route, chosen) => route === 'held' && (chosen === 'co' || chosen === 'auto')

export const modeName = (mode) => (mode === 'auto' ? 'Auto-Factory' : 'Co-Factory')

/** The queued goals of a run as list rows: id for Remove, label with the mode each will run in. */
export const queueRows = (run) =>
  (Array.isArray(run?.queue) ? run.queue : []).map((q) => ({ id: q.id, label: `${q.goal.length > 80 ? `${q.goal.slice(0, 80)}…` : q.goal} · ${modeName(q.mode)}` }))
