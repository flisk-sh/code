// Scheduled routines on the page (ADR-144): repeat detection and plain-English labels. Pure: no DOM, no network,
// no clock (now is a parameter). The server owns the schedule math; this only says what it is.

export const MIN_REPEATS = 3
const MAX_NAME_CHARS = 100 // the same limit as app/server/routines.ts
const SIMILAR = 0.8
// A prompt this short ("continue", "thanks") is a reply, not a job that could run on its own.
const MIN_WORDS = 3

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
export const WEEKDAYS = DAYS.map((label, value) => ({ value: String(value), label }))

// Lower case, letters and digits only, one space between words. The same text in another case or with other
// punctuation gives the same string.
export function normalizePrompt(text) {
  return String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

// The words the person typed: what a message carries after the "Attached image/file" blocks (attach.ts) are cut off.
export const stripAttachments = (text) => String(text ?? '').split(/Attached (?:image|file): /)[0].trim()

// The tasks that count toward the repeat tip: not those a routine made "(scheduled)", nor the Factory's own "[factory: ...".
export const repeatTasks = (tasks) =>
  (tasks ?? []).filter((t) => {
    const title = String(t.title ?? '')
    return !title.endsWith('(scheduled)') && !title.startsWith('[factory:')
  })

// The prompt and name a converted task starts with: its first real user message, else the goal text. The name is cut to
// what the server takes: a task nobody named has its whole goal as its title.
export function draftOf(task, messages = []) {
  const first = messages.find((m) => m?.role === 'user' && stripAttachments(m.content) !== '')
  const prompt = stripAttachments(first?.content) || stripAttachments(task?.goal?.text) || stripAttachments(task?.title)
  return { name: stripAttachments(task?.title).slice(0, MAX_NAME_CHARS).trim() || prompt.slice(0, 60), prompt }
}

const words = (norm) => (norm === '' ? [] : norm.split(' '))

// `text` without the fenced blocks that `open` finds: from the line that opens one to the line that closes it with the
// same fence, or to the end when none does. `open` ends after the newline of the opening line and captures the fence in
// group 1. With `wholeLine`, a closing fence must end its line, and a block that never closes stays.
function dropFenced(text, open, wholeLine) {
  let out = ''
  let pos = 0
  for (;;) {
    open.lastIndex = pos
    const m = open.exec(text)
    if (!m) break
    const bodyAt = m.index + m[0].length
    const mark = `\n${m[1]}`
    let end = -1
    for (let at = text.indexOf(mark, bodyAt); at !== -1 && end < 0; at = text.indexOf(mark, at + 1)) {
      let e = at + mark.length
      while (text[e] === ' ' || text[e] === '\t') e++
      if (!wholeLine || e === text.length || text[e] === '\n') end = e
    }
    if (end < 0 && wholeLine) {
      out += text.slice(pos, bodyAt)
      pos = bodyAt
      continue
    }
    out += text.slice(pos, m.index)
    pos = end < 0 ? text.length : end
  }
  return out + text.slice(pos)
}

// The words the person typed: attachment markers ("Attached image: Screenshot ..."), attached file blocks and
// pasted fenced blocks are dropped, so two tasks that only share a screenshot name never look alike.
export function typedText(text) {
  return dropFenced(dropFenced(String(text ?? ''), /^Attached file: .*\n(?<![`~])(?=(`{3,}|~{3,}))\1[^\n]*\n/gm, true), /(?<![`~])(?=(`{3,}|~{3,}))\1[^\n]*\n/g, false)
    .replace(/^Attached (image|file): .*$/gm, '')
    .trim()
}

// Same normalized text, or at least 80% of the words in common (words shared / words in either).
// The hint shows only when nothing is going on: no turn running, no approval waiting.
export const hintIdle = (a) => !a.demo && !a.running && !a.active?.canStop && a.active?.state !== 'running' && !(a.approvals ?? []).some((x) => !x.expired)
// A quote that ends on a whole word, never a clipped fragment.
export function hintQuote(prompt, max = 90) {
  const t = String(prompt ?? '').replace(/\s+/g, ' ').trim()
  if (t.length <= max) return t
  const cut = t.slice(0, max)
  return `${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : max).replace(/[\s,.;:!?-]+$/, '')}...`
}

export function similar(a, b) {
  if (a === b) return true
  const x = new Set(words(a))
  const y = new Set(words(b))
  if (x.size === 0 || y.size === 0) return false
  let shared = 0
  for (const w of x) if (y.has(w)) shared++
  return shared / (x.size + y.size - shared) >= SIMILAR
}

// The prompt the person keeps asking, or null. `prompts` are the first messages of their tasks, oldest first.
// It stays quiet when the group was dismissed (any dismissed key that is similar) or a routine already has it.
// Returns { prompt: the latest wording, key: what to remember when dismissed, count }.
export function findRepeat(prompts, { dismissed = [], routines = [], min = MIN_REPEATS } = {}) {
  const groups = []
  prompts.forEach((raw, index) => {
    const text = typedText(raw)
    const norm = normalizePrompt(text)
    if (words(norm).length < MIN_WORDS) return
    const group = groups.find((g) => similar(g.key, norm))
    if (group) {
      group.count++
      group.last = index
      group.prompt = String(text).trim()
    } else {
      groups.push({ key: norm, count: 1, last: index, prompt: String(text).trim() })
    }
  })
  const known = [...dismissed, ...routines.map((r) => normalizePrompt(r.prompt))]
  const best = groups
    .filter((g) => g.count >= min && !known.some((k) => similar(g.key, k)))
    .sort((a, b) => b.count - a.count || b.last - a.last)[0]
  return best ? { prompt: best.prompt, key: best.key, count: best.count } : null
}

const pad = (n) => String(n).padStart(2, '0')

export function describeSchedule(s) {
  if (s?.every === 'minutes') return s.interval === 60 ? 'Every hour' : s.interval % 60 ? `Every ${s.interval} minutes` : `Every ${s.interval / 60} hours`
  if (s?.every === 'hour') return `Every hour at ${pad(s.minute)} minutes past`
  if (s?.every === 'day') return `Every day at ${pad(s.hour)}:${pad(s.minute)}`
  if (s?.every === 'week') return `Every ${DAYS[s.weekday] ?? 'week'} at ${pad(s.hour)}:${pad(s.minute)}`
  return ''
}

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

function span(ms) {
  if (ms < MINUTE) return 'less than a minute'
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)}m`
  if (ms < DAY) return `${Math.floor(ms / HOUR)}h`
  return `${Math.floor(ms / DAY)}d`
}

export const lastRunLabel = (ms, now) => (typeof ms !== 'number' ? 'Never run' : now - ms < MINUTE ? 'Ran just now' : `Ran ${span(now - ms)} ago`)

export function nextRunLabel(routine, now) {
  if (!routine.enabled) return 'Paused'
  if (typeof routine.nextRun !== 'number') return ''
  if (routine.waiting) return 'Next run waits for your answer'
  if (routine.active) return 'Next run waits for this task to end'
  return routine.nextRun <= now ? 'Due now' : `Next run in ${span(routine.nextRun - now)}`
}

// Runs left out while the last task had not ended, or ''.
export const skippedLabel = (r, now) => (r.skipped > 0 && typeof r.lastSkipped === 'number' ? `${r.skipped} run${r.skipped === 1 ? '' : 's'} skipped, ${now - r.lastSkipped < MINUTE ? 'the last just now' : `the last ${span(now - r.lastSkipped)} ago`}, because its task had not ended.` : '')

// What is wrong with a routine's name, or ''. An empty name is fine: the server takes one from the prompt.
export const nameProblem = (name) => (String(name).trim().length > MAX_NAME_CHARS ? `At most ${MAX_NAME_CHARS} characters. This is ${String(name).trim().length}.` : '')

// A schedule from the form fields, or null when a field is not a valid time. time is "HH:MM" (24 hours);
// for hourly it is the minute only.
export function buildSchedule({ every, weekday = '1', time = '' }) {
  const text = String(time).trim()
  if (every === 'minutes') return /^\d{1,3}$/.test(text) && Number(text) >= 5 && Number(text) <= 720 ? { every, interval: Number(text) } : null
  if (every === 'hour') return /^\d{1,2}$/.test(text) && Number(text) < 60 ? { every, minute: Number(text) } : null
  const m = /^(\d{1,2}):(\d{2})$/.exec(text)
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null
  const at = { hour: Number(m[1]), minute: Number(m[2]) }
  if (every === 'day') return { every, ...at }
  return every === 'week' && Number(weekday) >= 0 && Number(weekday) <= 6 ? { every, weekday: Number(weekday), ...at } : null
}

// The form fields for a saved schedule, so editing starts from what it is.
export function scheduleFields(s) {
  if (s?.every === 'minutes') return { every: 'minutes', weekday: '1', time: String(s.interval) }
  if (s?.every === 'hour') return { every: 'hour', weekday: '1', time: String(s.minute) }
  const time = s ? `${pad(s.hour)}:${pad(s.minute)}` : '09:00'
  return { every: s?.every ?? 'day', weekday: String(s?.weekday ?? 1), time }
}
