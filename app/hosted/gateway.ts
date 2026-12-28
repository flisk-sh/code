// The sign-in gate in front of the browser version on code.flisk.si (ADR-124, ADR-186): nobody reaches the app without
// a session, and the app never sees the session. Pure request handling; worker.ts supplies the settings and the pod.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { handleHandoff } from './handoff'
import { hostedLaunchGate } from './launch-gate'
import { handleLogout } from './logout'
import { readSession, SESSION_COOKIE } from './session'

export const HANDOFF_PATH = '/__hosted/handoff'
export const LOGOUT_PATH = '/__hosted/logout'
/** Ties the answer of the login site to the browser that asked for it. */
export const LOGIN_COOKIE = '__Host-hx_login'
const NONCE = /^[0-9a-f]{64}$/
const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
}

type Env = Record<string, string | undefined>
export type Gateway = { ok: true; fetch: (req: Request) => Promise<Response> } | { ok: false; reasons: string[] }

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const cookiesOf = (req: Request) => (req.headers.get('cookie') ?? '').split(';').map((c) => c.trim()).filter(Boolean)

function loginNonce(req: Request): string | null {
  const found = cookiesOf(req).filter((c) => c.startsWith(`${LOGIN_COOKIE}=`))
  const value = found.length === 1 ? found[0]!.slice(LOGIN_COOKIE.length + 1) : ''
  return NONCE.test(value) ? value : null
}

const sameNonce = (a: string | null, b: string | null) => a !== null && b !== null && NONCE.test(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b))

// The website's Worker finds the link in this page and shows it in a page of its own (website/worker.js).
function signInPage(req: Request, loginUrl: string, audience: string): Response {
  const nonce = loginNonce(req) ?? randomBytes(32).toString('hex')
  const back = `${audience}${HANDOFF_PATH}?s=${nonce}`
  const href = `${loginUrl.replace(/\/$/, '')}/start?post=1&return=${encodeURIComponent(back)}`
  const body = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Flisk Code: sign in</title><h1>Flisk Code</h1><p>Sign in to continue.</p><p><a href="${esc(href)}">Sign in with Flisk</a></p>`
  return new Response(body, { status: 401, headers: { ...HEADERS, 'set-cookie': `${LOGIN_COOKIE}=${nonce}; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Lax` } })
}

function withoutSession(req: Request): Request {
  const kept = cookiesOf(req).filter((c) => !c.startsWith(`${SESSION_COOKIE}=`) && !c.startsWith(`${LOGIN_COOKIE}=`))
  const headers = new Headers(req.headers)
  if (kept.length > 0) headers.set('cookie', kept.join('; '))
  else headers.delete('cookie')
  return new Request(req, { headers })
}

export function createGateway(env: Env, upstream: (req: Request, login: string) => Promise<Response>): Gateway {
  const gate = hostedLaunchGate(env)
  if (!gate.ok) return gate
  let audience: string
  try {
    const u = new URL(env.FLISK_HOSTED_AUDIENCE ?? '')
    if (u.protocol !== 'https:' && u.hostname !== 'localhost') return { ok: false, reasons: ['audience must be https'] }
    audience = u.origin
  } catch {
    return { ok: false, reasons: ['audience (FLISK_HOSTED_AUDIENCE) is not a valid origin'] }
  }
  const publicKey = env.FLISK_HOSTED_LOGIN_PUBLIC_KEY!
  const sessionSecret = env.FLISK_HOSTED_SESSION_SECRET!
  const loginUrl = env.FLISK_HOSTED_LOGIN_URL || 'https://login.flisk.si'
  return {
    ok: true,
    async fetch(req) {
      const url = new URL(req.url)
      if (url.pathname === HANDOFF_PATH) {
        if (req.method === 'POST' && !sameNonce(loginNonce(req), url.searchParams.get('s'))) return signInPage(req, loginUrl, audience)
        // The login page posts the form, and its no-referrer policy can make the browser send the origin as "null".
        const res = await handleHandoff(req, { audience, publicKey, sessionSecret, extraOrigins: [new URL(loginUrl).origin, 'null'] })
        if (res.status === 303) res.headers.append('set-cookie', `${LOGIN_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`)
        return res
      }
      if (url.pathname === LOGOUT_PATH) return handleLogout(req, audience)
      const session = readSession(req.headers.get('cookie'), sessionSecret)
      if (!session) return signInPage(req, loginUrl, audience)
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.get('origin') !== audience) return new Response('bad origin', { status: 403 })
      return upstream(withoutSession(req), session.login)
    },
  }
}
