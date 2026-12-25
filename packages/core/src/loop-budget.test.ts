import { expect, test } from 'bun:test'
import { DEFAULT_TOKEN_BUDGET, FLISK_TOKEN_BUDGET, fitToBudget, runAgent, tokenBudgetFor } from './loop'
import { InferenceError, type Msg, type Reply } from './provider'

// flisk-inference answers 413 above 64 KB. A turn that read one big file must still fit.
test('the Flisk budget keeps a request with an 81 KB tool result under 64 KB', () => {
  const big = 'x'.repeat(81_000)
  const msgs = [
    { role: 'system' as const, content: 's'.repeat(746) },
    { role: 'user' as const, content: 'Explain the structure of this project' },
    { role: 'assistant' as const, content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool' as const, content: big, tool_call_id: 'c1' },
  ]
  const out = fitToBudget(msgs as never, FLISK_TOKEN_BUDGET)
  expect(JSON.stringify({ messages: out }).length).toBeLessThan(64 * 1024)
})

test('the budget is 60% of a known context, and the setting only lowers it', () => {
  expect(tokenBudgetFor()).toBe(DEFAULT_TOKEN_BUDGET)
  expect(tokenBudgetFor(100_000)).toBe(60_000)
  expect(tokenBudgetFor(2_000_000)).toBe(200_000)
  expect(tokenBudgetFor(100_000, 20_000)).toBe(20_000)
  expect(tokenBudgetFor(10_000, 20_000)).toBe(6000)
})
test('what the person wrote is the last to go', () => {
  const long = 'x'.repeat(4000)
  const msgs: Msg[] = [
    { role: 'user', content: 'first' }, { role: 'assistant', content: long }, { role: 'user', content: 'never touch payments' },
    { role: 'assistant', content: long }, { role: 'user', content: 'go' },
  ]
  const out = fitToBudget(msgs, 500).map((m) => m.content)
  expect(out).toContain('never touch payments')
  expect(out).not.toContain(long)
})
const says = (text: string): Reply => ({ text, toolCalls: [], model: 'm' })
const calls = (args: unknown, more = {}): Reply => ({ text: '', toolCalls: [{ id: 'c', name: 'list_dir', args, ...more }], model: 'm' })
test('a request refused for its length is sent again shorter, and the caller is told', async () => {
  const sent: number[] = []
  const told: [number, boolean][] = []
  const messages: Msg[] = [{ role: 'user', content: 'a' }, ...Array.from({ length: 20 }, (): Msg => ({ role: 'assistant', content: 'x'.repeat(4000) })), { role: 'user', content: 'go' }]
  const chat = async (r: { messages: Msg[] }) => {
    sent.push(r.messages.length)
    if (r.messages.length > 12) throw new InferenceError('client', 'x', 400, 'context')
    return says('ok')
  }
  const r = await runAgent({ chat, messages, maxSteps: 2, execute: async () => '', onLeftOut: (b, refused) => told.push([b, refused]) })
  expect(r.stopReason).toBe('done')
  expect(sent).toHaveLength(2)
  expect(told).toEqual([[10_001, true]])
})
test('the same call with the same result is told to the model at 3 and stops the turn at 5', async () => {
  let n = 0
  const run = (out: () => string) => runAgent({ chat: async () => calls({ path: '.' }), messages: [{ role: 'user', content: 'go' }], maxSteps: 9, execute: async () => (n++, out()) })
  const stuck = await run(() => 'a.txt')
  expect([stuck.stopReason, n]).toEqual(['repeat', 5])
  const results = stuck.messages.filter((m) => m.role === 'tool').map((m) => String(m.content))
  expect(results[1]).toBe('a.txt')
  expect(results[2]).toContain('3 times in a row')
  expect((await run(() => String(n))).stopReason).toBe('max_steps') // polling
})
test('a bad call is answered with an error and never reaches a card or the tool', async () => {
  const asked: string[] = []
  const chat = async (r: { messages: Msg[] }) => (r.messages.length > 1 ? says('ok') : { ...calls({}, { bad: true }), toolCalls: [{ id: 'w', name: 'write_file', args: {}, bad: true as const }] })
  const r = await runAgent({ chat, messages: [{ role: 'user', content: 'go' }], maxSteps: 3, approve: async () => (asked.push('card'), true), execute: async () => (asked.push('ran'), '') })
  expect(asked).toEqual([])
  expect(r.messages.find((m) => m.role === 'tool')?.content).toContain('not a valid JSON object')
})
