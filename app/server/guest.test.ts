import { expect, test } from 'bun:test'
import { explainInference } from '../../packages/core/src/provider'
import { GUEST_NOTE, GUEST_TOO_LONG, GUEST_USED_UP, asJsonCalls, guestBody, guestChat } from './guest'

const say = (text: string, stop = 'end_turn') => (async () => Response.json({ model: 'flisk-wolf-agent', content: [{ type: 'text', text }], stop_reason: stop })) as unknown as typeof fetch
const ask = (fetch: typeof globalThis.fetch) => guestChat({ baseUrl: 'https://inference.flisk.si', messages: [{ role: 'user', content: 'hi' }], fetch })

test('sends no key, stays within the limits and keeps the task and the newest messages', () => {
  const messages = [{ role: 'system' as const, content: 'rules' }, ...Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? ('assistant' as const) : ('user' as const), content: `m${i}` }))]
  const body = JSON.parse(guestBody(messages)!)
  expect(body.system).toBe('rules')
  expect(body.messages.length).toBeLessThanOrEqual(10)
  expect([body.messages[0].content, body.messages.at(-1).content]).toEqual(['m0', 'm29'])
  expect(guestBody([{ role: 'user', content: 'x'.repeat(40_000) }])).toBeNull()
})

test('says that an answer is a free trial, but leaves a tool call alone', async () => {
  expect((await ask(say('Hello'))).text).toBe(`Hello\n\n${GUEST_NOTE}`)
  expect((await ask(say('<tool>{"name":"list_dir","arguments":{}}</tool>'))).text).not.toContain(GUEST_NOTE)
})

test('says in plain words when the trial is used up or the message is too long', async () => {
  const why = (p: Promise<unknown>) => p.then(() => '', (e) => explainInference(e))
  expect(await why(ask((async () => new Response('', { status: 429 })) as unknown as typeof fetch))).toBe(GUEST_USED_UP)
  expect(await why(guestChat({ baseUrl: 'https://inference.flisk.si', messages: [{ role: 'user', content: 'x'.repeat(40_000) }] }))).toBe(GUEST_TOO_LONG)
})

test('reads a call that the free model wrote as XML tags', () => {
  expect(asJsonCalls('<tool><tool_name>list_dir</tool_name><arguments><path>.</path></arguments></tool>')).toBe('<tool>{"name":"list_dir","arguments":{"path":"."}}</tool>')
})
