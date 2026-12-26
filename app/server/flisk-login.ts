// "Sign in with Flisk" (ADR-170): the person allows this app in their browser, and connectors.flisk.si hands back a Flisk AI key
// of their own. The browser part is loopback-login.ts.
// The key and the sign-out token go to 0600 files. Neither is ever returned to the page.
import { rmSync } from 'node:fs'
import { loadKey, saveKey } from '../../packages/core/src/keystore'
import { createLoopbackLogin, FAILED, sha256, type Attempt } from './loopback-login'

export const FLISK_AI_URL = 'https://inference.flisk.si'
const CONNECTORS = 'https://connectors.flisk.si'

const WHY: Record<string, string> = {
  access_denied: 'You pressed Cancel, or Flisk AI is not open to this account yet.',
  invalid_scope: 'Signing in is not available right now. You can paste a key instead.',
  key_limit: 'You have the most Flisk AI keys one person can have. Remove one at inference.flisk.si, then sign in again.',
}
/** The code this app and the page both show. The same function is in flisk-sh/connectors (worker/src/agents.js, ADR 0153). */
export function matchCode(challenge: string): string {
  const letters = 'BCDFGHJKLMNPQRSTVWXZ'
  const code = Array.from(sha256(`flisk-code:${challenge}`).subarray(0, 8), (b) => letters[b % letters.length]).join('')
  return `${code.slice(0, 4)}-${code.slice(4)}`
}

export function createFliskLogin(opts: { keyPath: string; tokenPath: string; fetch?: typeof fetch; waitMs?: number }) {
  const send = (path: string, init: RequestInit) => (opts.fetch ?? fetch)(CONNECTORS + path, { ...init, redirect: 'error', signal: AbortSignal.timeout(20_000) })
  const postForm = (path: string, fields: Record<string, string>) => send(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() })
  let clientId = ''

  const token = () => { try { return loadKey(opts.tokenPath) } catch { return null } }
  const revoke = async (t: string) => { try { return (await postForm('/agent/revoke', { token: t })).ok } catch { return false } }

  const exchange = async (code: string, a: Attempt): Promise<string | null> => {
    const res = await postForm('/agent/token', { grant_type: 'authorization_code', code, redirect_uri: a.redirect, client_id: clientId, code_verifier: a.verifier })
    const body = (await res.json().catch(() => null)) as { flisk_ai_key?: unknown; refresh_token?: unknown; error?: unknown } | null
    const [key, fresh] = [body?.flisk_ai_key, body?.refresh_token]
    if (!res.ok || typeof key !== 'string' || typeof fresh !== 'string') {
      if (res.ok && typeof fresh === 'string') await revoke(fresh)
      return WHY[String(body?.error)] ?? FAILED
    }
    // Stopped or started again while the answer was on its way: this key is not wanted.
    if (!a.live()) { await revoke(fresh); return FAILED }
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

  const login = createLoopbackLogin({
    path: '/callback',
    waitMs: opts.waitMs,
    async open(a) {
      try {
        const res = await send('/agent/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Flisk Code', redirect_uris: [a.redirect] }) })
        const id = String(((await res.json()) as { client_id?: unknown }).client_id ?? '')
        if (!res.ok || !id) throw new Error('register')
        if (a.live()) clientId = id
      } catch {
        throw new Error('Could not reach connectors.flisk.si. Check your connection, or paste a key instead.')
      }
      const query = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: a.redirect, code_challenge: a.challenge, code_challenge_method: 'S256', state: a.state, connectors: 'flisk-ai' })
      return { url: `${CONNECTORS}/agent/authorize?${query}`, code: matchCode(a.challenge) }
    },
    answer: async (q, a) => (q.get('code') ? exchange(q.get('code')!, a) : WHY[q.get('error') ?? ''] ?? FAILED),
  })

  return {
    ...login,
    signedIn: () => token() !== null,
    /** Ends the sign-in on the server, which also ends its key. false: the server did not answer, so the key may still work there. */
    async signOut(): Promise<boolean> {
      const t = token()
      rmSync(opts.tokenPath, { force: true })
      return t === null || (await revoke(t))
    },
  }
}
