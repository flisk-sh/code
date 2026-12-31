// The person's AI accounts at OpenRouter, OpenCode and others (ADR-190). Flisk Inference runs each sign-in and keeps the login; this app
// asks it which providers there are, opens its page in the browser, and sends the calls there with the Flisk key. No login of a provider
// ever reaches this computer. The file holds names and states only, so that the app knows its providers without a connection.
import { InferenceError } from '../../packages/core/src/provider'
import { readState } from '../../packages/core/src/journal'
import { writeSecret } from '../../packages/core/src/keystore'
import { FLISK_AI_URL } from './flisk-login'
import { FAILED, type LoginState } from './loopback-login'

export interface AiAccount { provider: string; name: string; signIn: boolean; connected: boolean; since?: string; note?: string }
interface Listed extends AiAccount { state: string; connect: string }

const ID = /^[a-z][a-z-]{1,30}$/
const TRY_MS = 10 * 60_000
export const NO_ANSWER = 'Flisk Inference (inference.flisk.si) did not answer. Check your connection and try again.'

/** One provider of the answer, or null when it is not in the shape this version knows. */
function listed(v: unknown): Listed | null {
  const r = (v ?? {}) as Record<string, unknown>
  if (typeof r.provider !== 'string' || !ID.test(r.provider) || typeof r.name !== 'string' || !r.name) return null
  // The page to open is only ever Inference's own.
  const connect = URL.parse(String(r.connect))
  if (connect?.origin !== FLISK_AI_URL) return null
  return { provider: r.provider, name: r.name.slice(0, 40), signIn: r.sign_in === true, connected: r.connected === true, state: String(r.state), connect: connect.href, ...(typeof r.since === 'string' ? { since: r.since } : {}), ...(typeof r.note === 'string' ? { note: r.note.slice(0, 200) } : {}) }
}

/** The list as it was last seen, for before Inference answers. */
export const readAccounts = (path: string): AiAccount[] =>
  readState(path, (v) => (Array.isArray(v) ? (v as AiAccount[]).filter((r) => r && typeof r.provider === 'string' && ID.test(r.provider) && typeof r.name === 'string') : undefined)) ?? []

export function createAiAccounts(opts: {
  path: string
  /** The Flisk key, or null when nobody is signed in to Flisk. */
  key: () => string | null
  /** "Sign in with Flisk", which goes first when there is no key. The browser goes on to the address that `next` gives. */
  flisk: { begin: (next: () => Promise<string | null>) => Promise<LoginState>; cancel: () => void; state: () => LoginState }
  fetch?: typeof fetch
  pollMs?: number
  onList?: (rows: AiAccount[]) => void
  onConnected?: (id: string) => Promise<void>
}) {
  let rows = readAccounts(opts.path)

  const send = (path: string, method = 'GET', body?: string) => (opts.fetch ?? fetch)(`${FLISK_AI_URL}/v1/ai-accounts${path}`, { method, body, headers: { authorization: `Bearer ${opts.key()}` }, redirect: 'error', signal: AbortSignal.timeout(20_000) })

  /** The list as Inference has it now. A status: it refused. null: it did not answer. */
  async function ask(): Promise<Listed[] | number | null> {
    const res = await send('').catch(() => null)
    if (!res) return null
    if (!res.ok) return res.status
    const body = (await res.json().catch(() => null)) as { data?: unknown } | null
    if (!Array.isArray(body?.data)) return null
    const list = body.data.map(listed).filter((r) => r !== null)
    rows = list.map(({ state: _s, connect: _c, ...r }) => r)
    try { writeSecret(opts.path, JSON.stringify(rows)) } catch { /* asked again next time */ }
    opts.onList?.(rows)
    return list
  }

  let now: LoginState = { state: 'idle' }
  let attempt = 0
  // The sign-in that is open: at Flisk first, or already at the provider.
  let going: { id: string; at: 'flisk' | 'provider'; since?: string; seen: boolean; until: number; next: number } | null = null
  const end = (s: LoginState) => { going = null; now = s; return s }
  const cancel = () => { attempt++; if (going?.at === 'flisk') opts.flisk.cancel(); end({ state: 'idle' }) }

  /** The page of one provider, once Inference knows the person. */
  async function open(id: string, mine: number): Promise<string | null> {
    const list = await ask()
    if (mine !== attempt) return null
    const row = Array.isArray(list) ? list.find((r) => r.provider === id) : undefined
    if (!row) { end({ state: 'failed', error: list === null ? NO_ANSWER : Array.isArray(list) || list === 404 ? 'Flisk Inference does not offer this provider right now.' : `Flisk Inference refused to start (${list}). Sign in with Flisk again, then try once more.` }); return null }
    going = { id, at: 'provider', since: row.since, seen: false, until: Date.now() + TRY_MS, next: 0 }
    now = { state: 'waiting', url: row.connect }
    return row.connect
  }

  async function begin(id: string): Promise<LoginState> {
    cancel()
    const mine = attempt
    // A key that Inference no longer knows is as good as none.
    const known = opts.key() !== null && (await ask()) !== 401
    if (mine !== attempt) return now
    if (known) { await open(id, mine); return now }
    going = { id, at: 'flisk', seen: false, until: Infinity, next: 0 }
    const first = await opts.flisk.begin(() => open(id, mine))
    if (mine !== attempt) return now
    if (first.state === 'failed') return end(first)
    return (now = first)
  }

  /** Where the open sign-in is. The page asks every second; Inference is asked every `pollMs`. */
  async function state(): Promise<LoginState> {
    const g = going, mine = attempt
    if (!g) return now
    if (g.at === 'flisk') { const s = opts.flisk.state(); return s.state === 'failed' && going === g ? end(s) : now }
    if (Date.now() > g.until) return end({ state: 'failed', error: 'Nobody answered in 10 minutes. Try again.' })
    if (Date.now() < g.next) return now
    g.next = Date.now() + (opts.pollMs ?? 2500)
    const list = await ask()
    if (mine !== attempt || going !== g || !Array.isArray(list)) return now
    const row = list.find((r) => r.provider === g.id)
    if (row?.connected && row.since !== g.since) {
      await opts.onConnected?.(g.id)
      return mine === attempt ? end({ state: 'done' }) : now
    }
    if (row?.state === 'waiting') g.seen = true
    else if (g.seen) return end({ state: 'failed', error: `${row?.name ?? 'The provider'} was not connected: you said no there, or the code ran out. Try again.` })
    return now
  }

  return {
    begin,
    cancel,
    state,
    refresh: ask,
    /** Hands a key that the person pasted to Inference, which keeps it from then on. false: not taken. */
    async save(id: string, key: string): Promise<boolean> {
      const res = await send(`/${id}`, 'PUT', JSON.stringify({ key })).catch(() => null)
      if (!res?.ok) return false
      await ask()
      return true
    },
    rows: () => rows,
    connected: (id: string) => opts.key() !== null && rows.some((r) => r.provider === id && r.connected),
    /** `ended` false: the login may still work at the provider, where only the person can end it. */
    async disconnect(id: string): Promise<{ ended: boolean; manage?: string }> {
      const res = await send(`/${id}`, 'DELETE').catch(() => null)
      if (!res?.ok) throw new InferenceError('network', 'not disconnected', res?.status)
      const body = (await res.json().catch(() => null)) as { ended?: unknown; manage?: unknown } | null
      await ask()
      const manage = typeof body?.manage === 'string' && /^https:\/\//.test(body.manage) ? body.manage : undefined
      return { ended: body?.ended === true, ...(manage ? { manage } : {}) }
    },
  }
}
