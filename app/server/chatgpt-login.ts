// "Continue with ChatGPT" (ADR-182): the person's own ChatGPT plan answers, under OpenAI's rules for open-source apps on the person's
// computer (developers.openai.com/siwc/token-sharing-open-source). Flisk Code registers itself during the first sign-in, so there is no
// client secret. Each token has its own 0600 file. Neither token is ever returned to the page.
import { createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { loadKey, writeSecret } from '../../packages/core/src/keystore'
import { InferenceError } from '../../packages/core/src/provider'
import { createLoopbackLogin, FAILED, sha256, type Attempt } from './loopback-login'

// OpenAI's own addresses, as https://auth.openai.com/.well-known/openid-configuration lists them (read 2026-12-26). They are fixed
// here, so nothing in an answer can send a token somewhere else.
const ISSUER = 'https://auth.openai.com'
const AUTHORIZE = `${ISSUER}/api/accounts/authorize`
const TOKEN = `${ISSUER}/api/accounts/oauth/token`
const REVOKE = `${ISSUER}/api/accounts/oauth/revoke`
const KEYS = `${ISSUER}/.well-known/jwks.json`
const RESOURCE = 'https://api.openai.com/v1'
const PLAN = 'chatgpt.tokens.use.direct'
const SCOPE = `openid profile email offline_access resource.invoke ${PLAN}`
const NO_PLAN = 'OpenAI did not accept the sign-in. The usual reason is a ChatGPT account without Plus or Pro. Sign in to the right account on chatgpt.com, then try again.'
const EARLY_MS = 5 * 60_000
const ENDED = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused'])

/** Not secret. `host` and `clientId` outlive a sign-out: OpenAI wants the same ones at the next sign-in from this computer. */
interface Account { host: string; clientId?: string; sub?: string; expires?: number }

/** Checks an ID token's signature against OpenAI's published keys, then who issued it, for whom, until when, and for which attempt. */
function readIdToken(token: string, keys: any[], want: { clientId: string; nonce: string }): { sub: string } {
  const [head, body, sig] = token.split('.')
  const json = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
  const { kid, alg } = json(head)
  const jwk = keys.find((k) => k.kid === kid)
  if (!jwk || alg !== 'RS256') throw new Error('unknown key')
  const key = createPublicKey({ key: jwk, format: 'jwk' })
  if (key.asymmetricKeyType !== 'rsa') throw new Error('wrong key type')
  if (!verify('sha256', Buffer.from(`${head}.${body}`), key, Buffer.from(sig, 'base64url'))) throw new Error('bad signature')
  const c = json(body)
  const right = { iss: c.iss === ISSUER, aud: [c.aud].flat().includes(want.clientId), nonce: c.nonce === want.nonce, exp: c.exp * 1000 > Date.now(), sub: typeof c.sub === 'string' }
  const wrong = Object.entries(right).filter(([, ok]) => !ok).map(([name]) => name)
  if (wrong.length) throw new Error(`wrong ${wrong.join(', ')}`)
  return { sub: c.sub }
}

export function createChatgptLogin(opts: { keyPath: string; refreshPath: string; accountPath: string; fetch?: typeof fetch; waitMs?: number; pollMs?: number
  /** The plan's models, asked before anything is saved, so that Cancel still works while OpenAI answers. */
  models?: (key: string) => Promise<string[]>
  onSignedIn?: (models: string[]) => void
  /** Why a sign-in failed, for the log. Never holds a token or a value that OpenAI sent, except a plain error code. */
  log?: (line: string) => void
}) {
  const send = (url: string, init: RequestInit = {}) => (opts.fetch ?? fetch)(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(20_000) })
  const postForm = (url: string, fields: Record<string, string>) => send(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() })
  const read = (path: string) => { try { return loadKey(path) } catch { return null } }
  const account = (): Account | null => { try { return JSON.parse(readFileSync(opts.accountPath, 'utf8')) as Account } catch { return null } }
  const saveAccount = (a: Account) => writeSecret(opts.accountPath, JSON.stringify(a))
  let nonce = ''
  // Many causes end in the same sentence, so it names the cause too: the person can say it, and the log has it.
  const failed = (why: string) => { opts.log?.(`ChatGPT sign-in failed: ${why}`); return `${FAILED} (${why})` }
  const codeOf = (v: unknown) => { const c = typeof v === 'string' ? v : (v as { code?: unknown } | null | undefined)?.code; return typeof c === 'string' && /^[a-z0-9_.-]{1,60}$/i.test(c) ? c : 'no error code' }

  const revoke = async (token: string, clientId: string) => {
    try { return (await postForm(REVOKE, { token, token_type_hint: 'refresh_token', client_id: clientId })).ok } catch { return false }
  }
  // `expires` goes last: a save that stops half way leaves the old one, so the token is renewed again.
  const keep = (a: Account, t: { access_token: string; refresh_token: string; expires_in: number }) => {
    writeSecret(opts.refreshPath, t.refresh_token)
    writeSecret(opts.keyPath, t.access_token)
    saveAccount({ ...a, expires: Date.now() + t.expires_in * 1000 })
  }
  const forget = () => {
    for (const f of [opts.keyPath, opts.refreshPath]) rmSync(f, { force: true })
    const a = account()
    if (a) saveAccount({ host: a.host, clientId: a.clientId })
  }

  const exchange = async (q: URLSearchParams, a: Attempt): Promise<string | null> => {
    const mine = nonce
    const before = account()!
    const clientId = q.get('client_id') ?? before.clientId
    if (!clientId || (before.clientId && clientId !== before.clientId)) return failed(clientId ? 'OpenAI answered for another app id' : 'OpenAI sent no app id')
    // OpenAI has registered this app now. A next try has to use the same id, also when the rest fails.
    saveAccount({ ...before, clientId })
    const res = await postForm(TOKEN, { grant_type: 'authorization_code', client_id: clientId, code: q.get('code')!, code_verifier: a.verifier, redirect_uri: a.redirect, resource: RESOURCE }).catch(() => null)
    if (!res) return failed('OpenAI could not be reached')
    const t = (await res.json().catch(() => null)) as { access_token?: string; refresh_token?: string; id_token?: string; expires_in?: number; scope?: string; error?: unknown } | null
    if (!res.ok) {
      const why = `OpenAI: ${res.status}, ${codeOf(t?.error)}`
      // Seen on 2026-12-26: for an account without a fitting plan OpenAI still sends a code, and then refuses it like this.
      return codeOf(t?.error) === 'invalid_grant' ? (failed(why), `${NO_PLAN} (${why})`) : failed(why)
    }
    if (!t?.access_token || !t.refresh_token || !t.id_token) return failed(`OpenAI sent no ${(['access_token', 'refresh_token', 'id_token'] as const).filter((k) => !t?.[k]).join(', ')}`)
    const drop = async (why: string) => { await revoke(t.refresh_token!, clientId); return why }
    let sub: string
    try {
      const { keys } = (await (await send(KEYS)).json()) as { keys: any[] }
      sub = readIdToken(t.id_token, keys, { clientId, nonce: mine }).sub
    } catch (e) {
      return drop(failed(`the identity check: ${/^(unknown key|bad signature|wrong [a-z, ]+)$/.exec((e as Error).message)?.[0] ?? 'unreadable'}`))
    }
    // Without a list of permissions everything that was asked for is granted (RFC 6749, section 5.1).
    if (!(t.scope ?? q.get('scope') ?? SCOPE).split(' ').includes(PLAN)) {
      opts.log?.('ChatGPT sign-in failed: no permission to use the plan')
      return drop('You signed in, but did not let Flisk Code use your ChatGPT plan. Press Continue with ChatGPT again and allow it.')
    }
    const models = (await opts.models?.(t.access_token).catch(() => [])) ?? []
    if (!a.live()) return drop(FAILED)
    const old = read(opts.refreshPath)
    try {
      keep({ host: before.host, clientId, sub }, { access_token: t.access_token, refresh_token: t.refresh_token, expires_in: Number(t.expires_in) || 3600 })
    } catch {
      return drop('Could not save the sign-in on this computer. Try again.')
    }
    if (old) void revoke(old, clientId)
    opts.onSignedIn?.(models)
    return null
  }

  const login = createLoopbackLogin({
    path: '/auth/callback',
    waitMs: opts.waitMs,
    async open(a) {
      let me = account()
      if (!me?.host) saveAccount((me = { host: `urn:uuid:${randomUUID()}` }))
      nonce = randomBytes(16).toString('base64url')
      const who = me.clientId ? { client_id: me.clientId } : { client_id: 'dynamic_agent_client', agent_name_hint: 'Flisk Code' }
      return { url: `${AUTHORIZE}?${new URLSearchParams({ ...who, ext_agent_host_id: me.host, response_type: 'code', redirect_uri: a.redirect, scope: SCOPE, resource: RESOURCE, state: a.state, nonce, code_challenge: a.challenge, code_challenge_method: 'S256' })}` }
    },
    answer: async (q, a) => (q.get('code') ? exchange(q, a) : q.get('error') === 'access_denied' ? 'Nothing was connected. If OpenAI said that you cannot continue with this plan, use a ChatGPT account with Plus or Pro.' : failed(`OpenAI: ${codeOf(q.get('error'))}`)),
  })

  // One refresh at a time: OpenAI replaces the refresh token with each use.
  let refreshing: Promise<string | null> | null = null
  const refresh = async (): Promise<string | null> => {
    const a = account()
    const old = read(opts.refreshPath)
    if (!a?.clientId || !old) return null
    const res = await postForm(TOKEN, { grant_type: 'refresh_token', client_id: a.clientId, refresh_token: old, resource: RESOURCE }).catch(() => { throw new InferenceError('network', 'ChatGPT sign-in not renewed') })
    const t = (await res.json().catch(() => null)) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: unknown } | null
    const code = typeof t?.error === 'string' ? t.error : (t?.error as { code?: string } | undefined)?.code
    // Another Flisk Code on this computer may have used this refresh token a moment ago and be saving the new one.
    if (code && ENDED.has(code)) for (let i = 0; i < 20 && read(opts.refreshPath) === old; i++) await Bun.sleep(opts.pollMs ?? 100)
    // Renewed there, signed out, or signed in again while the answer was on its way.
    if (read(opts.refreshPath) !== old) {
      if (res.ok && t?.refresh_token) void revoke(t.refresh_token, a.clientId)
      await Bun.sleep(opts.pollMs ?? 100) // the access token is written right after the refresh token
      return read(opts.keyPath)
    }
    if (res.ok && t?.access_token) {
      keep(a, { access_token: t.access_token, refresh_token: t.refresh_token ?? old, expires_in: Number(t.expires_in) || 3600 })
      return t.access_token
    }
    if (code && ENDED.has(code)) { forget(); return null }
    throw new InferenceError(res.status === 429 ? 'rate-limit' : 'server', 'ChatGPT sign-in not renewed', res.status)
  }

  return {
    ...login,
    /** The access token to send, renewed when it is about to end. null: not signed in, or the sign-in has ended. */
    async key(): Promise<string | null> {
      const now = read(opts.keyPath)
      const left = (account()?.expires ?? 0) - Date.now()
      if (now && left > EARLY_MS) return now
      try {
        return await (refreshing ??= refresh().finally(() => { refreshing = null }))
      } catch (e) {
        if (now && left > 0) return now
        throw e
      }
    },
    /** The usage account: the token changes every hour, the person does not. */
    usageAccount: () => ({ id: `chatgpt-${sha256(account()?.sub ?? '').toString('hex').slice(0, 16)}`, label: 'ChatGPT plan', kind: 'key' as const }),
    /** false: OpenAI did not answer, so the connection may still stand there. */
    async signOut(): Promise<boolean> {
      const [t, a] = [read(opts.refreshPath), account()]
      forget()
      return !t || !a?.clientId || (await revoke(t, a.clientId))
    },
  }
}
