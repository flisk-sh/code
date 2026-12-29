// The person's own account at a server of the cabinet (ADR-188, stage 2): a sign-in in their browser (OAuth 2.1 with PKCE,
// loopback-login.ts) or a key they paste. Tokens are in 0600 files in the data folder, go to the one address they were
// made for, and are never returned to the page.
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { loadKey, saveKey, writeSecret } from '../../packages/core/src/keystore'
import { createMcpClient, McpError, mcpUrl } from '../../packages/core/src/mcp'
// @ts-expect-error: plain JavaScript, copied from flisk-sh/connectors
import { readCappedText } from '../../packages/core/src/connectors/http.js'
import { createLoopbackLogin, FAILED, type Attempt, type LoginState } from './loopback-login'

/** Flisk Code's own name, for the sign-ins that read it from an address. The file is website/public/site/oauth-client.json. */
export const CLIENT_URL = 'https://code.flisk.si/site/oauth-client.json'

/** What is kept beside the tokens. Nothing in it is secret. */
export interface Account { kind: 'key' | 'sign-in'; /** The server these are for. */ url: string; tokenUrl?: string; revokeUrl?: string; clientId?: string; /** The app's secret goes in a header, not in the form. */ basic?: boolean; resource?: string; expires?: number }

type Json = Record<string, any>
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [])
/** An address from someone's metadata: https with a name. A query is allowed, some token addresses have one. */
const safe = (v: unknown): string | undefined => { try { return typeof v === 'string' ? mcpUrl(v) : undefined } catch { return undefined } }

/** resource_metadata and scope of a 401's WWW-Authenticate header. */
export function challengeOf(header = ''): { metadata?: string; scope?: string } {
  const get = (name: string) => new RegExp(`(?:^|[\\s,])${name}=(?:"([^"]*)"|([^\\s,"]+))`, 'i').exec(header)?.slice(1).find((x) => x !== undefined)
  return { metadata: get('resource_metadata'), scope: get('scope') }
}

/** Whether a resource named in the metadata is this server: the same origin, and the start of its path. */
export function covers(resource: unknown, url: string): boolean {
  const [r, u] = [safe(resource), new URL(url)]
  if (!r) return false
  const at = new URL(r)
  const path = at.pathname.replace(/\/+$/, '')
  return at.origin === u.origin && (u.pathname === path || u.pathname.startsWith(`${path}/`))
}

export interface McpLoginOpts {
  dataDir: string
  fetch?: typeof fetch
  now?: () => number
  waitMs?: number
  /** Whether the server is still in the cabinet. Nothing is written for one that is not. */
  has(id: string): boolean
  account(id: string): Account | undefined
  /** Saves what is kept beside the tokens. undefined: signed out. */
  keep(id: string, account: Account | undefined): void
  /** After a sign-in. */
  done(id: string): void
}

export function createMcpLogins(o: McpLoginOpts) {
  const now = o.now ?? Date.now
  const logins = new Map<string, ReturnType<typeof createLoopbackLogin>>()
  const file = (id: string, what: 'token' | 'refresh' | 'client') => join(o.dataDir, `mcp-${id}.${what}`)
  const saved = (id: string, what: 'token' | 'refresh' | 'client') => { try { return loadKey(file(id, what)) } catch { return null } }
  const send = (url: string, init: RequestInit = {}) => (o.fetch ?? fetch)(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(20_000) })
  const bodyOf = async (res: Response): Promise<Json | null> => {
    try { const v = JSON.parse((await readCappedText(res, 512 * 1024)) ?? ''); return v !== null && typeof v === 'object' ? v : null } catch { return null }
  }
  const read = async (url: string | undefined): Promise<Json | null> => {
    if (!url) return null
    try { const res = await send(url, { headers: { accept: 'application/json' } }); return res.ok ? await bodyOf(res) : null } catch { return null }
  }
  // A request to the sign-in as this app. A secret goes where the registration said.
  const form = (url: string, a: Pick<Account, 'clientId' | 'basic'>, secret: string | null, fields: Record<string, string | undefined>) => {
    const all = Object.entries({ ...fields, client_id: a.clientId, client_secret: secret && !a.basic ? secret : undefined }).filter((e): e is [string, string] => e[1] !== undefined)
    const part = (v: string) => new URLSearchParams({ v }).toString().slice(2)
    return send(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', ...(secret && a.basic ? { authorization: `Basic ${btoa(`${part(a.clientId ?? '')}:${part(secret)}`)}` } : {}) }, body: new URLSearchParams(all).toString() })
  }
  // Ends a sign-in at the server, when it has a way. Nobody waits for a no.
  const revoke = async (a: Account | undefined, secret: string | null, token: unknown) => {
    if (a?.kind === 'sign-in' && a.revokeUrl && typeof token === 'string') await form(a.revokeUrl, a, secret, { token }).catch(() => undefined)
  }

  // Where to sign in for this server: its own metadata, then that of the sign-in it names.
  async function discover(url: string): Promise<{ resource: string; scope?: string; as: Json }> {
    let asked: ReturnType<typeof challengeOf> = {}
    try { await createMcpClient({ url, fetch: o.fetch }).list() } catch (e) { if ((e as McpError).status === 401) asked = challengeOf((e as McpError).challenge) }
    const at = new URL(url)
    const path = at.pathname.replace(/\/+$/, '')
    let meta: Json | null = null
    for (const from of asked.metadata ? [safe(asked.metadata)] : [`${at.origin}/.well-known/oauth-protected-resource${path}`, `${at.origin}/.well-known/oauth-protected-resource`]) meta ??= await read(from)
    if (meta && !covers(meta.resource, url)) throw new Error('This server\'s sign-in is made for another address, so Flisk Code does not use it.')
    // Servers of the first versions are their own sign-in and have no metadata of their own.
    const issuer = meta ? list(meta.authorization_servers)[0] : at.origin
    if (!safe(issuer)) throw new Error('This server does not say where to sign in. Use a key instead.')
    const where = new URL(issuer!)
    const tail = where.pathname.replace(/\/+$/, '')
    let as: Json | null = null
    for (const from of [`${where.origin}/.well-known/oauth-authorization-server${tail}`, `${where.origin}/.well-known/openid-configuration${tail}`, ...(tail ? [`${where.origin}${tail}/.well-known/openid-configuration`] : [])]) {
      const got = as ?? (await read(from))
      // Metadata that names another issuer must not be used (RFC 8414).
      // Our own guess has no slash at its end; a server may write one.
      if (got && (got.issuer === issuer || (!meta && got.issuer === `${issuer}/`))) as = got
    }
    if (!as || !safe(as.authorization_endpoint) || !safe(as.token_endpoint)) throw new Error('The sign-in of this server could not be read. Use a key instead.')
    if (!list(as.code_challenge_methods_supported).includes('S256')) throw new Error('The sign-in of this server is not safe enough for an app (no PKCE). Use a key instead.')
    const scopes = [...new Set([...(asked.scope?.split(' ') ?? list(meta?.scopes_supported)), ...(list(as.scopes_supported).includes('offline_access') ? ['offline_access'] : [])])].filter(Boolean)
    return { resource: String(meta?.resource ?? url), as, ...(scopes.length ? { scope: scopes.join(' ') } : {}) }
  }

  // Who this app is to the sign-in: its address, when that is supported and online, else a registration for this one time.
  async function register(as: Json, redirect: string): Promise<{ id: string; secret: string | null; basic?: boolean }> {
    if (as.client_id_metadata_document_supported === true && (await read(CLIENT_URL))?.client_id === CLIENT_URL) return { id: CLIENT_URL, secret: null }
    const at = safe(as.registration_endpoint)
    if (!at) throw new Error('This server lets in only apps it knows, and Flisk Code is not one of them. Use a key instead.')
    const got = await send(at, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ client_name: 'Flisk Code', client_uri: 'https://code.flisk.si/', redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', application_type: 'native' }) }).then(async (r) => (r.ok ? bodyOf(r) : null), () => null)
    if (typeof got?.client_id !== 'string') throw new Error('This server did not accept Flisk Code as an app. Use a key instead.')
    const how = got.token_endpoint_auth_method
    if (how === 'none' || !got.client_secret) return { id: got.client_id, secret: null }
    if (!fits(got.client_secret)) throw new Error('This server did not accept Flisk Code as an app. Use a key instead.')
    // Without a word about it, the header is the rule (RFC 7591).
    return { id: got.client_id, secret: got.client_secret, basic: how !== 'client_secret_post' }
  }

  const forget = (id: string) => { for (const what of ['token', 'refresh', 'client'] as const) rmSync(file(id, what), { force: true }) }
  // Short ones would also blank ordinary words where secrets are taken out of a text.
  const fits = (v: unknown): v is string => typeof v === 'string' && /^[\x21-\x7e]{8,16384}$/.test(v)
  const usable = (body: Json | null): body is Json => !!body && fits(body.access_token) && (body.refresh_token === undefined || fits(body.refresh_token)) && (body.token_type === undefined || /^bearer$/i.test(String(body.token_type)))

  // Writes a `usable` answer of the token address. The refresh token stays when no new one comes.
  function store(id: string, body: Json, base: Account): void {
    if (body.refresh_token) writeSecret(file(id, 'refresh'), body.refresh_token)
    writeSecret(file(id, 'token'), body.access_token)
    const lasts = Number(body.expires_in)
    o.keep(id, { ...base, expires: lasts > 0 ? now() + lasts * 1000 : undefined })
  }

  async function begin(id: string, url: string): Promise<LoginState> {
    if (!o.has(id)) return { state: 'failed', error: FAILED }
    logins.get(id)?.cancel()
    let found: Awaited<ReturnType<typeof discover>>
    let client: Awaited<ReturnType<typeof register>>
    const login = createLoopbackLogin({
      path: '/callback',
      waitMs: o.waitMs,
      async open(a: Attempt) {
        found = await discover(url)
        client = await register(found.as, a.redirect)
        const to = new URL(found.as.authorization_endpoint)
        for (const [k, v] of Object.entries({ response_type: 'code', client_id: client.id, redirect_uri: a.redirect, code_challenge: a.challenge, code_challenge_method: 'S256', state: a.state, resource: found.resource, ...(found.scope ? { scope: found.scope } : {}) })) to.searchParams.set(k, v)
        return { url: to.href }
      },
      async answer(q, a) {
        // Another sign-in's answer must not be used, or even shown (RFC 9207).
        const iss = q.get('iss')
        if (iss === null ? found.as.authorization_response_iss_parameter_supported === true : iss !== found.as.issuer) return FAILED
        if (!q.get('code')) return q.get('error') === 'access_denied' ? 'You did not allow it.' : FAILED
        const account: Account = { kind: 'sign-in', url, tokenUrl: found.as.token_endpoint, revokeUrl: safe(found.as.revocation_endpoint), clientId: client.id, basic: client.basic, resource: found.resource }
        const res = await form(found.as.token_endpoint, account, client.secret, { grant_type: 'authorization_code', code: q.get('code')!, redirect_uri: a.redirect, code_verifier: a.verifier, resource: found.resource })
        const body = res.ok ? await bodyOf(res) : null
        // Stopped while the answer was on its way, or an answer that cannot be used: the sign-in before this one stays.
        if (!usable(body) || !a.live() || !o.has(id)) {
          await revoke(account, client.secret, body?.refresh_token ?? body?.access_token)
          return FAILED
        }
        const before = [o.account(id), saved(id, 'client'), saved(id, 'refresh') ?? saved(id, 'token')] as const
        try {
          forget(id)
          if (client.secret) writeSecret(file(id, 'client'), client.secret)
          store(id, body, account)
        } catch (e) {
          forget(id)
          o.keep(id, undefined)
          throw e
        }
        void revoke(...before)
        o.done(id)
        return null
      },
    })
    logins.set(id, login)
    return login.begin()
  }

  const renewing = new Map<string, Promise<boolean>>()
  const renew = (id: string, a: Account): Promise<boolean> => {
    const running = renewing.get(id)
    if (running) return running
    const work = (async () => {
      const refresh = saved(id, 'refresh')
      if (!refresh || !a.tokenUrl) return false
      try {
        const res = await form(a.tokenUrl, a, saved(id, 'client'), { grant_type: 'refresh_token', refresh_token: refresh, resource: a.resource })
        const body = res.ok ? await bodyOf(res) : null
        // Signed out or changed while the answer was on its way.
        if (!usable(body) || saved(id, 'refresh') !== refresh) return false
        store(id, body, a)
        return true
      } catch { return false }
    })().finally(() => renewing.delete(id))
    renewing.set(id, work)
    return work
  }

  return {
    begin,
    state: (id: string): LoginState => logins.get(id)?.state() ?? { state: 'idle' },
    cancel: (id?: string) => { for (const [k, l] of logins) if (id === undefined || k === id) { l.cancel(); logins.delete(k) } },
    /** A key from the person, as they pasted it. Throws when it is not one. */
    paste(id: string, url: string, raw: string): void {
      if (!o.has(id)) throw new Error('gone')
      const key = raw.trim().replace(/^(?:authorization:\s*)?bearer\s+/i, '').replace(/^(['"])(.*)\1$/, '$2')
      saveKey(file(id, 'token'), key)
      for (const what of ['refresh', 'client'] as const) rmSync(file(id, what), { force: true })
      o.keep(id, { kind: 'key', url })
    },
    /** The token for this address, renewed when it is about to end or was `refused`. Null: there is none, or it is for another address. */
    async token(id: string, url: string, refused?: string): Promise<string | null> {
      const a = o.account(id)
      if (!a || a.url !== url) return null
      const have = saved(id, 'token')
      const old = a.expires !== undefined && a.expires - 60_000 < now()
      // Another call may have renewed it already.
      if (a.kind === 'sign-in' && (old || (refused !== undefined && refused === have)) && (await renew(id, a))) return saved(id, 'token')
      return refused !== undefined && refused === have ? null : have
    },
    /** Takes the tokens off this computer and, when the server has a way, ends them there. */
    async signOut(id: string): Promise<void> {
      const a = o.account(id)
      const ending = revoke(a, saved(id, 'client'), saved(id, 'refresh') ?? saved(id, 'token'))
      forget(id)
      o.keep(id, undefined)
      await ending
    },
    /** The files that hold secrets, for the list of what is never shown. */
    files: (ids: readonly string[]) => ids.flatMap((id) => (['token', 'refresh', 'client'] as const).map((what) => file(id, what))),
  }
}
