// One cloud machine per signed-in person (ADR-186), started through Fleet on the provider account the person connected there.
// A Durable Object for each person remembers their machine and sets it up, which can take longer than a page may wait.
// The machine's secret is worked out from what is stored, so it is never stored itself.
import { createHmac, randomBytes } from 'node:crypto'
import { type Env, type Fleet, fleetFor } from './fleet'

export interface Row { login: string; nonce: string; at: number; state: 'starting' | 'ready' | 'failed'; pod?: string; url?: string; error?: string; gone?: boolean }
export interface Store {
  read(): Promise<Row | null>
  /** Saves `row` and starts the set-up, unless another request was first: `from` is the `at` this one has seen (0: no machine). */
  claim(from: number, row: Row): Promise<boolean>
  clear(): Promise<void>
}
export interface MachineOpts { store: Store; fleet: Fleet; login: string; secret: string; fetch?: typeof fetch; now?: () => number }

export const MACHINE_PATH = '/__hosted/machine'
const PORT = 8080
const STUCK_MS = 240_000
const CONSOLE = 'https://fleet.flisk.si/console'
const START = '.flisk-pod/start.sh', SECRET = '.flisk-pod/secret'

// Safe to run again: it leaves our door alone when it answers with this secret, and says so when another program has the port.
// The secret reaches curl through a pipe, so no command line shows it. pod.ts deletes the file once it has read it.
export const START_SH = `set -e
cd "$HOME"
export PATH="$HOME/.bun/bin:$PATH"
S=$(cat ${SECRET})
door() { # 0: our door, 7: the port is free, 1: something else
  code=0
  got=$(printf 'header = "x-flisk-pod-secret: %s"\nheader = "x-flisk-surface: app"\n' "$S" | curl -s -o /dev/null -D - -m 5 -K - http://127.0.0.1:${PORT}/index.html) || code=$?
  if printf '%s' "$got" | grep -qi '^x-flisk-door:'; then return 0; fi
  [ "$code" = 7 ] && return 7
  return 1
}
code=0; door || code=$?
if [ "$code" != 7 ]; then
  rm -f ${SECRET}
  [ "$code" = 0 ] && exit 0
  echo "Another program on your machine uses port ${PORT}, which Flisk Code needs. Stop that program and try again, or delete the machine." >&2
  exit 1
fi
command -v bun >/dev/null || curl -fsSL https://bun.sh/install | bash >/dev/null 2>&1
[ -d flisk-code/.git ] || { rm -rf flisk-code; git clone -q --depth 1 https://github.com/flisk-sh/code flisk-code; }
cd flisk-code
bun install --production >/dev/null 2>&1
mkdir -p "$HOME/project"
[ -d "$HOME/project/.git" ] || git init -q "$HOME/project"
chmod 600 "$HOME/${SECRET}"
FLISK_POD_SECRET_FILE="$HOME/${SECRET}" setsid nohup bun app/hosted/pod.ts "$HOME/project" >"$HOME/.flisk-pod/log" 2>&1 </dev/null &
for i in $(seq 1 30); do door && exit 0; sleep 1; done
rm -f "$HOME/${SECRET}"
tail -5 "$HOME/.flisk-pod/log" >&2
exit 1
`

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const button = (action: string, label: string) => `<form method="post" action="${MACHINE_PATH}?do=${action}"><button>${label}</button></form>`
function page(status: number, title: string, body: string, refresh = false): Response {
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${refresh ? '<meta http-equiv="refresh" content="3;url=/">' : ''}<title>${title}: Flisk Code</title><style>body{font:16px/1.5 system-ui;max-width:34rem;margin:15vh auto;padding:0 1.5rem;background:#101010;color:#eee}a{color:#8ab4ff}button{font:inherit;padding:.5rem 1rem;cursor:pointer}</style><h1>${title}</h1>${body}</html>`
  return new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'", 'x-content-type-options': 'nosniff' } })
}
const home = () => new Response(null, { status: 303, headers: { location: '/', 'cache-control': 'no-store' } })
const why = (a: { status: number; body: Record<string, unknown> }) => String(a.body.stderr || a.body.error || `Fleet answered ${a.status}`).slice(0, 300)

const isGone = (a: { status: number }) => a.status === 410 || a.status === 404 // Fleet answers either for a machine that has ended
const secretOf = (r: Row, secret: string) => createHmac('sha256', secret).update(`machine:${r.login}:${r.nonce}`).digest('hex')

/** Creates the machine when there is none yet, then starts the app on it. `save` answers false when this set-up is no longer wanted. */
export async function setUp(r: Row, fleet: Fleet, secret: string, save: (change: Partial<Row>) => Promise<boolean>): Promise<void> {
  const failed = (a: { status: number; body: Record<string, unknown> }) => save({ state: 'failed', error: why(a), gone: isGone(a) })
  try {
    let id = r.pod
    if (!id) {
      const made = await fleet.create()
      if (made.status !== 201 || typeof made.body.id !== 'string') return void (await failed(made))
      id = made.body.id
      // Written down first, so that a machine is never running with nobody knowing.
      if (!(await save({ pod: id }))) return void (await fleet.stop(id))
    }
    for (const [path, text] of [[START, START_SH], [SECRET, secretOf(r, secret)]] as const) {
      const wrote = await fleet.write(id, `~/${path}`, text)
      if (wrote.status !== 200) return void (await failed(wrote))
    }
    const ran = await fleet.run(id, `sh ~/${START}`, 120)
    if (ran.status !== 200 || ran.body.exitCode !== 0) return void (await failed(ran))
    const shared = await fleet.share(id, PORT)
    const url = String(shared.body.url ?? '')
    if (shared.status !== 200 || !url.startsWith('https://')) return void (await failed(shared))
    await save({ state: 'ready', url: new URL(url).origin })
  } catch (e) {
    console.error('machine set-up failed:', e instanceof Error ? e.message : e)
    await save({ state: 'failed', error: 'Fleet could not be reached.' })
  }
}

interface Storage { get(key: string): Promise<unknown>; put(key: string, value: unknown): Promise<void>; deleteAll(): Promise<void>; setAlarm(at: number): Promise<void> }

/** The Durable Object: one for each person. Only the Worker can call it. */
export class Machine {
  constructor(private ctx: { storage: Storage }, private env: Env, private fleet: (login: string) => Fleet = (login) => fleetFor(env, login)) {}
  private read = async () => ((await this.ctx.storage.get('machine')) as Row | undefined) ?? null
  async fetch(req: Request): Promise<Response> {
    const { op, from, row } = (await req.json()) as { op: 'read' | 'claim' | 'clear'; from: number; row: Row }
    if (op === 'read') return Response.json(await this.read())
    if (op === 'clear') { await this.ctx.storage.deleteAll(); return Response.json(true) }
    if (((await this.read())?.at ?? 0) !== from) return Response.json(false)
    await this.ctx.storage.put('machine', row)
    await this.ctx.storage.setAlarm(Date.now())
    return Response.json(true)
  }
  async alarm(): Promise<void> {
    const row = await this.read()
    if (row?.state !== 'starting') return
    await setUp(row, this.fleet(row.login), String(this.env.FLISK_HOSTED_SESSION_SECRET), async (change) => {
      const cur = await this.read()
      if (cur?.at !== row.at) return false
      await this.ctx.storage.put('machine', { ...cur, ...change })
      return true
    })
  }
}

export interface Machines { idFromName(name: string): unknown; get(id: unknown): { fetch(req: Request): Promise<Response> } }
export function storeFor(all: Machines, login: string): Store {
  const ask = async (body: object) => (await all.get(all.idFromName(login.toLowerCase())).fetch(new Request('https://machine/', { method: 'POST', body: JSON.stringify(body) }))).json()
  return { read: () => ask({ op: 'read' }) as Promise<Row | null>, claim: (from, row) => ask({ op: 'claim', from, row }) as Promise<boolean>, clear: async () => void (await ask({ op: 'clear' })) }
}

export function machineFor(o: MachineOpts) {
  const login = o.login.toLowerCase(), now = o.now ?? Date.now
  // Of two requests at once, only one gets to do it.
  const again = (r: Row) => o.store.claim(r.at, { login, nonce: r.nonce, at: Math.max(now(), r.at + 1), state: 'starting', ...(r.gone ? {} : { pod: r.pod }) })

  const starting = () => page(200, 'Starting your machine', '<p>This takes about half a minute. The page opens by itself.</p>', true)

  async function first(): Promise<Response> {
    const c = await o.fleet.connections().catch(() => ({ status: 0, body: {} as Record<string, unknown> }))
    if (c.status !== 200) return page(502, 'Fleet did not answer', '<p>Try again in a minute.</p>')
    if (Object.keys(c.body.connections ?? {}).length === 0) return page(200, 'Connect an account first', `<p>Your code runs on a cloud machine of your own, on an account that you connect once in Fleet.</p><p><a href="${CONSOLE}">Connect an account in Fleet</a>, then <a href="/">come back here</a>.</p>`)
    await o.store.claim(0, { login, nonce: randomBytes(16).toString('hex'), at: now(), state: 'starting' })
    return starting()
  }

  async function manage(req: Request, url: URL, r: Row | null): Promise<Response> {
    const action = req.method === 'POST' ? url.searchParams.get('do') : null
    if (action === 'retry' && r?.state === 'failed') {
      await again(r)
      return home()
    }
    if (action === 'delete' && r) {
      if (r.state === 'starting' && now() - r.at < STUCK_MS) return page(409, 'Your machine is still starting', '<p>Delete it once it has started. <a href="/">Back</a></p>')
      const s = r.pod ? await o.fleet.stop(r.pod) : { status: 200, body: {} }
      if (s.status !== 200 && !isGone(s)) return page(502, 'Not deleted', `<p>${esc(why(s))}</p><p><a href="${MACHINE_PATH}">Try again</a></p>`)
      await o.store.clear()
      return page(200, 'Your machine is deleted', '<p>Its files are gone. <a href="/">Start a new one</a></p>')
    }
    const out = '<form method="post" action="/__hosted/logout"><button>Sign out</button></form>'
    if (!r) return page(200, 'Your machine', `<p>You have none yet. <a href="/">Start one</a></p>${out}`)
    return page(200, 'Your machine', `<p>Signed in as ${esc(o.login)}. <a href="/">Back to Flisk Code</a></p>${out}<p>Deleting the machine also deletes every file and task on it. Push your work first.</p>${button('delete', 'Delete my machine')}`)
  }

  return async function handle(req: Request, surface: 'app' | 'approvals'): Promise<Response> {
    const url = new URL(req.url)
    const r = await o.store.read()
    if (surface === 'app' && url.pathname === MACHINE_PATH) return manage(req, url, r)
    const front = surface === 'app' && req.method === 'GET' && url.pathname === '/'
    const wait = () => (front ? starting() : Response.json({ error: 'Your machine is starting. Try again in a moment.' }, { status: 503, headers: { 'cache-control': 'no-store' } }))
    if (!r) return front ? first() : wait()
    if (r.state === 'starting') {
      if (now() - r.at > STUCK_MS) await again(r)
      return wait()
    }
    if (r.state === 'failed') {
      if (!front) return wait()
      const [title, text, label] = r.gone ? ['Your machine has ended', 'Its files are gone. You can start a new, empty one.', 'Start a new machine'] : ['Your machine did not start', esc(r.error ?? ''), 'Try again']
      return page(200, title, `<p>${text}</p>${button('retry', label)}<p><a href="${MACHINE_PATH}">Your machine</a></p>`)
    }
    const headers = new Headers(req.headers)
    headers.set('x-flisk-pod-secret', secretOf(r, o.secret))
    headers.set('x-flisk-surface', surface)
    const path = front ? '/index.html' : url.pathname
    const res = await (o.fetch ?? fetch)(r.url + path + url.search, { method: req.method, headers, body: req.method === 'GET' || req.method === 'HEAD' ? undefined : req.body, redirect: 'manual', duplex: 'half' } as RequestInit).catch(() => null)
    if (res?.headers.has('x-flisk-door')) return res
    // Something else answered: the provider, for a machine that sleeps, has ended or lost the app. Set-up finds out which.
    if (front) await again(r)
    return wait()
  }
}
