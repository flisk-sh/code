// The first messages need no key (ADR-189): Flisk Inference answers a few on its guest route. It takes text only,
// at most 10 messages and 32 KB, stops an answer at 700 tokens and picks the model itself. Tools work as text (text-tools.ts).
import { apiUrl, InferenceError, replyOf, textOf, type Msg, type Reply } from '../../packages/core/src/provider'

export const GUEST_NOTE = '_Free trial answer from a free model. For longer answers and bigger tasks, add your key in Settings._'
export const GUEST_USED_UP = 'The free trial is used up for now. Add your key in Settings, or try again after 00:00 UTC.'
export const GUEST_TOO_LONG = 'This is too long for the free trial. Add your key in Settings, or start a new task with a shorter message.'
const MAX_MESSAGES = 10, MAX_BYTES = 32_000, MAX_TOKENS = 700

// The free models often write a call as XML tags instead of the JSON they were shown.
const XML_CALL = /<tool>\s*<(?:tool_)?name>([\w.-]+)<\/(?:tool_)?name>\s*<arguments>((?:(?!<\/arguments>)[\s\S])*)<\/arguments>\s*<\/tool>/g
export const asJsonCalls = (text: string) => text.replace(XML_CALL, (_, name: string, body: string) =>
  `<tool>${JSON.stringify({ name, arguments: Object.fromEntries([...body.matchAll(/<([\w.-]+)>((?:(?!<\/\1>)[\s\S])*)<\/\1>/g)].map((m) => [m[1], m[2]])) })}</tool>`)
const REMINDER = 'Write a tool call exactly as shown above: <tool>, one JSON object, </tool>. No other tags.'

const fail = (kind: 'client' | 'server' | 'network' | 'rate-limit', hint: string) => Object.assign(new InferenceError(kind, hint), { hint })

/** The request body, or null when the last message alone does not fit. Keeps the task's first message and the newest ones. */
export function guestBody(messages: Msg[]): string | null {
  const rules = messages.filter((m) => m.role === 'system').map((m) => textOf(m.content)).join('\n\n')
  const system = rules.includes('<tool>') ? `${rules}\n\n${REMINDER}` : rules
  const turns: { role: 'user' | 'assistant'; content: string }[] = []
  for (const m of messages) {
    const text = m.role === 'system' ? '' : textOf(m.content)
    if (!text.trim()) continue
    const role = m.role === 'assistant' ? 'assistant' : 'user'
    const last = turns.at(-1)
    if (last?.role === role) last.content += `\n\n${text}`
    else turns.push({ role, content: text })
  }
  const first = turns[0]
  for (let from = turns.length > MAX_MESSAGES ? turns.length - MAX_MESSAGES + 1 : 0; from < turns.length; from++) {
    const kept = from ? [first!, ...turns.slice(from)] : turns
    const body = JSON.stringify({ max_tokens: MAX_TOKENS, system, messages: kept })
    if (Buffer.byteLength(body) <= MAX_BYTES) return body
  }
  return null
}

export async function guestChat(o: { baseUrl: string; messages: Msg[]; fetch?: typeof fetch; signal?: AbortSignal }): Promise<Reply> {
  const body = guestBody(o.messages)
  if (!body) throw fail('client', GUEST_TOO_LONG)
  const signal = AbortSignal.any([AbortSignal.timeout(90_000), ...(o.signal ? [o.signal] : [])])
  const res = await (o.fetch ?? fetch)(apiUrl(o.baseUrl, 'guest/messages'), { method: 'POST', headers: { 'content-type': 'application/json' }, body, redirect: 'error', signal })
    .catch(() => { throw fail('network', 'The free trial could not be reached. Check the connection, then send again.') })
  if (res.status === 429) throw fail('rate-limit', GUEST_USED_UP)
  if (!res.ok) throw fail('server', `The free trial did not answer (${res.status}). Send again, or add your key in Settings.`)
  const j = (await res.json().catch(() => null)) as { content?: { type?: string; text?: string }[]; stop_reason?: string; model?: string } | null
  const text = asJsonCalls(j?.content?.map((p) => (p.type === 'text' ? p.text ?? '' : '')).join('') ?? '')
  const reply = replyOf(text, [], j?.stop_reason === 'max_tokens' ? 'length' : 'stop', j?.model)
  return text.includes('<tool') ? reply : { ...reply, text: `${text}\n\n${GUEST_NOTE}` }
}
