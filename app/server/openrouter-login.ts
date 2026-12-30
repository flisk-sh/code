// "Continue with OpenRouter" (ADR-190): the person allows this app on openrouter.ai, which hands back an API key of their own
// (OAuth with PKCE, https://openrouter.ai/docs/guides/overview/auth/oauth). The browser part is loopback-login.ts.
import { saveKey } from '../../packages/core/src/keystore'
import { createLoopbackLogin, FAILED, type Attempt } from './loopback-login'

export function createOpenrouterLogin(opts: { keyPath: string; fetch?: typeof fetch; waitMs?: number; onSignedIn?: () => void }) {
  const exchange = async (code: string, a: Attempt): Promise<string | null> => {
    const res = await (opts.fetch ?? fetch)('https://openrouter.ai/api/v1/auth/keys', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, code_verifier: a.verifier, code_challenge_method: 'S256' }), redirect: 'error', signal: AbortSignal.timeout(20_000) }).catch(() => null)
    const key = ((await res?.json().catch(() => null)) as { key?: unknown } | null)?.key
    if (!res?.ok || typeof key !== 'string') return res ? `${FAILED} (OpenRouter: ${res.status})` : 'Could not reach openrouter.ai. Try again.'
    if (!a.live()) return FAILED
    try { saveKey(opts.keyPath, key) } catch { return 'Could not save the key on this computer. Try again.' }
    opts.onSignedIn?.()
    return null
  }
  return createLoopbackLogin({
    path: '/callback',
    waitMs: opts.waitMs,
    async open(a) {
      // The state rides in the callback address, so it comes back also from a service that does not echo it.
      const callback = `${a.redirect}?state=${a.state}`
      return { url: `https://openrouter.ai/auth?${new URLSearchParams({ callback_url: callback, code_challenge: a.challenge, code_challenge_method: 'S256', key_label: 'Flisk Code' })}` }
    },
    answer: async (q, a) => (q.get('code') ? exchange(q.get('code')!, a) : 'Nothing was connected.'),
  })
}
