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
  /** Why the last run did not start, in plain words. */
  lastError?: string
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

const int = (v: unknown, lo: number, hi: number): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : null)

/** A schedule from untrusted input, or null. Only the fields of its kind are kept. */
export function parseSchedule(v: unknown): Schedule | null {
  const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>
  if (o.every === 'minutes') {
    const interval = int(o.interval, MIN_INTERVAL, 59)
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
  const d = new Date(after)
  if (s.every === 'hour') {
    d.setMinutes(s.minute, 0, 0)
    if (d.getTime() <= after) d.setHours(d.getHours() + 1)
    return d.getTime()
  }
  d.setHours(s.hour, s.minute, 0, 0)
  if (s.every === 'week') d.setDate(d.getDate() + ((s.weekday - d.getDay() + 7) % 7))
  if (d.getTime() <= after) d.setDate(d.getDate() + (s.every === 'week' ? 7 : 1))
  return d.getTime()
}

const LOOP = /^\s*\/loop\s+(?:every\s+)?(\d{1,3})\s*(minutes?|mins?|m|hours?|hrs?|h)\b[\s,:;.-]*([\s\S]+)$/i

/** `/loop 5m check CI` or `/loop every 2 minutes, say hello`: a routine to make, or null for anything else.
 *  Minutes below the shortest a routine can run are raised to it (`raised`); an interval a routine cannot hold is null. */
export function parseLoop(text: string, at: number): { schedule: Schedule; prompt: string; raised: boolean } | null {
  const hit = LOOP.exec(text)
  if (!hit) return null
  const n = Number(hit[1])
  const prompt = hit[3]!.trim()
  if (!prompt || n < 1) return null
  if (/^h/i.test(hit[2]!)) return n === 1 ? { schedule: { every: 'hour', minute: new Date(at).getMinutes() }, prompt, raised: false } : null
  if (n > 59) return null
  return { schedule: { every: 'minutes', interval: Math.max(n, MIN_INTERVAL) }, prompt, raised: n < MIN_INTERVAL }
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
    for (const r of state.routines) if (r.enabled && !running.has(r.id) && !active.has(r.id) && !elsewhere(r) && nextRun(r.schedule, r.anchor) <= at) void start(r)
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
    if (typeof prompt !== 'string' || prompt.trim() === '') return json({ error: 'prompt must be text' }, 400)
    if (prompt.length > MAX_MESSAGE_CHARS) return json({ error: `prompt is too long (the limit is ${MAX_MESSAGE_CHARS} characters)` }, 400)
    const name = body.name === undefined ? into?.name ?? prompt.trim().slice(0, 60) : body.name
    if (typeof name !== 'string' || name.trim() === '' || name.length > MAX_NAME_CHARS) return json({ error: `name must be text of at most ${MAX_NAME_CHARS} characters` }, 400)
    const schedule = body.schedule === undefined && into ? into.schedule : parseSchedule(body.schedule)
    if (!schedule) return json({ error: 'schedule must be every 5 to 59 minutes, hourly, daily or weekly, with a valid time' }, 400)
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
        if (req.method === 'GET') return json({ routines: state.routines.filter((r) => !elsewhere(r)).map(view), dismissed: state.dismissed, ...(holder ? { holder } : {}) })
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
