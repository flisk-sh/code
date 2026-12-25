// Token usage per provider, account and model (ADR-145). Kept in <dataDir>/usage.json (0600), one bucket per local day.
// Honest by rule: a call whose provider reported no tokens is counted as "unreported", never estimated; plan limits
// are only what Claude Code itself reported, with the time it was seen; no money amount is stored.
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { readState, writeAtomic } from '../../packages/core/src/journal'

export interface Account { id: string; label: string; plan?: string; kind: 'login' | 'key' }
export interface Tokens { input: number; output: number; cacheRead: number; cacheWrite: number }
interface Bucket extends Tokens { turns: number; unreported: number }
export interface Window { utilization: number; resetsAt: number }
export interface Limits { fiveHour?: Window; sevenDay?: Window; seenAt: number }
interface Saved {
  version: 1
  accounts: Record<string, Account & { provider: string }>
  days: Record<string, Record<string, Bucket>>
  limits: Record<string, Limits>
  /** A rotated key's fingerprint account -> the account the person said it continues. */
  aliases?: Record<string, string>
  /** The Claude login the last turn or refresh ran under: the one whose limits apply now. */
  active?: string
}

export const RANGES = ['today', 'week', 'all'] as const
export type Range = (typeof RANGES)[number]
const KEEP_DAYS = 400
const LIMIT_STALE_MS = 24 * 3600_000
const short = (s: unknown, n: number) => (typeof s === 'string' ? s.replace(/[^\x20-\x7e]/g, '').trim().slice(0, n) : '')
const count = (v: unknown): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0)
const hash = (s: string, n: number) => createHash('sha256').update(s).digest('hex').slice(0, n)

/** A Claude login: the same email in the same organization is the same account. */
export function claudeAccount(status: Record<string, unknown>): Account | null {
  const email = short(status.email, 120)
  // A login without an email (an API key given to claude): still one account, so its tokens are not dropped.
  if (!email) {
    const method = short(status.authMethod, 30) || 'unknown'
    return { id: `claude-${hash(method, 8)}`, label: `Claude (${method}, no email)`, kind: 'login' }
  }
  const plan = short(status.subscriptionType ?? status.planTier, 30)
  return { id: hash(`${email}|${short(status.orgId, 80)}`, 12), label: email, kind: 'login', ...(plan ? { plan } : {}) }
}

/** An account for a keyed provider: a short fingerprint of its key. The key itself is never stored or shown. */
export function keyAccount(key: string, providerLabel: string): Account {
  const id = hash(key, 8)
  return { id: `key-${id}`, label: `${providerLabel} key ...${id.slice(0, 4)}`, kind: 'key' }
}

/** One row per model from a Claude Code `result` event. Falls back to the whole-turn usage under an unknown model. */
export function claudeUsage(result: Record<string, any> | null): { model: string; tokens: Tokens }[] {
  const per = result?.modelUsage
  const rows = per && typeof per === 'object'
    ? Object.entries(per).map(([model, u]: [string, any]) => ({ model: short(model, 80), tokens: { input: count(u?.inputTokens), output: count(u?.outputTokens), cacheRead: count(u?.cacheReadInputTokens), cacheWrite: count(u?.cacheCreationInputTokens) } }))
    : []
  if (rows.length) return rows.filter((r) => r.model)
  const u = result?.usage
  if (!u || typeof u !== 'object') return []
  return [{ model: 'unknown', tokens: { input: count(u.input_tokens), output: count(u.output_tokens), cacheRead: count(u.cache_read_input_tokens), cacheWrite: count(u.cache_creation_input_tokens) } }]
}

/**
 * What one run spent. `modelUsage` of a resumed session is the session's running total (seen in 2.1.332), so the last
 * total, kept on the session, is taken off; adding it as it is counted every earlier turn again.
 */
export function runUsage(result: Record<string, any> | null, session: { used?: Record<string, Tokens> }, resumed: boolean): { model: string; tokens: Tokens }[] {
  // A new session starts from nothing, also when its first run ends with no result.
  if (!resumed) session.used = {}
  const rows = claudeUsage(result)
  if (!result?.modelUsage || !rows.length) return rows
  const last = session.used
  session.used = { ...last, ...Object.fromEntries(rows.map((r) => [r.model, r.tokens])) }
  // Resumed with no total kept (a task from before this): only the run's own `usage`.
  if (!last) return claudeUsage({ usage: result.usage }).map((r) => ({ ...r, model: rows[0]!.model }))
  return rows.map(({ model, tokens }) => {
    const p = last[model]
    if (!p || tokens.input < p.input || tokens.output < p.output || tokens.cacheRead < p.cacheRead || tokens.cacheWrite < p.cacheWrite) return { model, tokens }
    return { model, tokens: { input: tokens.input - p.input, output: tokens.output - p.output, cacheRead: tokens.cacheRead - p.cacheRead, cacheWrite: tokens.cacheWrite - p.cacheWrite } }
  })
}

/** The 5-hour and weekly windows of a `rate_limit_event` (utilization can pass 1 when a window is overrun; kept, not hidden), or null unless at least one is well formed. */
export function claudeLimits(ev: Record<string, any> | null): Omit<Limits, 'seenAt'> | null {
  const w = ev?.rate_limit_info?.unifiedWindows
  const one = (x: any): Window | undefined => (x && typeof x.utilization === 'number' && x.utilization >= 0 && x.utilization <= 10 && typeof x.resetsAt === 'number' && Number.isFinite(x.resetsAt) ? { utilization: x.utilization, resetsAt: x.resetsAt } : undefined)
  const fiveHour = one(w?.five_hour)
  const sevenDay = one(w?.seven_day)
  return fiveHour || sevenDay ? { ...(fiveHour ? { fiveHour } : {}), ...(sevenDay ? { sevenDay } : {}) } : null
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
/**
 * The text `claude -p /usage` prints (a local command: no turn, no tokens) as the two windows, or null when it is not
 * that text (an API key, a changed wording, another time zone than this computer's). Whole percents. The text has minute
 * precision, so the exact reset time from a rate_limit_event is kept when it is within two minutes of it (`prev`).
 */
export function parseUsage(text: string, t: number, prev?: Limits): Omit<Limits, 'seenAt'> | null {
  const one = (head: string, old?: Window): Window | undefined => {
    const m = text.match(new RegExp(`^${head}: (\\d{1,3})% used.*?resets (?:([A-Z][a-z]{2}) (\\d{1,2}) at )?(\\d{1,2})(?::(\\d{2}))?([ap]m) \\(([^)]+)\\)`, 'm'))
    if (!m || m[7] !== Intl.DateTimeFormat().resolvedOptions().timeZone) return undefined
    const d = new Date(t)
    d.setHours((+m[4] % 12) + (m[6] === 'pm' ? 12 : 0), +(m[5] ?? 0), 0, 0)
    if (m[2]) {
      const mon = MONTHS.indexOf(m[2].toLowerCase())
      if (mon < 0) return undefined
      d.setMonth(mon, +m[3])
      if (d.getTime() < t - 86400_000) d.setFullYear(d.getFullYear() + 1)
    } else if (d.getTime() < t) d.setDate(d.getDate() + 1)
    // The CLI floors a time like 22:29:59.6 to "10:29pm"; resets fall on :00 and :30, so a :29 or :59 is the next minute.
    const at = d.getTime() / 1000 + (d.getMinutes() % 30 === 29 ? 60 : 0)
    return { utilization: +m[1] / 100, resetsAt: old && Math.abs(old.resetsAt - at) < 120 ? old.resetsAt : at }
  }
  const fiveHour = one('Current session', prev?.fiveHour)
  const sevenDay = one('Current week \\(all models\\)', prev?.sevenDay)
  return fiveHour || sevenDay ? { ...(fiveHour ? { fiveHour } : {}), ...(sevenDay ? { sevenDay } : {}) } : null
}

// Calendar days back, not 24-hour steps: a daylight-saving change must not make a week 6 or 8 days.
const daysAgo = (t: number, n: number) => { const d = new Date(t); d.setDate(d.getDate() - n); return d.getTime() }
const day = (t: number) => {
  const d = new Date(t)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const empty = (): Bucket => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, turns: 0, unreported: 0 })

export function createUsage(dataDir: string, now: () => number = Date.now) {
  const path = join(dataDir, 'usage.json')
  const fresh = (): Saved => ({ version: 1, accounts: {}, days: {}, limits: {} })
  /** The file is from a newer version of Flisk Code: it is left alone, and nothing is written. */
  let newer = false
  const readDisk = (): Saved => readState(path, (j) => {
    newer = typeof j?.version === 'number' && j.version > 1
    return newer ? fresh() : j?.version === 1 && j.days && j.accounts && j.limits ? (j as Saved) : undefined
  }) ?? fresh()
  let saved = readDisk()
  // What this process added since its last write. Two processes on one folder merge by adding deltas to a fresh read, never by rewriting a stale copy.
  let pending = fresh()
  let timer: ReturnType<typeof setTimeout> | undefined
  const gone = new Set<string>()
  const dropAccount = (s: Saved, id: string) => {
    delete s.accounts[id]
    delete s.limits[id]
    for (const [k, v] of Object.entries(s.aliases ?? {})) if (k === id || v === id) delete s.aliases![k]
    for (const keys of Object.values(s.days)) for (const k of Object.keys(keys)) if (k.split('|')[1] === id) delete keys[k]
  }
  const flush = () => {
    timer = undefined
    try {
      mkdirSync(dataDir, { recursive: true, mode: 0o700 })
      const disk = readDisk()
      if (newer) return
      // Removed accounts go from the fresh read first, so a pending delta never brings one back.
      for (const id of gone) dropAccount(disk, id)
      gone.clear()
      Object.assign(disk.accounts, pending.accounts)
      if (pending.aliases) Object.assign((disk.aliases ??= {}), pending.aliases)
      for (const [d, keys] of Object.entries(pending.days)) {
        for (const [k, b] of Object.entries(keys)) {
          const t = ((disk.days[d] ??= {})[k] ??= empty())
          for (const f of Object.keys(t) as (keyof Bucket)[]) t[f] += b[f]
        }
      }
      if (pending.active) disk.active = pending.active
      for (const [id, l] of Object.entries(pending.limits)) if (l.seenAt >= (disk.limits[id]?.seenAt ?? 0)) disk.limits[id] = l
      fold(disk)
      writeAtomic(path, JSON.stringify(disk), 0o600)
      saved = disk
      pending = fresh()
    } catch {
      console.error('could not save token usage')
    }
  }
  const later = () => { timer ??= setTimeout(flush, 500) }
  const fold = (saved: Saved) => {
    const cut = day(daysAgo(now(), KEEP_DAYS))
    const old = Object.keys(saved.days).filter((d) => d < cut && d !== 'before')
    for (const d of old) {
      const into = (saved.days.before ??= {})
      for (const [k, b] of Object.entries(saved.days[d])) {
        const t = (into[k] ??= empty())
        for (const f of Object.keys(t) as (keyof Bucket)[]) t[f] += b[f]
      }
      delete saved.days[d]
    }
  }

  const resolve = (id: string) => saved.aliases?.[id] ?? id

  /** The newly saved key `from` continues the usage account `to` (a rotated key). False if `to` has no usage yet. */
  function alias(from: string, to: string): boolean {
    to = resolve(to)
    if (from === to || !saved.accounts[to]) return false
    ;(saved.aliases ??= {})[from] = to
    ;(pending.aliases ??= {})[from] = to
    later()
    return true
  }

  /** Drops an account with its rows, limits and aliases (a mistyped key). Other accounts are not touched. */
  function remove(id: string): boolean {
    if (!saved.accounts[id]) return false
    dropAccount(saved, id)
    dropAccount(pending, id)
    gone.add(id)
    later()
    return true
  }

  /** Adds one call. `tokens` null means the provider reported none. */
  function record(r: { provider: string; account: Account; model: string; tokens: Tokens | null }): void {
    const { id: own, ...rest } = r.account
    const id = resolve(own)
    const key = `${r.provider}|${id}|${short(r.model, 80) || 'unknown'}`
    const d = day(now())
    // A key that continues another account is counted there, under that account's own label.
    if (id === own || !saved.accounts[id]) saved.accounts[id] = pending.accounts[id] = { id, ...rest, provider: r.provider }
    for (const s of [saved, pending]) {
      const b = ((s.days[d] ??= {})[key] ??= empty())
      b.turns++
      if (!r.tokens) b.unreported++
      else for (const f of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) b[f] += r.tokens[f]
    }
    later()
  }

  function limit(accountId: string, l: Omit<Limits, 'seenAt'>): void {
    saved.limits[accountId] = pending.limits[accountId] = { ...l, seenAt: now() }
    later()
  }

  /** The Claude login that is signed in now (seen when a turn or a refresh starts). Named in the limits popover. */
  function setActive(a: Account): void {
    saved.accounts[a.id] = pending.accounts[a.id] = { ...a, provider: 'claude-local' }
    saved.active = pending.active = a.id
    later()
  }

  function report(range: Range) {
    const t = now()
    const first = range === 'today' ? day(t) : range === 'week' ? day(daysAgo(t, 6)) : ''
    const rows = new Map<string, any>()
    for (const [d, keys] of Object.entries(saved.days)) {
      if (first && (d === 'before' || d < first)) continue
      for (const [key, b] of Object.entries(keys)) {
        const [provider, accountId, ...m] = key.split('|')
        const a = saved.accounts[accountId]
        const row = (rows.get(key) ?? rows.set(key, { provider, accountId, accountLabel: a?.label ?? accountId, ...(a?.plan ? { plan: a.plan } : {}), model: m.join('|'), ...empty() }).get(key))
        for (const f of Object.keys(b) as (keyof Bucket)[]) row[f] += b[f]
      }
    }
    const list = [...rows.values()].sort((x, y) => y.input + y.output - (x.input + x.output))
    const totals = list.reduce((s, r) => ({ input: s.input + r.input, output: s.output + r.output, cacheRead: s.cacheRead + r.cacheRead, cacheWrite: s.cacheWrite + r.cacheWrite, turns: s.turns + r.turns, unreported: s.unreported + r.unreported }), empty())
    // A window that has already reset, or a snapshot that is old, is not shown: the number would be stale.
    const fresh = (w?: Window, seenAt = 0) => (w && w.resetsAt * 1000 > t && t - seenAt < LIMIT_STALE_MS ? w : undefined)
    const limits: Record<string, Limits> = {}
    for (const [id, l] of Object.entries(saved.limits)) {
      const fiveHour = fresh(l.fiveHour, l.seenAt)
      const sevenDay = fresh(l.sevenDay, l.seenAt)
      if (fiveHour || sevenDay) limits[id] = { ...(fiveHour ? { fiveHour } : {}), ...(sevenDay ? { sevenDay } : {}), seenAt: l.seenAt }
    }
    const a = saved.active ? saved.accounts[saved.active] : undefined
    const names = Object.fromEntries(Object.keys(limits).map((id) => [id, { label: saved.accounts[id]?.label ?? id, ...(saved.accounts[id]?.plan ? { plan: saved.accounts[id].plan } : {}), provider: saved.accounts[id]?.provider ?? 'claude-local' }]))
    return { range, ...(newer ? { newer } : {}), rows: list, totals, limits, names, ...(a ? { active: { id: a.id, label: a.label, ...(a.plan ? { plan: a.plan } : {}) } } : {}) }
  }

  /** `busy`: accounts the saved keys count into now. Removing one would only bring it back at the next call. */
  async function handle(req: Request, busy: () => string[] = () => []): Promise<Response | null> {
    const url = new URL(req.url)
    if (url.pathname === '/api/usage/account' && req.method === 'DELETE') {
      const id = url.searchParams.get('id') ?? ''
      if (busy().map(resolve).includes(id)) return Response.json({ error: 'this account is in use by a saved key: remove the key first' }, { status: 409 })
      return remove(id) ? Response.json({ ok: true }) : Response.json({ error: 'unknown account' }, { status: 404 })
    }
    if (url.pathname !== '/api/usage' || req.method !== 'GET') return null
    const range = url.searchParams.get('range') ?? 'today'
    if (!(RANGES as readonly string[]).includes(range)) return Response.json({ error: `range: one of ${RANGES.join(', ')}` }, { status: 400 })
    return Response.json(report(range as Range))
  }

  return { record, limit, setActive, previous: (id: string) => saved.limits[id], report, handle, alias, remove, resolve, flush: () => { if (timer) { clearTimeout(timer); flush() } } }
}

export type UsageStore = ReturnType<typeof createUsage>
