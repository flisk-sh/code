// "Continue with OpenCode" (ADR-190): the person approves this app on opencode.ai and picks a workspace there. It is OAuth's device
// flow, so nothing has to come back to this computer. The access token goes where a pasted OpenCode key would, the refresh token and
// the account to their own 0600 files. No token is ever returned to the page.
import { randomBytes } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { loadKey, saveKey, writeSecret } from '../../packages/core/src/keystore'
import { InferenceError } from '../../packages/core/src/provider'
import { FAILED, sha256, type LoginState } from './loopback-login'

const ORIGIN = 'https://opencode.ai'
const CONSOLE = `${ORIGIN}/console`
const CLIENT_ID = 'flisk-code'
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'
const EARLY_MS = 5 * 60_000

interface Account { sub?: string; expires: number }
interface Token { access_token?: string; refresh_token?: string; expires_in?: number; error?: unknown }

export function createOpencodeLogin(opts: { keyPath: string; refreshPath: string; accountPath: string; fetch?: typeof fetch; pollMs?: number
  /** The account's models, asked before the sign-in is said to be done. */
  models?: (key: string) => Promise<string[]>
  onSignedIn?: (models: string[]) => void
}) {
  const send = (path: string, init: RequestInit) => (opts.fetch ?? fetch)(CONSOLE + path, { ...init, redirect: 'error', signal: AbortSignal.timeout(20_000) })
  const post = async (path: string, fields: Record<string, string | boolean>) => {
    const res = await send(path, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': 'flisk-code' }, body: JSON.stringify({ client_id: CLIENT_ID, ...fields }) })
    return { status: res.status, ok: res.ok, body: (await res.json().catch(() => null)) as Record<string, unknown> | null }
  }
  const read = (path: string) => { try { return loadKey(path) } catch { return null } }
  const account = (): Account | null => { try { return JSON.parse(readFileSync(opts.accountPath, 'utf8')) as Account } catch { return null } }
  // `expires` goes last: a save that stops half way leaves the old one, so the token is renewed again.
  const keep = (t: Token, sub?: string) => {
    writeSecret(opts.refreshPath, t.refresh_token!)
    saveKey(opts.keyPath, t.access_token!)
    writeSecret(opts.accountPath, JSON.stringify({ sub, expires: Date.now() + (Number(t.expires_in) || 3600) * 1000 }))
  }
  const forget = (keyToo: boolean) => {
    for (const f of [opts.refreshPath, opts.accountPath, ...(keyToo ? [opts.keyPath] : [])]) rmSync(f, { force: true })
  }
  const revoke = async (token: string) => {
    try { return (await send('/auth/oauth/revoke', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token, token_type_hint: 'refresh_token', client_id: CLIENT_ID }).toString() })).ok } catch { return false }
  }

  let now: LoginState = { state: 'idle' }
  let attempt = 0
  const cancel = () => { attempt++; now = { state: 'idle' } }

  async function wait(mine: number, device: string, interval: number, until: number) {
    const fail = (error: string) => { if (mine === attempt) now = { state: 'failed', error } }
    while (mine === attempt && Date.now() < until) {
      await Bun.sleep(interval)
      if (mine !== attempt) return
      const res = await post('/auth/device/token', { grant_type: DEVICE_GRANT, device_code: device }).catch(() => null)
      if (!res || res.status >= 500 || res.status === 429) continue
      const t = (res.body ?? {}) as Token
      if (t.error === 'authorization_pending') continue
      if (t.error === 'slow_down') { interval += opts.pollMs ?? 5000; continue }
      if (t.error === 'access_denied') return fail('You said no on opencode.ai, so nothing was connected.')
      if (!t.access_token || !t.refresh_token) return fail(t.error === 'expired_token' ? 'The code ran out. Try again.' : FAILED)
      const models = (await opts.models?.(t.access_token).catch(() => [])) ?? []
      if (mine !== attempt) return void revoke(t.refresh_token)
      const user = await send('/api/user', { headers: { authorization: `Bearer ${t.access_token}`, accept: 'application/json' } }).then((r) => r.json() as Promise<{ id?: string }>).catch(() => null)
      if (mine !== attempt) return void revoke(t.refresh_token)
      const old = read(opts.refreshPath)
      try {
        keep(t, user?.id)
      } catch {
        void revoke(t.refresh_token)
        return fail('Could not save the sign-in on this computer. Try again.')
      }
      if (old) void revoke(old)
      opts.onSignedIn?.(models)
      now = { state: 'done' }
      return
    }
    fail('Nobody answered in time. Try again.')
  }

  async function begin(): Promise<LoginState> {
    cancel()
    const mine = attempt
    const res = await post('/auth/device/code', { supports_org_scope: true }).catch(() => null)
    const d = res?.ok ? (res.body as { device_code?: unknown; user_code?: unknown; verification_uri_complete?: unknown; verification_uri?: unknown; expires_in?: unknown; interval?: unknown } | null) : null
    const link = d && URL.parse(String(d.verification_uri_complete ?? d.verification_uri ?? ''), `${CONSOLE}/`)
    if (mine !== attempt) return now
    // The page to open is only ever on opencode.ai.
    if (!d || typeof d.device_code !== 'string' || typeof d.user_code !== 'string' || !link || link.origin !== ORIGIN) {
      return (now = { state: 'failed', error: res ? `OpenCode did not start the sign-in (${res.status}). Paste a key instead.` : 'Could not reach opencode.ai. Check your connection, or paste a key instead.' })
    }
    now = { state: 'waiting', url: link.href, code: d.user_code }
    const life = Math.min(Number(d.expires_in) || 600, 3600) * 1000
    void wait(mine, d.device_code, opts.pollMs ?? (Number(d.interval) || 5) * 1000, Date.now() + life).catch(() => { if (mine === attempt) now = { state: 'failed', error: FAILED } })
    return now
  }

  // One renewal at a time: each refresh token works once.
  let refreshing: Promise<string | null> | null = null
  const refresh = async (): Promise<string | null> => {
    const old = read(opts.refreshPath)
    if (!old) return null
    const res = await post('/auth/device/token', { grant_type: 'refresh_token', refresh_token: old }).catch(() => { throw new InferenceError('network', 'OpenCode sign-in not renewed') })
    const t = (res.body ?? {}) as Token
    // Renewed or signed out by another window while the answer was on its way.
    if (read(opts.refreshPath) !== old) return read(opts.keyPath)
    if (res.ok && t.access_token) {
      keep({ ...t, refresh_token: t.refresh_token ?? old }, account()?.sub)
      return t.access_token
    }
    if (t.error === 'invalid_grant') { forget(true); return null }
    throw new InferenceError(res.status === 429 ? 'rate-limit' : 'server', 'OpenCode sign-in not renewed', res.status)
  }

  const signedIn = () => read(opts.refreshPath) !== null
  return {
    begin,
    cancel,
    state: () => now,
    signedIn,
    /** The token or the pasted key to send, renewed when it is about to end. */
    async key(): Promise<string | null> {
      const token = loadKey(opts.keyPath)
      if (!signedIn()) return token
      const left = (account()?.expires ?? 0) - Date.now()
      if (token && left > EARLY_MS) return token
      try {
        return await (refreshing ??= refresh().finally(() => { refreshing = null }))
      } catch (e) {
        if (token && left > 0) return token
        throw e
      }
    },
    /** The usage account: the token changes, the person does not. */
    usageAccount: () => ({ id: `opencode-${sha256(account()?.sub ?? randomBytes(8).toString('hex')).toString('hex').slice(0, 16)}`, label: 'OpenCode account', kind: 'key' as const }),
    /** A pasted key takes the sign-in's place. false: OpenCode did not answer, so the connection may still stand there. */
    async signOut(keyToo = true): Promise<boolean> {
      const t = read(opts.refreshPath)
      forget(keyToo && t !== null)
      return !t || (await revoke(t))
    },
  }
}
