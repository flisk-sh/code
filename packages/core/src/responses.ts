// The Responses API, for a person's own ChatGPT plan (ADR-182). OpenAI's rules for a plan: store false, stream true, the whole history in
// `input`, no system items, no max_output_tokens or temperature, and function tools inside a namespace.
import { backoffMs, codeIn, DEFAULT_ATTEMPTS, defaultSleep, events, InferenceError, readCall, replyOf, send, textOf, type ChatOpts, type Msg, type Reply, type ToolCall, type Usage } from './provider'

const TOOLS = 'flisk_code'
type Item = Record<string, unknown>
type Sent = Msg & { tool_calls?: { id: string; function: { name: string; arguments: string } }[] }

export function toInput(messages: Msg[]): { instructions: string; input: Item[] } {
  const first = messages.findIndex((m) => m.role !== 'system')
  const head = first < 0 ? messages : messages.slice(0, first)
  const input = (first < 0 ? [] : (messages.slice(first) as Sent[])).flatMap((m): Item[] => {
    if (m.role === 'tool') return [{ type: 'function_call_output', call_id: m.tool_call_id ?? '', output: textOf(m.content) }]
    if (m.role === 'assistant') {
      const text = textOf(m.content)
      return [
        ...(text ? [{ role: 'assistant', content: [{ type: 'output_text', text }] }] : []),
        ...(m.tool_calls ?? []).map((c) => ({ type: 'function_call', call_id: c.id, namespace: TOOLS, name: c.function.name, arguments: c.function.arguments })),
      ]
    }
    const parts = typeof m.content === 'string' ? [{ type: 'text' as const, text: m.content }] : m.content
    return [{ role: m.role === 'system' ? 'developer' : 'user', content: parts.map((p) => (p.type === 'text' ? { type: 'input_text', text: p.text } : { type: 'input_image', image_url: p.image_url.url })) }]
  })
  return { instructions: head.map((m) => textOf(m.content)).join('\n\n'), input }
}

function usageOf(u: any): Usage | undefined {
  const n = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null)
  const [input, output, cached] = [n(u?.input_tokens), n(u?.output_tokens), n(u?.input_tokens_details?.cached_tokens)]
  if (input === null || output === null) return undefined
  return { input: Math.max(0, input - (cached ?? 0)), output, ...(cached !== null ? { cached } : {}) }
}

/** What a refused plan request means for the person: a 401 is the sign-in, another refusal without a known code is the plan. */
function planError(e: unknown): unknown {
  if (e instanceof InferenceError && e.kind === 'auth' && (!e.reason || e.reason === 'key' || e.reason === 'access')) e.reason = e.status === 401 ? 'signin' : 'plan-off'
  return e
}

// Codes in a stream that pass by themselves. Everything else in a stream is final.
const PASSING: Record<string, 'rate-limit' | 'server'> = { rate_limit_exceeded: 'rate-limit', server_error: 'server', server_is_overloaded: 'server', slow_down: 'server' }

/** One answer. An error that OpenAI reports before any output is waited out, like the same error as an HTTP status. */
export async function chatResponses(o: ChatOpts): Promise<Reply> {
  for (let n = 1; ; n++) {
    let output = false
    try {
      return await once(o, () => { output = true })
    } catch (e) {
      const inStream = e instanceof InferenceError && e.message === STREAM_ERROR && (e.kind === 'rate-limit' || e.kind === 'server')
      if (!inStream || output || o.signal?.aborted || n >= (o.attempts ?? DEFAULT_ATTEMPTS)) throw e
      const wait = backoffMs(e.kind, n, o.random)
      o.onWait?.(wait, e.kind)
      await (o.sleep ?? defaultSleep)(wait)
      if (o.signal?.aborted) throw e
    }
  }
}

const STREAM_ERROR = 'inference stream carried an error'

async function once(o: ChatOpts, onOutput: () => void): Promise<Reply> {
  const body = {
    model: o.model,
    ...toInput(o.messages),
    ...(o.tools?.length ? { tools: [{ type: 'namespace', name: TOOLS, description: 'Tools that work in the project on this computer.', tools: o.tools.map((t) => ({ type: 'function', ...t, strict: false })) }] } : {}),
    store: false,
    stream: true,
  }
  const sent = await send(o, body, 'responses').catch((e) => { throw planError(e) })
  const text: string[] = []
  const calls: ToolCall[] = []
  for await (const ev of events(o, sent)) {
    if (/^response\.output/.test(ev?.type)) onOutput()
    if (ev?.type === 'response.output_item.done') {
      const item = ev.item
      if (item?.type === 'message') for (const c of item.content ?? []) { if (typeof (c?.text ?? c?.refusal) === 'string') text.push(c.text ?? c.refusal) }
      if (item?.type === 'function_call') calls.push(readCall(item.call_id, item.name, item.arguments))
    } else if (ev?.type === 'error' || ev?.type === 'response.failed') {
      const body = ev.response ?? (ev.error ? ev : { error: ev })
      const code = String(body.error?.code ?? body.error?.type)
      throw new InferenceError(Object.hasOwn(PASSING, code) ? PASSING[code] : 'upstream', STREAM_ERROR, undefined, codeIn(body))
    } else if (ev?.type === 'response.completed' || ev?.type === 'response.incomplete') {
      const why = ev.response?.incomplete_details?.reason
      const ended = ev.type === 'response.completed' ? 'stop' : why === 'content_filter' ? why : 'length'
      return replyOf(text.join('\n'), calls, ended, ev.response?.model, usageOf(ev.response?.usage))
    }
  }
  // Only response.completed means success: a stream that just ends was cut.
  throw new InferenceError('network', 'inference stream interrupted')
}
