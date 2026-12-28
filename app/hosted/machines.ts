// One cloud machine per signed-in person (ADR-186), started through Fleet on the provider account the person connected there.
// D1 remembers which machine is whose. The machine's secret is worked out from the row, so no table holds it.
import { createHmac, randomBytes } from 'node:crypto'
import type { Fleet } from './fleet'

export interface Db { prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<{ meta: { changes: number } }>; first(): Promise<unknown> } } }
interface Row { login: string; nonce: string; pod: string | null; url: string | null; state: 'starting' | 'ready' | 'failed'; gone: number; error: string | null; at: number }
export interface MachineOpts { db: Db; fleet: Fleet; login: string; secret: string; later: (p: Promise<unknown>) => void; fetch?: typeof fetch; now?: () => number }

export const MACHINE_PATH = '/__hosted/machine'
const PORT = 8080
const STUCK_MS = 150_000
const CONSOLE = 'https://fleet.flisk.si/console'
const START = '.flisk-pod/start.sh', SECRET = '.flisk-pod/secret'

// Safe to run again: it leaves a door that answers alone. pod.ts deletes the secret file once it has read it.
export const START_SH = `set -e
cd "$HOME"
export PATH="$HOME/.bun/bin:$PATH"
if curl -s -o /dev/null -m 3 http://127.0.0.1:${PORT}/; then rm -f ${SECRET}; exit 0; fi
command -v bun >/dev/null || curl -fsSL https://bun.sh/install | bash >/dev/null 2>&1
[ -d flisk-code/.git ] || { rm -rf flisk-code; git clone -q --depth 1 https://github.com/flisk-sh/code flisk-code; }
cd flisk-code
bun install --production >/dev/null 2>&1
mkdir -p "$HOME/project"
[ -d "$HOME/project/.git" ] || git init -q "$HOME/project"
chmod 600 "$HOME/${SECRET}"
FLISK_POD_SECRET_FILE="$HOME/${SECRET}" setsid nohup bun app/hosted/pod.ts "$HOME/project" >"$HOME/.flisk-pod/log" 2>&1 </dev/null &
for i in $(seq 1 30); do curl -s -o /dev/null -m 2 http://127.0.0.1:${PORT}/ && exit 0; sleep 1; done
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

export function machineFor(o: MachineOpts) {
  const login = o.login.toLowerCase(), now = o.now ?? Date.now
  const sql = (text: string, ...v: unknown[]) => o.db.prepare(text).bind(...v)
  const secretOf = (r: Row) => createHmac('sha256', o.secret).update(`machine:${login}:${r.nonce}`).digest('hex')
  const read = async () => {
    await sql("CREATE TABLE IF NOT EXISTS machines (login TEXT PRIMARY KEY, nonce TEXT NOT NULL, pod TEXT, url TEXT, state TEXT NOT NULL, gone INTEGER NOT NULL DEFAULT 0, error TEXT, at INTEGER NOT NULL)").run()
    return (await sql('SELECT * FROM machines WHERE login = ?', login).first()) as Row | null
  }
  const failed = (error: string, gone = 0) => sql("UPDATE machines SET state = 'failed', error = ?, gone = ? WHERE login = ?", error, gone, login).run()

  // Creates the machine when there is none yet, then starts the app on it.
  async function setUp(r: Row): Promise<void> {
    try {
      let id = r.pod
      if (!id) {
        const made = await o.fleet.create()
        if (made.status !== 201 || typeof made.body.id !== 'string') return void (await failed(why(made)))
        id = made.body.id
        // Written down first, so that a machine is never running with nobody knowing.
        await sql('UPDATE machines SET pod = ? WHERE login = ?', id, login).run()
      }
      for (const [path, text] of [[START, START_SH], [SECRET, secretOf(r)]] as const) {
        const wrote = await o.fleet.write(id, `~/${path}`, text)
        if (wrote.status !== 200) return void (await failed(why(wrote), wrote.status === 410 ? 1 : 0))
      }
      const ran = await o.fleet.run(id, `sh ~/${START}`, 120)
      if (ran.status !== 200 || ran.body.exitCode !== 0) return void (await failed(why(ran), ran.status === 410 ? 1 : 0))
      const shared = await o.fleet.share(id, PORT)
      const url = String(shared.body.url ?? '')
      if (shared.status !== 200 || !url.startsWith('https://')) return void (await failed(why(shared), shared.status === 410 ? 1 : 0))
      await sql("UPDATE machines SET state = 'ready', url = ?, error = NULL, gone = 0 WHERE login = ?", new URL(url).origin, login).run()
    } catch (e) {
      console.error('machine set-up failed:', e instanceof Error ? e.message : e)
      await failed('Fleet could not be reached.')
    }
  }

  // Only one request gets to do it: the one whose UPDATE changed the row.
  async function again(r: Row): Promise<void> {
    const got = await sql("UPDATE machines SET state = 'starting', at = ?, error = NULL WHERE login = ? AND at = ? AND state = ?", now(), login, r.at, r.state).run()
    if (got.meta.changes === 1) o.later(setUp(r))
  }

  const starting = () => page(200, 'Starting your machine', '<p>This takes about half a minute. The page opens by itself.</p>', true)

  async function first(): Promise<Response> {
    const c = await o.fleet.connections()
    if (c.status !== 200) return page(502, 'Fleet did not answer', '<p>Try again in a minute.</p>')
    if (!Array.isArray(c.body.connections) || c.body.connections.length === 0) return page(200, 'Connect an account first', `<p>Your code runs on a cloud machine of your own, on an account that you connect once in Fleet.</p><p><a href="${CONSOLE}">Connect an account in Fleet</a>, then <a href="/">come back here</a>.</p>`)
    const r: Row = { login, nonce: randomBytes(16).toString('hex'), pod: null, url: null, state: 'starting', gone: 0, error: null, at: now() }
    const got = await sql("INSERT OR IGNORE INTO machines (login, nonce, state, at) VALUES (?, ?, 'starting', ?)", login, r.nonce, r.at).run()
    if (got.meta.changes === 1) o.later(setUp(r))
    return starting()
  }

  async function manage(req: Request, url: URL, r: Row | null): Promise<Response> {
    const action = req.method === 'POST' ? url.searchParams.get('do') : null
    if (action === 'retry' && r?.state === 'failed') {
      if (r.gone) await sql('UPDATE machines SET pod = NULL, url = NULL, gone = 0 WHERE login = ?', login).run()
      await again(r.gone ? { ...r, pod: null } : r)
      return home()
    }
    if (action === 'delete' && r) {
      if (r.state === 'starting' && now() - r.at < STUCK_MS) return page(409, 'Your machine is still starting', '<p>Delete it once it has started. <a href="/">Back</a></p>')
      const s = r.pod ? await o.fleet.stop(r.pod) : { status: 200, body: {} }
      if (s.status !== 200 && s.status !== 410) return page(502, 'Not deleted', `<p>${esc(why(s))}</p><p><a href="${MACHINE_PATH}">Try again</a></p>`)
      await sql('DELETE FROM machines WHERE login = ?', login).run()
      return page(200, 'Your machine is deleted', '<p>Its files are gone. <a href="/">Start a new one</a></p>')
    }
    const out = '<form method="post" action="/__hosted/logout"><button>Sign out</button></form>'
    if (!r) return page(200, 'Your machine', `<p>You have none yet. <a href="/">Start one</a></p>${out}`)
    return page(200, 'Your machine', `<p>Signed in as ${esc(o.login)}. <a href="/">Back to Flisk Code</a></p>${out}<p>Deleting the machine also deletes every file and task on it. Push your work first.</p>${button('delete', 'Delete my machine')}`)
  }

  return async function handle(req: Request, surface: 'app' | 'approvals'): Promise<Response> {
    const url = new URL(req.url)
    const r = await read()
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
    headers.set('x-flisk-pod-secret', secretOf(r))
    headers.set('x-flisk-surface', surface)
    const path = front ? '/index.html' : url.pathname
    const res = await (o.fetch ?? fetch)(r.url + path + url.search, { method: req.method, headers, body: req.method === 'GET' || req.method === 'HEAD' ? undefined : req.body, redirect: 'manual', duplex: 'half' } as RequestInit).catch(() => null)
    if (res?.headers.has('x-flisk-door')) return res
    // Something else answered: the provider, for a machine that sleeps, has ended or lost the app. Set-up finds out which.
    if (front) await again(r)
    return wait()
  }
}
