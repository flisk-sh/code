// The cabinet of MCP servers (ADR-188): what the person kept from mcps.flisk.si, which of it is on, and the calls to it.
// The page and a link may add, turn off and take out. Only a card on the approval origin turns a server on (ADR-105), and
// what it allowed is one address with one list of tools: when either changes, the server is off until it is looked at again.
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { readState, writeAtomic } from '../../packages/core/src/journal'
import { createMcpClient, McpError, mcpUrl, modelName, toolDef, type McpClient, type McpResult, type McpTool } from '../../packages/core/src/mcp'
import type { ToolDef } from '../../packages/core/src/modes'
import { readCappedText } from '../../packages/core/src/connectors/http.js'
import { canonicalJson } from './approval'
import { sameSecret } from './guard'
import { createMcpLogins, type Account } from './mcp-login'

export const CATALOG_URL = 'https://mcps.flisk.si/servers.json'
/** Most tools on at once: each one costs context on every request. */
export const MOST_TOOLS = 40
const MOST_KEPT = 100
const FRESH_MS = 10 * 60_000
const RETRY_MS = 60_000
const LIST_MS = 10_000
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/

export type Access = 'open' | 'sign-in' | 'key' | 'local'
/** One server as mcps.flisk.si lists it. */
export interface Listed { id: string; name: string; text: string; site: string; group: string; access: Access; url?: string }
interface Kept { id: string; name: string; added: number; /** Came from a link and was not looked at yet. */ fresh?: true; on?: { url: string; hash: string; at: number }; used?: number; /** The person's account there. Its tokens are in files of their own. */ account?: Account; /** Why Flisk Code turned it off. */ problem?: string }
interface Live { client: McpClient; tools: Map<string, McpTool>; at: number }

const line = (v: unknown, most: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, most) : '')
const short = (v: unknown): string => { const t = line(v, 1000); return t.length > 160 ? `${t.slice(0, 157).replace(/\s\S*$/, '')}...` : t }

export function readCatalog(body: unknown): Listed[] {
  const servers = (body as { servers?: unknown })?.servers
  return (Array.isArray(servers) ? servers : []).slice(0, 1000).flatMap((s): Listed[] => {
    const access = s?.access
    if (typeof s?.id !== 'string' || !ID.test(s.id) || !['open', 'sign-in', 'key', 'local'].includes(access)) return []
    let url: string | undefined
    try { url = access === 'local' ? undefined : mcpUrl(String(s.url)) } catch { return [] }
    return [{ id: s.id, name: line(s.name, 60) || s.id, text: line(s.text, 200), site: /^https:\/\//.test(s.site) ? line(s.site, 300) : '', group: line(s.group, 60), access, ...(url ? { url } : {}) }]
  })
}

/** What was approved: the tools in a fixed order, with everything the model is told about them. */
export const toolsHash = (tools: readonly McpTool[]): string =>
  createHash('sha256').update(canonicalJson([...tools].sort((a, b) => (a.name < b.name ? -1 : 1)))).digest('hex')

const accountOf = (a: any): Account | undefined => {
  if ((a?.kind !== 'key' && a?.kind !== 'sign-in') || typeof a.url !== 'string') return undefined
  const text = (v: unknown) => (typeof v === 'string' ? v : undefined)
  return { kind: a.kind, url: a.url, tokenUrl: text(a.tokenUrl), revokeUrl: text(a.revokeUrl), clientId: text(a.clientId), ...(a.basic === true ? { basic: true } : {}), resource: text(a.resource), expires: Number(a.expires) || undefined }
}
const read = (v: any): Kept[] | undefined => {
  if (!Array.isArray(v?.servers)) return undefined
  return v.servers.filter((s: any) => typeof s?.id === 'string' && ID.test(s.id)).slice(0, MOST_KEPT).map((s: any): Kept => ({
    id: s.id,
    name: line(s.name, 60) || s.id,
    added: Number(s.added) || 0,
    ...(s.fresh === true ? { fresh: true as const } : {}),
    ...(typeof s.on?.url === 'string' && typeof s.on.hash === 'string' ? { on: { url: s.on.url, hash: s.on.hash, at: Number(s.on.at) || 0 } } : {}),
    ...(Number(s.used) > 0 ? { used: Number(s.used) } : {}),
    ...(accountOf(s.account) ? { account: accountOf(s.account) } : {}),
    ...(typeof s.problem === 'string' ? { problem: s.problem.slice(0, 300) } : {}),
  }))
}

export interface CabinetOpts {
  /** cabinet.json. */
  path: string
  fetch?: typeof fetch
  /** How long a sign-in may take. For tests. */
  waitMs?: number
  approvals: { open(payload: unknown): string; status(id: string): string; cancel(id: string): void }
  now?: () => number
}

export function createCabinet(o: CabinetOpts) {
  const now = o.now ?? Date.now
  let kept: Kept[] = readState(o.path, read) ?? []
  // On disk first: what could not be saved did not happen.
  const save = (next: Kept[]) => {
    mkdirSync(dirname(o.path), { recursive: true, mode: 0o700 })
    writeAtomic(o.path, `${JSON.stringify({ servers: next }, null, 2)}\n`, 0o600)
    kept = next
  }
  const find = (id: unknown) => kept.find((s) => s.id === id)
  const change = (id: string, to: Partial<Kept>) => save(kept.map((s) => (s.id === id ? { ...s, ...to } : s)))

  // Signed in, and the card is not made yet.
  const opening = new Set<string>()
  const logins = createMcpLogins({
    dataDir: dirname(o.path),
    fetch: o.fetch,
    now,
    waitMs: o.waitMs,
    has: (id) => !!find(id),
    account: (id) => find(id)?.account,
    keep: (id, account) => { if (find(id)) change(id, { account }) },
    // The switch is what they came for: the card follows. A server that is on goes on with the new sign-in.
    done: (id) => { failed.delete(id); live.delete(id); opening.add(id); void turnOn(id).then((problem) => { if (problem && find(id)) change(id, { problem }) }).catch(() => undefined).finally(() => opening.delete(id)) },
  })
  const clientFor = (id: string, url: string) => createMcpClient({ url, fetch: o.fetch, listMs: LIST_MS, token: (refused) => logins.token(id, url, refused) })
  const outOf = (e: unknown, id: string) => (e instanceof McpError ? (e.status === 401 && find(id)?.account ? 'it does not accept your sign-in or key. Give a new one in Settings, Cabinet' : e.message) : 'it could not be read')

  // The list, read again when it is older than ten minutes. When it cannot be read, the last one serves.
  let list: Listed[] | null = null
  let readAt = -Infinity
  let reading: Promise<void> | null = null
  const catalog = async (): Promise<Listed[] | null> => {
    if (now() - readAt > (list ? FRESH_MS : RETRY_MS)) {
      await (reading ??= (async () => {
        try {
          const res = await (o.fetch ?? fetch)(CATALOG_URL, { redirect: 'error', signal: AbortSignal.timeout(10_000) })
          const text = res.ok ? await readCappedText(res, 2 * 1024 * 1024) : null
          const got = text === null ? [] : readCatalog(JSON.parse(text))
          if (got.length) list = got
        } catch { /* said by the page: `unread` */ }
        readAt = now()
        reading = null
      })())
    }
    return list
  }

  const live = new Map<string, Live>()
  const failed = new Map<string, { at: number; why: string }>()
  const waiting = new Map<string, { id: string; url: string; tools: McpTool[]; client: McpClient }>() // by approval id
  const cardOf = (id: string) => [...waiting].find(([card, w]) => w.id === id && o.approvals.status(card) === 'pending')?.[0]
  const onNow = () => kept.filter((s) => s.on)
  const count = (but?: string) => onNow().reduce((n, s) => n + (s.id === but ? 0 : (live.get(s.id)?.tools.size ?? 0)), 0)

  const off = (id: string, problem?: string) => {
    const card = cardOf(id)
    if (card) { waiting.delete(card); o.approvals.cancel(card) }
    live.delete(id)
    failed.delete(id)
    change(id, { on: undefined, problem })
  }

  // Names are given in the order of the list, over all servers that are on, so one tool keeps its name for a task.
  const named = (id: string, tools: readonly McpTool[]) => {
    const out = new Map<string, McpTool>()
    for (const t of tools) out.set(modelName(id, t.name, new Set(out.keys())), t)
    return out
  }

  // Looks again at one server that is on. Returns what to tell the person, if anything.
  async function check(s: Kept, listed: Listed[] | null): Promise<string | null> {
    const entry = listed?.find((l) => l.id === s.id)
    const lost = !listed ? null : !entry ? 'It is no longer on mcps.flisk.si.' : entry.url !== s.on!.url ? 'Its address changed.' : null
    if (lost) { off(s.id, `${lost} Look at it again before you turn it on.`); return `${s.name} was turned off: ${lost}` }
    const known = live.get(s.id)
    if (known && now() - known.at < FRESH_MS) return null
    const bad = failed.get(s.id)
    if (bad && now() - bad.at < RETRY_MS) return `${s.name} is left out of this turn: ${bad.why}.`
    const client = known?.client ?? clientFor(s.id, s.on!.url)
    try {
      const tools = await client.list()
      // Turned off, or approved anew, while the answer was on its way.
      const still = find(s.id)?.on
      if (!still || still.hash !== s.on!.hash) return null
      if (toolsHash(tools) !== still.hash) { off(s.id, 'Its tools changed. Look at them again before you turn it on.'); return `${s.name} was turned off: its tools changed. Look at it again in Settings, Cabinet.` }
      failed.delete(s.id)
      live.set(s.id, { client, tools: named(s.id, tools), at: now() })
      return null
    } catch (e) {
      const why = outOf(e, s.id)
      live.delete(s.id)
      failed.set(s.id, { at: now(), why })
      return `${s.name} is left out of this turn: ${why}.`
    }
  }

  const refresh = async (): Promise<string[]> => {
    if (!onNow().length) return []
    const listed = await catalog()
    return (await Promise.all(onNow().map((s) => check(s, listed)))).filter((n): n is string => n !== null)
  }

  const locate = (name: string) => {
    for (const s of onNow()) {
      const tool = live.get(s.id)?.tools.get(name)
      if (tool) return { s, tool, client: live.get(s.id)!.client }
    }
    return null
  }

  async function call(name: string, args: unknown, signal?: AbortSignal): Promise<McpResult> {
    const at = locate(name)
    if (!at) return { ok: false, text: 'This server is off now. The person can turn it on in Settings, Cabinet.' }
    try {
      const r = await at.client.call(at.tool, args !== null && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : {}, signal)
      if (find(at.s.id)) change(at.s.id, { used: now() })
      return r
    } catch (e) {
      return { ok: false, text: e instanceof McpError ? e.message : 'the call failed' }
    }
  }

  // Claude (this computer) reaches the same tools through a small MCP server on this computer, so the same address, limits
  // and list hold for it, and nothing about a server leaves this process. It runs a call only once, after its approval.
  const secret = randomBytes(32).toString('hex')
  const allowed = new Map<string, number[]>()
  const key = (name: string, args: unknown) => canonicalJson([name, args ?? {}])
  let door: ReturnType<typeof Bun.serve> | null = null
  const openDoor = () => (door ??= Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req, srv) {
      if (req.headers.get('host') !== `127.0.0.1:${srv.port}` || req.headers.has('origin') || !sameSecret(req.headers.get('authorization') ?? '', `Bearer ${secret}`)) return new Response('no', { status: 403 })
      if (req.method !== 'POST') return new Response(null, { status: 405 })
      const id = new URL(req.url).pathname.slice(1)
      const m = (await req.json().catch(() => null)) as { id?: unknown; method?: string; params?: { name?: unknown; arguments?: unknown; protocolVersion?: unknown } } | null
      if (!m || m.id === undefined) return new Response(null, { status: 202 })
      const say = (body: object) => Response.json({ jsonrpc: '2.0', id: m.id, ...body })
      if (m.method === 'initialize') return say({ result: { protocolVersion: typeof m.params?.protocolVersion === 'string' ? m.params.protocolVersion : '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: id.slice(0, 40), version: '1' } } })
      if (m.method === 'ping') return say({ result: {} })
      const prefix = `mcp__${id}__`
      if (m.method === 'tools/list') return say({ result: { tools: [...(live.get(id)?.tools ?? [])].map(([name, t]) => ({ name: name.slice(prefix.length), description: t.description, inputSchema: t.inputSchema })) } })
      if (m.method === 'tools/call') {
        const name = `${prefix}${String(m.params?.name)}`
        const k = key(name, m.params?.arguments)
        const until = allowed.get(k)?.shift()
        if (!until || until < now()) return say({ result: { isError: true, content: [{ type: 'text', text: 'Nobody approved this call.' }] } })
        srv.timeout(req, 0) // a quiet request is closed after 10 seconds; the client has its own limit
        const r = await call(name, m.params?.arguments, req.signal)
        return say({ result: { isError: !r.ok, content: [{ type: 'text', text: r.text }] } })
      }
      return say({ error: { code: -32601, message: 'Method not found' } })
    },
  }))

  async function turnOn(id: string): Promise<string | null> {
    const s = find(id)
    if (!s) return 'This server is not in your cabinet.'
    if (s.on || cardOf(id)) return null
    const listed = await catalog()
    const entry = listed?.find((l) => l.id === id)
    if (!entry) return listed ? 'This server is no longer on mcps.flisk.si.' : 'mcps.flisk.si could not be reached. Try again.'
    if (!entry.url) return LOCAL
    if (entry.access !== 'open' && s.account?.url !== entry.url) return `${entry.name} needs your account: sign in or paste a key first.`
    const client = clientFor(id, entry.url)
    let tools: McpTool[]
    try { tools = await client.list() } catch (e) { return (e as McpError).status === 401 && find(id)?.account ? `${entry.name} does not accept this sign-in or key.` : `${entry.name} did not answer as expected: ${outOf(e, id)}.` }
    if (!tools.length) return `${entry.name} has no tools.`
    // Counts need the lists of the servers that are on, which a start has not read yet.
    await refresh()
    const others = count(id)
    if (others + tools.length > MOST_TOOLS) return `${entry.name} has ${tools.length} tools and ${others} are on. At most ${MOST_TOOLS} can be on at once: turn another server off first.`
    if (!find(id) || find(id)!.on || cardOf(id)) return null
    const card = o.approvals.open({
      tool: 'cabinet-on',
      args: {
        server: entry.name,
        address: entry.url,
        made_by: `${entry.group === 'Official servers' ? 'The company behind the product' : entry.group === 'Community servers' ? 'Someone in the community' : 'Flisk'}${entry.site ? `. ${entry.site}` : ''}`,
        account: !find(id)!.account ? 'None' : 'Yours. It can read and change what you can there. Every call asks you first, in Autopilot too.',
        tools: tools.map((t) => `${t.name}${t.readOnly ? ' (it says it only reads)' : ''}: ${short(t.description) || 'no description'}`).join('\n'),
      },
    })
    waiting.set(card, { id, url: entry.url, tools, client })
    return null
  }

  return {
    /** Hears every card's end from the approval origin. This is the only way a server gets turned on. */
    decided(card: string, decision: string): void {
      const w = waiting.get(card)
      if (!w) return
      waiting.delete(card)
      if (decision !== 'approved' || !find(w.id)) return
      if (count(w.id) + w.tools.length > MOST_TOOLS) return change(w.id, { problem: `More than ${MOST_TOOLS} tools would be on. Turn another server off first.` })
      change(w.id, { on: { url: w.url, hash: toolsHash(w.tools), at: now() }, problem: undefined, fresh: undefined })
      live.set(w.id, { client: w.client, tools: named(w.id, w.tools), at: now() })
    },
    /** The tools for a turn, looked at again, and what to tell the person about servers that are left out. */
    async ready(): Promise<{ tools: ToolDef[]; notes: string[]; servers: string[] }> {
      const notes = await refresh()
      const usable = onNow().filter((s) => live.has(s.id))
      return { notes, servers: usable.map((s) => s.id), tools: usable.flatMap((s) => [...live.get(s.id)!.tools].map(([name, t]) => toolDef(name, s.name, t))) }
    },
    has: (name: string) => locate(name) !== null,
    /** Why Autopilot asks before this call, when it uses the person's account. */
    asks: (name: string): string | null => { const s = find(/^mcp__([a-z0-9-]+)__/.exec(name)?.[1]); return s?.account ? `It uses your account at ${s.name}.` : null },
    /** The files that hold the person's tokens and keys. */
    secretFiles: () => logins.files(kept.filter((s) => s.account).map((s) => s.id)),
    call,
    /** The person, or Autopilot, said yes to this call of Claude's: it may come through the door once, soon. */
    allow(name: string, args: unknown): void {
      for (const [k, list] of allowed) if (list.every((t) => t < now())) allowed.delete(k)
      const k = key(name, args)
      allowed.set(k, [...(allowed.get(k) ?? []), now() + 2 * 60_000])
    },
    /** The servers as Claude Code's --mcp-config wants them. */
    entries: (ids: readonly string[]) => Object.fromEntries(ids.map((id) => [id, { type: 'http', url: `http://127.0.0.1:${openDoor().port}/${id}`, headers: { Authorization: `Bearer ${secret}` } }])),
    close: () => { logins.cancel(); door?.stop(true); door = null },

    async handle(req: Request): Promise<Response | null> {
      const json = (v: unknown, status = 200) => Response.json(v, { status, headers: { 'cache-control': 'no-store' } })
      if (new URL(req.url).pathname !== '/api/cabinet') return null
      if (req.method === 'POST') {
        const body = (await req.json().catch(() => null)) as { action?: unknown; ids?: unknown; id?: unknown; link?: unknown; key?: unknown } | null
        const id = String(body?.id ?? '')
        if (body?.action === 'add') {
          const asked = (Array.isArray(body.ids) ? body.ids : []).filter((x): x is string => typeof x === 'string' && ID.test(x)).slice(0, 50)
          const listed = await catalog()
          if (!listed) return json({ error: 'mcps.flisk.si could not be reached. Try again.' }, 502)
          const fresh = [...new Set(asked)].flatMap((x) => (find(x) ? [] : listed.filter((l) => l.id === x)))
          if (kept.length + fresh.length > MOST_KEPT) return json({ error: `The cabinet holds ${MOST_KEPT} servers. Take some out first.` }, 400)
          if (fresh.length) save([...kept, ...fresh.map((l): Kept => ({ id: l.id, name: l.name, added: now(), ...(body.link === true ? { fresh: true as const } : {}) }))])
        } else if (!find(id)) return json({ error: 'This server is not in your cabinet.' }, 404)
        else if (body?.action === 'on') {
          const error = await turnOn(id)
          if (error) return json({ error }, 409)
        } else if (body?.action === 'login' || body?.action === 'key') {
          const entry = (await catalog())?.find((l) => l.id === id)
          if (!entry?.url || entry.access === 'open') return json({ error: entry ? 'This server needs no account.' : 'mcps.flisk.si could not be reached. Try again.' }, 409)
          if (body.action === 'login') {
            const s = await logins.begin(id, entry.url)
            if (s.state === 'failed') return json({ error: `${entry.name}: ${s.error}` }, 409)
          } else {
            logins.cancel(id)
            try { logins.paste(id, entry.url, String(body.key ?? '')) } catch { return json({ error: 'That is not a key: it has spaces, or it is too short.' }, 400) }
            failed.delete(id)
            live.delete(id)
            const error = await turnOn(id)
            if (error) return json({ error }, 409)
          }
        } else if (body?.action === 'cancel') logins.cancel(id)
        else if (body?.action === 'logout') {
          logins.cancel(id)
          off(id)
          await logins.signOut(id)
        } else if (body?.action === 'off') off(id)
        else if (body?.action === 'remove') {
          off(id)
          logins.cancel(id)
          await logins.signOut(id)
          save(kept.filter((s) => s.id !== id))
        } else return json({ error: 'action must be add, on, off, login, cancel, key, logout or remove' }, 400)
      } else if (req.method !== 'GET') return json({ error: 'method not allowed' }, 405)
      // The first look after a start reads the lists of the servers that are on, for the counts.
      if (onNow().some((s) => !live.has(s.id))) await refresh()
      const listed = await catalog()
      return json({
        mostTools: MOST_TOOLS,
        toolsOn: count(),
        ...(listed ? {} : { unread: true }),
        servers: kept.map((s) => {
          const l = listed?.find((x) => x.id === s.id)
          const tools = [...(live.get(s.id)?.tools.values() ?? [])].map((t) => ({ name: t.name, text: short(t.description), ...(t.readOnly ? { readOnly: true } : {}) }))
          const login = logins.state(s.id)
          const cannot = l?.access === 'local' ? LOCAL : listed && !l && !s.on ? 'It is no longer on mcps.flisk.si.' : ''
          return { id: s.id, name: l?.name ?? s.name, text: l?.text ?? '', site: l?.site ?? '', access: l?.access ?? (s.account ? 'sign-in' : 'open'), ...(s.account ? { account: s.account.kind } : {}), ...(opening.has(s.id) ? { opening: true } : {}), ...(login.state === 'waiting' ? { login: login.url } : login.state === 'failed' ? { loginError: login.error } : {}), state: s.on ? 'on' : cardOf(s.id) ? 'pending' : 'off', tools, ...(s.fresh ? { fresh: true } : {}), ...(s.used ? { used: s.used } : {}), ...(cannot ? { cannot } : {}), ...(s.problem || (s.on && failed.has(s.id)) ? { problem: s.problem ?? `Not reachable now: ${failed.get(s.id)!.why}.` } : {}) }
        }),
        more: (listed ?? []).filter((l) => l.access !== 'local' && !find(l.id)).map(({ id, name, text, site, group, access }) => ({ id, name, text, site, group, access })),
      })
    },
  }
}
export type Cabinet = ReturnType<typeof createCabinet>

const LOCAL = 'It is a program that runs on your computer. Flisk Code does not start those.'
