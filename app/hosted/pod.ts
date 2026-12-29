// Runs Flisk Code in a cloud machine (pod) for the browser version. The app keeps listening on loopback only, with its
// own Host, Origin and token checks (ADR-121); this door is the one thing the network reaches. It answers only requests
// that carry the pod secret, which the Worker adds after sign-in (worker.ts), and hands them to the app or to the
// approvals page. The secret comes from a file that is deleted once read, then through
// a pipe, so no command the agent runs finds it. Run: FLISK_POD_SECRET_FILE=... bun app/hosted/pod.ts <project folder>
import { readFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { bootRestore, bootSummary, defaultAppDataDir } from '../../packages/core/src/session-boot'
import { sameSecret } from '../server/guard'
import { start } from '../server/index'
import { RELAUNCH_LINE } from '../server/self-update'

type Side = { url: string; headers: Record<string, string> }
export interface PodOpts { secret: string; app: Side; approvals: Side & { key: string }; fetch?: typeof fetch }

const HOP = ['host', 'cookie', 'authorization', 'connection', 'content-length', 'x-flisk-pod-secret', 'x-flisk-surface', 'x-approval-nonce']

/** Tells the Worker that the door answered, and not the provider's own page for a machine that is away. */
const DOOR = 'x-flisk-door'

export function podDoor(o: PodOpts): (req: Request) => Promise<Response> {
  if (o.secret.length < 32) throw new Error('FLISK_POD_SECRET must be at least 32 characters')
  return async (req) => {
    if (!sameSecret(req.headers.get('x-flisk-pod-secret') ?? '', o.secret)) return new Response('not found', { status: 404 })
    const surface = req.headers.get('x-flisk-surface')
    if (surface !== 'app' && surface !== 'approvals') return new Response('not found', { status: 404 })
    const url = new URL(req.url)
    // The approvals page reads its key from the fragment (ADR-105). Only this origin, behind the sign-in, ever gets it.
    if (surface === 'approvals' && url.pathname === '/') return new Response(null, { status: 302, headers: { location: `/approvals.html#${o.approvals.key}`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', [DOOR]: '1' } })
    const side = surface === 'app' ? o.app : o.approvals
    const headers = new Headers(req.headers)
    const given = req.headers.get('x-approval-nonce')
    for (const h of HOP) headers.delete(h)
    if (surface === 'approvals' && given) headers.set('x-approval-nonce', given) // the page's own key, checked by the approvals server
    for (const [k, v] of Object.entries(side.headers)) headers.set(k, v)
    if (headers.has('origin')) headers.set('origin', side.url) // the Worker has compared it with the site's own origin
    const res = await (o.fetch ?? fetch)(side.url + url.pathname + url.search, { method: req.method, headers, body: req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.arrayBuffer(), redirect: 'manual', signal: req.signal })
    const out = new Headers(res.headers)
    out.set(DOOR, '1')
    for (const h of ['content-encoding', 'content-length', 'transfer-encoding', 'set-cookie']) out.delete(h)
    return new Response(res.body, { status: res.status, headers: out })
  }
}

/** The exit code that means: a newer main is installed, start me again. */
export const RESTART = 75

/** Runs the app until it ends for another reason than an update. The Mac app does the same for its own server (ADR-187). */
export async function keepRunning(run: () => Promise<number>): Promise<number> {
  for (;;) {
    const code = await run()
    if (code !== RESTART) return code
  }
}

function serve(secret: string) {
  console.log(bootSummary(bootRestore(defaultAppDataDir())))
  let ending = false
  const end = (code: number) => {
    if (ending) return
    ending = true
    server.stop(true)
    s.server.stop(true)
    void s.shutdown().finally(() => process.exit(code))
  }
  const s = start(0, { projectRoot: resolve(process.argv[2] ?? process.cwd()), keyPath: process.env.FLISK_KEY_FILE, keepThreads: true, announce: (line) => { if (line === RELAUNCH_LINE) end(RESTART) } })
  const door = podDoor({ secret, app: { url: s.url, headers: { authorization: `Bearer ${s.token}` } }, approvals: { url: s.approval.url, headers: {}, key: s.approval.secret } })
  // A turn stays open while a card waits for its answer.
  const server = Bun.serve({ hostname: '0.0.0.0', port: Number(process.env.PORT ?? 8080), idleTimeout: 0, fetch: door })
  process.once('SIGTERM', () => end(0)).once('SIGINT', () => end(0))
  console.log(`pod door on port ${server.port}`)
}

if (import.meta.main) {
  if (process.env.FLISK_POD_CHILD === '1') serve((await Bun.stdin.text()).trim())
  else {
    const file = process.env.FLISK_POD_SECRET_FILE ?? ''
    const secret = readFileSync(file, 'utf8').trim()
    rmSync(file)
    let child: ReturnType<typeof Bun.spawn> | undefined
    for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => child?.kill(sig))
    process.exit(await keepRunning(() => (child = Bun.spawn([process.execPath, import.meta.path, ...process.argv.slice(2)], { env: { ...process.env, FLISK_POD_CHILD: '1' }, stdio: [new Blob([secret]), 'inherit', 'inherit'] })).exited))
  }
}
