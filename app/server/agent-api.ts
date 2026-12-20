// A key for one outside program on this computer, such as the flisk-code MCP, to drive tasks the way a person
// types them (ADR-153). It never reaches settings, keys, the terminal or Autopilot, and approvals live on another
// server it has no key for, so every write and command of its tasks waits for the person's card.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const ROUTES: readonly [string, RegExp][] = [
  // Babysit (ADR-156): the key can read and propose watches; starting or removing one is the person's.
  // Factory (ADR-158): the same for runs. A proposed run starts nothing; planning it, the grant and Stop are the person's.
  ['GET', /^\/api\/(status|models|tasks|babysit|factory)$/],
  ['POST', /^\/api\/(tasks|babysit|factory)$/],
  ['GET', /^\/api\/tasks\/[\w-]{1,64}(\/messages)?$/],
  ['POST', /^\/api\/tasks\/[\w-]{1,64}\/(messages|stop)$/],
]
const deny = (why: string) => new Response(why, { status: 403, headers: { 'cache-control': 'no-store' } })

export function agentApi(dataDir: string, port: number, opts: { token?: string } = {}) {
  const token = opts.token ?? randomBytes(32).toString('hex')
  const file = join(dataDir, 'agent-api.json')
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  writeFileSync(file, JSON.stringify({ url: `http://127.0.0.1:${port}`, token }), { mode: 0o600 })
  chmodSync(file, 0o600)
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
    close: () => rmSync(file, { force: true }),
  }
}
