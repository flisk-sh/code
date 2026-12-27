// Approval route on the second loopback origin (ADR-105, plan sections 6 and 7).
// This module is the only minter of approvals. The loop and tool modules must not import it.
// The approval server ignores cookies: its only credential is the per-launch secret in X-Approval-Nonce.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { APPROVAL_FILES, serveFile } from './static'

export const APPROVAL_TTL_MS = 10 * 60 * 1000
/** Longest argument string the approval page shows. A caller that must not be approved partly unseen refuses longer ones. */
export const CARD_MAX_CHARS = 100_000
export type Status = 'pending' | 'approved' | 'denied' | 'expired' | 'unknown'
export type Switch = 'off' | 'pending' | 'on'

/** One decided card, for the decision log. `expired`: nobody answered in time. `withdrawn`: the asker gave up. */
export interface Decision { approvalId: string; payloadSha256: string; decision: 'approved' | 'denied' | 'expired' | 'withdrawn'; always?: true; tokens?: number; payload: unknown }

export interface ApprovalOpts {
  port: number; secret: string; now?: () => number; ttlMs?: number
  /** Claude (this computer) was left on by the person, and what to do when they turn it on here (ADR-125). */
  aiLogin?: boolean; onAiLogin?: () => void
  /** Autopilot was left confirmed by the person, and what to do when they confirm it here (ADR-163). */
  autopilot?: boolean; onAutopilot?: () => void
  /** Hears each card's end exactly once (ADR-118). When it throws, an approval is refused and the card stays open. */
  onDecision?: (d: Decision) => void
}
interface Entry { payload: unknown; payloadSha256: string; expiresAt: number; state: Exclude<Status, 'unknown'>; exact: boolean; task?: string; note?: string; always?: boolean; tokens?: number }
/** What the person added to a decision: what to do instead, "allow this exact command for this task", or the token cap of a Factory run. */
export interface Extra { note?: string; always?: boolean; tokens?: number }
const NOTE_MAX_CHARS = 2000

const HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
}
const json = (v: unknown, status = 200, extra: Record<string, string> = {}) =>
  Response.json(v, { status, headers: { ...HEADERS, ...extra } as HeadersInit })

function eq(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/** Canonical JSON: object keys sorted at every depth, so equal payloads always hash equally. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`
  }
  return JSON.stringify(v) ?? 'null'
}

export const payloadHash = (payload: unknown) =>
  createHash('sha256').update(canonicalJson(payload)).digest('hex')

/** Exact Host check. Applies to every route, including unknown paths. */
export function checkHost(req: Request, port: number): Response | null {
  return req.headers.get('host') === `127.0.0.1:${port}` ? null : new Response('bad host', { status: 403 })
}

/** Exact Origin check plus Fetch-Metadata. Applies to every mutating request. */
export function checkOrigin(req: Request, port: number): Response | null {
  if (req.headers.get('origin') !== `http://127.0.0.1:${port}`) return new Response('bad origin', { status: 403 })
  const site = req.headers.get('sec-fetch-site')
  if (site !== null && site !== 'same-origin' && site !== 'none') return new Response('bad fetch site', { status: 403 })
  return null
}

/** One-time URL token -> HttpOnly SameSite=Strict session cookie. The name carries the port: cookies ignore ports, so a second instance would otherwise overwrite the first's.  The token is invalid after one successful exchange. */
export function cookieExchange(port: number, cookieName = `fc_session_${port}`) {
  let launchToken: string | null = randomBytes(32).toString('hex')
  let session: string | null = null
  return {
    /** Put this in the launch URL fragment only. Never in a query string, log or response body. */
    get launchToken() { return launchToken },
    /** POST /session with JSON {token}. Host and Origin are checked first. */
    async exchange(req: Request): Promise<Response> {
      const denied = checkHost(req, port) ?? checkOrigin(req, port)
      if (denied) return denied
      const body = (await req.json().catch(() => ({}))) as { token?: unknown }
      if (launchToken === null && typeof body.token === 'string' && body.token !== '') return new Response('link used', { status: 403 })
      if (launchToken === null || typeof body.token !== 'string' || !eq(body.token, launchToken)) {
        return new Response('no token', { status: 403 })
      }
      launchToken = null
      session = randomBytes(32).toString('hex')
      return json({ ok: true }, 200, { 'set-cookie': `${cookieName}=${session}; HttpOnly; SameSite=Strict; Path=/` })
    },
    /** True when the request carries the session cookie issued by a successful exchange. */
    verify(req: Request): boolean {
      if (session === null) return false
      const cookies = req.headers.get('cookie') ?? ''
      const found = cookies.split(';').map((c) => c.trim()).find((c) => c.startsWith(`${cookieName}=`))
      return found !== undefined && eq(found.slice(cookieName.length + 1), session)
    },
  }
}

/** Starts the approval server on 127.0.0.1:port. Returns the minter and status reader. */
export function startApprovalServer(opts: ApprovalOpts) {
  const now = opts.now ?? Date.now
  const ttlMs = opts.ttlMs ?? APPROVAL_TTL_MS
  const records = new Map<string, Entry>()

  // Drop records once they have been expired for one more TTL. Decided records keep their 409 until then.
  function sweep(): void {
    const t = now()
    for (const [id, r] of records) if (t >= r.expiresAt + ttlMs) { status(id); records.delete(id) }
  }

  // The only place approval ids are minted: 128 bits, bound to the canonical payload hash.
  // `exact` lets the page offer "Allow this exact command for this task" for this card (ADR-132).
  function mint(payload: unknown, exact = false, task?: string): { approvalId: string; payloadSha256: string } {
    sweep()
    const approvalId = randomBytes(16).toString('hex')
    const payloadSha256 = payloadHash(payload)
    records.set(approvalId, { payload, payloadSha256, expiresAt: now() + ttlMs, state: 'pending', exact, ...(task ? { task } : {}) })
    return { approvalId, payloadSha256 }
  }

  // Nothing runs on an end that is not an approval, so a log that cannot be written does not keep such a card open.
  function end(id: string, r: Entry, decision: 'denied' | 'expired' | 'withdrawn'): void {
    r.state = decision === 'denied' ? 'denied' : 'expired'
    try {
      tell(id, r, decision)
    } catch (e) {
      console.error(`the decision log could not be written: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  const tell = (id: string, r: Entry, decision: Decision['decision']) => opts.onDecision?.({ approvalId: id, payloadSha256: r.payloadSha256, decision, ...(decision === 'approved' && r.always ? { always: true } : {}), ...(decision === 'approved' && r.tokens ? { tokens: r.tokens } : {}), payload: r.payload })

  function status(id: string): Status {
    const r = records.get(id)
    if (!r) return 'unknown'
    if (r.state === 'pending' && now() >= r.expiresAt) end(id, r, 'expired')
    return r.state
  }

  // The asker gave up (stopped run, hook timeout): the card can no longer be decided.
  function cancel(id: string): void {
    if (status(id) === 'pending') end(id, records.get(id)!, 'withdrawn')
  }

  // Settings the main origin may only ask for: Autopilot (ADR-126, remembered by ADR-163) and Claude (this
  // computer) (ADR-125, which the caller remembers). Only an approval of that card, made here, turns one on.
  const asked: ((id: string) => void)[] = []
  function oneSwitch(payload: object, on = false, turnedOn?: () => void) {
    let ask = ''
    const state = (): Switch => (on ? 'on' : status(ask) === 'pending' ? 'pending' : 'off')
    asked.push((id) => { if (id === ask) { on = true; turnedOn?.() } })
    return {
      state,
      request: (): Switch => { if (state() === 'off') ask = mint(payload).approvalId; return state() },
      off: (): void => { on = false; cancel(ask); ask = '' },
    }
  }
  const autopilot = oneSwitch({ autopilot: true }, opts.autopilot, opts.onAutopilot)
  const aiLogin = oneSwitch({ aiLogin: 'claude' }, opts.aiLogin, opts.onAiLogin)

  // Pending rows for the approval page. Strings are capped so one huge argument cannot flood the page.
  const cap = (v: unknown): unknown =>
    typeof v === 'string' ? (v.length > CARD_MAX_CHARS ? `${v.slice(0, CARD_MAX_CHARS)}... (${v.length - CARD_MAX_CHARS} more characters)` : v)
      : Array.isArray(v) ? v.map(cap)
      : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cap(x)]))
      : v
  function pending(): unknown[] {
    sweep()
    return [...records].filter(([id]) => status(id) === 'pending').map(([id, r]) => ({
      approvalId: id, payloadSha256: r.payloadSha256, expiresAt: r.expiresAt, payload: cap(r.payload), ...(r.exact ? { exact: true } : {}), ...(r.task ? { task: cap(r.task) } : {}),
    }))
  }

  async function decide(req: Request, want: 'approved' | 'denied'): Promise<Response> {
    const denied = checkOrigin(req, opts.port)
    if (denied) return denied
    if (!(req.headers.get('content-type') ?? '').startsWith('application/json')) {
      return json({ error: 'json required' }, 415)
    }
    const header = req.headers.get('x-approval-nonce') ?? ''
    if (!eq(header, opts.secret)) return json({ error: 'bad nonce' }, 403)
    let body: { approvalId?: unknown; payloadSha256?: unknown; nonce?: unknown; note?: unknown; always?: unknown; tokens?: unknown }
    try { body = await req.json() } catch { return json({ error: 'bad json' }, 400) }
    if (typeof body.nonce !== 'string' || !eq(body.nonce, opts.secret)) return json({ error: 'bad nonce' }, 403)
    if (typeof body.approvalId !== 'string' || typeof body.payloadSha256 !== 'string') {
      return json({ error: 'approvalId and payloadSha256 required' }, 400)
    }
    const st = status(body.approvalId)
    if (st === 'unknown') return json({ error: 'not found' }, 404)
    if (st === 'expired') return json({ error: 'expired' }, 410)
    const r = records.get(body.approvalId)!
    if (r.state !== 'pending') return json({ error: 'already decided' }, 409)
    if (!eq(body.payloadSha256, r.payloadSha256)) return json({ error: 'stale payload' }, 409)
    if (want === 'approved' && body.always === true) {
      if (!r.exact) return json({ error: 'this card cannot be allowed for the whole task' }, 400)
      r.always = true
    }
    // Only a card that shows a cap (a Factory plan) takes another one.
    if (want === 'approved' && body.tokens !== undefined) {
      if (typeof (r.payload as { tokenCap?: unknown })?.tokenCap !== 'number') return json({ error: 'this card has no token cap' }, 400)
      if (!Number.isSafeInteger(body.tokens) || (body.tokens as number) < 100_000 || (body.tokens as number) > 1_000_000_000) return json({ error: 'the token cap must be from 0.1 to 1000 million' }, 400)
      r.tokens = body.tokens as number
    }
    if (want === 'denied' && body.note !== undefined) {
      if (typeof body.note !== 'string' || body.note.length > NOTE_MAX_CHARS) return json({ error: `note must be text of at most ${NOTE_MAX_CHARS} characters` }, 400)
      r.note = body.note.trim() || undefined
    }
    if (want === 'denied') end(body.approvalId, r, 'denied')
    else {
      // Written first: an approval that is not in the log starts nothing.
      try { tell(body.approvalId, r, 'approved') } catch { r.always = r.tokens = undefined; return json({ error: 'The decision log could not be written, so nothing was approved. Check the disk, then try again.' }, 500) }
      r.state = 'approved'
    }
    if (want === 'approved') for (const turnOn of asked) turnOn(body.approvalId)
    return json({ ok: true, decision: want })
  }

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: opts.port,
    async fetch(req) {
      const denied = checkHost(req, opts.port)
      if (denied) return denied
      const { pathname } = new URL(req.url)
      // Static page and assets carry no secret; the secret reaches the page only through the URL fragment.
      const file = req.method === 'GET' ? APPROVAL_FILES.get(pathname) : undefined
      if (file) return serveFile(file, HEADERS)
      if (pathname === '/pending') {
        if (req.method !== 'GET') return json({ error: 'method not allowed' }, 405)
        if (!eq(req.headers.get('x-approval-nonce') ?? '', opts.secret)) return json({ error: 'bad nonce' }, 403)
        return json({ approvals: pending() })
      }
      if (pathname === '/approve' || pathname === '/deny') {
        if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405)
        return decide(req, pathname === '/approve' ? 'approved' : 'denied')
      }
      return json({ error: 'not found' }, 404)
    },
  })
  // Port 0 asks the OS for a free port; the Origin check reads opts.port on every request, so record it.
  if (opts.port === 0) opts.port = server.port as number
  const extra = (id: string): Extra => ({ note: records.get(id)?.note, always: records.get(id)?.always, tokens: records.get(id)?.tokens })
  return { server, url: `http://127.0.0.1:${server.port}`, extra, mint, status, cancel, autopilot, aiLogin, recordCount: () => records.size }
}

/** The approval origin as the agent runtime sees it: open a card for a payload, read its status, and the secret the page must echo. */
export function startApprovals(opts: ApprovalOpts) {
  const s = startApprovalServer(opts)
  return {
    server: s.server,
    url: s.url,
    secret: opts.secret,
    status: s.status,
    cancel: s.cancel,
    autopilot: s.autopilot.state,
    requestAutopilot: s.autopilot.request,
    withdrawAutopilot: s.autopilot.off,
    aiLogin: s.aiLogin,
    extra: s.extra,
    open: (payload: unknown, exact?: boolean, task?: string): string => s.mint(payload, exact, task).approvalId,
  }
}
