// "Sign in with Flisk" (ADR-170): the person allows this app in their browser, and connectors.flisk.si hands back a Flisk AI key
// of their own. Authorization code with PKCE; the answer comes to a one-time listener on 127.0.0.1, not to the app's own port.
// The key and the sign-out token go to 0600 files. Neither is ever returned to the page.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { rmSync } from 'node:fs'
import { loadKey, saveKey } from '../../packages/core/src/keystore'

export const FLISK_AI_URL = 'https://inference.flisk.si'
const CONNECTORS = 'https://connectors.flisk.si'
const WAIT_MS = 10 * 60_000

export type LoginState = { state: 'idle' | 'done' } | { state: 'waiting'; url: string; code: string } | { state: 'failed'; error: string }

const WHY: Record<string, string> = {
  access_denied: 'You pressed Cancel, or Flisk AI is not open to this account yet.',
  invalid_scope: 'Signing in is not available right now. You can paste a key instead.',
  key_limit: 'You have the most Flisk AI keys one person can have. Remove one at inference.flisk.si, then sign in again.',
}
const FAILED = 'The sign-in did not finish. Try again.'

const sha256 = (text: string) => createHash('sha256').update(text).digest()

/** The code this app and the page both show. The same function is in flisk-sh/connectors (worker/src/agents.js, ADR 0153). */
export function matchCode(challenge: string): string {
  const letters = 'BCDFGHJKLMNPQRSTVWXZ'
  const code = Array.from(sha256(`flisk-code:${challenge}`).subarray(0, 8), (b) => letters[b % letters.length]).join('')
  return `${code.slice(0, 4)}-${code.slice(4)}`
}

const same = (a: string, b: string) => timingSafeEqual(sha256(a), sha256(b))

const page = (text: string, status = 200) =>
  new Response(`<!doctype html><meta charset="utf-8"><title>Flisk Code</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem"><p>${text}</p>`, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" },
  })

export function createFliskLogin(opts: { keyPath: string; tokenPath: string; fetch?: typeof fetch; waitMs?: number }) {
  const send = (path: string, init: RequestInit) => (opts.fetch ?? fetch)(CONNECTORS + path, { ...init, redirect: 'error', signal: AbortSignal.timeout(20_000) })
  const postForm = (path: string, fields: Record<string, string>) => send(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() })
  let now: LoginState = { state: 'idle' }
  let stop: (() => void) | null = null
  let attempt = 0

  const token = () => { try { return loadKey(opts.tokenPath) } catch { return null } }
  const revoke = async (t: string) => { try { return (await postForm('/agent/revoke', { token: t })).ok } catch { return false } }

  const cancel = () => {
    attempt++
    stop?.()
    stop = null
    now = { state: 'idle' }
  }

  async function begin(): Promise<LoginState> {
    cancel()
    const mine = attempt
    const verifier = randomBytes(32).toString('base64url')
    const state = randomBytes(16).toString('base64url')
    const challenge = sha256(verifier).toString('base64url')
    let clientId = ''
    let redirect = ''
    let answered = false
    const finish = (s: LoginState) => {
      if (mine !== attempt) return
      now = s
      stop = null
      clearTimeout(timer)
      // Lets the page with the answer reach the browser first.
      setTimeout(() => server.stop(), 1000)
    }
    const exchange = async (code: string): Promise<string | null> => {
      const res = await postForm('/agent/token', { grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: clientId, code_verifier: verifier })
      const body = (await res.json().catch(() => null)) as { flisk_ai_key?: unknown; refresh_token?: unknown; error?: unknown } | null
      const [key, fresh] = [body?.flisk_ai_key, body?.refresh_token]
      if (!res.ok || typeof key !== 'string' || typeof fresh !== 'string') {
        if (res.ok && typeof fresh === 'string') await revoke(fresh)
        return WHY[String(body?.error)] ?? FAILED
      }
      // Stopped or started again while the answer was on its way: this key is not wanted.
      if (mine !== attempt) { await revoke(fresh); return FAILED }
      const old = token()
      try {
        saveKey(opts.tokenPath, fresh)
        saveKey(opts.keyPath, key)
      } catch {
        await revoke(fresh)
        return 'Could not save the key on this computer. Try again.'
      }
      if (old) void revoke(old)
      return null
    }
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        if (req.method !== 'GET' || url.pathname !== '/callback' || req.headers.get('host') !== `127.0.0.1:${server.port}`) return page('Not found.', 404)
        // Only the browser that got our address knows the state. Anything else changes nothing.
        if (answered || !same(url.searchParams.get('state') ?? '', state)) return page('This sign-in was already used or was not started here.', 400)
        answered = true
        const code = url.searchParams.get('code')
        const error = code ? await exchange(code).catch(() => FAILED) : WHY[url.searchParams.get('error') ?? ''] ?? FAILED
        finish(error ? { state: 'failed', error } : { state: 'done' })
        return page(error ?? 'You are signed in. You can close this page and go back to Flisk Code.', error ? 400 : 200)
      },
    })
    const timer = setTimeout(() => finish({ state: 'failed', error: 'Nobody answered in 10 minutes. Try again.' }), opts.waitMs ?? WAIT_MS)
    stop = () => { clearTimeout(timer); server.stop(true) }
    redirect = `http://127.0.0.1:${server.port}/callback`
    try {
      const res = await send('/agent/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Flisk Code', redirect_uris: [redirect] }) })
      clientId = String(((await res.json()) as { client_id?: unknown }).client_id ?? '')
      if (!res.ok || !clientId) throw new Error('register')
    } catch {
      finish({ state: 'failed', error: 'Could not reach connectors.flisk.si. Check your connection, or paste a key instead.' })
      return now
    }
    if (mine !== attempt) return now
    const query = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state, connectors: 'flisk-ai' })
    now = { state: 'waiting', url: `${CONNECTORS}/agent/authorize?${query}`, code: matchCode(challenge) }
    return now
  }

  return {
    begin,
    cancel,
    state: () => now,
    signedIn: () => token() !== null,
    /** Ends the sign-in on the server, which also ends its key. false: the server did not answer, so the key may still work there. */
    async signOut(): Promise<boolean> {
      const t = token()
      rmSync(opts.tokenPath, { force: true })
      return t === null || (await revoke(t))
    },
  }
}
