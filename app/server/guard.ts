// Loopback request guard (ADR-121 D1-D2): exact Host, exact Origin, Fetch-Metadata on mutations, per-launch token.
import { timingSafeEqual } from 'node:crypto'

export interface GuardOpts {
  port: number
  token: string
  /** True when the request carries a valid fc_session cookie (ADR-121 D3). */
  session?: (req: Request) => boolean
}

// Headers on every 403 so a denied response is never framed, cached or loaded under a looser policy.
const DENY_HEADERS = {
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'self'; script-src 'self'; img-src 'none'; connect-src 'self'; form-action 'none'; base-uri 'none'",
  'cache-control': 'no-store',
}
const deny = (body: string) => new Response(body, { status: 403, headers: DENY_HEADERS })

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const SAFE_FETCH_SITE = new Set(['same-origin', 'none'])

/** Compares two secrets without telling how much of them matched. The one copy for the app and the browser version. */
export function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

// Exact, case-sensitive matches: no trailing dot, no uppercase, no other name or port.
const hosts = (port: number) => [`127.0.0.1:${port}`, `localhost:${port}`]
const origins = (port: number) => [`http://127.0.0.1:${port}`, `http://localhost:${port}`]

export function guard(req: Request, o: GuardOpts): Response | null {
  const host = req.headers.get('host') ?? ''
  if (!hosts(o.port).includes(host)) return deny('bad host')
  const origin = req.headers.get('origin')
  if (MUTATING.has(req.method)) {
    if (origin === null) return deny('origin required')
    const site = req.headers.get('sec-fetch-site')
    if (site !== null && !SAFE_FETCH_SITE.has(site)) return deny('cross-site')
  }
  if (origin !== null && !origins(o.port).includes(origin)) return deny('bad origin')
  const auth = req.headers.get('authorization') ?? ''
  const bearerOk = auth.startsWith('Bearer ') && sameSecret(auth.slice(7), o.token)
  if (!bearerOk && o.session?.(req) !== true) return deny('no token')
  return null
}

// Host and Origin only, no token. Used for static UI files, which hold no secrets and which a browser
// navigation or <script> tag cannot send a bearer token for. API routes still go through guard().
export function publicGuard(req: Request, port: number): Response | null {
  if (!hosts(port).includes(req.headers.get('host') ?? '')) return deny('bad host')
  const origin = req.headers.get('origin')
  if (origin !== null && !origins(port).includes(origin)) return deny('bad origin')
  return null
}
