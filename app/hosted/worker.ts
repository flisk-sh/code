// The Worker behind code.flisk.si and code-approve.flisk.si (wrangler.toml). It lets in the logins on a list and passes
// each one on to a machine of their own (machines.ts), where pod.ts serves the app. Without the database binding it still
// uses the one shared pod of early December, which is the way back.
import { type Env, fleetFor } from './fleet'
import { createGateway } from './gateway'
import { type Db, machineFor } from './machines'

const plain = (status: number, text: string) => new Response(text, { status, headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' } })

export default {
  async fetch(req: Request, all: Env, ctx?: { waitUntil(p: Promise<unknown>): void }): Promise<Response> {
    const url = new URL(req.url)
    const env = all as Record<string, string | undefined>
    const approvals = url.host === env.FLISK_HOSTED_APPROVALS_HOST
    const logins = (env.FLISK_HOSTED_LOGINS ?? '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean)
    const gateway = createGateway({ ...env, FLISK_HOSTED_AUDIENCE: url.origin }, async (r, login) => {
      if (!logins.includes(login.toLowerCase())) return plain(403, `Flisk Code is not open to ${login} yet.`)
      if (all.MACHINES) return machineFor({ db: all.MACHINES as Db, fleet: fleetFor(all, login), login, secret: env.FLISK_HOSTED_SESSION_SECRET!, later: (p) => ctx?.waitUntil(p) })(r, approvals ? 'approvals' : 'app')
      if (!env.FLISK_POD_URL || !env.FLISK_POD_SECRET) return plain(503, 'No pod is connected yet.')
      const headers = new Headers(r.headers)
      headers.set('x-flisk-pod-secret', env.FLISK_POD_SECRET)
      headers.set('x-flisk-surface', approvals ? 'approvals' : 'app')
      const path = !approvals && url.pathname === '/' ? '/index.html' : url.pathname
      try {
        return await fetch(env.FLISK_POD_URL + path + url.search, { method: r.method, headers, body: r.method === 'GET' || r.method === 'HEAD' ? undefined : r.body, redirect: 'manual' })
      } catch {
        return plain(502, 'The pod did not answer. Try again in a minute.')
      }
    })
    return gateway.ok ? gateway.fetch(req) : plain(503, 'Sign-in is not set up.')
  },
}
