// Scheduled routines (ADR-144): a saved prompt that starts a normal new task on a schedule, while Flisk Code is open.
// Kept in <dataDir>/routines.json. The timer lives in this process; nothing runs while the app is closed. A run that was
// missed meanwhile happens once when the app is opened again, never once per missed slot. Times are this computer's.
// A routine always starts its task in Co-pilot, so every change still waits for an approval card.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { readState, setAside, writeAtomic } from '../../packages/core/src/journal'
import { commandOf, startedAt } from './factory/engine'
import { MAX_MESSAGE_CHARS } from './routes-agent'

export type Schedule = { every: 'minutes'; interval: number } | { every: 'hour'; minute: number } | { every: 'day'; hour: number; minute: number } | { every: 'week'; weekday: number; hour: number; minute: number }

export interface Routine {
  id: string
  name: string
  prompt: string
  schedule: Schedule
  enabled: boolean
  /** The project folder it was made in; it only runs there. */
  project?: string
  createdAt: number
  /** The next slot is counted from here: creation, the last run, or when it was last turned on. */
  anchor: number
  lastRun?: number
  /** The task the last run made. */
  lastTask?: string
  /** Why the last run did not start or did not finish, in plain words. */
  lastError?: string
  /** Runs left out since the last one started, because its task had not ended. */
  skipped?: number
  lastSkipped?: number
}

interface Saved {
  routines: Routine[]
  /** Prompts (normalized by the page) the person asked not to be offered again. */
  dismissed: string[]
}

export const MAX_ROUTINES = 50
export const MAX_NAME_CHARS = 100
const MAX_DISMISSED = 100
const TICK_MS = 30_000
const MIN_INTERVAL = 5 // minutes: a run starts a whole task, so not faster than this
const MAX_INTERVAL = 12 * 60 // minutes: a longer one is daily or weekly, which keeps its time of day

const int = (v: unknown, lo: number, hi: number): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : null)

/** A schedule from untrusted input, or null. Only the fields of its kind are kept. */
export function parseSchedule(v: unknown): Schedule | null {
  const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>
  if (o.every === 'minutes') {
    const interval = int(o.interval, MIN_INTERVAL, MAX_INTERVAL)
    return interval === null ? null : { every: 'minutes', interval }
  }
  const minute = int(o.minute, 0, 59)
  if (minute === null) return null
  if (o.every === 'hour') return { every: 'hour', minute }
  const hour = int(o.hour, 0, 23)
  if (hour === null) return null
  if (o.every === 'day') return { every: 'day', hour, minute }
  const weekday = int(o.weekday, 0, 6)
  return o.every === 'week' && weekday !== null ? { every: 'week', weekday, hour, minute } : null
}

/** The first slot after `after` (ms), in this computer's time. Weekday 0 is Sunday. */
export function nextRun(s: Schedule, after: number): number {
  if (s.every === 'minutes') return after + s.interval * 60_000 // counted from the last run, never from the clock
  if (s.every === 'hour') {
    // Real minutes, not clock fields: when clocks change, no hour is left out or run twice.
    let t = Math.floor(after / 60_000) * 60_000 + 60_000
    while (new Date(t).getMinutes() !== s.minute) t += 60_000
    return t
  }
  // Each day is counted from the calendar, so a slot moved by a clock change does not move the next one.
  const d = new Date(after)
  const on = (add: number, hour = s.hour, minute = s.minute) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + add, hour, minute)
  let add = 0
  while (on(add).getTime() <= after || (s.every === 'week' && on(add, 12, 0).getDay() !== s.weekday)) add++
  return on(add).getTime()
}

const LOOP_LIMITS = 'A routine runs every 5 minutes to 12 hours, daily or weekly. Try /loop 30m, /loop 2h, /loop daily or /loop every monday, then the task.'
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const NAMED = `daily|hourly|weekly|every\\s+(?:minute|hour|day|week|weekday|${WEEKDAYS.join('|')})`
const COUNTED = '(?:every\\s+)?\\d{1,4}\\s*(?:minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w)'
const AT = '(?:\\s+at\\s+([01]?\\d|2[0-3]):([0-5]\\d))?'
const LOOP_FIRST = new RegExp(`^\\s*/loop\\s+(${NAMED}|${COUNTED})\\b${AT}[\\s,:;.-]*([\\s\\S]+)$`, 'i')
const LOOP_LAST = new RegExp(`^\\s*/loop\\s+([\\s\\S]+?)[\\s,;]+(${NAMED}|every\\s+${COUNTED})${AT}[\\s.]*$`, 'i')

/** `/loop 5m check CI`, `/loop every monday at 9:00 plan the week` or `/loop say hello every 2h`: a routine to make. Null when it names no
 *  interval and task; `refused` says why when a routine cannot hold the interval. Minutes below the shortest are raised to it (`raised`). */
export function parseLoop(text: string, at: number): { schedule: Schedule; prompt: string; raised: boolean } | { refused: string } | null {
  const first = LOOP_FIRST.exec(text)
  const hit = first ? { when: first[1]!, hour: first[2], minute: first[3], prompt: first[4]! } : ((m) => m && { when: m[2]!, hour: m[3], minute: m[4], prompt: m[1]! })(LOOP_LAST.exec(text))
  const prompt = hit?.prompt.trim()
  if (!hit || !prompt) return null
  const now = new Date(at)
  const time = { hour: Number(hit.hour ?? now.getHours()), minute: Number(hit.minute ?? now.getMinutes()) }
  const when = hit.when.toLowerCase().replace(/^every\s+/, '')
  const n = Number(/^\d+/.exec(when)?.[0] ?? 1)
  const weekday = WEEKDAYS.indexOf(when)
  const unit = when.replace(/^\d+\s*/, '')
  const made = (schedule: Schedule, raised = false) => ({ schedule, prompt, raised })
  if (n < 1 || when === 'weekday') return { refused: LOOP_LIMITS }
  if (weekday >= 0) return made({ every: 'week', weekday, ...time })
  const days = unit.startsWith('w') ? n * 7 : unit.startsWith('d') ? n : 0
  const minutes = days ? days * 1440 : unit.startsWith('h') ? n * 60 : n
  if (minutes === 1440) return made({ every: 'day', ...time })
  if (minutes === 7 * 1440) return made({ every: 'week', weekday: now.getDay(), ...time })
  if (hit.hour !== undefined || minutes > MAX_INTERVAL) return { refused: LOOP_LIMITS }
  if (minutes === 60) return made({ every: 'hour', minute: now.getMinutes() })
  return made({ every: 'minutes', interval: Math.max(minutes, MIN_INTERVAL) }, minutes < MIN_INTERVAL)
}

/** "every 2 hours", "every day at 09:00": what the model is told about a routine it just got. */
export function everyText(s: Schedule): string {
  if (s.every === 'minutes') return s.interval % 60 ? `every ${s.interval} minutes` : `every ${s.interval / 60} hours`
  if (s.every === 'hour') return 'every hour'
  return `every ${s.every === 'week' ? WEEKDAYS[s.weekday]!.replace(/^./, (c) => c.toUpperCase()) : 'day'} at ${String(s.hour).padStart(2, '0')}:${String(s.minute).padStart(2, '0')}`
}

function clean(v: unknown): Routine | null {
  const r = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>
  const schedule = parseSchedule(r.schedule)
  if (typeof r.id !== 'string' || !/^[\w-]{1,64}$/.test(r.id) || typeof r.name !== 'string' || typeof r.prompt !== 'string' || !schedule) return null
  if (typeof r.createdAt !== 'number' || typeof r.anchor !== 'number') return null
  return {
    id: r.id,
    name: r.name.slice(0, MAX_NAME_CHARS),
    prompt: r.prompt.slice(0, MAX_MESSAGE_CHARS),
    schedule,
    enabled: r.enabled === true,
    ...(typeof r.project === 'string' ? { project: r.project } : {}),
    createdAt: r.createdAt,
    anchor: r.anchor,
    ...(typeof r.lastRun === 'number' ? { lastRun: r.lastRun } : {}),
    ...(typeof r.lastTask === 'string' ? { lastTask: r.lastTask } : {}),
    ...(typeof r.lastError === 'string' ? { lastError: r.lastError.slice(0, 300) } : {}),
    ...(typeof r.skipped === 'number' && typeof r.lastSkipped === 'number' ? { skipped: r.skipped, lastSkipped: r.lastSkipped } : {}),
  }
}

function load(path: string): Saved {
  let dropped = false
  const got = readState(path, (raw: Partial<Saved> | null) => {
    if (!Array.isArray(raw?.routines)) return undefined
    const routines = raw.routines.map(clean).filter((r): r is Routine => r !== null)
    const dismissed = (Array.isArray(raw.dismissed) ? raw.dismissed : []).filter((k): k is string => typeof k === 'string').slice(0, MAX_DISMISSED)
    dropped = routines.length < raw.routines.length
    return { routines, dismissed }
  })
  // The next save leaves out what is no routine to this version, so the file as it was is kept.
  if (dropped) setAside(path)
  return got ?? { routines: [], dismissed: [] }
}

export interface RoutineDeps {
  dataDir: string
  /** Starts a normal new task for a routine and says how it began. The turn itself is not awaited by the timer. */
  fire: (r: Routine) => Promise<{ task?: string; error?: string; /** Settles when the turn ends; its error is kept as the last error. */ done?: Promise<{ error?: string }> }>
  /** The project this server works in. A routine made in another project waits for that one. */
  projectRoot?: string
  now?: () => number
  /** Run the timer. Off for a server started without saved threads, so a test never fires what is in a home folder. */
  timer?: boolean
  /** The tasks that wait for the person now. Asked only while a routine's task is at work. */
  waiting?: () => Promise<ReadonlySet<string>>
  /** Called on each tick once this process holds the lock: Babysit (ADR-156) shares the timer and the lock. */
  onTick?: () => void
}

const HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
const json = (v: unknown, status = 200) => Response.json(v, { status, headers: HEADERS })

export function createRoutines(deps: RoutineDeps) {
  const path = join(deps.dataDir, 'routines.json')
  const now = deps.now ?? Date.now
  const state = load(path)
  const running = new Set<string>()
  /** Tasks a routine made that have not ended (they can wait on an approval): the next run is skipped meanwhile. */
  const active = new Set<string>()
  // An unwritable folder is said, never thrown: the timer and the routes must keep running.
  const save = (): boolean => {
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      writeAtomic(path, JSON.stringify(state), 0o600)
      return true
    } catch {
      console.error(`could not save ${path}`)
      return false
    }
  }
  const saved = (res: Response) => (save() ? res : json({ error: 'Could not save routines: the folder is not writable.' }, 500))
  const elsewhere = (r: Routine) => !!r.project && !!deps.projectRoot && r.project !== deps.projectRoot
  const view = (r: Routine) => ({ ...r, nextRun: r.enabled ? nextRun(r.schedule, r.anchor) : null, running: running.has(r.id), active: active.has(r.id) })
  const find = (id: string) => state.routines.find((r) => r.id === id)

  async function start(r: Routine): Promise<void> {
    running.add(r.id)
    const at = now()
    r.lastRun = at
    r.anchor = at
    delete r.lastError
    delete r.skipped
    delete r.lastSkipped
    if (!r.project && deps.projectRoot) r.project = deps.projectRoot
    save()
    try {
      const out = await deps.fire(r)
      if (out.task) r.lastTask = out.task
      if (out.error) r.lastError = out.error
      else if (out.done) {
        active.add(r.id)
        void out.done.then((end) => end, () => ({ error: 'The task could not be sent.' })).then((end) => {
          active.delete(r.id)
          if (end.error && find(r.id)) { r.lastError = end.error; save() }
        })
      }
    } catch {
      r.lastError = 'The task could not be started.'
    } finally {
      running.delete(r.id)
      // The routine may have been deleted while it ran.
      if (find(r.id)) save()
    }
  }

  /** Starts what is due. Not awaited per routine: a long turn must not hold up the others. */
  function tick(): void {
    if (!acquire()) return
    deps.onTick?.()
    const at = now()
    let skipped = false
    for (const r of state.routines) {
      if (!r.enabled || running.has(r.id) || elsewhere(r) || nextRun(r.schedule, r.anchor) > at) continue
      if (!active.has(r.id)) { void start(r); continue }
      // Its last task has not ended: this run is left out, and the page says so.
      r.skipped = (r.skipped ?? 0) + 1
      r.lastSkipped = r.anchor = at
      skipped = true
    }
    if (skipped) save()
  }

  // One process per data folder runs the timer: a lock file holds its pid and start time, and an owner that is dead is taken over on a
  // later tick. A living pid with another start time is a new process that got the number of the one that held the lock.
  const lockPath = join(deps.dataDir, 'routines.lock')
  let holding = false
  /** The other process that holds the timer, for the Scheduled page. */
  let holder: number | undefined
  const alive = (pid: number, started: string) => {
    try { process.kill(pid, 0) } catch (e) { if ((e as { code?: string }).code !== 'EPERM') return false }
    const now = startedAt(pid)
    // A lock from before the start time was kept: only the program's name can tell.
    return started ? now === '' || now === started : commandOf(pid).includes('flisk')
  }
  const acquire = (): boolean => {
    if (holding) return true
    for (let i = 0; i < 2; i++) {
      try {
        mkdirSync(deps.dataDir, { recursive: true, mode: 0o700 })
        writeFileSync(lockPath, `${process.pid} ${startedAt(process.pid)}`, { flag: 'wx', mode: 0o600 })
        holding = true
        holder = undefined
        process.once('exit', () => { try { rmSync(lockPath) } catch { /* gone */ } })
        return true
      } catch {
        let owner = Number.NaN
        let started = ''
        try { const [pid, since] = readFileSync(lockPath, 'utf8').trim().split(' '); owner = Number(pid); started = since ?? '' } catch { /* vanished: retry */ }
        if (Number.isInteger(owner) && owner > 0 && owner !== process.pid && alive(owner, started)) {
          holder = owner
          return false
        }
        try { rmSync(lockPath) } catch { /* another process took it */ }
      }
    }
    return false
  }

  const timer = deps.timer ? setInterval(tick, TICK_MS) : null
  timer?.unref?.()
  if (deps.timer) queueMicrotask(tick)

  function read(body: Record<string, unknown>, into?: Routine): Routine | Response {
    const prompt = body.prompt === undefined ? into?.prompt : body.prompt
    if (typeof prompt !== 'string' || prompt.trim() === '') return json({ error: 'Write a prompt.' }, 400)
    if (prompt.length > MAX_MESSAGE_CHARS) return json({ error: `The prompt is too long: the limit is ${MAX_MESSAGE_CHARS} characters.` }, 400)
    const name = body.name === undefined ? into?.name ?? prompt.trim().slice(0, 60) : body.name
    if (typeof name !== 'string' || name.trim() === '' || name.length > MAX_NAME_CHARS) return json({ error: `The name can have 1 to ${MAX_NAME_CHARS} characters.` }, 400)
    const schedule = body.schedule === undefined && into ? into.schedule : parseSchedule(body.schedule)
    if (!schedule) return json({ error: 'A routine runs every 5 minutes to 12 hours, hourly, daily or weekly, at a valid time.' }, 400)
    if (body.enabled !== undefined && typeof body.enabled !== 'boolean') return json({ error: 'enabled must be true or false' }, 400)
    const at = now()
    const enabled = body.enabled ?? into?.enabled ?? true
    // Turning it on, or changing when it runs, counts the next slot from now.
    const restart = !into || (enabled && !into.enabled) || body.schedule !== undefined
    return { ...(into ?? { id: randomUUID(), createdAt: at, ...(deps.projectRoot ? { project: deps.projectRoot } : {}) }), name: name.trim(), prompt: prompt.trim(), schedule, enabled, anchor: restart ? at : into!.anchor } as Routine
  }

  /** Null for paths this does not own, so the caller can fall through. */
  async function handle(req: Request): Promise<Response | null> {
    const { pathname } = new URL(req.url)
    const one = /^\/api\/routines\/([^/]+?)(\/run)?$/.exec(pathname)
    if (pathname !== '/api/routines' && !one) return null
    try {
      if (pathname === '/api/routines') {
        // The page and its sidebar count show only this project's routines (ADR-144); one made before the field can run anywhere, so it stays.
        if (req.method === 'GET') {
          const waits = active.size ? await deps.waiting?.() : undefined
          return json({ routines: state.routines.filter((r) => !elsewhere(r)).map((r) => ({ ...view(r), ...(active.has(r.id) && r.lastTask && waits?.has(r.lastTask) ? { waiting: true } : {}) })), dismissed: state.dismissed, ...(holder ? { holder } : {}) })
        }
        if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405)
        if (state.routines.length >= MAX_ROUTINES) return json({ error: `At most ${MAX_ROUTINES} routines. Delete one first.` }, 409)
        const made = read((await body(req)) ?? {})
        if (made instanceof Response) return made
        state.routines.push(made)
        if (!save()) {
          state.routines.pop()
          return json({ error: 'Could not save routines: the folder is not writable.' }, 500)
        }
        return json(view(made), 201)
      }
      if (one![1] === 'dismiss' && !one![2]) {
        if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405)
        const key = (await body(req))?.key
        if (typeof key !== 'string' || key.trim() === '' || key.length > MAX_MESSAGE_CHARS) return json({ error: `key must be text of at most ${MAX_MESSAGE_CHARS} characters` }, 400)
        if (!state.dismissed.includes(key)) state.dismissed = [...state.dismissed, key].slice(-MAX_DISMISSED)
        return saved(json({ dismissed: state.dismissed }))
      }
      const r = find(one![1]!)
      if (!r) return json({ error: 'unknown routine' }, 404)
      if (one![2]) {
        if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405)
        if (running.has(r.id)) return json({ error: 'This routine is already starting a task.', code: 'busy' }, 409)
        if (active.has(r.id)) return json({ error: 'The task from the last run is still working. Wait for it to end.', code: 'busy' }, 409)
        if (elsewhere(r)) return json({ error: `This routine was made in ${basename(r.project!)}. Open that project to run it.`, code: 'elsewhere' }, 409)
        void start(r)
        return json(view(r), 202)
      }
      if (req.method === 'DELETE') {
        state.routines = state.routines.filter((x) => x.id !== r.id)
        return saved(json({ ok: true }))
      }
      if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405)
      const next = read((await body(req)) ?? {}, r)
      if (next instanceof Response) return next
      Object.assign(r, next)
      return saved(json(view(r)))
    } catch {
      return json({ error: 'bad request' }, 400)
    }
  }

  async function body(req: Request): Promise<Record<string, unknown> | null> {
    const v: unknown = await req.json()
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  }

  /** Makes a routine for a prompt unless one with the same prompt is already here (a skill that loops asks every run).
   *  `replace` is for a /loop the person typed: the routine takes the new schedule and is turned on. A reply never does that. */
  function ensure(prompt: string, schedule: Schedule, replace = false): { name: string; created: boolean; undo?: () => void } | null {
    const same = state.routines.find((r) => r.prompt === prompt.trim() && !elsewhere(r))
    if (same) {
      if (!replace) return { name: same.name, created: false }
      const before = { schedule: same.schedule, enabled: same.enabled, anchor: same.anchor }
      const undo = () => { Object.assign(same, before); save() }
      Object.assign(same, { schedule, enabled: true, anchor: now() })
      if (save()) return { name: same.name, created: false, undo }
      Object.assign(same, before)
      return null
    }
    if (state.routines.length >= MAX_ROUTINES || prompt.length > MAX_MESSAGE_CHARS) return null
    const at = now()
    const made: Routine = { id: randomUUID(), name: prompt.trim().slice(0, 60), prompt: prompt.trim(), schedule, enabled: true, createdAt: at, anchor: at, ...(deps.projectRoot ? { project: deps.projectRoot } : {}) }
    state.routines.push(made)
    if (save()) return { name: made.name, created: true, undo: () => { state.routines = state.routines.filter((r) => r !== made); save() } }
    state.routines.pop()
    return null
  }

  return { handle, tick, ensure, stop: () => timer && clearInterval(timer) }
}
