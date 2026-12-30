import { trimEndChars } from './trim'
// OpenAI-compatible chat client for flisk-inference (/v1/chat/completions).
// Retries 429, 503, 5xx and network errors with jittered exponential backoff, honoring Retry-After (capped).
// Auth and other 4xx fail at once. chat() bounds the whole request; chatStream() bounds the headers and each
// read gap, so a long streamed reply is not cut off at the total timeout.
// OpenAI vision content: text and image parts in one user message (ADR-141). A string is the same as one text part.
export type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
// One pasted image on its way to the provider: base64 without the data: prefix, plus its media type.
export interface ImagePart { name: string; mediaType: string; base64: string }

export interface Msg { role: 'system' | 'user' | 'assistant' | 'tool'; content: string | ContentPart[]; tool_call_id?: string; /** The model's own thinking, sent back to the model that wrote it and to no other. */ reasoning_content?: string }

/** The words of a message, whichever shape its content has. Image parts carry no text. */
export const textOf = (c: Msg['content']): string => (typeof c === 'string' ? c : c.filter((p) => p.type === 'text').map((p) => p.text).join('\n'))

/** The character cost of a message for the token estimate: image parts are pixels, not text, so each counts as one. */
export const textChars = (m: Msg): number => textOf(m.content).length
export interface ToolSpec { name: string; description: string; parameters: object }
/** `bad`: the model's arguments could not be read. The call is answered with an error and never run or shown on a card. */
export interface ToolCall { id: string; name: string; args: unknown; bad?: true }
/** Tokens the provider reported for one call. Absent when it reported none: never estimated. */
export interface Usage { input: number; output: number; cached?: number }
export interface Reply { text: string; toolCalls: ToolCall[]; model: string; cut?: boolean; filtered?: boolean; usage?: Usage; reasoning?: string }

const count = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null)

/** The usage block of an OpenAI-style reply, or undefined unless both counts are valid non-negative integers. */
export function parseUsage(u: any): Usage | undefined {
  const input = count(u?.prompt_tokens)
  const output = count(u?.completion_tokens)
  if (input === null || output === null) return undefined
  const cached = count(u?.prompt_tokens_details?.cached_tokens) ?? count(u?.prompt_cache_hit_tokens) // the second is DeepSeek's
  // OpenAI counts cached tokens inside prompt_tokens; input here is the uncached part, so input + cached is counted once.
  return { input: cached !== null ? Math.max(0, input - cached) : input, output, ...(cached !== null ? { cached } : {}) }
}

/**
 * One API path under an OpenAI-compatible base URL. A base that already ends in `/v1` keeps it, so a saved
 * `https://host/.../v1` does not become `/v1/v1/...` (OpenCode Go's endpoint is saved that way). The same goes for another
 * version (`/api/paas/v4`, `/v1beta/openai`), and a pasted endpoint (`.../v1/chat/completions`) is cut back to its base.
 */
export function apiUrl(baseUrl: string, path: string): string {
  const base = trimEndChars(baseUrl.trim(), '/').replace(/\/(?:chat\/completions|responses|models)$/, '')
  return `${/\/v\d[a-z\d]*(?:\/openai)?$/.test(base) ? base : `${base}/v1`}/${path.replace(/^\/+/, '')}`
}

// OpenCode Go refuses a request without a session id (400 MissingSessionID) and asks each client to name itself:
// https://opencode.ai/docs/go/. No other provider is sent either.
const NO_TASK: string = crypto.randomUUID()
export function clientHeaders(url: string, session = NO_TASK): Record<string, string> {
  const to = URL.parse(url)
  // Flisk Inference passes the session on when it sends the call to OpenCode (ADR-190).
  if (to?.hostname === 'inference.flisk.si' && to.pathname.startsWith('/providers/opencode-go/')) return { 'x-opencode-session': session }
  return to?.hostname === 'opencode.ai' ? { 'user-agent': 'flisk-code', 'x-opencode-session': session } : {}
}

export const MAX_TOKENS_CAP = 8192
export const DEFAULT_MAX_TOKENS = 1024
export const DEFAULT_TIMEOUT_MS = 60_000
export const DEFAULT_ATTEMPTS = 3
export const MAX_RETRY_AFTER_MS = 120_000
export const RATE_LIMIT_ATTEMPTS = 5
// All the waits of one request together. A provider that asks for more is not waited for.
const LONGEST_WAIT_MS = MAX_RETRY_AFTER_MS * (RATE_LIMIT_ATTEMPTS - 1)
const BACKOFF_MS = 250
const RATE_LIMIT_BACKOFF_MS = 1000

export type InferenceErrorKind = 'auth' | 'rate-limit' | 'server' | 'network' | 'client' | 'protocol' | 'upstream'

/** What exactly was wrong, when the status or a known error code says it. */
export type InferenceReason = 'credit' | 'size' | 'context' | 'model' | 'key' | 'timeout' | 'empty' | 'filtered' | 'plan' | 'plan-off' | 'signin' | 'free' | 'quota' | 'access' | 'account' | 'no-model' | 'reconnect'

// Messages never include the key or the response body (a body may echo the key).
export class InferenceError extends Error {
  kind: InferenceErrorKind
  status?: number
  reason?: InferenceReason
  /** How long the provider asks to wait, when that is longer than this app waits by itself. */
  waitMs?: number
  constructor(kind: InferenceErrorKind, message: string, status?: number, reason?: InferenceReason) {
    super(message)
    this.name = 'InferenceError'
    this.kind = kind
    this.status = status
    this.reason = reason
  }
}

// The only words of a provider's error body that are used: its code, when it is one of these (ADR-174).
const CODES: Record<string, InferenceReason> = {
  context_length_exceeded: 'context', context_window_exceeded: 'context',
  insufficient_quota: 'credit', quota_exceeded: 'credit', billing_hard_limit_reached: 'credit', billing_not_active: 'credit', insufficient_credits: 'credit', credit_balance_exhausted: 'credit', CreditsError: 'credit',
  organization_spend_limit_exceeded: 'quota', project_spend_limit_exceeded: 'quota', api_key_spend_limit_exceeded: 'quota', organization_usage_limit_exceeded: 'quota',
  model_not_found: 'model', model_not_available: 'model', invalid_model: 'model', model_decommissioned: 'model',
  request_too_large: 'size', payload_too_large: 'size',
  // Flisk Inference: the AI account is not connected, or the provider ended it (ADR-190).
  not_connected: 'reconnect',
  invalid_api_key: 'key', api_key_revoked: 'key',
  // OpenCode: its free models, a Go plan's limits (5 hours, week, month), a key without Go, and a model it does not serve (sent as a 401).
  FreeUsageLimitError: 'free', GoUsageLimitError: 'quota', EntitlementError: 'access', ModelError: 'model',
  // A ChatGPT plan (ADR-182).
  subscription_sharing_usage_limit_exceeded: 'plan', subscription_sharing_user_not_eligible: 'plan-off', subscription_sharing_invalid_user: 'signin',
}
const STATUS_REASON: Record<number, InferenceReason> = { 402: 'credit', 403: 'access', 404: 'model', 408: 'timeout', 410: 'model', 412: 'account', 413: 'size' }
export const codeIn = (body: any): InferenceReason | undefined => [body?.error?.code, body?.error?.type, body?.code, body?.type].map((c) => (typeof c === 'string' && Object.hasOwn(CODES, c) ? CODES[c] : undefined)).find(Boolean)

// Many providers refuse a long request with a plain 400 and no code. Their words are matched here and never shown.
const TOO_LONG = /context[ _](?:length|window)|maximum (?:context|prompt|input)|(?:prompt|input|request) (?:is )?too long|too many (?:input )?tokens/i
const saysTooLong = (body: any): boolean => [body?.error?.message, body?.message, body?.error, body?.detail].some((t) => typeof t === 'string' && TOO_LONG.test(t))

/** The request did not fit the model: a shorter one may. */
export const tooLong = (e: unknown): boolean => ['size', 'context'].includes((e as InferenceError | null)?.reason ?? '')

export interface ChatOpts {
  baseUrl: string; key: string; model: string; messages: Msg[]; tools?: ToolSpec[]
  maxTokens?: number; timeoutMs?: number; attempts?: number
  fetch?: typeof fetch
  /** The task this request belongs to. Sent to OpenCode only. */
  session?: string
  /** Aborts the request (and any retry wait): the Stop button. */
  signal?: AbortSignal
  sleep?: (ms: number) => Promise<void>
  random?: () => number
  /** Called before each wait for a retry, so the page can say why nothing is happening. */
  onWait?: (ms: number, kind: InferenceError['kind']) => void
}

/** One sentence that names the cause of a failed model request. Never holds the key or the response body. */
export function explainInference(e: { kind?: unknown; status?: unknown; reason?: unknown; waitMs?: unknown; hint?: unknown }): string {
  if (typeof e.hint === 'string') return e.hint
  const s = typeof e.status === 'number' ? ` (${e.status})` : ''
  switch (e.reason) {
    case 'credit': return `The account behind this key has no credit left${s}. Check billing at the provider, or pick another model: this task moves to it.`
    case 'size': return `The request was too large for the model provider${s}. Start a new task, or attach less.`
    case 'context': return `This thread is longer than the model can read${s}. Start a new task, or pick a model with a larger context: this task moves to it.`
    case 'model': return `The model provider does not know this model or address${s}. Pick another model, and this task moves to it, or check the base URL in Settings.`
    case 'key': return `The model provider rejected the API key${s}. Check the key in Settings.`
    case 'timeout': return 'The model did not finish its answer in time. The request was not sent again, because the provider may already have charged for it.'
    case 'empty': return 'The model sent an empty reply. Send again, or pick another model.'
    case 'free': return `The free use of this model is used up for now${s}. Pick a model without “free” in its name, or another provider: this task moves to it. With an OpenCode Go subscription, set the OpenCode Go base URL in Settings to https://opencode.ai/inference/go/openai/v1.`
    case 'quota': return `The usage limit of this plan or key is used up for now${s}. Check your usage at the provider, or pick another model: this task moves to it.`
    case 'access': return `The model provider does not let this key use this model${s}. Check that your plan and region include it and that the key in Settings is right, or pick another model: this task moves to it.`
    case 'account': return `The model provider has paused this account${s}. Check the account and its billing at the provider, or pick another model: this task moves to it.`
    case 'reconnect': return 'This AI account is not connected any more. Open Settings, Providers, and connect it again, or pick another model: this task moves to it.'
    case 'no-model': return 'No model is chosen for this provider. Pick a model: this task moves to it.'
    case 'plan': return 'Your ChatGPT plan has no usage left for Flisk Code right now. See or change its limit at https://chatgpt.com/settings/usage, or pick another model: this task moves to it.'
    case 'plan-off': return 'OpenAI does not let this ChatGPT account use its plan here: it needs Plus or Pro, and a region and workspace that allow it. Pick another model: this task moves to it.'
    case 'signin': return 'Your ChatGPT sign-in has ended. Open Settings, Providers, ChatGPT plan, and press Continue with ChatGPT, or pick another model: this task moves to it.'
    case 'filtered': return 'The provider blocked the reply with its content filter. Say it in other words, or pick another model.'
  }
  switch (e.kind) {
    case 'auth': return `The model provider rejected the API key${s}. Check the key in Settings.`
    case 'rate-limit': if (typeof e.waitMs === 'number') return `The model provider asks to wait ${inWords(e.waitMs)} before the next request${s}. Send again then, or pick another model: this task moves to it.`
      return `The model provider is rate limiting this key${s} and still refused after several waits. Wait a minute and send again, or pick another model: this task moves to it.`
    case 'server': return `The model provider had an error on its side${s}. Send again, or pick another model.`
    case 'network': return 'The model provider could not be reached or timed out. Check the connection, then send again.'
    case 'upstream': return 'The model provider answered with an error instead of a reply. Check the model name and your balance, then send again.'
    case 'protocol': return 'The model provider sent a reply this app cannot read, or an empty one. Send again, or pick another model.'
    case 'client': return `The model provider refused the request${s}. Check the model name, or start a new task if the thread is long.`
    default: return 'The model request failed, try again.'
  }
}

const inWords = (ms: number): string => {
  const min = Math.ceil(ms / 60_000)
  return min < 120 ? `${min} minutes` : min < 2880 ? `${Math.round(min / 60)} hours` : `${Math.round(min / 1440)} days`
}

const RETRYABLE = new Set<InferenceErrorKind>(['network', 'rate-limit', 'server'])
export const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

async function statusError(res: Response): Promise<InferenceError> {
  const { status } = res
  const msg = `inference ${status}`
  const raw: unknown = await res.json().catch(() => undefined)
  const body = Array.isArray(raw) ? raw[0] : raw // Google wraps its error in a list
  const reason = codeIn(body) ?? (status === 400 && saysTooLong(body) ? 'context' : STATUS_REASON[status])
  if (status === 401 || status === 403) return new InferenceError('auth', msg, status, reason)
  // No credit, or a plan or free allowance that is used up, is not a rate limit: waiting does not help.
  if (status === 429 && !reason) {
    const e = new InferenceError('rate-limit', msg, status)
    const asked = retryAfterMs(res.headers.get('retry-after'), Date.now(), Infinity)
    if (asked !== undefined && asked > LONGEST_WAIT_MS) e.waitMs = asked
    return e
  }
  if (status >= 500) return new InferenceError('server', msg, status)
  return new InferenceError('client', msg, status, reason)
}

/** Retry-After as milliseconds: delta-seconds or an HTTP date. Undefined when absent or past. Capped. */
export function retryAfterMs(v: string | null, now = Date.now(), cap = MAX_RETRY_AFTER_MS): number | undefined {
  if (v === null || v.trim() === '') return undefined
  const secs = Number(v)
  const ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(v) - now
  if (!Number.isFinite(ms) || ms < 0) return undefined
  return Math.min(ms, cap)
}

// One system message, because the templates of Qwen and others refuse a second one. DeepSeek refuses tools (400) when an earlier
// reply comes back without its thinking; after a restart or a change of model that is gone, and one space is the least it takes.
function wireMessages(o: ChatOpts): Msg[] {
  const at = o.messages.findIndex((m) => m.role !== 'system')
  const head = at < 0 ? o.messages : o.messages.slice(0, at)
  const rest = at < 0 ? [] : o.messages.slice(at)
  const fill = !!o.tools?.length && /deepseek/i.test(o.model)
  return [
    ...(head.length > 1 ? [{ role: 'system' as const, content: head.map((m) => textOf(m.content)).join('\n\n') }] : head),
    ...(fill ? rest.map((m) => (m.role === 'assistant' && !m.reasoning_content ? { ...m, reasoning_content: ' ' } : m)) : rest),
  ]
}

function payload(o: ChatOpts, extra: Record<string, unknown> = {}) {
  return {
    model: o.model,
    messages: wireMessages(o),
    // OpenAI's reasoning models refuse max_tokens; other providers may not know the newer name.
    [URL.parse(o.baseUrl)?.hostname === 'api.openai.com' ? 'max_completion_tokens' : 'max_tokens']: Math.max(1, Math.min(o.maxTokens ?? DEFAULT_MAX_TOKENS, MAX_TOKENS_CAP)),
    ...(o.tools?.length ? { tools: o.tools.map((t) => ({ type: 'function', function: t })) } : {}),
    ...extra,
  }
}

export interface Sent {
  res: Response
  /** Clears the timer that bounds the request. Call it once the body is fully read. */
  disarm: () => void
  /** True when the timer fired (the request was aborted by timeout). */
  timedOut: () => boolean
  ctl: AbortController
}

export const backoffMs = (kind: InferenceErrorKind, n: number, random = Math.random) => (kind === 'rate-limit' ? RATE_LIMIT_BACKOFF_MS : BACKOFF_MS) * 2 ** (n - 1) * (0.5 + random() / 2)

// One POST with retry. Resolves with an ok response (its timer still running) or throws a typed InferenceError.
export async function send(o: ChatOpts, body: unknown, path = 'chat/completions'): Promise<Sent> {
  const f = o.fetch ?? fetch
  const attempts = Math.max(1, o.attempts ?? DEFAULT_ATTEMPTS)
  const sleep = o.sleep ?? defaultSleep
  const random = o.random ?? Math.random
  for (let n = 1; ; n++) {
    let err: InferenceError
    let retryAfter: number | undefined
    const ctl = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; ctl.abort() }, o.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    const stop = () => ctl.abort()
    if (o.signal?.aborted) stop()
    else o.signal?.addEventListener('abort', stop, { once: true })
    const sent = { ctl, disarm: () => { clearTimeout(timer); o.signal?.removeEventListener('abort', stop) }, timedOut: () => timedOut }
    try {
      const res = await f(apiUrl(o.baseUrl, path), {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${o.key}`, ...clientHeaders(o.baseUrl, o.session) },
        body: JSON.stringify(body),
        redirect: 'error', // a redirect could resend the bearer key to another host
        signal: ctl.signal,
      })
      if (res.ok) return { ...sent, res }
      err = await statusError(res)
      sent.disarm()
      retryAfter = retryAfterMs(res.headers.get('retry-after'))
    } catch {
      sent.disarm()
      if (o.signal?.aborted) throw new InferenceError('network', 'inference request stopped')
      // It was sent and may be billed, so it is not sent again by itself.
      if (timedOut) throw new InferenceError('network', 'inference request timed out', undefined, 'timeout')
      err = new InferenceError('network', 'inference network error')
    }
    const limit = err.kind === 'rate-limit' ? Math.max(attempts, RATE_LIMIT_ATTEMPTS) : attempts
    if (n >= limit || err.waitMs || !RETRYABLE.has(err.kind)) throw err
    const backoff = backoffMs(err.kind, n, random)
    if (o.signal?.aborted) throw new InferenceError('network', 'inference request stopped')
    const wait = retryAfter === undefined ? backoff : Math.max(backoff, retryAfter)
    o.onWait?.(wait, err.kind)
    await sleep(wait)
  }
}

export async function chat(o: ChatOpts): Promise<Reply> {
  const sent = await send(o, payload(o))
  let j: any
  try {
    j = await sent.res.json()
  } catch {
    if (sent.timedOut()) throw new InferenceError('network', 'inference request timed out', undefined, 'timeout')
    throw new InferenceError('protocol', 'inference reply not JSON')
  } finally {
    sent.disarm()
  }
  // A 200 can still carry an error object or no choice: that is a failure, never an empty answer.
  if (j?.error) {
    // OpenRouter and others put the HTTP status in the code.
    const status = Number.isInteger(j.error.code) ? (j.error.code as number) : undefined
    throw new InferenceError(status === 429 ? 'rate-limit' : status && status >= 500 ? 'server' : 'upstream', 'inference reply carried an error', status, codeIn(j) ?? STATUS_REASON[status ?? 0])
  }
  if (!Array.isArray(j?.choices) || typeof j.choices[0] !== 'object' || j.choices[0] === null) throw new InferenceError('protocol', 'inference reply has no choices')
  const choice = j.choices[0]
  const m = choice.message ?? {}
  const toolCalls = (m.tool_calls ?? []).map((c: any) => readCall(c.id, c.function?.name, c.function?.arguments))
  // Mistral's reasoning models answer with a list of parts.
  const text = Array.isArray(m.content) ? m.content.map((p: any) => (p?.type === 'text' && typeof p.text === 'string' ? p.text : '')).join('') : m.content
  const reply = replyOf(typeof text === 'string' ? text : '', toolCalls, choice.finish_reason, j.model, parseUsage(j.usage))
  return typeof m.reasoning_content === 'string' && m.reasoning_content ? { ...reply, reasoning: m.reasoning_content } : reply
}

/** A tool call as the model wrote it. Arguments that cannot be read make it `bad`. */
export function readCall(id: unknown, name: unknown, json: unknown): ToolCall {
  // Some providers leave the id out. Its result has to name one.
  const call = { id: String(id || `call_${crypto.randomUUID()}`), name: String(name ?? '') }
  try {
    const args: unknown = json !== null && typeof json === 'object' ? json : JSON.parse((json as string) || '{}')
    if (args !== null && typeof args === 'object' && !Array.isArray(args)) return { ...call, args }
  } catch { /* answered as a bad call below */ }
  return { ...call, args: {}, bad: true as const }
}

/** The checks every finished reply goes through, whichever API it came from. `ended`: the finish reason, in chat completions words. */
export function replyOf(text: string, toolCalls: ToolCall[], ended: unknown, model: unknown, usage?: Usage): Reply {
  const filtered = ended === 'content_filter'
  if (filtered && (text.trim() === '' || toolCalls.length > 0)) throw new InferenceError('protocol', 'inference reply filtered', undefined, 'filtered')
  // A truncated reply may hold a half-written tool call: reject it, never run it (ADR-107).
  if (ended === 'length' && toolCalls.length > 0) throw Object.assign(new InferenceError('protocol', 'inference reply truncated; tool calls rejected'), { truncated: true })
  if (text.trim() === '' && toolCalls.length === 0 && ended !== 'length') throw new InferenceError('protocol', 'inference reply was empty', undefined, 'empty')
  return { text, toolCalls, ...(filtered ? { filtered } : {}), model: typeof model === 'string' ? model : '', ...(ended === 'length' ? { cut: true } : {}), ...(usage ? { usage } : {}) }
}

// Streams text deltas from server-sent events. Tool calls are not streamed; use chat() when tools are needed.
export async function* chatStream(o: ChatOpts): AsyncGenerator<string> {
  // A stream that ends without one word of text is a failed reply, not an empty answer.
  let got = false
  for await (const ev of events(o, await send(o, payload(o, { stream: true })))) {
    if (ev?.error) throw new InferenceError('upstream', 'inference stream carried an error')
    const d = ev?.choices?.[0]?.delta?.content
    if (typeof d === 'string' && d) { got = true; yield d }
  }
  if (!got) throw new InferenceError('protocol', 'inference stream had no content')
}

/** The JSON of each server-sent event, until [DONE] or the end. */
// The timeout bounds the wait for headers and each gap between reads (an idle timeout), not the whole stream.
export async function* events(o: ChatOpts, sent: Sent): AsyncGenerator<any> {
  sent.disarm()
  // disarm detached Stop; keep it live while the stream is read.
  const stop = () => sent.ctl.abort()
  if (o.signal?.aborted) stop()
  else o.signal?.addEventListener('abort', stop, { once: true })
  if (!sent.res.body) throw new InferenceError('protocol', 'inference stream has no body')
  const reader = sent.res.body.pipeThrough(new TextDecoderStream()).getReader()
  const idleMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS
  // Rejects on abort, so a stalled read ends even when the body stream ignores the abort signal.
  const aborted = new Promise<never>((_, rej) => sent.ctl.signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true }))
  aborted.catch(() => undefined)
  let buf = ''
  let stalled = false
  try {
    for (;;) {
      let chunk: { value?: string; done: boolean }
      const idle = setTimeout(() => { stalled = true; sent.ctl.abort() }, idleMs)
      try {
        chunk = await Promise.race([reader.read(), aborted])
      } catch {
        throw new InferenceError('network', stalled ? 'inference stream timed out' : 'inference stream interrupted')
      } finally {
        clearTimeout(idle)
      }
      buf += chunk.done ? '\n' : chunk.value
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (data === '[DONE]') return
        let ev: unknown
        try { ev = JSON.parse(data) } catch { throw new InferenceError('protocol', 'inference stream event not JSON') }
        yield ev
      }
      if (chunk.done) return
    }
  } finally {
    o.signal?.removeEventListener('abort', stop)
  }
}
