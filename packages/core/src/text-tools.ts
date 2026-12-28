// Text-protocol tool calls for models without native function calling: <tool>{"name":..,"arguments":{..}}</tool>.
import type { Msg, Reply, ToolCall, ToolSpec } from './provider'

export const MAX_TEXT_CALLS = 4

export function toolPrompt(tools: ToolSpec[]): string {
  const list = tools.map((t) => `- ${t.name}: ${t.description}\n  params: ${JSON.stringify(t.parameters)}`).join('\n')
  return [
    'To use a tool, reply with a line like:',
    '<tool>{"name":"TOOL_NAME","arguments":{...}}</tool>',
    'One call per block. After the call(s), stop and wait for the result.',
    'Available tools:',
    list,
  ].join('\n')
}

const BLOCK = /<tool>([\s\S]*?)<\/tool>/
// Small models get the closing tag wrong (<tool>, <\/tool>, </tool_call>) or leave it out. That is only
// accepted for a JSON object after a <tool> that starts a line (indented under 4 spaces), with the bad tag
// ending its line. With no closing tag at all, nothing but other calls may come before it.
const SLOPPY = /<tool>\s*(\{(?:(?!<\/?tool>)[\s\S])*?\})(?:\s*(?!<\/tool>)(<\\?\/?[ \t]*tool(?:_call)?[ \t]*>)(?=[ \t\r]*(?:(?:```|~~~)[ \t\r]*)?(?:\n|$))|(?=\s*(?:(?:```|~~~)\s*)?$))/
const CALL = new RegExp(`${SLOPPY.source}|${BLOCK.source}`, 'g')

// Where the code fence still open at the end of `head` starts. `wraps`: nothing but the fence precedes the call.
function openFence(head: string): { at: number; wraps: boolean } | null {
  let open: { at: number; mark: string } | null = null
  for (const m of head.matchAll(/^ {0,3}(?=(`{3,}|~{3,}))\1(.*)$/gm)) {
    if (!open) open = { at: m.index, mark: m[1]! }
    else if (m[1]!.startsWith(open.mark) && !m[2]!.trim()) open = null
  }
  return open && { at: open.at, wraps: /^ {0,3}(?:`{3,}|~{3,})[a-z]*\s*$/.test(head.slice(open.at)) }
}

export function parseTextToolCalls(content: string): { text: string; calls: ToolCall[] } {
  const calls: ToolCall[] = []
  try {
    const source = String(content ?? '')
    let text = ''
    let done = 0
    for (const m of source.matchAll(CALL)) {
      if (calls.length >= MAX_TEXT_CALLS) break
      const [whole, sloppy, closer, strict] = m
      const head = source.slice(0, m.index)
      const fence = openFence(head)
      const before = text + source.slice(done, fence?.wraps ? fence.at : m.index)
      // An example (quoted, indented or fenced after other text) is not a call.
      if (sloppy !== undefined) {
        if (!/(?:^|\n) {0,3}(?:(?:```|~~~)[a-z]*[ \t]*)?$/.test(head)) continue
        if (fence && head.slice(0, fence.at).trim()) continue
        if (!closer && before.trim()) continue
      }
      try {
        const j = JSON.parse((sloppy ?? strict ?? '').trim())
        if (!j || typeof j !== 'object' || typeof j.name !== 'string' || !j.name) continue
        calls.push({ id: `tt_${calls.length + 1}`, name: j.name, args: j.arguments ?? {} })
      } catch { continue }
      text = before
      done = m.index + whole.length
      if (fence?.wraps) done += /^\s*(?:```|~~~)/.exec(source.slice(done))?.[0].length ?? 0
    }
    return { text: (text + source.slice(done)).trim(), calls }
  } catch {
    return { text: String(content ?? ''), calls: [] }
  }
}

// Some models (Flisk Wolf) write a call as <parameter name=path>…</parameter> and often leave out which tool it is.
// Read only when the reply starts with <tool>, so an example in a sentence is never a call. A missing name is filled in
// only when exactly one tool takes these arguments; anything else stays unread and hideBroken() replaces it.
const HEAD = /^\s*<tool(?:[ \t]+name=["']?([\w.-]+)["']?)?[ \t]*>\s*(?:<function=([\w.-]+)>)?/
const PARAM_OPEN = /^\s*<parameter[ \t]*(?:name)?=["']?([\w.-]+)["']?[ \t]*>/
const TAIL = /^\s*(?:<\/function>\s*)?<\/tool>/
const PARAM_END = '</parameter>'

// One block at the start of `s`, read tag by tag so that the work stays linear in its length.
function paramBlock(s: string): { named?: string; args: Record<string, string>; rest: string } | null {
  const head = HEAD.exec(s)
  if (!head) return null
  const args: [string, string][] = []
  let rest = s.slice(head[0].length)
  for (let m; (m = PARAM_OPEN.exec(rest)); ) {
    const end = rest.indexOf(PARAM_END, m[0].length)
    if (end < 0) return null
    const v = rest.slice(m[0].length, end)
    // One line break after the opening tag and one before the closing tag are layout, not part of the value.
    args.push([m[1]!, v.includes('\n') ? v.replace(/^[ \t]*\r?\n/, '').replace(/\r?\n$/, '') : v.trim()])
    rest = rest.slice(end + PARAM_END.length)
  }
  const tail = TAIL.exec(rest)
  return args.length && tail ? { named: head[1] ?? head[2], args: Object.fromEntries(args), rest: rest.slice(tail[0].length) } : null
}

export function parseParamCalls(content: string, tools: ToolSpec[]): { text: string; calls: ToolCall[] } {
  const calls: ToolCall[] = []
  let rest = content
  for (let b; calls.length < MAX_TEXT_CALLS && (b = paramBlock(rest)); rest = b.rest) {
    const { named, args } = b
    const fits = tools.filter((t) => {
      const { properties = {}, required = [] } = t.parameters as { properties?: Record<string, unknown>; required?: string[] }
      return required.length > 0 && required.every((k) => k in args) && Object.keys(args).every((k) => Object.hasOwn(properties, k))
    })
    const name = named ? tools.find((t) => t.name === named)?.name : fits.length === 1 ? fits[0]!.name : undefined
    if (!name) break
    calls.push({ id: `tt_${calls.length + 1}`, name, args })
  }
  return { text: rest.trim(), calls }
}

export const BROKEN_CALL_NOTE =
  'The model tried to use a tool, but wrote the request in a broken form, so nothing was run. Ask again, or pick another model.'

// Replaces what is left of an unreadable call with plain words, so the raw block is never shown or saved.
function hideBroken(text: string): string {
  const open = /(?:^\s*(?:(?:```|~~~)[a-z]*\s*)?<tool>(?=\s*(?:\{|<parameter\b|<function=|$))|(?<=^|\n) {0,3}(?:(?:```|~~~)[a-z]*\s*)?<tool>(?=\s*\{\s*"name"\s*:))/g
  for (const m of text.matchAll(open)) {
    const head = text.slice(0, m.index + m[0].lastIndexOf('<tool>'))
    const fence = openFence(head)
    if (fence && head.slice(0, fence.at).trim()) continue
    return [head.slice(0, fence?.wraps ? fence.at : head.length).trim(), BROKEN_CALL_NOTE].filter(Boolean).join('\n\n')
  }
  return text
}

type Wire = Msg & { tool_calls?: { id: string; function?: { name?: string } }[] }
const isText = (id?: string) => !!id?.startsWith('tt_')

// Text-mode history: results of text calls (tt_ ids) become user messages, and their assistant turn
// carries the <tool> blocks as text. Native calls stay native, so the order stays valid.
export function textHistory(messages: Msg[]): Msg[] {
  const names = new Map<string, string>()
  return messages.map((m) => {
    const w = m as Wire
    if (m.role === 'assistant' && w.tool_calls?.some((c) => isText(c.id))) {
      const blocks = w.tool_calls.filter((c) => isText(c.id)).map((c) => {
        names.set(c.id, c.function?.name ?? 'tool')
        return `<tool>${JSON.stringify({ name: c.function?.name, arguments: JSON.parse((c.function as any)?.arguments || '{}') })}</tool>`
      })
      const { tool_calls: _drop, ...rest } = w
      return { ...rest, content: [m.content, ...blocks].filter(Boolean).join('\n') }
    }
    if (m.role === 'tool' && (isText(m.tool_call_id) || names.has(m.tool_call_id ?? ''))) {
      return { role: 'user', content: `Tool result for ${names.get(m.tool_call_id ?? '') ?? 'tool'}: ${m.content}` }
    }
    return m
  })
}

type Chat = (req: { messages: Msg[]; tools: ToolSpec[] }) => Promise<Reply>

// Fallback for models that ignore native tools: also send the text protocol, parse <tool> blocks
// from the reply. Native tool_calls win when present. The loop still gates every ToolCall.
export function withTextTools(inner: Chat): Chat {
  return async ({ messages, tools, ...rest }) => { // rest: the Stop signal and the retry notice
    if (!tools.length) return inner({ ...rest, messages: textHistory(messages), tools })
    const r = await inner({ ...rest, messages: [{ role: 'system', content: toolPrompt(tools) }, ...textHistory(messages)], tools })
    const json = parseTextToolCalls(r.text)
    const p = json.calls.length || r.toolCalls.length ? json : parseParamCalls(r.text, tools)
    // A native call wins; a text copy of it is only removed from what the person reads.
    if (r.toolCalls.length) return { ...r, text: hideBroken(p.text) }
    return p.calls.length ? { ...r, text: hideBroken(p.text), toolCalls: p.calls } : { ...r, text: hideBroken(r.text) }
  }
}
