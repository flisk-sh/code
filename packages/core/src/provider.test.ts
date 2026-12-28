import { expect, test } from 'bun:test'
import { mkdtempSync, statSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chatResponses } from './responses'
import { apiUrl, chat, chatStream, DEFAULT_MAX_TOKENS, InferenceError, explainInference, MAX_TOKENS_CAP, retryAfterMs } from './provider'
import { BROKEN_CALL_NOTE, parseTextToolCalls, textHistory, toolPrompt, withTextTools } from './text-tools'
import { schemasFor } from './modes'
import { checkResponseModel } from './policy'
import { loadKey, redact, saveKey } from './keystore'

const fake = (status: number, json: unknown, seen?: { body?: any; auth?: string }) =>
  (async (_u: any, init: any) => {
    if (seen) { seen.body = JSON.parse(init.body); seen.auth = init.headers.authorization }
    return new Response(JSON.stringify(json), { status })
  }) as unknown as typeof fetch

test('apiUrl adds /v1 once, even when the saved base already ends in it', () => {
  expect(apiUrl('https://x', 'chat/completions')).toBe('https://x/v1/chat/completions')
  expect(apiUrl('https://opencode.ai/inference/openai/v1', 'chat/completions')).toBe('https://opencode.ai/inference/openai/v1/chat/completions')
  expect(apiUrl('https://x/v1/', '/models')).toBe('https://x/v1/models')
})
test('apiUrl keeps another API version and cuts a pasted endpoint back to its base', () => {
  expect(apiUrl('https://api.z.ai/api/paas/v4', 'chat/completions')).toBe('https://api.z.ai/api/paas/v4/chat/completions')
  expect(apiUrl('https://generativelanguage.googleapis.com/v1beta/openai/', 'models')).toBe('https://generativelanguage.googleapis.com/v1beta/openai/models')
  expect(apiUrl('https://x/v1/chat/completions', 'models')).toBe('https://x/v1/models')
  expect(apiUrl('https://x/openai', 'models')).toBe('https://x/openai/v1/models')
})
test('the thinking of a reply comes back out, and what goes in fits the provider', async () => {
  const seen: any = {}
  const ok = { choices: [{ message: { content: [{ type: 'thinking', thinking: 'x' }, { type: 'text', text: 'ok' }], reasoning_content: 'hm' } }] }
  const messages = [{ role: 'system', content: 'a' }, { role: 'system', content: 'b' }, { role: 'user', content: 'q' }, { role: 'assistant', content: 'one', reasoning_content: 'why' }, { role: 'assistant', content: 'two' }] as const
  const send = (model: string, baseUrl = 'https://x', tools = [{ name: 't', description: 'd', parameters: {} }]) => chat({ ...base, baseUrl, model, tools, messages: [...messages], fetch: fake(200, ok, seen) })
  expect(await send('deepseek-v4-pro')).toMatchObject({ text: 'ok', reasoning: 'hm' })
  expect(seen.body.messages).toEqual([{ role: 'system', content: 'a\n\nb' }, messages[2], messages[3], { role: 'assistant', content: 'two', reasoning_content: ' ' }])
  await send('kimi-k3')
  expect(seen.body.messages.at(-1)).toEqual({ role: 'assistant', content: 'two' }) // only DeepSeek gets the filler
  expect(seen.body.max_tokens).toBe(1024)
  await send('gpt-6.2-sol', 'https://api.openai.com/v1')
  expect(seen.body).toMatchObject({ max_completion_tokens: 1024 })
  expect(seen.body.max_tokens).toBeUndefined()
})
test('OpenCode gets the task as its session id, and no other provider does', async () => {
  const headers = async (baseUrl: string, session?: string) => {
    let sent: any
    await chat({ baseUrl, key: 'k-12345678', model: 'm', messages: [], session, fetch: (async (_u: any, i: any) => { sent = i.headers; return new Response('{"choices":[{"message":{"content":"ok"}}]}') }) as unknown as typeof fetch })
    return sent
  }
  expect(await headers('https://opencode.ai/zen/go', 'task-1')).toMatchObject({ 'x-opencode-session': 'task-1', 'user-agent': 'flisk-code' })
  expect((await headers('https://opencode.ai/zen/go'))['x-opencode-session']).toMatch(/^[\w-]{36}$/)
  for (const other of ['https://x', 'https://opencode.ai.example.com']) expect(Object.keys(await headers(other, 'task-1'))).toEqual(['content-type', 'authorization'])
})
test('a used-up free model is said at once, not retried as a rate limit', async () => {
  let calls = 0
  const f = (async () => { calls++; return Response.json({ type: 'error', error: { type: 'FreeUsageLimitError', message: 'Free usage limit reached.' } }, { status: 429, headers: { 'retry-after': '4055' } }) }) as unknown as typeof fetch
  const e = await chat({ baseUrl: 'https://opencode.ai/inference/openai/v1', key: 'k-12345678', model: 'm-free', messages: [], fetch: f }).catch((x) => x)
  expect(e).toMatchObject({ kind: 'client', status: 429, reason: 'free' })
  expect(explainInference(e)).toContain('free use of this model is used up')
  expect(calls).toBe(1)
})
test('parses text and tool calls, caps max_tokens', async () => {
  const seen: any = {}
  const r = await chat({
    baseUrl: 'https://x', key: 'k-12345678', model: 'm', messages: [{ role: 'user', content: 'hi' }], maxTokens: 99999,
    tools: [{ name: 'read_file', description: 'd', parameters: {} }],
    fetch: fake(200, { model: 'm2', choices: [{ message: { content: 'ok', tool_calls: [{ id: 'c1', function: { name: 'read_file', arguments: '{"path":"a"}' } }] } }] }, seen),
  })
  expect(r.toolCalls).toEqual([{ id: 'c1', name: 'read_file', args: { path: 'a' } }])
  expect(r.model).toBe('m2')
  expect(seen.body.max_tokens).toBe(MAX_TOKENS_CAP)
  expect(seen.auth).toBe('Bearer k-12345678')
})
test('bad tool-call JSON becomes empty args; errors never echo the body', async () => {
  const r = await chat({ baseUrl: 'https://x', key: 'k-12345678', model: 'm', messages: [], fetch: fake(200, { choices: [{ message: { tool_calls: [{ id: '1', function: { name: 'a', arguments: '{bad' } }] } }] }) })
  expect(r.toolCalls[0].args).toEqual({})
  await expect(chat({ baseUrl: 'https://x', key: 'secret-key-1', model: 'm', messages: [], fetch: fake(401, { error: 'secret-key-1' }) })).rejects.toThrow('inference 401')
})
test('keystore writes 0600, loads, rejects loose perms and bad format', () => {
  const p = join(mkdtempSync(join(tmpdir(), 'fc-')), 'sub', 'key')
  expect(loadKey(p)).toBeNull()
  saveKey(p, 'fi-abcdef12345')
  expect(statSync(p).mode & 0o777).toBe(0o600)
  expect(loadKey(p)).toBe('fi-abcdef12345')
  expect(() => saveKey(p, 'bad key!')).toThrow()
  for (const k of ['a+b/c=:d', `ey.${'x'.repeat(900)}`]) { saveKey(p, k); expect(loadKey(p)).toBe(k) }
  saveKey(p, 'fi-abcdef12345')
  expect(redact('token fi-abcdef12345 here', 'fi-abcdef12345')).not.toContain('abcdef')
  expect(readFileSync(p, 'utf8')).toBe('fi-abcdef12345')
})
test('sends redirect:error and a timeout signal; aborts a hung request', async () => {
  let init: any
  const seen =(async (_u: any, i: any) => { init = i; return new Response('{"choices":[{"message":{"content":"ok"}}]}', { status: 200 }) }) as unknown as typeof fetch
  await chat({ baseUrl: 'https://x', key: 'k-12345678', model: 'm', messages: [], fetch: seen })
  expect(init.redirect).toBe('error')
  expect(init.signal).toBeInstanceOf(AbortSignal)
  const hung = (async (_u: any, i: any) => new Promise((_, rej) => i.signal.addEventListener('abort', () => rej(new Error('aborted'))))) as unknown as typeof fetch
  await expect(chat({ baseUrl: 'https://x', key: 'k-12345678', model: 'm', messages: [], timeoutMs: 5, fetch: hung })).rejects.toThrow()
})
test('max_tokens has a floor of 1', async () => {
  const seen: any = {}
  await chat({ baseUrl: 'https://x', key: 'k-12345678', model: 'm', messages: [], maxTokens: 0, fetch: fake(200, { choices: [{ message: { content: 'ok' } }] }, seen) })
  expect(seen.body.max_tokens).toBe(1)
  await chat({ baseUrl: 'https://x', key: 'k-12345678', model: 'm', messages: [], maxTokens: -5, fetch: fake(200, { choices: [{ message: { content: 'ok' } }] }, seen) })
  expect(seen.body.max_tokens).toBe(1)
})
test('rejects tool calls when finish_reason is length, keeps text-only truncation', async () => {
  const tc = [{ id: '1', function: { name: 'a', arguments: '{"x":1' } }]
  await expect(chat({ baseUrl: 'https://x', key: 'k-12345678', model: 'm', messages: [], fetch: fake(200, { choices: [{ finish_reason: 'length', message: { tool_calls: tc } }] }) })).rejects.toThrow('truncated')
  const r = await chat({ baseUrl: 'https://x', key: 'k-12345678', model: 'm', messages: [], fetch: fake(200, { choices: [{ finish_reason: 'length', message: { content: 'partial' } }] }) })
  expect(r.text).toBe('partial')
  expect(r.toolCalls).toEqual([])
})
test('tool args that are not a JSON object make a bad call, never an empty one', async () => {
  const of = async (a: string) => (await chat({ ...base, fetch: fake(200, { choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [{ id: '1', function: { name: 'a', arguments: a } }] } }] }) })).toolCalls[0]
  for (const a of ['[1,2]', '"str"', '3', 'null', '{"path": "a.txt", "content": "unterminated']) expect(await of(a)).toEqual({ id: '1', name: 'a', args: {}, bad: true })
  expect(await of('')).toEqual({ id: '1', name: 'a', args: {} }) // a tool without arguments
})
test('an empty or filtered reply is a failure with its own sentence', async () => {
  const fail = async (choice: object) => explainInference(await chat({ ...base, fetch: fake(200, { choices: [choice] }) }).catch((e) => e))
  expect(await fail({ finish_reason: 'stop', message: { content: '' } })).toContain('empty reply')
  expect(await fail({ finish_reason: 'content_filter', message: { content: null } })).toContain('content filter')
  expect(await chat({ ...base, fetch: fake(200, { choices: [{ finish_reason: 'content_filter', message: { content: 'half' } }] }) })).toMatchObject({ text: 'half', filtered: true })
})
test('the sentence follows the status and known error codes, never the body', async () => {
  const says = async (status: number, body: unknown = {}) => explainInference(await chat({ ...base, fetch: fake(status, body) }).catch((e) => e))
  expect(await says(402)).toContain('no credit left (402)')
  expect(await says(413)).toContain('too large')
  expect(await says(404)).toContain('does not know this model')
  expect(await says(400, { error: { code: 'context_length_exceeded', message: 'SECRET 8192' } })).toMatch(/^This thread is longer than the model can read \(400\)/)
  expect(await says(400, { error: { code: 'constructor', message: 'SECRET' } })).toBe('The model provider refused the request (400). Check the model name, or start a new task if the thread is long.')
  expect(await says(200, { error: { type: 'insufficient_quota' } })).toContain('no credit left')
  const s = sequence([429, { error: { code: 'insufficient_quota' } }])
  expect(explainInference(await chat({ ...base, fetch: s.f }).catch((e) => e))).toContain('no credit left (429)')
  expect(s.calls.n).toBe(1) // waiting does not bring credit
})
test('a used-up plan, a refused model and a paused account are named at once, not called a bad key or a rate limit', async () => {
  const cases: [number, unknown, string, string][] = [
    [429, { type: 'error', error: { type: 'GoUsageLimitError', metadata: { limitName: '5 hour' } } }, 'quota', 'usage limit of this plan'],
    [429, { error: { type: 'insufficient_quota', code: 'project_spend_limit_exceeded' } }, 'quota', 'usage limit of this plan'],
    [429, { error: { code: 'credit_balance_exhausted' } }, 'credit', 'no credit left'],
    [403, { type: 'error', error: { type: 'EntitlementError' } }, 'access', 'does not let this key use this model'],
    [403, {}, 'access', 'does not let this key use this model'],
    [401, { type: 'error', error: { type: 'ModelError' } }, 'model', 'does not know this model'],
    [412, {}, 'account', 'paused this account'],
    [408, {}, 'timeout', 'in time'],
    [400, { error: { message: "This model's maximum context length is 131072 tokens" } }, 'context', 'longer than the model can read'],
    [400, [{ error: { message: 'Prompt is too long' } }], 'context', 'longer than the model can read'],
    [200, { error: { code: 402, message: 'x' } }, 'credit', 'no credit left'],
  ]
  for (const [status, body, reason, words] of cases) {
    const s = sequence([status, body])
    const e = await chat({ ...base, fetch: s.f }).catch((x) => x)
    expect([status, e.reason, s.calls.n]).toEqual([status, reason, 1])
    expect(explainInference(e)).toContain(words)
  }
})
test('a rate limit that lasts longer than all the waits together is said at once, with its length', async () => {
  let n = 0
  const f = (async () => { n++; return new Response('{}', { status: 429, headers: { 'retry-after': '7200' } }) }) as unknown as typeof fetch
  const e = await chat({ ...base, fetch: f }).catch((x) => x)
  expect([n, e.kind]).toEqual([1, 'rate-limit'])
  expect(explainInference(e)).toContain('wait 2 hours')
})
test('a tool call without an id gets one, and arguments sent as an object are read', async () => {
  const r = await chat({ ...base, fetch: fake(200, { choices: [{ message: { tool_calls: [{ function: { name: 'a', arguments: { path: 'x' } } }, { id: '', function: { name: 'b' } }] } }] }) })
  expect(r.toolCalls[0]).toMatchObject({ name: 'a', args: { path: 'x' } })
  expect(r.toolCalls.every((c) => c.id.startsWith('call_'))).toBe(true)
  expect(r.toolCalls[0]!.id).not.toBe(r.toolCalls[1]!.id)
})
test('a request that timed out after it was sent is not sent again', async () => {
  let n = 0
  const hung = (async (_u: any, i: any) => (n++, new Promise((_, rej) => i.signal.addEventListener('abort', () => rej(new Error('aborted')))))) as unknown as typeof fetch
  const e = await chat({ ...base, timeoutMs: 5, fetch: hung }).catch((err) => err)
  expect(n).toBe(1)
  expect(explainInference(e)).toContain('was not sent again')
})
test('a reply that omits its model is not reported as the requested model', async () => {
  const r = await chat({ baseUrl: 'https://x', key: 'k-12345678', model: 'flisk-wolf-chat', messages: [], fetch: fake(200, { choices: [{ message: { content: 'hi' } }] }) })
  expect(r.model).not.toBe('flisk-wolf-chat')
  expect(checkResponseModel('flisk-wolf-chat', r.model).ok).toBe(false)
})
const base = { baseUrl: 'https://x', key: 'k-12345678', model: 'm', messages: [] as never[], random: () => 0, sleep: async (_ms: number) => {} }
const sequence = (...replies: [number, unknown][]) => {
  const calls = { n: 0 }
  const f = (async () => { const [s, j] = replies[Math.min(calls.n++, replies.length - 1)]; return new Response(JSON.stringify(j), { status: s }) }) as unknown as typeof fetch
  return { f, calls }
}
test('caps are 8192 and the default is 1024', async () => {
  expect(MAX_TOKENS_CAP).toBe(8192)
  expect(DEFAULT_MAX_TOKENS).toBe(1024)
  const seen: any = {}
  await chat({ ...base, fetch: fake(200, { choices: [{ message: { content: 'ok' } }] }, seen) })
  expect(seen.body.max_tokens).toBe(1024)
})
test('retries 429 and 5xx with jittered exponential backoff, then succeeds', async () => {
  const waits: number[] = []
  const s = sequence([429, {}], [503, {}], [200, { choices: [{ message: { content: 'done' } }] }])
  const r = await chat({ ...base, fetch: s.f, sleep: async (ms) => { waits.push(ms) } })
  expect(r.text).toBe('done')
  expect(s.calls.n).toBe(3)
  expect(waits).toEqual([500, 250]) // random() = 0 gives the lower jitter bound; 429 backs off from 1s, 5xx from 250ms
})
test('typed errors: retryable kinds use 3 attempts, auth and other 4xx fail at once, no key in messages', async () => {
  for (const [status, kind, calls] of [[429, 'rate-limit', 5], [503, 'server', 3], [400, 'client', 1], [403, 'auth', 1]] as const) {
    const s = sequence([status, { error: 'k-12345678' }])
    const e = await chat({ ...base, fetch: s.f, sleep: async () => {} }).catch((x) => x)
    expect(e).toBeInstanceOf(InferenceError)
    expect(e.kind).toBe(kind)
    expect(e.status).toBe(status)
    expect(e.message).not.toContain('k-12345678')
    expect(s.calls.n).toBe(calls)
  }
})
test('network errors retry, then surface as a typed error without the key', async () => {
  let n = 0
  const f = (async () => { n++; throw new Error('connect to k-12345678 failed') }) as unknown as typeof fetch
  const e = await chat({ ...base, fetch: f, sleep: async () => {} }).catch((x) => x)
  expect(e.kind).toBe('network')
  expect(e.message).not.toContain('k-12345678')
  expect(n).toBe(3)
})
test('chatStream yields text deltas across split chunks and stops at [DONE]', async () => {
  const sse = 'data: {"choices":[{"delta":{"role":"assistant"}}]}\n\ndata: {"choices":[{"delta":{"content":"Hel"}}]}\n\ndata: {"choices":[{"delta":{"content":"lo"}}]}\n\ndata: [DONE]\n\ndata: {"choices":[{"delta":{"content":"no"}}]}\n'
  const seen: any = {}
  const f = (async (_u: any, init: any) => {
    seen.body = JSON.parse(init.body)
    const body = new ReadableStream({ start(c) { for (const ch of sse) c.enqueue(new TextEncoder().encode(ch)); c.close() } })
    return new Response(body, { status: 200 })
  }) as unknown as typeof fetch
  const out: string[] = []
  for await (const d of chatStream({ ...base, fetch: f })) out.push(d)
  expect(out.join('')).toBe('Hello')
  expect(seen.body.stream).toBe(true)
})

test('text tools: prompt lists tools; parse handles fences, multiples, malformed, hostile, cap', () => {
  expect(toolPrompt([{ name: 'read_file', description: 'Read', parameters: { type: 'object' } }])).toContain('read_file')
  const one = parseTextToolCalls('hi\n```\n<tool>{"name":"a","arguments":{"x":1}}</tool>\n```\nbye')
  expect(one.calls).toEqual([{ id: 'tt_1', name: 'a', args: { x: 1 } }])
  expect(one.text).toBe('hi\n\nbye')
  const bad = parseTextToolCalls('<tool>{nope</tool> <tool>{"name":"b"}</tool> <tool>[1]</tool>')
  expect(bad.calls.map((c) => c.name)).toEqual(['b'])
  expect(bad.text).toContain('{nope')
  const many = parseTextToolCalls(Array.from({ length: 6 }, () => '<tool>{"name":"n","arguments":{}}</tool>').join('\n'))
  expect(many.calls.map((c) => c.id)).toEqual(['tt_1', 'tt_2', 'tt_3', 'tt_4'])
  for (const h of ['<tool>', '</tool><tool>', '<tool>null</tool>', '<tool>{"name":5}</tool>', '\0'.repeat(1000), undefined as any])
    expect(parseTextToolCalls(h).calls).toEqual([])
})

test('withTextTools: parses text calls, prefers native, converts text-call history to user messages', async () => {
  const tools = [{ name: 'a', description: 'd', parameters: {} }]
  let seen: any
  const mk = (r: any) => async (q: any) => { seen = q; return r }
  const t = await withTextTools(mk({ text: 'ok <tool>{"name":"a","arguments":{"x":1}}</tool>', toolCalls: [], model: 'm' }))({ messages: [{ role: 'user', content: 'go' }], tools })
  expect(t.toolCalls).toEqual([{ id: 'tt_1', name: 'a', args: { x: 1 } }])
  expect(t.text).toBe('ok')
  expect(seen.messages[0].role).toBe('system')
  expect(seen.tools).toBe(tools)
  const native = { text: '<tool>{"name":"b"}</tool>', toolCalls: [{ id: 'n1', name: 'a', args: {} }], model: 'm' }
  expect((await withTextTools(mk(native))({ messages: [], tools })).toolCalls[0].id).toBe('n1')
  await withTextTools(mk(native))({ messages: [], tools: [] })
  expect(seen.messages).toEqual([])
  const h = textHistory([
    { role: 'assistant', content: 'x', tool_calls: [{ id: 'tt_1', function: { name: 'a', arguments: '{"x":1}' } }] } as any,
    { role: 'tool', content: 'res', tool_call_id: 'tt_1' },
    { role: 'tool', content: 'nat', tool_call_id: 'n1' },
  ])
  expect(h[0]).toEqual({ role: 'assistant', content: 'x\n<tool>{"name":"a","arguments":{"x":1}}</tool>' })
  expect(h[1]).toEqual({ role: 'user', content: 'Tool result for a: res' })
  expect(h[2].role).toBe('tool')
})
test('text tools: a wrong or missing closing tag still calls; mentions do not; broken calls are not shown', async () => {
  const json = '{"name":"web_fetch","arguments":{"url":"https://example.com/?q=bistros"}}'
  const want = [{ id: 'tt_1', name: 'web_fetch', args: { url: 'https://example.com/?q=bistros' } }]
  for (const end of ['<tool>', '', '<\\/tool>', '</ tool>', '</tool_call>', '\n<tool>', '\n</tool>'])
    expect(parseTextToolCalls(`<tool>${json}${end}`)).toEqual({ text: '', calls: want })
  expect(parseTextToolCalls('```\n<tool>' + json + '\n```').calls).toEqual(want)
  expect(parseTextToolCalls(`Looking.\n<tool>${json}<tool>\n<tool>${json}</tool>`).calls.length).toBe(2)
  for (const prose of [
    `Write <tool>${json} to call it.`,
    `<tool>${json}<tool> is wrong.`,
    `<tool>${json}\nThat was an example.`,
    `> <tool>${json}`,
    `Example:\n\`\`\`\n<tool>${json}\n\`\`\``,
    'The <tool> tag wraps a call.',
    `The last line is:\n<tool>${json}`,
    `The file says:\n\n    <tool>${json}<tool>`,
    `Example:\n~~~\n<tool>${json}<tool>\n~~~`,
  ]) expect(parseTextToolCalls(prose).calls).toEqual([])
  for (const end of ['<tool>', '</tool>'])
    expect(parseTextToolCalls(`\`\`\`sh\nls\n\`\`\`\n<tool>${json}${end}`)).toEqual({ text: '```sh\nls\n```', calls: want })
  expect(parseTextToolCalls('```json\n<tool>' + json + '<tool>\n```')).toEqual({ text: '', calls: want })
  const tools = [{ name: 'web_fetch', description: 'd', parameters: {} }]
  const run = async (text: string) => (await withTextTools(async () => ({ text, toolCalls: [], model: 'm' }))({ messages: [], tools })).text
  for (const broken of ['<tool>{"name":"web_fetch","argum', "<tool>{'name':'web_fetch'}</tool>", '<tool>'])
    expect(await run(broken)).toBe(BROKEN_CALL_NOTE)
  expect(await run('Sure.\n<tool>{"name":"web_fetch",<tool>')).toBe(`Sure.\n\n${BROKEN_CALL_NOTE}`)
  expect(await run('The <tool> tag wraps a call.')).toBe('The <tool> tag wraps a call.')
})
test('text tools: a call written with <parameter> tags runs, and the tool is only guessed when one fits', async () => {
  const run = async (text: string) => withTextTools(async () => ({ text, toolCalls: [], model: 'm' }))({ messages: [], tools: schemasFor() })
  // What Flisk Wolf answered on code.flisk.si on 2026-12-28: no tool name at all.
  const wolf = await run('<tool>\n<parameter name=path>\nhello.js\n</parameter>\n<parameter name=content>\nconst a = 1\n  if (a < 2) {}\n</parameter>\n</tool>\n<tool>\n<parameter name=argv> node hello.js </parameter>\n</tool>')
  expect(wolf.toolCalls).toEqual([
    { id: 'tt_1', name: 'write_file', args: { path: 'hello.js', content: 'const a = 1\n  if (a < 2) {}' } },
    { id: 'tt_2', name: 'run_command', args: { argv: 'node hello.js' } },
  ])
  expect(wolf.text).toBe('')
  expect((await run('<tool><function=read_file><parameter=path>a.ts</parameter></function></tool>')).toolCalls[0]!.name).toBe('read_file')
  const unsure = await run('<tool><parameter name=path>a.ts</parameter></tool>') // read_file and list_dir both take a path
  expect([unsure.toolCalls.length, unsure.text]).toEqual([0, BROKEN_CALL_NOTE])
  const at = performance.now() // many tags and no end: read once, not over and over
  await run('<tool>' + '<parameter=-></parameter>'.repeat(20_000))
  expect(performance.now() - at).toBeLessThan(2000)
  const prose = 'Write <tool><parameter name=argv>ls</parameter></tool> to call it.'
  expect(await run(prose)).toMatchObject({ toolCalls: [], text: prose })
})
test('Retry-After on 429 and 503 is honored up to the cap; absent or past values use backoff', async () => {
  const waits: number[] = []
  const reply = (headers: Record<string, string>) => new Response('{}', { status: 429, headers })
  const replies = [reply({ 'retry-after': '7' }), new Response('{}', { status: 503, headers: { 'retry-after': '999' } }), reply({ 'retry-after': '0' })]
  const f = (async () => replies.shift() ?? new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 })) as unknown as typeof fetch
  await chat({ ...base, attempts: 4, random: () => 1, fetch: f, sleep: async (ms) => { waits.push(ms) } })
  expect(waits).toEqual([7000, 120000, 4000]) // third wait: Retry-After 0 falls back to the rate-limit backoff
  expect(retryAfterMs('Thu, 01 Jan 1970 00:00:00 GMT')).toBeUndefined()
})
test('a streamed reply longer than the timeout survives while each read gap stays under it', async () => {
  const enc = new TextEncoder()
  const f = (async () => {
    const body = new ReadableStream({
      async start(c) {
        for (const d of ['a', 'b', 'c']) {
          await new Promise((r) => setTimeout(r, 40))
          c.enqueue(enc.encode(`data: {"choices":[{"delta":{"content":"${d}"}}]}\n\n`))
        }
        c.enqueue(enc.encode('data: [DONE]\n\n'))
        c.close()
      },
    })
    return new Response(body, { status: 200 })
  }) as unknown as typeof fetch
  const out: string[] = []
  for await (const d of chatStream({ ...base, fetch: f, timeoutMs: 80 })) out.push(d)
  expect(out.join('')).toBe('abc')
})
test('a stalled stream fails with a timeout error and no key', async () => {
  const f = (async () => new Response(new ReadableStream({ start() {} }), { status: 200 })) as unknown as typeof fetch
  const e = await (async () => { for await (const _ of chatStream({ ...base, key: 'k-12345678', fetch: f, timeoutMs: 10 })) { /* none */ } })().catch((x) => x)
  expect(e).toBeInstanceOf(InferenceError)
  expect(e.message).toBe('inference stream timed out')
})

test('usage is read only when both counts are valid; absent or garbage means none (ADR-145)', async () => {
  const ask = (usage: unknown) => chat({ baseUrl: 'https://x', key: 'k-12345678', model: 'm', messages: [], fetch: fake(200, { choices: [{ message: { content: 'a' } }], usage }) })
  expect((await ask({ prompt_tokens: 12, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 4 } })).usage).toEqual({ input: 8, output: 3, cached: 4 })
  expect((await ask({ prompt_tokens: 12, completion_tokens: 3 })).usage).toEqual({ input: 12, output: 3 })
  for (const bad of [undefined, {}, { prompt_tokens: '12', completion_tokens: 3 }, { prompt_tokens: -1, completion_tokens: 3 }, { prompt_tokens: 1.5, completion_tokens: 3 }]) expect((await ask(bad)).usage).toBeUndefined()
})
test('a 200 with an error body, no choices or an empty stream is a failure, and the cause reads specific', async () => {
  const bad = async (json: unknown) => chat({ ...base, fetch: fake(200, json) }).catch((x) => x)
  expect((await bad({ error: { message: 'k-12345678 over quota' } })).kind).toBe('upstream')
  expect((await bad({ error: { message: 'k-12345678' } })).message).not.toContain('k-12345678')
  expect((await bad({ choices: [] })).kind).toBe('protocol')
  expect((await bad({})).kind).toBe('protocol')
  expect((await bad({ choices: [{ message: { content: 'ok' } }] })).text).toBe('ok')
  const stream = (sse: string) => (async () => new Response(sse, { status: 200 })) as unknown as typeof fetch
  const drain = async (sse: string) => { try { for await (const _ of chatStream({ ...base, fetch: stream(sse) })); return null } catch (x: any) { return x.kind } }
  expect(await drain('data: {"error":{"message":"x"}}\n\ndata: [DONE]\n')).toBe('upstream')
  expect(await drain('data: [DONE]\n')).toBe('protocol')
  expect(explainInference({ kind: 'auth', status: 401 })).toContain('API key')
  expect(explainInference({ kind: 'rate-limit', status: 429 })).toContain('rate limiting')
  expect(new Set(['auth', 'rate-limit', 'server', 'network', 'upstream', 'protocol', 'client'].map((kind) => explainInference({ kind }))).size).toBe(7)
})
test('an aborted signal cancels an in-flight request and is not retried', async () => {
  const ctl = new AbortController()
  let calls = 0
  const hang = ((_u: any, init: any) => { calls++; return new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('x')))) }) as unknown as typeof fetch
  const p = chat({ baseUrl: 'https://x', key: 'k-12345678', model: 'm', messages: [], fetch: hang, signal: ctl.signal, attempts: 3, sleep: async () => {} })
  ctl.abort()
  await expect(p).rejects.toThrow('stopped')
  expect(calls).toBe(1)
})

test('each rate-limit wait is announced before it is waited', async () => {
  const order: string[] = []
  const s = sequence([429, {}], [429, {}], [200, { choices: [{ message: { content: 'done' } }] }])
  await chat({ ...base, fetch: s.f, onWait: (ms, kind) => order.push(`${kind} ${ms}`), sleep: async (ms) => { order.push(`slept ${ms}`) } })
  expect(order).toEqual(['rate-limit 500', 'slept 500', 'rate-limit 1000', 'slept 1000'])
})

test('the text fallback passes the Stop signal and the retry notice on', async () => {
  const got: Record<string, unknown>[] = []
  const chat = withTextTools(async (req) => (got.push(req), { text: 'ok', toolCalls: [], model: 'm' }))
  const extra = { signal: new AbortController().signal, onWait: () => {} }
  for (const tools of [[], [{ name: 't', description: '', parameters: {} }]]) await chat({ messages: [], tools, ...extra })
  for (const req of got) expect(req).toMatchObject(extra)
  expect(got).toHaveLength(2)
})

test('a ChatGPT plan: the history, tools and pictures go out in Responses shape, and the reply comes back in ours (ADR-182)', async () => {
  let sent: any
  let url = ''
  const reply = (...evs: unknown[]) => (async (u: any, init: any) => { url = String(u); sent = JSON.parse(init.body); return new Response(evs.map((e) => `event: x\ndata: ${JSON.stringify(e)}\n\n`).join('')) }) as unknown as typeof fetch
  const messages: any[] = [
    { role: 'system', content: 'rules' }, { role: 'system', content: 'more' },
    { role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }] },
    { role: 'assistant', content: 'reading', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{"path":"a"}' } }] },
    { role: 'tool', content: 'text of a', tool_call_id: 'c1' }, { role: 'system', content: 'late' },
  ]
  const o = { baseUrl: 'https://api.openai.com/v1', key: 'k', model: 'gpt-test', messages, tools: [{ name: 'read', description: 'd', parameters: {} }], maxTokens: 5 }
  const call = { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'c2', namespace: 'flisk_code', name: 'read', arguments: '{"path":"b"}' } }
  const r = await chatResponses({ ...o, fetch: reply({ type: 'response.output_text.delta', delta: 'ok' }, { type: 'response.output_item.done', item: { type: 'message', content: [{ type: 'output_text', text: 'ok' }] } }, call, { type: 'response.completed', response: { model: 'gpt-test-1', usage: { input_tokens: 10, output_tokens: 2, input_tokens_details: { cached_tokens: 4 } } } }) })
  expect(r).toEqual({ text: 'ok', toolCalls: [{ id: 'c2', name: 'read', args: { path: 'b' } }], model: 'gpt-test-1', usage: { input: 6, output: 2, cached: 4 } })
  expect(url).toBe('https://api.openai.com/v1/responses')
  expect(sent).toEqual({
    model: 'gpt-test', instructions: 'rules\n\nmore', store: false, stream: true,
    input: [
      { role: 'user', content: [{ type: 'input_text', text: 'look' }, { type: 'input_image', image_url: 'data:image/png;base64,AA' }] },
      { role: 'assistant', content: [{ type: 'output_text', text: 'reading' }] },
      { type: 'function_call', call_id: 'c1', namespace: 'flisk_code', name: 'read', arguments: '{"path":"a"}' },
      { type: 'function_call_output', call_id: 'c1', output: 'text of a' },
      { role: 'developer', content: [{ type: 'input_text', text: 'late' }] },
    ],
    tools: [{ type: 'namespace', name: 'flisk_code', description: expect.any(String), tools: [{ type: 'function', name: 'read', description: 'd', parameters: {}, strict: false }] }],
  })
  // Only response.completed is a success, and half a tool call is never run.
  await expect(chatResponses({ ...o, fetch: reply(call) })).rejects.toMatchObject({ kind: 'network' })
  await expect(chatResponses({ ...o, fetch: reply(call, { type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' } } }) })).rejects.toMatchObject({ truncated: true })
  await expect(chatResponses({ ...o, fetch: reply({ type: 'response.failed', response: { error: { code: 'subscription_sharing_usage_limit_exceeded' } } }) })).rejects.toMatchObject({ reason: 'plan' })
  // A passing error is waited out before any output, and never after it.
  const failed = { type: 'response.failed', response: { error: { code: 'rate_limit_exceeded' } } }
  const waits: string[] = []
  const again = { ...o, sleep: async () => {}, onWait: (_: number, kind: string) => { waits.push(kind) } }
  await expect(chatResponses({ ...again, fetch: reply(failed) })).rejects.toMatchObject({ kind: 'rate-limit' })
  expect(waits).toEqual(['rate-limit', 'rate-limit'])
  await expect(chatResponses({ ...again, fetch: reply(call, failed) })).rejects.toMatchObject({ kind: 'rate-limit' })
  expect(waits).toHaveLength(2)
})

test('a ChatGPT plan that is used up, not allowed or signed out says so at once, without waiting and asking again', async () => {
  for (const [status, body, reason, words] of [
    [429, { error: { code: 'subscription_sharing_usage_limit_exceeded' } }, 'plan', 'chatgpt.com/settings/usage'],
    [403, { detail: 'region' }, 'plan-off', 'Plus or Pro'],
    [401, { error: { code: 'invalid_api_key' } }, 'signin', 'this task moves to it'],
  ] as const) {
    let n = 0
    const f = (async () => { n++; return Response.json(body, { status }) }) as unknown as typeof fetch
    const e = await chatResponses({ baseUrl: 'https://api.openai.com/v1', key: 'k', model: 'm', messages: [{ role: 'user', content: 'x' }], fetch: f, sleep: async () => {} }).catch((x) => x)
    expect([n, e.reason]).toEqual([1, reason])
    expect(explainInference(e)).toContain(words)
  }
})
