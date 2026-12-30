// One sign-in in the person's browser: authorization code with PKCE S256 and a random state. The answer comes to a one-time listener
// on 127.0.0.1, not to the app's own port (ADR-170). "Sign in with Flisk" and "Continue with ChatGPT" (ADR-182) both run on this.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

export type LoginState = { state: 'idle' | 'done' } | { state: 'waiting'; url: string; code?: string } | { state: 'failed'; error: string }
export const FAILED = 'The sign-in did not finish. Try again.'

export const sha256 = (text: string) => createHash('sha256').update(text).digest()
const same = (a: string, b: string) => timingSafeEqual(sha256(a), sha256(b))

const page = (text: string, status = 200) =>
  new Response(`<!doctype html><meta charset="utf-8"><title>Flisk Code</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem"><p>${text}</p>`, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" },
  })

export interface Attempt { redirect: string; verifier: string; challenge: string; state: string; /** False once this sign-in was stopped or started again. */ live: () => boolean }

export interface LoginSteps {
  /** The path of the address the browser comes back to. */
  path: string
  waitMs?: number
  /** The page to open, and the code it will show when it shows one. Throws an Error whose message the person may read. */
  open: (a: Attempt) => Promise<{ url: string; code?: string }>
  /** What the browser brought back. Returns null when signed in, else the sentence to show. */
  answer: (query: URLSearchParams, a: Attempt) => Promise<string | null>
}

export function createLoopbackLogin(steps: LoginSteps) {
  let now: LoginState = { state: 'idle' }
  let stop: (() => void) | null = null
  let attempt = 0

  const cancel = () => {
    attempt++
    stop?.()
    stop = null
    now = { state: 'idle' }
  }

  /** `next`: where the browser goes on to once the person is signed in, in place of our own page. */
  async function begin(next?: () => Promise<string | null>): Promise<LoginState> {
    cancel()
    const mine = attempt
    const verifier = randomBytes(32).toString('base64url')
    const state = randomBytes(16).toString('base64url')
    let answered = false
    const finish = (s: LoginState) => {
      if (mine !== attempt) return
      now = s
      stop = null
      clearTimeout(timer)
      // Lets the page with the answer reach the browser first.
      setTimeout(() => server.stop(), 1000)
    }
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req, self) {
        const url = new URL(req.url)
        if (req.method !== 'GET' || url.pathname !== steps.path || req.headers.get('host') !== `127.0.0.1:${server.port}`) return page('Not found.', 404)
        // Only the browser that got our address knows the state. Anything else changes nothing.
        if (answered || !same(url.searchParams.get('state') ?? '', state)) return page('This sign-in was already used or was not started here.', 400)
        answered = true
        self.timeout(req, 0) // the answer waits for several requests; Bun would close a quiet one after 10 seconds
        const error = await steps.answer(url.searchParams, me).catch(() => FAILED)
        const onward = error || !me.live() ? null : await next?.().catch(() => null)
        finish(error ? { state: 'failed', error } : { state: 'done' })
        if (onward) return new Response(null, { status: 302, headers: { location: onward, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } })
        return page(error ?? 'You are signed in. You can close this page and go back to Flisk Code.', error ? 400 : 200)
      },
    })
    const me: Attempt = { redirect: `http://127.0.0.1:${server.port}${steps.path}`, verifier, challenge: sha256(verifier).toString('base64url'), state, live: () => mine === attempt }
    const timer = setTimeout(() => finish({ state: 'failed', error: 'Nobody answered in 10 minutes. Try again.' }), steps.waitMs ?? 10 * 60_000)
    stop = () => { clearTimeout(timer); server.stop(true) }
    try {
      const opened = await steps.open(me)
      if (mine === attempt) now = { state: 'waiting', ...opened }
    } catch (e) {
      finish({ state: 'failed', error: (e as Error).message })
    }
    return now
  }

  return { begin, cancel, state: () => now }
}
