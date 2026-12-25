// A key for one outside program on this computer, such as the flisk-code MCP, to drive tasks the way a person
// types them (ADR-153). It never reaches settings, keys, the terminal or Autopilot, and approvals live on another
// server it has no key for, so every write and command of its tasks waits for the person's card.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { writeAtomic } from '../../packages/core/src/journal'

const ROUTES: readonly [string, RegExp][] = [
  // Babysit (ADR-156): the key can read and propose watches; starting or removing one is the person's.
  // Factory (ADR-158): the same for runs. A proposed run starts nothing; planning it, the grant and Stop are the person's.
  ['GET', /^\/api\/(status|models|tasks|babysit|factory)$/],
  ['POST', /^\/api\/(tasks|babysit|factory)$/],
  ['GET', /^\/api\/tasks\/[\w-]{1,64}(\/messages)?$/],
  ['POST', /^\/api\/tasks\/[\w-]{1,64}\/(messages|stop)$/],
]
export interface ApiKey { url: string; token: string; pid?: number; project?: string }
/** The key files of the apps that run now, the one that started last at the end. A file a crash left is skipped. */
export function runningApis(dataDir: string): ApiKey[] {
  const folder = join(dataDir, 'agent-api')
  const found: { key: ApiKey; at: number }[] = []
  try {
    for (const name of readdirSync(folder)) {
      try {
        const key = JSON.parse(readFileSync(join(folder, name), 'utf8')) as ApiKey
        process.kill(key.pid!, 0)
        found.push({ key, at: statSync(join(folder, name)).mtimeMs })
      } catch { /* ended, or being written */ }
    }
  } catch { /* no app has started with --agent-api */ }
  return found.sort((a, b) => a.at - b.at).map((f) => f.key)
}

const deny = (why: string) => new Response(why, { status: 403, headers: { 'cache-control': 'no-store' } })

export function agentApi(dataDir: string, port: number, opts: { token?: string; project?: string } = {}) {
  const token = opts.token ?? randomBytes(32).toString('hex')
  // Every running app has a file of its own (ADR-172). The fixed name is for programs that know only that one: it holds
  // the app that started last, and goes back to another one when that app closes.
  const file = join(dataDir, 'agent-api.json')
  const folder = join(dataDir, 'agent-api')
  const own = join(folder, `${process.pid}-${port}.json`)
  const mine = JSON.stringify({ url: `http://127.0.0.1:${port}`, token, pid: process.pid, project: opts.project })
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  for (const path of [own, file]) writeAtomic(path, mine, 0o600)
  const key = Buffer.from(`Bearer ${token}`)
  return {
    file,
    /** null: not this key, the normal guard decides. A Response: refused. A Request: let it through as a person's. */
    check(req: Request, pathname: string): Request | Response | null {
      const got = Buffer.from(req.headers.get('authorization') ?? '')
      if (got.length !== key.length || !timingSafeEqual(got, key)) return null
      if (req.headers.get('host') !== `127.0.0.1:${port}`) return deny('bad host')
      // A web page always sends these; the program never does.
      if (req.headers.has('origin') || req.headers.has('sec-fetch-site') || req.headers.has('cookie')) return deny('not from a page')
      if (!ROUTES.some(([m, re]) => m === req.method && re.test(pathname))) return deny('the agent key may only create, read, message and stop tasks')
      return req
    },
    /** A POST from this key never chooses a mode, and a new task is always Co-pilot, so the person approves each change. */
    async copilot(req: Request): Promise<Request> {
      const { mode: _, ...body } = ((await req.clone().json().catch(() => ({}))) ?? {}) as Record<string, unknown>
      return new Request(req.url, { method: 'POST', headers: req.headers, body: JSON.stringify(new URL(req.url).pathname === '/api/tasks' ? { ...body, mode: 'ask' } : body) })
    },
    close: () => {
      rmSync(own, { force: true })
      try { if (readFileSync(file, 'utf8') !== mine) return } catch { return }
      const next = runningApis(dataDir).at(-1)
      if (next) writeAtomic(file, JSON.stringify(next), 0o600)
      else rmSync(file, { force: true })
    },
  }
}
