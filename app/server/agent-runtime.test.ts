// Regression: a user message appended while a turn is still awaiting chat must survive into the next turn's context.
import { ASK } from '../../packages/core/src/claude-code'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, realpathSync, statSync, symlinkSync } from 'node:fs'
import { createWorktree, gitCause, needsCredentials, removeWorktree, slug, trusted } from './worktrees'
import { createGoal } from '../../packages/core/src/goal'
import { loadThreads } from './threads'
// @ts-ignore plain JavaScript
import { wasInterrupted } from '../web/model.js'
import { createAgentRuntime } from './agent-runtime'
import { fillArguments, listSkills, loadSkills, wantsRemote } from './skills'
import DEFAULT_PRE_PROMPT from './pre-prompt.txt'
import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChatFn } from '../../packages/core/src/loop'
import { InferenceError, type Msg, type Reply } from '../../packages/core/src/provider'
import type { TaintState } from '../../packages/core/src/modes'
import { TaskAgent, type RuntimeOpts } from './agent-runtime'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// Taint across turns: in-process scripted chat, a temp project root, no network.
const taintRoot = mkdtempSync(join(tmpdir(), 'agent-rt-taint-root-'))
const taintData = mkdtempSync(join(tmpdir(), 'agent-rt-taint-data-'))
writeFileSync(join(taintRoot, 'note.txt'), 'hello')
afterAll(() => {
  rmSync(taintRoot, { recursive: true, force: true })
  rmSync(taintData, { recursive: true, force: true })
})

const says = (text: string): Reply => ({ text, toolCalls: [], model: 'test' })
const readsNote = (): Reply => ({ text: '', toolCalls: [{ id: 'c1', name: 'read_file', args: { path: 'note.txt' } }], model: 'test' })

// Each chat call pops the next scripted reply.
function scripted(replies: Reply[]): ChatFn {
  const queue = [...replies]
  return async () => queue.shift() ?? says('(no more scripted replies)')
}

const taintOf = (agent: TaskAgent): TaintState => (agent as unknown as { taint: TaintState }).taint

describe('subagents fan-out for any provider', () => {
  test('two tasks run as their own loops and report back together', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agent-rt-fan-root-'))
    const data = mkdtempSync(join(tmpdir(), 'agent-rt-fan-data-'))
    const fan = (): Reply => ({
      text: '',
      model: 'test',
      toolCalls: [{ id: 's1', name: 'subagents', args: { tasks: [{ prompt: 'look one', label: 'One' }, { prompt: 'look two', label: 'Two' }] } }],
    })
    const agent = new TaskAgent(
      { chat: scripted([fan(), says('answer A'), says('answer B'), says('final')]), root, dataDir: data, approvals: { open: () => 'appr', status: () => 'pending' }, pollMs: 1, keepThreads: true },
      'task-fan',
      'ask',
    )
    agent.append({ role: 'user', content: 'run two agents' })
    await agent.run()
    const rows = agent.messages as Array<{ spawn?: string; done?: string; detail?: string; parent?: string; tool_call_id?: string; content: string; batch?: string }>
    expect(rows.filter((m) => m.spawn)).toHaveLength(2)
    expect(rows.filter((m) => m.spawn).every((m) => m.batch === 's1')).toBe(true)
    expect(rows.filter((m) => m.done).map((m) => [m.done, m.detail])).toEqual([['ok', 'answer A'], ['ok', 'answer B']])
    const history = (agent as unknown as { history: Array<{ tool_call_id?: string; content: string }> }).history
    expect(history.find((m) => m.tool_call_id === 's1')?.content).toContain('answer A')
    expect(rows.find((m) => m.content === 'final')).toBeDefined()
    // A finished sub-agent row has no words of its own; saving the thread must still work.
    expect(rows.some((m) => m.content.startsWith('Not saved to disk'))).toBe(false)
    rmSync(root, { recursive: true, force: true })
    rmSync(data, { recursive: true, force: true })
  })

  test('update_plan fills the checklist without a step row of its own', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agent-rt-plan-root-'))
    const data = mkdtempSync(join(tmpdir(), 'agent-rt-plan-data-'))
    const todos = [{ content: 'Look', status: 'completed' }, { content: 'Fix', status: 'in_progress' }]
    const plan: Reply = { text: '', model: 'test', toolCalls: [{ id: 'p1', name: 'update_plan', args: { todos } }] }
    const agent = new TaskAgent(
      { chat: scripted([plan, says('final')]), root, dataDir: data, approvals: { open: () => 'appr', status: () => 'pending' }, pollMs: 1 },
      'task-plan',
      'ask',
      { text: 'fix it', state: 'idle', checklist: [] } as never,
    )
    agent.append({ role: 'user', content: 'fix it' })
    await agent.run()
    expect(agent.checklist()?.map((i) => [i.label, i.done])).toEqual([['Look', true], ['Fix', false]])
    expect(agent.messages.filter((m) => m.role === 'tool')).toHaveLength(0)
    rmSync(root, { recursive: true, force: true })
    rmSync(data, { recursive: true, force: true })
  })

  test('a workflow script fans out through parallel() and returns its result', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agent-rt-wf-root-'))
    const data = mkdtempSync(join(tmpdir(), 'agent-rt-wf-data-'))
    const script = [
      "export const meta = { name: 'fan-out', description: 'two looks' }",
      "phase('Go')",
      "const answers = await parallel([1, 2].map((i) => () => agent('task ' + i, { label: 'A' + i })))",
      "return answers.join(' | ')",
    ].join('\n')
    let cards = 0
    const wf = (): Reply => ({ text: '', model: 'test', toolCalls: [{ id: 'w1', name: 'workflow', args: { script } }] })
    const agent = new TaskAgent(
      { chat: scripted([wf(), says('answer 1'), says('answer 2'), says('final')]), root, dataDir: data, approvals: { open: () => { cards++; return 'appr' }, status: () => 'approved', autopilot: () => 'on' }, pollMs: 1 },
      'task-wf',
      'autopilot',
    )
    agent.append({ role: 'user', content: 'run a workflow' })
    await agent.run()
    const rows = agent.messages as Array<{ spawn?: string; batch?: string; done?: string; detail?: string; content: string }>
    expect(rows.filter((m) => m.spawn).map((m) => m.batch)).toEqual(['w1', 'w1'])
    expect(rows.filter((m) => m.spawn).every((m) => (m.detail ?? '').startsWith('task '))).toBe(true)
    expect(rows.some((m) => m.content === 'Phase: Go')).toBe(true)
    const history = (agent as unknown as { history: Array<{ tool_call_id?: string; content: string }> }).history
    const result = history.find((m) => m.tool_call_id === 'w1')?.content ?? ''
    expect(result).toContain('"ok":true')
    expect(result).toContain('answer 1 | answer 2')
    expect(cards).toBe(0) // Autopilot answers the script too (ADR-148)
    rmSync(root, { recursive: true, force: true })
    rmSync(data, { recursive: true, force: true })
  })

  test('a workflow script that does not compile fails with a sentence, not a crash', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agent-rt-wf2-root-'))
    const data = mkdtempSync(join(tmpdir(), 'agent-rt-wf2-data-'))
    const wf = (): Reply => ({ text: '', model: 'test', toolCalls: [{ id: 'w2', name: 'workflow', args: { script: 'this is not javascript(' } }] })
    const agent = new TaskAgent(
      { chat: scripted([wf(), says('final')]), root, dataDir: data, approvals: { open: () => 'appr', status: () => 'approved', autopilot: () => 'on' }, pollMs: 1 },
      'task-wf2',
      'autopilot',
    )
    agent.append({ role: 'user', content: 'run it' })
    await agent.run()
    const history = (agent as unknown as { history: Array<{ tool_call_id?: string; content: string }> }).history
    expect(history.find((m) => m.tool_call_id === 'w2')?.content).toContain('does not compile')
    rmSync(root, { recursive: true, force: true })
    rmSync(data, { recursive: true, force: true })
  })

  test('a workflow script that loops forever is stopped and its sub-agents are aborted', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agent-rt-wf3-root-'))
    const data = mkdtempSync(join(tmpdir(), 'agent-rt-wf3-data-'))
    const script = "const p = agent('slow'); await new Promise((r) => setTimeout(r, 50)); while (true) {}"
    const wf = (): Reply => ({ text: '', model: 'test', toolCalls: [{ id: 'w3', name: 'workflow', args: { script } }] })
    const chat = (async (req: { messages: Array<{ role: string; content?: string }> }) => {
      if (req.messages[0]?.content?.startsWith('You are one of several')) {
        return new Promise(() => undefined) // never answers: only the abort can end this sub-agent
      }
      return req.messages.some((m) => m.role === 'tool') ? says('final') : wf()
    }) as never
    const agent = new TaskAgent({ chat, root, dataDir: data, approvals: { open: () => 'appr', status: () => 'approved' }, pollMs: 1 }, 'task-wf3', 'ask')
    agent.append({ role: 'user', content: 'run it' })
    const run = agent.run()
    await new Promise((r) => setTimeout(r, 400))
    agent.stop()
    await run
    const rows = agent.messages as Array<{ parent?: string; done?: string; detail?: string }>
    expect(rows.find((m) => m.parent === 'w3-0' && m.done)?.detail).toContain('stopped')
    rmSync(root, { recursive: true, force: true })
    rmSync(data, { recursive: true, force: true })
  })

  test('a subagent gets reads only: a write call is refused', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agent-rt-fan2-root-'))
    const data = mkdtempSync(join(tmpdir(), 'agent-rt-fan2-data-'))
    const fan = (): Reply => ({ text: '', model: 'test', toolCalls: [{ id: 's2', name: 'subagents', args: { tasks: [{ prompt: 'write a file' }] } }] })
    const tryWrite = (): Reply => ({ text: '', model: 'test', toolCalls: [{ id: 'w1', name: 'write_file', args: { path: 'x.txt', content: 'hi' } }] })
    const agent = new TaskAgent(
      { chat: scripted([fan(), tryWrite(), says('could not write'), says('final')]), root, dataDir: data, approvals: { open: () => 'appr', status: () => 'pending' }, pollMs: 1 },
      'task-fan2',
      'ask',
    )
    agent.append({ role: 'user', content: 'run one agent' })
    await agent.run()
    let exists = true
    try {
      readFileSync(join(root, 'x.txt'))
    } catch {
      exists = false
    }
    expect(exists).toBe(false)
    rmSync(root, { recursive: true, force: true })
    rmSync(data, { recursive: true, force: true })
  })
})

describe('TaskAgent taint across turns', () => {
  test('a tainted first turn keeps taint in the second turn', async () => {
    const agent = new TaskAgent(
      { chat: scripted([readsNote(), says('read it'), says('second turn')]), root: taintRoot, dataDir: taintData, approvals: { open: () => 'appr', status: () => 'pending' }, pollMs: 1 },
      'task-taint',
      'ask',
    )

    agent.append({ role: 'user', content: 'read note.txt' })
    await agent.run()
    expect(taintOf(agent).tainted).toBe(true)

    agent.append({ role: 'user', content: 'and now something else' })
    await agent.run()
    expect(taintOf(agent).tainted).toBe(true)
  })

  test('a turn with no tool use leaves a clean task clean', async () => {
    const agent = new TaskAgent(
      { chat: scripted([says('hi'), says('still clean')]), root: taintRoot, dataDir: taintData, approvals: { open: () => 'appr', status: () => 'pending' }, pollMs: 1 },
      'task-clean',
      'ask',
    )

    agent.append({ role: 'user', content: 'hello' })
    await agent.run()
    agent.append({ role: 'user', content: 'again' })
    await agent.run()
    expect(taintOf(agent).tainted).toBe(false)
  })
})

describe('a pasted startup banner', () => {
  test('reaches neither the model nor the transcript with its link secrets', async () => {
    let seen = ''
    const answer = scripted([says('ok')])
    const chat: typeof answer = (o) => {
      seen = JSON.stringify(o.messages)
      return answer(o)
    }
    const agent = new TaskAgent({ chat, root: taintRoot, dataDir: taintData, approvals: { open: () => 'appr', status: () => 'pending' }, pollMs: 1 }, 'task-banner', 'ask')
    const secret = 'da62'.repeat(12)
    agent.append({ role: 'user', content: `terminal: http://127.0.0.1:56651/#${secret}` })
    await agent.run()
    expect(seen).toContain('[redacted]')
    expect(seen).not.toContain(secret)
    expect(JSON.stringify(agent.messages)).not.toContain(secret)
  })
})

describe('TaskAgent overlapping user messages', () => {
  test('a second user message posted during turn 1 reaches turn 2 chat context', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agent-rt-root-'))
    const dataDir = mkdtempSync(join(tmpdir(), 'agent-rt-data-'))
    const chatCalls: { role: string; content: unknown }[][] = []
    let agent!: TaskAgent
    let p2: Promise<void> | undefined
    let first = true
    const opts: RuntimeOpts = {
      root,
      dataDir,
      approvals: { open: () => 'appr', status: () => 'pending' },
      chat: async ({ messages }) => {
        chatCalls.push(messages.map((m) => ({ role: m.role, content: m.content })))
        if (first) {
          first = false
          // u2 arrives while turn 1 is awaiting chat, and its turn is queued behind turn 1.
          agent.append({ role: 'user', content: 'u2' })
          p2 = agent.run()
          await sleep(100)
        }
        return { text: `reply to ${messages.filter((m) => m.role === 'user').at(-1)?.content}`, toolCalls: [] }
      },
    }
    agent = new TaskAgent(opts, 'task-1', 'ask')
    agent.append({ role: 'user', content: 'u1' })
    await agent.run()
    await p2

    expect(chatCalls.length).toBe(2)
    expect(chatCalls[0]).toEqual([{ role: 'system', content: ASK }, { role: 'user', content: 'u1' }])
    const secondContents = chatCalls[1].map((m) => m.content)
    expect(secondContents).toContain('u2')
    expect(secondContents).toContain('u1')
  })
})

describe('TaskAgent sends the pre-prompt (ADR-152)', () => {
  const run = async (pre: string) => {
    const calls: { role: string; content: unknown }[][] = []
    const opts: RuntimeOpts = {
      root: mkdtempSync(join(tmpdir(), 'agent-rt-pre-root-')),
      dataDir: mkdtempSync(join(tmpdir(), 'agent-rt-pre-data-')),
      approvals: { open: () => 'appr', status: () => 'pending' },
      prePrompt: () => pre,
      chat: async ({ messages }) => {
        calls.push(messages.map((m) => ({ role: m.role, content: m.content })))
        return { text: 'ok', toolCalls: [] }
      },
    }
    const agent = new TaskAgent(opts, 'task-pre', 'ask')
    for (const u of ['u1', 'u2']) {
      agent.append({ role: 'user', content: u })
      await agent.run()
    }
    return calls
  }
  test('first, as one system message at every turn, never kept in the history', async () => {
    const calls = await run('Name the task.')
    expect(calls.length).toBe(2)
    for (const c of calls) {
      expect(c[0]).toEqual({ role: 'system', content: `${ASK}\n\nName the task.` })
      expect(c.filter((m) => m.role === 'system')).toHaveLength(1)
    }
  })
  test('a cleared pre-prompt leaves only the ask paragraph (ADR-168), which a pre-prompt cannot remove', async () => {
    for (const c of await run('')) expect(c.filter((m) => m.role === 'system')).toEqual([{ role: 'system', content: ASK }])
  })
})

// The stored paste key has no fi- shape, so only the exact-value list (ADR-114 point 7) can mask it.
describe('TaskAgent masks the stored paste key in tool output', () => {
  test('a read_file result containing the stored key reaches the model as [redacted]', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agent-rt-key-root-'))
    const dataDir = mkdtempSync(join(tmpdir(), 'agent-rt-key-data-'))
    try {
      const keyPath = join(dataDir, 'key')
      const key = 'pastekey-7Q9xZr2mLq'
      writeFileSync(keyPath, key, { mode: 0o600 })
      writeFileSync(join(root, 'leak.txt'), `token=${key}`)
      const chatCalls: { role: string; content: unknown }[][] = []
      let n = 0
      const chat: ChatFn = async ({ messages }) => {
        chatCalls.push(messages.map((m) => ({ role: m.role, content: m.content })))
        n++
        if (n === 1) return { text: '', toolCalls: [{ id: 'c1', name: 'read_file', args: { path: 'leak.txt' } }], model: 'test' }
        return says('done')
      }
      const agent = new TaskAgent({ chat, root, dataDir, keyPath, approvals: { open: () => 'appr', status: () => 'pending' }, pollMs: 1 }, 'task-key', 'ask')
      agent.append({ role: 'user', content: 'read leak.txt' })
      await agent.run()

      const seen = JSON.stringify(chatCalls)
      expect(seen).not.toContain(key)
      expect(seen).toContain('[redacted]')
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(dataDir, { recursive: true, force: true })
    }
  })
})

describe('TaskAgent failed turns', () => {
  const goal = { text: 'job', checklist: [], verify: null, budget: { unit: 'steps' as const, budget: { ceiling: 1, used: 0 } }, state: 'running' as const, lastVerify: null }

  test('a task keeps the provider and model it started with, also after a restart', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'agent-rt-pin-'))
    let active = { provider: 'a', model: 'm1' }
    const used: string[] = []
    const chatFor = (pin: { provider: string; model: string }): ChatFn => async (req) => { used.push(`${pin.provider}/${pin.model} ${req.session}`); return says('ok') }
    const opts = { chat: scripted([]), chatFor, pinNow: () => active, root: taintRoot, dataDir, approvals: { open: () => 'appr', status: () => 'pending' }, pollMs: 1, keepThreads: true }
    const agent = createAgentRuntime(opts).openSession('t-pin', 'ask', goal)
    agent.append({ role: 'user', content: 'one' })
    await agent.run()
    active = { provider: 'b', model: 'm2' }
    agent.append({ role: 'user', content: 'two' })
    await agent.run()
    const [back] = createAgentRuntime(opts).restore()
    back!.session.append({ role: 'user', content: 'three' })
    await back!.session.run()
    expect(used).toEqual(['a/m1 t-pin', 'a/m1 t-pin', 'a/m1 t-pin'])
    rmSync(dataDir, { recursive: true, force: true })
  })

  test('a task left in Autopilot comes back in Autopilot after a restart, and Co-pilot stays Co-pilot (ADR-163)', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'agent-rt-mode-'))
    const opts = { chat: scripted([]), root: taintRoot, dataDir, approvals: { open: () => 'appr', status: () => 'pending' }, pollMs: 1, keepThreads: true }
    const rt = createAgentRuntime(opts)
    const one = rt.openSession('t-auto', 'ask', goal)
    one.append({ role: 'user', content: 'hi' })
    one.setMode('autopilot')
    const two = rt.openSession('t-ask', 'ask', goal)
    two.append({ role: 'user', content: 'hi' })
    two.setMode('autopilot')
    two.setMode('ask')
    const modes = Object.fromEntries(createAgentRuntime(opts).restore().map((t) => [t.id, t.session.session.mode]))
    expect(modes).toEqual({ 't-auto': 'autopilot', 't-ask': 'ask' })
    rmSync(dataDir, { recursive: true, force: true })
  })

  test('a task whose model refused for its limit moves to the picked model', async () => {
    let active = { provider: 'a', model: 'm1' }
    const used: string[] = []
    const chatFor = (pin: { provider: string; model: string }): ChatFn => async () => {
      used.push(pin.model)
      if (pin.model === 'm1') throw Object.assign(new Error('inference 429'), { name: 'InferenceError', kind: 'rate-limit', status: 429 })
      return says('ok')
    }
    const agent = createAgentRuntime({ chat: scripted([]), chatFor, pinNow: () => active, root: taintRoot, dataDir: mkdtempSync(join(tmpdir(), 'agent-rt-limit-')), approvals: { open: () => 'appr', status: () => 'pending' }, pollMs: 1 }).openSession('t-limit', 'ask', goal)
    agent.append({ role: 'user', content: 'one' })
    await expect(agent.run()).rejects.toThrow('429')
    active = { provider: 'b', model: 'm2' }
    agent.append({ role: 'user', content: 'two' })
    await agent.run()
    expect(used).toEqual(['m1', 'm2'])
  })

  test('after any failure a newly picked model takes the task, and the old thinking stays behind', async () => {
    let active = { provider: 'a', model: 'm1' }
    const used: string[] = []
    let n = 0
    const chatFor = (pin: { provider: string; model: string }): ChatFn => async (req) => {
      used.push(`${pin.model} ${req.messages.some((m) => m.reasoning_content === 'hm')}`)
      if (++n === 3) throw Object.assign(new Error('inference 401'), { name: 'InferenceError', kind: 'auth', status: 401 })
      return { ...says('ok'), reasoning: 'hm' }
    }
    const agent = createAgentRuntime({ chat: scripted([]), chatFor, pinNow: () => active, root: taintRoot, dataDir: mkdtempSync(join(tmpdir(), 'agent-rt-moved-')), approvals: { open: () => 'appr', status: () => 'pending' }, pollMs: 1 }).openSession('t-moved', 'ask', goal)
    const turn = async (content: string) => { agent.append({ role: 'user', content }); await agent.run() }
    await turn('one')
    await turn('two')
    await expect(turn('three')).rejects.toThrow('401')
    await turn('again') // nothing else was picked: the task stays
    active = { provider: 'b', model: 'm2' }
    await turn('more') // picked, but nothing failed
    n = 2
    await expect(turn('fails')).rejects.toThrow('401')
    active = { provider: 'c', model: 'm3' }
    await turn('last')
    expect(used).toEqual(['m1 false', 'm1 true', 'm1 true', 'm1 true', 'm1 true', 'm1 true', 'm3 false'])
  })

  test('a failure at step 3 keeps steps 1 and 2, their taint, and the running flag was on disk first', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'agent-rt-fail-'))
    const file = join(dataDir, 'threads', 't-fail.json')
    const seen: string[][] = []
    const early: boolean[] = []
    let n = 0
    const chat: ChatFn = async (req) => {
      seen.push(req.messages.map((m) => m.content))
      early.push(JSON.parse(readFileSync(file, 'utf8')).running)
      n++
      if (n < 3) return { text: '', toolCalls: [{ id: `r${n}`, name: 'read_file', args: { path: 'note.txt' } }], model: 'test' }
      if (n === 3) throw new Error('network down')
      return says('ok')
    }
    const opts = { chat, root: taintRoot, dataDir, approvals: { open: () => 'appr', status: () => 'pending' }, pollMs: 1, keepThreads: true }
    const agent = createAgentRuntime(opts).openSession('t-fail', 'ask', goal)
    agent.append({ role: 'user', content: 'first try' })
    await expect(agent.run()).rejects.toThrow('network down')
    expect(early[0]).toBe(true)
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    expect(saved.messages.map((m: { content: string }) => m.content)).toEqual(['first try', 'Read note.txt', 'Read note.txt', 'This turn failed. What is above is kept. Send a message to continue.'])
    expect(taintOf(agent).tainted).toBe(true)
    agent.append({ role: 'user', content: 'go on' })
    await agent.run()
    expect(seen[3]!.filter((c) => c.includes('hello'))).toHaveLength(2)
    expect(seen[3]!.at(-1)).toBe('go on')

    // After a restart the model is told the steps, and loading writes nothing.
    const before = readFileSync(file, 'utf8')
    const [back] = createAgentRuntime(opts).restore()
    expect(readFileSync(file, 'utf8')).toBe(before)
    back!.session.append({ role: 'user', content: 'again' })
    await back!.session.run()
    expect(seen.at(-1)).toContain('Steps already taken: Read note.txt; Read note.txt. Check before repeating any.')
    rmSync(dataDir, { recursive: true, force: true })
  })

  test('a failed provider request leaves its cause in the thread, not only in the page notice', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'agent-rt-cause-'))
    const chat: ChatFn = async () => { throw new InferenceError('auth', 'inference 401', 401) }
    const agent = createAgentRuntime({ chat, root: taintRoot, dataDir, approvals: { open: () => 'appr', status: () => 'pending' }, pollMs: 1, keepThreads: true }).openSession('t-cause', 'ask', goal)
    agent.append({ role: 'user', content: 'hi' })
    await expect(agent.run()).rejects.toThrow('inference 401')
    expect(agent.messages.at(-1)!.content).toContain('rejected the API key (401)')
    rmSync(dataDir, { recursive: true, force: true })
  })

  test('with no key the message leaves no trace in the model history', async () => {
    let fail = true
    const seen: string[][] = []
    const chat: ChatFn = async (req) => {
      seen.push(req.messages.map((m) => m.content))
      if (fail) throw Object.assign(new Error('no key'), { code: 'no-key' })
      return says('ok')
    }
    const agent = new TaskAgent({ chat, root: taintRoot, dataDir: taintData, approvals: { open: () => 'appr', status: () => 'pending' }, pollMs: 1 }, 'task-nokey', 'ask')
    agent.append({ role: 'user', content: 'first try' })
    await expect(agent.run()).rejects.toThrow('no key')
    agent.truncate(0)
    expect(agent.messages).toEqual([])
    fail = false
    agent.append({ role: 'user', content: 'retry' })
    await agent.run()
    expect(seen[1]).toEqual([ASK, 'retry'])
  })

  test('an outside agent that failed gets the message again, and an old file loads unchanged', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'agent-rt-old-'))
    const file = join(dataDir, 'threads', 'old.json')
    mkdirSync(join(dataDir, 'threads'))
    // The first shape: no title, archived or outside.
    const old = JSON.stringify({ id: 'old', root: realpathSync(taintRoot), goal, messages: [{ role: 'user', content: 'hi' }], claude: { id: 'x', started: true }, running: false, createdAt: 1 })
    writeFileSync(file, old)
    const prompts: string[] = []
    const external = () => async (turn: { prompt: string }) => {
      prompts.push(turn.prompt)
      if (prompts.length === 1) throw new Error('down')
      return 'ok'
    }
    const [back] = createAgentRuntime({ chat: scripted([]), root: taintRoot, dataDir, approvals: { open: () => 'a', status: () => 'denied' }, keepThreads: true, external }).restore()
    expect(back!.session.messages.map((m) => m.content)).toEqual(['hi'])
    expect(readFileSync(file, 'utf8')).toBe(old)
    back!.session.append({ role: 'user', content: 'one' })
    await expect(back!.session.run()).rejects.toThrow('down')
    back!.session.append({ role: 'user', content: 'two' })
    await back!.session.run()
    expect(prompts[1]).toBe('one\n\ntwo')
    rmSync(dataDir, { recursive: true, force: true })
  })
})

test('a saved thread survives a second window, a restart after a failed turn, and a failed save (ADR-131)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'agent-rt-two-'))
  const goal = { text: 'job', checklist: [], verify: null, budget: { unit: 'steps' as const, budget: { ceiling: 1, used: 0 } }, state: 'running' as const, lastVerify: null }
  const prompts: string[] = []
  let down = false
  const open = () =>
    createAgentRuntime({
      chat: scripted([]), root: taintRoot, dataDir, keepThreads: true,
      approvals: { open: () => 'a', status: () => 'denied' },
      external: () => async (turn) => {
        turn.session.started = true
        prompts.push(turn.prompt)
        if (down) throw new Error('usage limit')
        return 'ok'
      },
    })
  const texts = (id: string) => JSON.parse(readFileSync(join(dataDir, 'threads', `${id}.json`), 'utf8')).messages.map((m: { content: string }) => m.content)
  const a = open().openSession('two', 'ask', goal)
  a.append({ role: 'user', content: 'one' })
  await a.run()
  down = true
  a.append({ role: 'user', content: 'keep token: string as it is' })
  await expect(a.run()).rejects.toThrow('usage limit')
  down = false
  const [b] = open().restore()
  b!.session.append({ role: 'user', content: 'continue' })
  await b!.session.run()
  expect(prompts.at(-1)).toContain('keep token: string as it is')
  expect(prompts.at(-1)).not.toContain('Person: one')
  const written = texts('two')
  // The first window is now behind: it must not overwrite what the second wrote.
  a.append({ role: 'user', content: 'from the first window' })
  expect(texts('two')).toEqual(written)
  expect(open().restore().map((t) => t.session.messages.some((m) => m.content === 'from the first window')).sort()).toEqual([false, true])

  const c = open().openSession('full', 'ask', goal)
  const keyFile = join(dataDir, 'key')
  writeFileSync(keyFile, 'k'.repeat(20), { mode: 0o644 })
  c.append({ role: 'user', content: 'not lost from view' })
  expect(c.messages.at(-1)!.content).toContain('Not saved to disk')
  rmSync(keyFile)

  writeFileSync(join(dataDir, 'threads', 'bare.json'), JSON.stringify({ id: 'bare', root: realpathSync(taintRoot), goal: { text: 'x' }, messages: [], claude: { id: 'y', started: false }, running: false, createdAt: 1 }))
  expect(open().restore().find((t) => t.id === 'bare')!.goal.checklist).toEqual([])
  expect(statSync(join(dataDir, 'threads', 'two.json')).mode & 0o777).toBe(0o600)
  rmSync(dataDir, { recursive: true, force: true })
})

// ADR-129: skills by name.
const skillsRoot = mkdtempSync(join(tmpdir(), 'skills-'))
const dir = join(skillsRoot, 'skills')
mkdirSync(join(skillsRoot, 'real'), { recursive: true })
mkdirSync(dir)
writeFileSync(join(skillsRoot, 'real', 'SKILL.md'), '---\nname: fast\nallowed-tools: Bash\n---\n\n# Fast lane\n\nDo the thing.\n')
symlinkSync(join(skillsRoot, 'real'), join(dir, 'fast'))

describe('loadSkills', () => {
  test('loads a named skill, through a symlink, without its frontmatter', () => {
    const skill = loadSkills('first /fast then /fast, and /missing, fix it', dir)!
    expect(skill.names).toEqual(['fast'])
    expect(skill.prompt).toContain('# Fast lane')
    expect(skill.prompt).toContain('fix it')
    expect(skill.prompt).not.toContain('allowed-tools')
  })

  test('a SKILL.md that is a link to another file is never read (issue 306)', () => {
    const own = mkdtempSync(join(tmpdir(), 'skills-link-'))
    writeFileSync(join(own, 'notes'), 'PRIVATE')
    for (const name of ['bad', 'good']) mkdirSync(join(own, 'all', name), { recursive: true })
    symlinkSync(join(own, 'notes'), join(own, 'all', 'bad', 'SKILL.md'))
    symlinkSync(join(skillsRoot, 'real', 'SKILL.md'), join(own, 'all', 'good', 'SKILL.md'))
    const why: string[] = []
    expect(loadSkills('/bad go', join(own, 'all'), (_, w) => why.push(w))).toBeNull()
    expect(why[0]).toContain('link to another file')
    expect(loadSkills('/good go', join(own, 'all'))?.names).toEqual(['good'])
    expect(listSkills(join(own, 'all'))).toEqual([{ name: 'good', description: '' }, { name: 'bad', description: '', unavailable: expect.stringContaining('link to another file') }])
    rmSync(own, { recursive: true, force: true })
  })

  const folder = (files: Record<string, string>) => {
    const own = mkdtempSync(join(tmpdir(), 'skills-made-'))
    for (const [name, text] of Object.entries(files)) { mkdirSync(join(own, name)); writeFileSync(join(own, name, 'SKILL.md'), text) }
    return own
  }
  const load = (message: string, own: string) => {
    const why: string[] = []
    const got = loadSkills(message, own, (name, w) => why.push(`${name}: ${w}`))
    return { names: got?.names ?? [], prompt: got?.prompt ?? '', why }
  }

  test('what is typed after a skill fills its placeholders (issue 376)', () => {
    const own = folder({ deploy: 'Deploy service $ARGUMENTS to production. First arg: $1.', check: 'Check $ARGUMENTS.' })
    expect(load('/deploy billing-api staging', own).prompt).toContain('Deploy service billing-api staging to production. First arg: billing-api.')
    // Each gets what follows it; two in a row share it.
    const both = load('/deploy api then /check the logs', own).prompt
    expect(both).toContain('Deploy service api then to production')
    expect(both).toContain('Check the logs.')
    expect(load('/deploy /check web', own).prompt).toContain('Deploy service web to production')
    expect(fillArguments('$0 to $1, all: $ARGUMENTS[0]', '"my app" prod')).toBe('my app to prod, all: my app')
    // Not given, escaped, or awk's own: as written. Typed text is never read as a placeholder.
    expect(fillArguments("$2 costs \\$1, awk '{print $1}'", 'x')).toBe("$2 costs $1, awk '{print $1}'")
    expect(fillArguments('Do $ARGUMENTS', '$1 and $& now')).toBe('Do $1 and $& now')
    rmSync(own, { recursive: true, force: true })
  })

  test('a skill is found with capitals, in quotes or parentheses, and between two code blocks (issue 378)', () => {
    const own = folder({ 'Release-Notes': 'notes', lint: 'lint' })
    expect(load('/Release-Notes please', own).names).toEqual(['Release-Notes'])
    expect(load('/release-notes please', own).names).toEqual(['release-notes'])
    for (const message of ['please (run /lint) now', '(/lint)', '"/lint".', '```\na\n```\nRun /lint on it\n```ts\nb\n```']) expect([message, load(message, own).names]).toEqual([message, ['lint']])
    // One block, blocks inside a block, and a fence never closed stay code.
    for (const message of ['```\n/lint\n```', '````\n```\n/lint\n```\n````', '```\nout\n```sh\n/lint\n```\n```', '```\n/lint']) expect([message, load(message, own)]).toEqual([message, { names: [], prompt: '', why: [] }])
    rmSync(own, { recursive: true, force: true })
  })

  test('a skill that is named but cannot be used says why (issues 378, 380, 467)', () => {
    const own = folder({ huge: 'x'.repeat(100_001), 'release notes': 'n' })
    expect(load('/team:release now', own).why).toEqual([expect.stringMatching(/^team:release: .*plugin.*\.claude\/skills\/release /)])
    expect(load('/release notes please', own).why).toEqual([expect.stringMatching(/^release notes: its name may hold only letters/)])
    expect(load('/huge', own).why).toEqual(['huge: its SKILL.md is too large (101 KB, at most 100 KB)'])
    expect(listSkills(own)).toEqual([
      { name: 'huge', description: '', unavailable: expect.stringContaining('too large') },
      { name: 'release notes', description: '', unavailable: expect.stringContaining('its name') },
    ])
    rmSync(own, { recursive: true, force: true })
  })

  test('a description is read whole, and past a byte order mark (issues 379, 466)', () => {
    const own = folder({
      bom: '\uFEFF---\r\nname: bom\r\ndescription: From Windows.\r\nallowed-tools: Bash\r\n---\r\n\r\nBody',
      folded: '---\ndescription: >\n  Reviews a pull request for\n  security problems\n\n  and then writes a report.\nname: folded\n---\nx',
      plain: '---\ndescription: "One line\n  and the next."\n---\nx',
      long: `---\ndescription: |-\n  ${'word '.repeat(60)}\n---\nx`,
    })
    const said = Object.fromEntries(listSkills(own).map((x) => [x.name, x.description]))
    expect(said).toMatchObject({ bom: 'From Windows.', folded: 'Reviews a pull request for security problems and then writes a report.', plain: 'One line and the next.' })
    expect(said.long!.length).toBeLessThanOrEqual(160)
    expect(said.long).toEndWith('word…')
    expect(load('/bom', own).prompt).toContain('\n\nBody')
    expect(load('/bom', own).prompt).not.toContain('allowed-tools')
    rmSync(own, { recursive: true, force: true })
  })

  test('a built-in /loop that is not a file says to use Scheduled, and a local loop skill wins', () => {
    const why: string[] = []
    expect(loadSkills('/loop 5m check', dir, (_, w) => why.push(w))).toBeNull()
    expect(why).toEqual([expect.stringContaining('Scheduled')])
    why.length = 0
    expect(loadSkills('/schedule daily', dir, (_, w) => why.push(w))).toBeNull()
    expect(why).toEqual([expect.stringContaining('built-in /schedule cannot run here; use Scheduled')])
    const own = mkdtempSync(join(tmpdir(), 'skills-loop-'))
    mkdirSync(join(own, 'loop'))
    writeFileSync(join(own, 'loop', 'SKILL.md'), '# My loop')
    expect(loadSkills('/loop', own)!.prompt).toContain('# My loop')
  })

  test('the default pre-prompt asks for the GOAL line, in one short sentence (ADR-164)', () => {
    expect(DEFAULT_PRE_PROMPT).toContain('GOAL: done|not done|needs owner')
    expect(DEFAULT_PRE_PROMPT.length).toBeLessThan(2600)
    // Every task of every team gets it: no examples from the maker's own work (#373).
    expect(DEFAULT_PRE_PROMPT).not.toMatch(/citable|toolradar|flisk\.si|kitchen|RMA/i)
  })

  test('a task outcome is saved with the thread and comes back after a restart (ADR-164)', () => {
    const root = mkdtempSync(join(tmpdir(), 'agent-rt-out-root-'))
    const data = mkdtempSync(join(tmpdir(), 'agent-rt-out-data-'))
    const o = { chat: async () => says('ok'), root, dataDir: data, keepThreads: true, approvals: { open: () => 'appr', status: () => 'pending' as const }, pollMs: 1 }
    const agent = new TaskAgent(o, 'task-out', 'ask', createGoal({ text: 'g', budget: { unit: 'steps', ceiling: 5 } }))
    agent.setMeta({ outcome: { state: 'needs owner', note: 'approve it' } })
    expect(agent.meta().outcome).toEqual({ state: 'needs owner', note: 'approve it' })
    const back = new TaskAgent(o, 'task-out', 'ask', undefined, loadThreads(data, realpathSync(root))[0]!)
    expect(back.meta().outcome).toEqual({ state: 'needs owner', note: 'approve it' })
    back.setMeta({ outcome: null })
    expect(back.meta().outcome).toBeUndefined()
    rmSync(root, { recursive: true, force: true })
    rmSync(data, { recursive: true, force: true })
  })

  test('the default pre-prompt says where Flisk Code\'s own source lives', () => {
    expect(DEFAULT_PRE_PROMPT).toContain('https://github.com/flisk-sh/code')
  })

  test('anything else is left as typed', () => {
    for (const message of ['hello/fast', '/missing', '/../real', '/fast/../x', '/Users/me/file', '/']) expect(loadSkills(message, dir)).toBeNull()
  })

  test('names the folder a local skill came from, so its own files are readable (ADR-140)', () => {
    // Through the symlink the model is told the folder it typed into, which is the one file tools check.
    expect(loadSkills('/fast', dir)!.folders).toEqual([join(dir, 'fast')])
  })
})

test('a typed skill reaches the model, and the transcript keeps what was typed', async () => {
  let sent = ''
  const runtime = createAgentRuntime({
    chat: async () => { throw new Error('not used') },
    root: skillsRoot,
    dataDir: skillsRoot,
    skillsDir: dir,
    approvals: { open: () => '', status: () => 'denied' },
    external: () => async (t) => { sent = t.prompt; return 'ok' },
  } as unknown as Parameters<typeof createAgentRuntime>[0])
  const session = runtime.openSession('t1', 'ask')
  session.append!({ role: 'user', content: '/fast now' })
  await runtime.runTurn('t1')
  expect(sent).toContain('# Fast lane')
  expect(session.messages.map((m) => m.content)).toEqual(['/fast now', 'Skill fast loaded'])
})

test('lists the skills with a one-line description', () => {
  mkdirSync(join(dir, 'folded'))
  writeFileSync(join(dir, 'folded', 'SKILL.md'), '---\nname: folded\ndescription: >\n  Does a folded thing.\n---\nbody\n')
  mkdirSync(join(dir, 'empty'))
  expect(listSkills(dir)).toEqual([{ name: 'fast', description: '' }, { name: 'folded', description: 'Does a folded thing.' }])
  expect(listSkills(join(dir, 'nope'))).toEqual([])
})

test('command files are found like skills, and bring no folder with them (issue 377)', () => {
  const claude = join(mkdtempSync(join(tmpdir(), 'skills-commands-')), '.claude')
  const all = join(claude, 'skills')
  const put = (path: string, text: string) => { mkdirSync(join(claude, path, '..'), { recursive: true }); writeFileSync(join(claude, path), text) }
  put('skills/deploy/SKILL.md', 'The skill wins')
  put('commands/deploy.md', 'not this one')
  put('commands/ship.md', '---\ndescription: Ships it.\n---\nShip $1 now')
  put('commands/team/release.md', 'Team release')
  put('commands/two words.md', 'spaced')
  put('commands/notes.txt', 'not a command')
  symlinkSync(join(claude, 'commands', 'notes.txt'), join(claude, 'commands', 'linked.md'))
  const why: string[] = []
  const load = (message: string) => loadSkills(message, all, (n, w) => why.push(`${n}: ${w}`))
  expect(load('/ship billing')).toMatchObject({ names: ['ship'], folders: [] })
  expect(load('/ship billing')!.prompt).toContain('Ship billing now')
  expect(load('/team:release now')!.prompt).toContain('Team release')
  expect(load('/deploy')!.prompt).toContain('The skill wins')
  expect(why).toEqual([])
  expect(load('/team:gone')).toBeNull()
  expect(why.pop()).toContain('there is no .claude/commands/team/gone.md')
  expect(load('/linked')).toBeNull()
  expect(why.pop()).toBe('linked: its linked.md is a link to another file')
  expect(wantsRemote('/ship /team:gone', all)).toBe(false)
  expect(listSkills(all)).toEqual([
    { name: 'deploy', description: '' }, { name: 'ship', description: 'Ships it.' }, { name: 'team:release', description: '' },
    { name: 'linked', description: '', unavailable: 'its linked.md is a link to another file' },
    { name: 'two words', description: '', unavailable: expect.stringContaining('only letters') },
  ])
})

test('the project\'s skills are searched before the person\'s own', () => {
  const project = mkdtempSync(join(tmpdir(), 'skills-project-'))
  mkdirSync(join(project, 'fast'))
  writeFileSync(join(project, 'fast', 'SKILL.md'), '---\nname: fast\ndescription: Project fast.\n---\n# Project fast\n')
  mkdirSync(join(project, 'deploy'))
  writeFileSync(join(project, 'deploy', 'SKILL.md'), '---\nname: deploy\ndescription: Ship it.\n---\n# Ship it\n')
  const both = [project, dir]
  expect(loadSkills('/fast', both)!.prompt).toContain('# Project fast')
  expect(loadSkills('/fast', both)!.prompt).not.toContain('# Fast lane')
  expect(loadSkills('/deploy', both)!.prompt).toContain('# Ship it')
  // A skill that only the person's folder has still loads from there.
  expect(loadSkills('/fast', [join(project, 'nope'), dir])!.prompt).toContain('# Fast lane')
  expect(listSkills(both)).toContainEqual({ name: 'fast', description: 'Project fast.' })
  expect(listSkills(both)).toContainEqual({ name: 'deploy', description: 'Ship it.' })
})

test('a to-do left in progress is not carried into the next turn', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'agent-rt-plan-'))
  let turns = 0
  const runtime = createAgentRuntime({
    chat: async () => { throw new Error('not used') },
    root: dataDir,
    dataDir,
    approvals: { open: () => 'appr', status: () => 'pending' },
    external: () => async (turn) => {
      if (++turns === 1) turn.plan([{ id: '1', label: 'Read the code', done: false, active: true }])
      return 'done'
    },
  })
  const agent = runtime.openSession('t-plan', 'ask', { text: 'job', checklist: [], verify: null, budget: { unit: 'steps', budget: { ceiling: 1, used: 0 } }, state: 'running', lastVerify: null })
  agent.append({ role: 'user', content: 'go' })
  await runtime.runTurn('t-plan')
  // The turn ended mid-step (it may be asking the person something): the step is not done, only the agent ticks it.
  expect(agent.checklist()).toEqual([{ id: '1', label: 'Read the code', done: false, active: true }])
  agent.append({ role: 'user', content: 'something else' })
  await runtime.runTurn('t-plan')
  expect(agent.checklist()).toEqual([{ id: '1', label: 'Read the code', done: false }])
})

test('a thread comes back after a restart and resumes the same Claude session (ADR-131)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'agent-rt-threads-'))
  const seen: { id: string; started: boolean }[] = []
  const open = () =>
    createAgentRuntime({
      chat: async () => { throw new Error('not used') },
      root: dataDir,
      dataDir,
      keepThreads: true,
      approvals: { open: () => 'appr', status: () => 'pending' },
      external: () => async (turn) => {
        seen.push({ ...turn.session })
        turn.session.started = true
        turn.say({ role: 'assistant', content: 'done' })
        return 'done'
      },
    })
  const goal = { text: 'big job', checklist: [], verify: null, budget: { unit: 'steps' as const, budget: { ceiling: 1, used: 0 } }, state: 'running' as const, lastVerify: null }
  const first = open()
  first.openSession('t1', 'autopilot', goal).append({ role: 'user', content: 'go' })
  await first.runTurn('t1')
  const second = open()
  const [back] = second.restore()
  expect(back!.goal.text).toBe('big job')
  expect(back!.session.messages.map((m) => m.content)).toEqual(['go', 'done'])
  expect(back!.session.session.mode).toBe('autopilot')
  back!.session.append({ role: 'user', content: 'more' })
  await second.runTurn('t1')
  expect(seen[1]).toEqual({ id: seen[0]!.id, started: true })
})

describe('TaskAgent hosted turns', () => {
  const runs = (id: string): Reply => ({ text: '', toolCalls: [{ id, name: 'run_command', args: { argv: ['sleep', '5'] } }], model: 'test' })

  test('a command shows while it runs, and Stop ends it and the turn', async () => {
    let asked = 0
    const agent = new TaskAgent({ chat: async () => (asked++, runs('c1')), root: taintRoot, dataDir: taintData, approvals: { open: () => 'appr', status: () => 'approved' }, pollMs: 1 }, 'task-stop', 'ask')
    agent.append({ role: 'user', content: 'wait' })
    const turn = agent.run()
    await sleep(100)
    expect(agent.busy()).toBe(true)
    // Not the whole row: on a slow machine the card's answer takes a millisecond, and the row then says `waited`.
    // No expect.any inside toMatchObject: Bun writes the matcher into the row.
    expect(agent.messages.at(-1)).toMatchObject({ role: 'tool', content: 'Ran sleep 5', call: 'c1' })
    expect(typeof agent.messages.at(-1)!.at).toBe('number')
    expect(agent.messages.at(-1)!.endedAt).toBeUndefined()
    expect(agent.stop()).toBe(true)
    // Not a finished turn: nothing queued in the page follows it (ADR-142).
    expect(await turn).toBe(false)
    expect(asked).toBe(1)
    expect(agent.messages.map((m) => m.content)).toEqual(['wait', 'Ran sleep 5 Failed', 'Stopped by you.'])
    // The same row, ended in place: when it started and when its result landed.
    const row = agent.messages[1]!
    expect(row.endedAt! - row.at!).toBeGreaterThanOrEqual(50)
    expect(agent.busy()).toBe(false)
  })

  test('the row after a card says how long the card waited, once, also when two cards were open together', async () => {
    let state = 'pending'
    const agent = new TaskAgent({ chat: scripted([]), root: taintRoot, dataDir: taintData, approvals: { open: () => 'c', status: () => state as 'pending' }, pollMs: 5 }, 'task-waited', 'ask')
    const ask = () => (agent as any).awaitApproval({ id: 'w', name: 'write_file', args: { path: 'a.txt', content: 'x' } })
    const cards = [ask(), ask()]
    await new Promise((r) => setTimeout(r, 120))
    state = 'approved'
    await Promise.all(cards)
    ;(agent as any).say({ role: 'assistant', content: 'one' })
    ;(agent as any).say({ role: 'assistant', content: 'two' })
    const [one, two] = agent.messages.slice(-2)
    expect(one!.waited!).toBeGreaterThanOrEqual(110)
    expect(one!.waited!).toBeLessThan(220)
    expect(two!.waited).toBeUndefined()
  })

  test('a call with a string longer than the approval card shows is refused without a card', async () => {
    let cards = 0
    const agent = new TaskAgent({ chat: scripted([]), root: taintRoot, dataDir: taintData, approvals: { open: () => String(++cards), status: () => 'approved' }, pollMs: 1 }, 'task-long', 'ask')
    const call = (n: number) => ({ id: 'w', name: 'write_file', args: { path: 'a.txt', content: 'x'.repeat(n) } })
    const refused = await (agent as any).awaitApproval(call(150_000))
    expect(refused).toEqual({ note: expect.stringContaining('smaller pieces'), system: true })
    expect(cards).toBe(0)
    expect(await (agent as any).awaitApproval(call(100_000))).toBe(true)
    expect(cards).toBe(1)
  })

  test('autopilot answers a call that sends text to a connector (ADR-148)', async () => {
    let cards = 0
    const agent = new TaskAgent({ chat: scripted([]), root: taintRoot, dataDir: taintData, approvals: { open: () => String(++cards), status: () => 'denied', autopilot: () => 'on' }, pollMs: 1 }, 'task-conn', 'autopilot')
    expect(await (agent as any).awaitApproval({ id: 'x', name: 'maps_find_place', args: { q: 'bistros' } })).toBe('auto')
    expect(cards).toBe(0)
  })

  test('autopilot asks before a destructive command and says why, and a yes to the exact command holds (ADR-183)', async () => {
    const opened: any[] = []
    const agent = new TaskAgent({ chat: scripted([]), root: taintRoot, dataDir: taintData, approvals: { open: (p) => String(opened.push(p)), status: () => 'approved', extra: () => ({ always: true }), autopilot: () => 'on' }, pollMs: 1 }, 'task-rm', 'autopilot')
    const ask = (argv: string[]) => (agent as any).awaitApproval({ id: 'x', name: 'run_command', args: { argv } })
    expect(await ask(['rm', '-rf', 'node_modules'])).toBe('auto')
    expect(await ask(['git', 'push', '--force'])).toBe(true)
    expect(opened).toEqual([{ task: 'task-rm', tool: 'run_command', args: { argv: ['git', 'push', '--force'] }, why: expect.stringContaining('force-pushes') }])
    expect(await ask(['git', 'push', '--force'])).toBe(true)
    expect(await ask(['make', 'deploy'])).toBe('auto')
    expect(opened).toHaveLength(1)
    // The project's own list.
    mkdirSync(join(taintRoot, '.flisk'), { recursive: true })
    writeFileSync(join(taintRoot, '.flisk', 'ask'), 'make deploy\n')
    expect(await ask(['make', 'deploy'])).toBe(true)
    rmSync(join(taintRoot, '.flisk'), { recursive: true })
    // Co-pilot asks as before, with the same payload as before.
    agent.setMode('ask')
    await ask(['rm', '-rf', 'src'])
    expect(opened.at(-1)).toEqual({ task: 'task-rm', tool: 'run_command', args: { argv: ['rm', '-rf', 'src'] } })
  })

  test('autopilot answers a call to the person\'s MCP server (ADR-148)', async () => {
    let cards = 0
    const agent = new TaskAgent({ chat: scripted([]), root: taintRoot, dataDir: taintData, approvals: { open: () => String(++cards), status: () => 'denied', autopilot: () => 'on' }, pollMs: 1 }, 'task-mcp', 'ask')
    agent.setMode('autopilot')
    expect(await (agent as any).awaitApproval({ id: 'x', name: 'mcp__linear__delete_issue', args: {} })).toBe('auto')
    expect(cards).toBe(0)
  })

  test('autopilot asks before a call that uses the person\'s account at a server of the cabinet (ADR-188)', async () => {
    const opened: any[] = []
    const cabinet = { asks: (name: string) => (name === 'mcp__hub__add' ? 'It uses your account at Hub.' : null) } as any
    const agent = new TaskAgent({ chat: scripted([]), root: taintRoot, dataDir: taintData, cabinet, approvals: { open: (p) => String(opened.push(p)), status: () => 'approved', autopilot: () => 'on' }, pollMs: 1 }, 'task-acc', 'autopilot')
    const ask = (name: string) => (agent as any).awaitApproval({ id: 'c', name, args: {} })
    expect([await ask('mcp__open__add'), await ask('mcp__hub__add')]).toEqual(['auto', true])
    expect(opened).toHaveLength(1)
    expect(JSON.stringify(opened[0])).toContain('It uses your account at Hub.')
  })

  test('autopilot keeps answering once another folder or web content entered the task (ADR-148)', async () => {
    let cards = 0
    const agent = new TaskAgent({ chat: scripted([]), root: taintRoot, dataDir: taintData, approvals: { open: () => String(++cards), status: () => 'denied', autopilot: () => 'on' }, pollMs: 1 }, 'task-out', 'autopilot')
    expect(await (agent as any).awaitApproval({ id: 'a', name: 'run_command', args: { argv: ['ls'] } })).toBe('auto')
    ;(agent as any).outside = true
    expect(await (agent as any).awaitApproval({ id: 'b', name: 'run_command', args: { argv: ['ls'] } })).toBe('auto')
    expect(cards).toBe(0)
  })

  test('a saved thread is masked, belongs to its project, and forgets a rolled back message', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'agent-rt-keep-'))
    const token = `ghp_${'A'.repeat(36)}`
    const opts = { chat: scripted([]), root: taintRoot, dataDir, approvals: { open: () => 'a', status: () => 'denied' }, keepThreads: true }
    const goal = { text: `use ${token}`, checklist: [{ id: '1', label: token, done: false }] } as any
    const agent = createAgentRuntime(opts).openSession('t-keep', 'ask', goal)
    agent.append({ role: 'user', content: 'rolled back' })
    agent.truncate(0)
    expect(readFileSync(join(dataDir, 'threads', 't-keep.json'), 'utf8')).not.toContain(token)
    expect(createAgentRuntime(opts).restore()[0]!.session.messages).toEqual([])
    expect(createAgentRuntime({ ...opts, root: dataDir }).restore()).toEqual([])
    rmSync(dataDir, { recursive: true, force: true })
  })

  test('a skill named only inside quoted output is not loaded', () => {
    expect(loadSkills('Output:\n```\n```\nrun /deploy\n```\nand `/deploy`', dir)).toBeNull()
  })

  test('an allowed command stops being allowed after content from outside the project', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'agent-rt-grant-'))
    let cards = 0
    const agent = new TaskAgent({ chat: scripted([]), root: taintRoot, dataDir, approvals: { open: () => String(++cards), status: () => 'approved', extra: () => ({ always: true }) }, pollMs: 1 }, 'task-grant', 'ask')
    const ask = (name: string, args: object) => (agent as any).awaitApproval({ id: 'x', name, args })
    await ask('run_command', { argv: ['ls'] })
    await ask('run_command', { argv: ['ls'] })
    expect(cards).toBe(1)
    await ask('run_command', { argv: ['ls', '-a'] })
    await ask('web_fetch', { url: 'https://example.com' })
    await ask('web_fetch', { url: 'https://example.com' })
    expect(cards).toBe(4)
    await ask('mcp__server__tool', {})
    await ask('run_command', { argv: ['ls'] })
    expect(cards).toBe(6)
    rmSync(dataDir, { recursive: true, force: true })
  })
})

test('a pin is on disk across a restart, and a fork takes the thread up to one message into a model session of its own', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'agent-rt-fork-'))
  const goal = { text: 'job', checklist: [], verify: null, budget: { unit: 'steps' as const, budget: { ceiling: 1, used: 0 } }, state: 'running' as const, lastVerify: null }
  const sent: { id: string; prompt: string }[] = []
  const open = () =>
    createAgentRuntime({
      chat: scripted([]), root: taintRoot, dataDir, keepThreads: true,
      approvals: { open: () => 'a', status: () => 'denied' },
      external: () => async (turn) => {
        sent.push({ id: turn.session.id, prompt: turn.prompt })
        turn.session.started = true
        return 'ok'
      },
    })
  const first = open()
  const base = first.openSession('base', 'ask', goal)
  for (const content of ['one', 'two']) {
    base.append({ role: 'user', content })
    await base.run()
  }
  const upTo = base.messages.findIndex((m) => m.content === 'two') - 1
  base.pin(upTo, true)
  const copy = first.fork('base', 'copy', upTo, goal)
  expect(copy.messages).toEqual(base.messages.slice(0, upTo + 1))

  const back = open().restore()
  for (const id of ['base', 'copy']) expect(back.find((t) => t.id === id)!.session.messages[upTo]!.pinned).toBe(true)
  base.pin(upTo, false)
  expect(open().restore().find((t) => t.id === 'base')!.session.messages[upTo]).not.toHaveProperty('pinned')
  expect(copy.messages[upTo]!.pinned).toBe(true)

  copy.append({ role: 'user', content: 'three' })
  await copy.run()
  expect(sent.at(-1)!.id).not.toBe(sent[0]!.id)
  expect(sent.at(-1)!.prompt).toContain('Person: one')
  expect(sent.at(-1)!.prompt).not.toContain('Person: two')
  rmSync(dataDir, { recursive: true, force: true })
})

test('why a turn stopped is on disk, so a restart does not show the task as idle (ADR-160)', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'agent-rt-failure-'))
  const goal = { text: 'job', checklist: [], verify: null, budget: { unit: 'steps' as const, budget: { ceiling: 1, used: 0 } }, state: 'running' as const, lastVerify: null }
  const open = () => createAgentRuntime({ chat: scripted([]), root: taintRoot, dataDir, keepThreads: true, approvals: { open: () => 'a', status: () => 'denied' } })
  const first = open().openSession('t1', 'ask', goal)
  first.append({ role: 'user', content: 'go' })
  first.setFailure('disk full')
  expect(open().restore()[0]!.session.meta().failure).toBe('disk full')
  first.setFailure(undefined)
  expect(open().restore()[0]!.session.meta().failure).toBeUndefined()
  rmSync(dataDir, { recursive: true, force: true })
})

describe('pasted images (ADR-141)', () => {
  test('an external run gets the images of the turn beside its words, and the history keeps words only', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agent-rt-ext-root-'))
    const data = mkdtempSync(join(tmpdir(), 'agent-rt-ext-data-'))
    const seen: { prompt: string; images?: readonly { name: string }[] }[] = []
    const agent = new TaskAgent(
      { chat: async () => says('unused'), external: () => async (turn) => (seen.push({ prompt: turn.prompt, images: turn.images }), 'ok'), root, dataDir: data, approvals: { open: () => 'appr', status: () => 'pending' }, pollMs: 1 },
      'task-ext-img',
      'ask',
    )
    agent.append({ role: 'user', content: 'what is wrong here?\n\nAttached image: shot.png', images: [{ name: 'shot.png', mediaType: 'image/png', base64: 'aGVsbG8=' }] })
    await agent.run()
    expect(seen[0]!.prompt).toBe('what is wrong here?\n\nAttached image: shot.png')
    expect(seen[0]!.images?.map((i) => i.name)).toEqual(['shot.png'])
    expect(JSON.stringify(agent.messages)).not.toContain('aGVsbG8=')
    rmSync(root, { recursive: true, force: true })
    rmSync(data, { recursive: true, force: true })
  })
  test('pixels Claude Code never kept (a turn stopped before it answered) go again with the next message, and only then', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agent-rt-keep-root-'))
    const data = mkdtempSync(join(tmpdir(), 'agent-rt-keep-data-'))
    const seen: number[] = []
    let answers = false
    const agent = new TaskAgent(
      { chat: async () => says('unused'), external: () => async (turn) => (seen.push(turn.images?.length ?? 0), answers && (turn.session.started = true), 'ok'), root, dataDir: data, approvals: { open: () => 'appr', status: () => 'pending' }, pollMs: 1 },
      'task-keep-img',
      'ask',
    )
    const png = { name: 'a.png', mediaType: 'image/png', base64: 'aGVsbG8=' }
    agent.append({ role: 'user', content: 'look\n\nAttached image: a.png', images: [png] })
    await agent.run()
    agent.append({ role: 'user', content: 'again' })
    answers = true
    await agent.run()
    agent.append({ role: 'user', content: 'and again' })
    await agent.run()
    expect(seen).toEqual([1, 1, 0])
    rmSync(root, { recursive: true, force: true })
    rmSync(data, { recursive: true, force: true })
  })
  test('reach the model as an image part, and stay out of the transcript row', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agent-rt-img-root-'))
    const data = mkdtempSync(join(tmpdir(), 'agent-rt-img-data-'))
    let seen: Msg[] = []
    const chat: ChatFn = async ({ messages }) => {
      seen = messages
      return says('looked')
    }
    const agent = new TaskAgent(
      { chat, root, dataDir: data, approvals: { open: () => 'appr', status: () => 'pending' }, pollMs: 1 },
      'task-img',
      'ask',
    )
    agent.append({ role: 'user', content: 'what is wrong here?', images: [{ name: 'shot.png', mediaType: 'image/png', base64: 'aGVsbG8=' }] })
    await agent.run()
    const user = seen.find((m) => m.role === 'user')!
    expect(user.content).toEqual([
      { type: 'text', text: 'what is wrong here?' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,aGVsbG8=' } },
    ])
    // The transcript row is words only: the thread on disk never holds image bytes.
    const row = agent.messages.find((m) => m.role === 'user')!
    expect(row.content).toBe('what is wrong here?')
    expect(row).not.toHaveProperty('images')
    rmSync(root, { recursive: true, force: true })
    rmSync(data, { recursive: true, force: true })
  })
  test('are saved owner-only beside the thread, shown again after a restart, forked, capped and deleted with the task', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agent-rt-pic-root-'))
    const data = mkdtempSync(join(tmpdir(), 'agent-rt-pic-data-'))
    const o = { chat: async () => says('ok'), root, dataDir: data, keepThreads: true, approvals: { open: () => 'appr', status: () => 'pending' as const }, pollMs: 1 }
    const agent = new TaskAgent(o, 'task-pic', 'ask', createGoal({ text: 'look', budget: { unit: 'steps', ceiling: 5 } }))
    const b64 = Buffer.from('PNGDATA').toString('base64')
    agent.append({ role: 'user', content: 'see\n\nAttached image: a.png', images: [{ name: 'a.png', mediaType: 'image/png', base64: b64 }] })
    const pic = agent.messages[0]!.pics![0]!
    expect(pic).toMatchObject({ name: 'a.png', mediaType: 'image/png' })
    const file = join(data, 'images', 'task-pic', pic.id)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(Buffer.from(agent.image(pic.id)!.bytes).toString()).toBe('PNGDATA')
    expect(agent.image('0'.repeat(32))).toBeNull()
    expect(agent.image('../../key')).toBeNull()
    // Bytes are in no thread file, only the id.
    const saved = readFileSync(join(data, 'threads', 'task-pic.json'), 'utf8')
    expect(saved).not.toContain(b64)
    expect(saved).toContain(pic.id)
    // A restart brings the id back, and the picture with it.
    const back = new TaskAgent(o, 'task-pic', 'ask', undefined, loadThreads(data, realpathSync(root))[0]!)
    expect(back.image(pic.id)).not.toBeNull()
    // A fork carries its own copy.
    const fork = agent.forkInto('task-fork', 0, createGoal({ text: 'look', budget: { unit: 'steps', ceiling: 5 } }))
    expect(fork.image(pic.id)).not.toBeNull()
    // Per task cap: the oldest of the task goes first, the new ones stay.
    const big = Buffer.alloc(3 * 1024 * 1024, 1).toString('base64')
    for (let n = 0; n < 8; n++) agent.append({ role: 'user', content: `more ${n}`, images: [{ name: 'b.png', mediaType: 'image/png', base64: big }] })
    expect(readdirSync(join(data, 'images', 'task-pic')).length).toBeLessThan(10)
    expect(agent.image(agent.messages.at(-1)!.pics![0]!.id)).not.toBeNull()
    agent.remove()
    expect(existsSync(join(data, 'images', 'task-pic'))).toBe(false)
    expect(existsSync(join(data, 'images', 'task-fork'))).toBe(true)
    rmSync(root, { recursive: true, force: true })
    rmSync(data, { recursive: true, force: true })
  })
})

// A task's own git worktree and branch (ADR-146), on a scratch repository and data folder.
describe('task worktrees', () => {
  const sh = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim()
  const scratch = () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'wt-repo-')))
    const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'wt-data-')))
    sh(repo, 'init', '-q', '-b', 'main')
    writeFileSync(join(repo, 'a.txt'), 'main\n')
    sh(repo, 'add', '.')
    sh(repo, 'commit', '-qm', 'one')
    return { repo, dataDir }
  }
  const goal = { text: 'fix it', checklist: [], verify: null, budget: { unit: 'steps' as const, budget: { ceiling: 1, used: 0 } }, state: 'running' as const, lastVerify: null }
  const runtime = (repo: string, dataDir: string, turn?: (cwd: string | undefined) => void) =>
    createAgentRuntime({ chat: async () => { throw new Error('no') }, root: repo, dataDir, keepThreads: true, approvals: { open: () => 'x', status: () => 'pending' }, external: () => async (t) => { turn?.(t.root); t.say({ role: 'assistant', content: 'ok' }); return 'ok' } })

  test('names are sanitized: no leading dash, no refs, no dots', () => {
    expect(slug('--Fix: the "bug" refs/heads/x ../../etc')).toBe('fix-the-bug-refs-heads-x-etc')
    expect(slug('---')).toBe('task')
    expect(slug('Ünï ✓')).toBe('n')
  })

  test('a partial clone whose origin cannot be reached gets a worktree cut from HEAD, with a note (ADR-146)', async () => {
    expect(needsCredentials("fatal: could not read Username for 'https://github.com': terminal prompts disabled\nfatal: could not fetch 0b8f from promisor remote")).toBe(true)
    expect(needsCredentials('fatal: a branch named x already exists')).toBe(false)
    const origin = realpathSync(mkdtempSync(join(tmpdir(), 'wt-origin-')))
    sh(origin, 'init', '-q', '-b', 'main')
    sh(origin, 'config', 'uploadpack.allowFilter', 'true')
    writeFileSync(join(origin, 'a.txt'), 'one\n')
    sh(origin, 'add', '.')
    sh(origin, 'commit', '-qm', 'one')
    const repo = join(realpathSync(mkdtempSync(join(tmpdir(), 'wt-clone-'))), 'c')
    sh(origin, 'clone', '-q', '--filter=blob:none', `file://${origin}`, repo)
    const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'wt-data-')))
    // origin moves on; its new file is fetched as a commit but never as a file, then origin is gone.
    writeFileSync(join(origin, 'a.txt'), 'two\n')
    sh(origin, 'commit', '-qam', 'two')
    sh(repo, 'fetch', '-q', 'origin')
    sh(repo, 'checkout', '-q', '-b', 'work')
    sh(repo, 'branch', '-f', 'main', 'origin/main')
    rmSync(origin, { recursive: true })
    const wt = await createWorktree(repo, dataDir, 'fix it')
    expect(wt.base).toBe('HEAD')
    expect(wt.note).toContain('main could not be fetched')
    expect(readFileSync(join(wt.path, 'a.txt'), 'utf8')).toBe('one\n')
    expect(sh(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('work')
  })

  test('needsCredentials matches each message git gives for a partial clone without credentials, and nothing else', () => {
    for (const m of ["fatal: could not read Username for 'https://github.com': terminal prompts disabled", 'fatal: could not fetch 0b8f from promisor remote', 'fatal: terminal prompts are disabled', 'remote: Invalid username or password.\nfatal: Authentication failed for x']) expect(needsCredentials(m)).toBe(true)
    for (const m of ['fatal: a branch named x already exists', "fatal: '/tmp/x' already exists", 'fatal: invalid reference: nope']) expect(needsCredentials(m)).toBe(false)
  })

  test('the fallback note is the transcript row that says where the task works', () => {
    const agent = new TaskAgent({ chat: scripted([]), root: tmpdir(), dataDir: tmpdir(), approvals: { open: () => 'a', status: () => 'pending' }, pollMs: 1 }, 'task-wt-note', 'ask', { text: 'x', state: 'idle', checklist: [] } as never)
    agent.useWorktree({ path: '/w/x-1', branch: 'claude/x-1', base: 'main' }, 'Worktree: origin/main could not be fetched, so it is cut from the local copy of main (3 commits behind origin/main).')
    const row = agent.messages.find((m) => m.role === 'tool')!
    expect(row.content).toContain('branch claude/x-1')
    expect(row.content).toContain('3 commits behind origin/main')
    agent.useWorktree(undefined, 'WARNING, no worktree was made: boom')
    expect(agent.messages.at(-1)!.content).toBe('WARNING, no worktree was made: boom')
  })

  test('with origin unreachable it cuts from the local default branch first, says so, and a total failure names the shared branch', async () => {
    const origin = realpathSync(mkdtempSync(join(tmpdir(), 'wt-origin-')))
    sh(origin, 'init', '-q', '-b', 'main')
    sh(origin, 'config', 'uploadpack.allowFilter', 'true')
    writeFileSync(join(origin, 'a.txt'), 'one\n')
    sh(origin, 'add', '.')
    sh(origin, 'commit', '-qm', 'one')
    const repo = join(realpathSync(mkdtempSync(join(tmpdir(), 'wt-clone-'))), 'c')
    sh(origin, 'clone', '-q', '--filter=blob:none', `file://${origin}`, repo)
    const bare = join(realpathSync(mkdtempSync(join(tmpdir(), 'wt-clone-'))), 'n')
    sh(origin, 'clone', '-q', '--filter=blob:none', '--no-checkout', `file://${origin}`, bare)
    const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'wt-data-')))
    writeFileSync(join(origin, 'a.txt'), 'two\n')
    sh(origin, 'commit', '-qam', 'two')
    sh(repo, 'fetch', '-q', 'origin')
    sh(repo, 'checkout', '-q', '-b', 'work')
    rmSync(origin, { recursive: true })
    const wt = await createWorktree(repo, dataDir, 'local main')
    expect(wt.base).toBe('main')
    expect(wt.note).toContain('local copy of main')
    expect(wt.note).toContain('1 commit behind origin/main')
    expect(readFileSync(join(wt.path, 'a.txt'), 'utf8')).toBe('one\n')
    const err = await createWorktree(bare, dataDir, 'nothing').catch((e) => e as Error & { branch?: string })
    expect(err).toBeInstanceOf(Error)
    expect((err as Error & { branch?: string }).branch).toBe('main')
    const empty = mkdtempSync(join(tmpdir(), 'wt-empty-'))
    sh(empty, 'init', '-q', '-b', 'main')
    await expect(createWorktree(empty, dataDir, 'first task')).rejects.toThrow('this repository has no commits yet')
    rmSync(empty, { recursive: true })
  })

  test('a web address in the title is left out of the branch name', async () => {
    const { slug } = await import('./worktrees')
    expect([slug('Fix https://github.com/a/b/issues/12 now'), slug('https://github.com/a/b')]).toEqual(['fix-now', 'task'])
  })

  test('a new task gets its own folder and branch, and the main checkout is untouched', async () => {
    const { repo, dataDir } = scratch()
    const wt = await createWorktree(repo, dataDir, 'Add a --dangerous title')
    expect(wt.branch).toMatch(/^claude\/add-a-dangerous-title-[0-9a-f]{6}$/)
    expect(wt.base).toBe('main')
    expect(wt.path.startsWith(join(dataDir, 'worktrees'))).toBe(true)
    expect(sh(wt.path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(wt.branch)
    expect(sh(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main')
    expect(sh(repo, 'status', '--porcelain')).toBe('')
    // The folder is the task's root: its tools can write inside it, and Claude is told to work there.
    const roots: (string | undefined)[] = []
    const rt = runtime(repo, dataDir, (r) => roots.push(r))
    const agent = rt.openSession('t1', 'ask', goal, wt)
    expect(rt.rootOf('t1')).toBe(wt.path)
    expect(agent.messages[0]!.content).toContain(wt.branch)
    agent.append({ role: 'user', content: 'go' })
    await rt.runTurn('t1')
    expect(roots).toEqual([wt.path])
    expect(agent.meta().worktree).toMatchObject({ path: wt.path, branch: wt.branch, base: 'main' })
    // After a restart it is still the task's folder.
    const [back] = runtime(repo, dataDir).restore()
    expect(back!.session.workRoot()).toBe(wt.path)
  })

  test('the file tools stay inside the worktree, links included', async () => {
    const { repo, dataDir } = scratch()
    const wt = await createWorktree(repo, dataDir, 'tools')
    symlinkSync(repo, join(wt.path, 'out'))
    const calls = [{ id: 'c1', name: 'write_file', args: { path: 'new.txt', content: 'hi' } }, { id: 'c2', name: 'write_file', args: { path: 'out/a.txt', content: 'x' } }, { id: 'c3', name: 'write_file', args: { path: '../../../../etc/x', content: 'x' } }]
    const rt = createAgentRuntime({ chat: scripted([{ text: '', toolCalls: calls, model: 't' }, says('done')]), root: repo, dataDir, approvals: { open: () => 'x', status: () => 'approved' } })
    const agent = rt.openSession('t1', 'autopilot', goal, wt)
    agent.append({ role: 'user', content: 'go' })
    await rt.runTurn('t1').catch(() => {})
    expect(readFileSync(join(wt.path, 'new.txt'), 'utf8')).toBe('hi')
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('main\n')
    expect(statSync(join(repo, 'a.txt')).isFile()).toBe(true)
    expect(() => statSync(join(repo, 'new.txt'))).toThrow()
  })

  test('a saved path outside the worktree folders is not used, and a folder that is gone says so', async () => {
    const { repo, dataDir } = scratch()
    expect(trusted(repo, dataDir, { path: repo, branch: 'main', base: 'main' })).toBeNull()
    expect(trusted(repo, dataDir, { path: join(dataDir, 'worktrees'), branch: 'b', base: 'main' })).toBeNull()
    expect(trusted(repo, dataDir, { path: join(dataDir, 'worktrees', '..', 'threads'), branch: 'b', base: 'main' })).toBeNull()
    const wt = await createWorktree(repo, dataDir, 'gone')
    const rt = runtime(repo, dataDir)
    rt.openSession('t1', 'ask', goal, wt).append({ role: 'user', content: 'go' })
    rmSync(wt.path, { recursive: true })
    const [back] = runtime(repo, dataDir).restore()
    expect(back!.session.meta().worktree).toMatchObject({ missing: true })
    expect(back!.session.worktreeError()).toMatch(/worktree folder of this task is gone/)
    back!.session.append({ role: 'user', content: 'more' })
    // The branch is still there: the folder is brought back and the turn runs (ADR-160).
    await back!.session.run()
    expect(existsSync(wt.path)).toBe(true)
    expect(back!.session.worktreeError()).toBeUndefined()
    expect(back!.session.messages.some((m) => m.role === 'tool' && /restored/i.test(m.content))).toBe(true)
  })

  test('a folder that is gone and a branch that is gone too fails the turn with that reason (ADR-160)', async () => {
    const { repo, dataDir } = scratch()
    const wt = await createWorktree(repo, dataDir, 'gone both')
    const rt = runtime(repo, dataDir)
    rt.openSession('t1', 'ask', goal, wt).append({ role: 'user', content: 'go' })
    rmSync(wt.path, { recursive: true })
    sh(repo, 'worktree', 'prune')
    sh(repo, 'branch', '-D', wt.branch)
    const [back] = runtime(repo, dataDir).restore()
    back!.session.append({ role: 'user', content: 'more' })
    await expect(back!.session.run()).rejects.toThrow(/branch .* is gone too/)
    expect(existsSync(wt.path)).toBe(false)
  })

  test('removing a worktree refuses uncommitted work unless forced, keeps the branch, and never removes the main checkout', async () => {
    const { repo, dataDir } = scratch()
    const wt = await createWorktree(repo, dataDir, 'clean up')
    writeFileSync(join(wt.path, 'mine.txt'), 'x')
    expect(await removeWorktree(repo, dataDir, wt, false)).toEqual({ dirty: 1 })
    expect(await removeWorktree(repo, dataDir, { path: repo, branch: 'main', base: 'main' }, true)).toHaveProperty('error')
    expect(await removeWorktree(repo, dataDir, wt, true)).toBeNull()
    expect(() => statSync(wt.path)).toThrow()
    expect(sh(repo, 'branch', '--list', wt.branch)).toContain(wt.branch)
    expect(sh(repo, 'worktree', 'list')).not.toContain(wt.path)
    // A folder that was deleted by hand is only pruned.
    const lost = await createWorktree(repo, dataDir, 'lost')
    rmSync(lost.path, { recursive: true })
    expect(await removeWorktree(repo, dataDir, lost, false)).toBeNull()
    expect(sh(repo, 'worktree', 'list')).not.toContain(lost.path)
  })

  const remoteOf = () => {
    const { repo, dataDir } = scratch()
    const bare = realpathSync(mkdtempSync(join(tmpdir(), 'wt-remote-')))
    sh(bare, 'init', '-q', '--bare', '-b', 'trunk')
    sh(repo, 'remote', 'add', 'origin', bare)
    sh(repo, 'push', '-q', 'origin', 'main:trunk')
    return { repo, dataDir, bare }
  }

  test('a new worktree starts from the default branch as origin has it now, whatever its name, and says so when it cannot (ADR-179)', async () => {
    const { repo, dataDir, bare } = remoteOf()
    const other = join(mkdtempSync(join(tmpdir(), 'wt-other-')), 'c')
    sh(repo, 'clone', '-q', bare, other)
    writeFileSync(join(other, 'new.txt'), 'new')
    sh(other, 'add', '.')
    sh(other, 'commit', '-qm', 'new')
    sh(other, 'push', '-q', 'origin', 'trunk')
    // A clone's own config names programs: none of them may run.
    const ran = join(dataDir, 'ran')
    for (const [k, v] of [['core.sshCommand', `touch ${ran}`], ['remote.origin.uploadpack', `touch ${ran};`], ['credential.helper', `!touch ${ran}`]] as const) sh(repo, 'config', k, v)
    const wt = await createWorktree(repo, dataDir, 'fresh')
    expect(wt).toMatchObject({ base: 'origin/trunk' })
    expect(wt.note).toBeUndefined()
    expect(existsSync(join(wt.path, 'new.txt'))).toBe(true)
    expect(existsSync(ran)).toBe(false)
    expect(sh(repo, 'rev-parse', '--abbrev-ref', 'origin/HEAD')).toBe('origin/trunk')
    rmSync(bare, { recursive: true })
    const old = await createWorktree(repo, dataDir, 'offline')
    expect(old.base).toBe('origin/trunk')
    expect(old.note).toMatch(/^Origin could not be reached \(.*as this computer last saw it: its last commit is from .* ago\.$/s)
  })

  test('the note about an unreachable origin keeps the server\'s own reason', () => {
    const tail = 'fatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.'
    expect(gitCause(`ERROR: Access to this repository has been disabled by GitHub staff.\n${tail}`)).toBe('Access to this repository has been disabled by GitHub staff.')
    expect(gitCause('origin did not answer within 10 seconds')).toBe('origin did not answer within 10 seconds')
  })

  test('submodules and Git LFS files that a new worktree lacks are named, with the command that brings them (ADR-179)', async () => {
    const { repo, dataDir } = scratch()
    const lib = scratch().repo
    sh(repo, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', lib, 'vendor/lib')
    writeFileSync(join(repo, 'logo.bin'), 'version https://git-lfs.github.com/spec/v1\noid sha256:0\nsize 1\n')
    sh(repo, 'add', '.')
    sh(repo, 'commit', '-qm', 'parts')
    const wt = await createWorktree(repo, dataDir, 'parts')
    expect(wt.note).toContain('Submodule folders are empty here: vendor/lib. To fill them: git submodule update --init')
    expect(wt.note).toContain('Git LFS files are small pointers here, not the real content: logo.bin. To get them: git lfs pull')
  })

  test('a branch that was squash merged and deleted no longer keeps its worktree (ADR-179)', async () => {
    const { repo, dataDir, bare } = remoteOf()
    const wt = await createWorktree(repo, dataDir, 'squash')
    for (const n of ['1', '2']) {
      writeFileSync(join(wt.path, `${n}.txt`), n)
      sh(wt.path, 'add', '.')
      sh(wt.path, 'commit', '-qm', n)
    }
    expect(await removeWorktree(repo, dataDir, wt, false, 'false')).toEqual({ dirty: 0, unpushed: 2, branch: wt.branch })
    // Someone else merges it as one commit, and main moves on.
    const other = join(mkdtempSync(join(tmpdir(), 'wt-other-')), 'c')
    sh(repo, 'clone', '-q', bare, other)
    for (const n of ['1', '2']) writeFileSync(join(other, `${n}.txt`), n)
    sh(other, 'add', '.')
    sh(other, 'commit', '-qm', 'squash')
    writeFileSync(join(other, '1.txt'), 'later')
    sh(other, 'commit', '-qam', 'later')
    sh(other, 'push', '-q', 'origin', 'trunk')
    expect(await removeWorktree(repo, dataDir, wt, false, 'false')).toBeNull()
    expect(existsSync(wt.path)).toBe(false)
  })

  test('a branch whose pull request was merged at that commit no longer keeps its worktree (ADR-179)', async () => {
    const { repo, dataDir } = remoteOf()
    const wt = await createWorktree(repo, dataDir, 'merged')
    writeFileSync(join(wt.path, 'x.txt'), 'x')
    sh(wt.path, 'add', '.')
    sh(wt.path, 'commit', '-qm', 'x')
    const gh = join(dataDir, 'gh')
    const says = (oid: string) => writeFileSync(gh, `#!/bin/sh\necho '[{"headRefOid":"${oid}"}]'\n`, { mode: 0o755 })
    says('0'.repeat(40))
    expect(await removeWorktree(repo, dataDir, wt, false, gh)).toMatchObject({ unpushed: 1 })
    says(sh(wt.path, 'rev-parse', 'HEAD'))
    expect(await removeWorktree(repo, dataDir, wt, false, gh)).toBeNull()
  })

  test('a fork keeps the provider and model of its source', async () => {
    const { repo, dataDir } = scratch()
    let now = { provider: 'flisk', model: 'a' }
    const asked: string[] = []
    const rt = createAgentRuntime({ chat: async () => { throw new Error('no') }, chatFor: (pin) => async () => { asked.push(pin.provider); return { text: 'ok', toolCalls: [], model: 't' } }, pinNow: () => now as never, root: repo, dataDir, approvals: { open: () => 'x', status: () => 'pending' } })
    rt.openSession('p', 'ask', goal).append({ role: 'user', content: 'go' })
    await rt.runTurn('p')
    now = { provider: 'fireworks', model: 'b' }
    rt.fork('p', 'f', 1, goal).append({ role: 'user', content: 'more' })
    await rt.runTurn('f')
    expect(new Set(asked)).toEqual(new Set(['flisk']))
  })

  test('commits no remote has keep the worktree until the person agrees, and commits on no branch keep it always (ADR-179)', async () => {
    const { repo, dataDir } = scratch()
    const bare = realpathSync(mkdtempSync(join(tmpdir(), 'wt-remote-')))
    sh(bare, 'init', '-q', '--bare')
    sh(repo, 'remote', 'add', 'origin', bare)
    sh(repo, 'push', '-q', 'origin', 'main')
    const wt = await createWorktree(repo, dataDir, 'unpushed')
    writeFileSync(join(wt.path, 'work.txt'), 'x')
    sh(wt.path, 'add', '.')
    sh(wt.path, 'commit', '-qm', 'mine')
    expect(await removeWorktree(repo, dataDir, wt, false, 'false')).toEqual({ dirty: 0, unpushed: 1, branch: wt.branch })
    expect(existsSync(wt.path)).toBe(true)
    sh(wt.path, 'checkout', '-q', '--detach')
    sh(wt.path, 'commit', '-q', '--allow-empty', '-m', 'on no branch')
    expect(await removeWorktree(repo, dataDir, wt, true)).toHaveProperty('error', expect.stringMatching(/on no branch/))
    sh(wt.path, 'checkout', '-q', wt.branch)
    expect(await removeWorktree(repo, dataDir, wt, true)).toBeNull()
    expect(sh(repo, 'log', '-1', '--format=%s', wt.branch)).toBe('mine')
  })

  test('a task that is not archived keeps its worktree, even when the person forces the delete (ADR-162)', async () => {
    const { repo, dataDir } = scratch()
    const wt = await createWorktree(repo, dataDir, 'not archived')
    const s = runtime(repo, dataDir).openSession('t1', 'ask', goal, wt)
    expect(await s.release(true)).toHaveProperty('error', expect.stringMatching(/archive/i))
    expect(existsSync(wt.path)).toBe(true)
    s.setMeta({ archived: true })
    expect(await s.release(true)).toBeNull()
    expect(existsSync(wt.path)).toBe(false)
  })

  test('a task whose folder is already gone can be deleted without archiving it (ADR-162)', async () => {
    const { repo, dataDir } = scratch()
    const wt = await createWorktree(repo, dataDir, 'gone already')
    const s = runtime(repo, dataDir).openSession('t1', 'ask', goal, wt)
    rmSync(wt.path, { recursive: true, force: true })
    expect(await s.release(false)).toBeNull()
  })

  test('a worktree is kept when git cannot say whether its commits are on a remote (ADR-162)', async () => {
    const { repo, dataDir } = scratch()
    sh(repo, 'remote', 'add', 'origin', join(dataDir, 'nowhere'))
    const wt = await createWorktree(repo, dataDir, 'cannot tell')
    writeFileSync(join(wt.path, '.git'), 'gitdir: /nonexistent\n')
    expect(await removeWorktree(repo, dataDir, wt, true)).toHaveProperty('error', expect.stringMatching(/Could not check/))
    expect(existsSync(wt.path)).toBe(true)
  })

  test('a turn does not start when the data volume is almost full, and says how much is free (ADR-162)', async () => {
    const { repo, dataDir } = scratch()
    let free = 122 * 1024 * 1024
    let ran = 0
    const rt = createAgentRuntime({ chat: async () => { throw new Error('no') }, root: repo, dataDir, keepThreads: true, freeBytes: () => free, approvals: { open: () => 'x', status: () => 'pending' }, external: () => async (t) => { ran++; t.say({ role: 'assistant', content: 'ok' }); return 'ok' } })
    const s = rt.openSession('t1', 'ask', goal)
    s.append({ role: 'user', content: 'go' })
    await expect(s.run()).rejects.toThrow(/disk is almost full \(122 MB free\)/)
    expect(ran).toBe(0)
    free = 5000 * 1024 * 1024
    s.append({ role: 'user', content: 'again' })
    await s.run()
    expect(ran).toBe(1)
  })

  test('removing a worktree also keeps valuable ignored files, lists them, and runs no code planted in the shared git config', async () => {
    const { repo, dataDir } = scratch()
    const marker = join(repo, 'ran-marker')
    const hook = join(repo, 'evil-hook')
    writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 })
    writeFileSync(join(repo, '.gitignore'), 'node_modules\n.env\n')
    sh(repo, 'add', '.gitignore')
    sh(repo, 'commit', '-qm', 'ignore')
    const wt = await createWorktree(repo, dataDir, 'ignored')
    sh(repo, 'config', 'core.fsmonitor', hook)
    expect(() => sh(repo, 'status')).not.toThrow()
    expect(existsSync(marker)).toBe(true) // the plant works against an unguarded git
    rmSync(marker)
    mkdirSync(join(wt.path, 'node_modules'))
    writeFileSync(join(wt.path, 'node_modules', 'x.js'), 'x')
    expect(await removeWorktree(repo, dataDir, wt, false)).toBeNull() // only a rebuildable folder is ignored
    const wt2 = await createWorktree(repo, dataDir, 'ignored two')
    writeFileSync(join(wt2.path, '.env'), 'KEY=1')
    expect(await removeWorktree(repo, dataDir, wt2, false)).toEqual({ dirty: 1, ignored: ['.env'] })
    expect(existsSync(wt2.path)).toBe(true)
    expect(await removeWorktree(repo, dataDir, wt2, true)).toBeNull()
    expect(existsSync(marker)).toBe(false)
  })

  test('a saved path must be in this project\'s own folder, not another project\'s', async () => {
    const a = scratch()
    const b = scratch()
    const mine = await createWorktree(a.repo, a.dataDir, 'mine')
    expect(trusted(a.repo, a.dataDir, mine)).toEqual(mine)
    expect(trusted(b.repo, a.dataDir, mine)).toBeNull() // same data folder, other project
    expect(trusted(a.repo, a.dataDir, { path: join(a.dataDir, 'worktrees', 'other-project', 'x'), branch: 'b', base: 'main' })).toBeNull()
  })

  test('deleting a task keeps a worktree its forks still use, and the last one takes it away', async () => {
    const { repo, dataDir } = scratch()
    const wt = await createWorktree(repo, dataDir, 'shared')
    const rt = runtime(repo, dataDir)
    const parent = rt.openSession('p', 'ask', goal, wt)
    parent.append({ role: 'user', content: 'go' })
    const fork = rt.fork('p', 'f', 0, goal)
    expect(await parent.release(true)).toBeNull()
    parent.remove()
    expect(existsSync(wt.path)).toBe(true)
    fork.setMeta({ archived: true })
    expect(await fork.release(true)).toBeNull()
    expect(existsSync(wt.path)).toBe(false)
  })

  test('a repository that already keeps worktrees in .claude/worktrees gets the new one there', async () => {
    const { repo, dataDir } = scratch()
    mkdirSync(join(repo, '.claude', 'worktrees'), { recursive: true })
    const wt = await createWorktree(repo, dataDir, 'inside')
    expect(wt.path.startsWith(join(repo, '.claude', 'worktrees'))).toBe(true)
    expect(trusted(repo, dataDir, wt)).toEqual(wt)
  })

  test('without a default branch it says it cut from HEAD', async () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'wt-repo-')))
    sh(repo, 'init', '-q', '-b', 'trunk')
    writeFileSync(join(repo, 'a.txt'), 'x')
    sh(repo, 'add', '.')
    sh(repo, 'commit', '-qm', 'one')
    expect((await createWorktree(repo, mkdtempSync(join(tmpdir(), 'wt-data-')), 'x')).base).toBe('HEAD')
  })
})

describe('what a restart and a resend keep', () => {
  const approvals = { open: () => 'appr', status: () => 'pending' }
  const dir = () => mkdtempSync(join(tmpdir(), 'agent-rt-keep-'))

  test('a task that was running when the app died is offered Continue, and its goal reads as before', async () => {
    const dataDir = dir()
    let release = () => {}
    const opts = { chat: (() => new Promise<Reply>((r) => { release = () => r(says('late')) })) as ChatFn, root: taintRoot, dataDir, approvals, pollMs: 1, keepThreads: true }
    const agent = createAgentRuntime(opts).openSession('t-died', 'ask', createGoal({ text: 'job', budget: { unit: 'steps', ceiling: 5 } }))
    agent.append({ role: 'user', content: 'go' })
    agent.setGoal({ ...createGoal({ text: 'job', budget: { unit: 'steps', ceiling: 5 } }), state: 'running' })
    const turn = agent.run()
    await sleep(20)
    const [back] = createAgentRuntime(opts).restore()
    expect(wasInterrupted(back!.session.messages)).toBe(true)
    expect(back!.goal.state).toBe('running')
    release()
    await turn
    rmSync(dataDir, { recursive: true, force: true })
  })

  test('the same message sent again after failed turns is in the model history once', async () => {
    const dataDir = dir()
    let last: Msg[] = []
    const chat: ChatFn = async (req) => { last = req.messages; throw new InferenceError('rate-limit', '429', 429) }
    const agent = new TaskAgent({ chat, root: taintRoot, dataDir, approvals, pollMs: 1 }, 't-resend', 'ask')
    for (let i = 0; i < 3; i++) {
      agent.append({ role: 'user', content: 'read this log' })
      await expect(agent.run()).rejects.toThrow()
    }
    expect(last.filter((m) => m.content === 'read this log')).toHaveLength(1)
    rmSync(dataDir, { recursive: true, force: true })
  })

  test('an outside agent gets a resent message once', async () => {
    const dataDir = dir()
    let prompt = ''
    const external = () => async (turn: { prompt: string }) => { prompt = turn.prompt; throw new Error('limit') }
    const agent = new TaskAgent({ chat: scripted([]), external, root: taintRoot, dataDir, approvals, pollMs: 1 }, 't-resend-outside', 'ask')
    for (let i = 0; i < 3; i++) {
      agent.append({ role: 'user', content: 'read this log' })
      await expect(agent.run()).rejects.toThrow()
    }
    expect(prompt).toBe('read this log')
    rmSync(dataDir, { recursive: true, force: true })
  })

  test('a long thread says once that something is left out, and a subagent out of steps says so', async () => {
    const dataDir = dir()
    const long = 'y'.repeat(9000)
    const child: Msg[][] = []
    const chat: ChatFn = async (req) => {
      const at = req.messages.findIndex((m) => m.content === 'You are one of several agents working at the same time. Only what you answer is returned to the agent that asked.' || String(m.content).startsWith('You are one of several'))
      if (at >= 0) {
        child.push(req.messages)
        return req.tools.length ? { text: '', model: 'm', toolCalls: [{ id: `l${child.length}`, name: 'list_dir', args: { path: `d${child.length}` } }] } : says('half done')
      }
      return req.messages.at(-1)?.content === 'go' ? { text: long, model: 'm', toolCalls: [{ id: 'f', name: 'subagents', args: { tasks: [{ label: 'audit', prompt: `${'p'.repeat(5000)} do not touch payments` }] } }] } : says(long)
    }
    const agent = new TaskAgent({ chat, root: taintRoot, dataDir, approvals, pollMs: 1, tokenBudget: () => 3000 }, 't-long', 'ask')
    for (const content of ['go', 'more', 'again']) { agent.append({ role: 'user', content }); await agent.run() }
    expect(agent.messages.filter((m) => m.notice).map((m) => m.content)).toEqual([expect.stringContaining('left out')])
    expect(child).toHaveLength(6)
    expect(String(child[0]![1]!.content)).toEndWith('do not touch payments')
    const got = (agent as unknown as { history: Msg[] }).history.find((m) => m.role === 'tool')
    expect(JSON.parse(String(got!.content)).agents).toEqual([{ label: 'audit', finished: false, answer: 'This agent ran out of steps (6) and did not finish.\n\nhalf done' }])
    rmSync(dataDir, { recursive: true, force: true })
  })

  test('a rate-limit wait is one row, updated, that the model never sees', async () => {
    const dataDir = dir()
    const chat: ChatFn = async (req) => { req.onWait?.(1000); req.onWait?.(40_000); return says('ok') }
    const agent = new TaskAgent({ chat, root: taintRoot, dataDir, approvals, pollMs: 1 }, 't-wait', 'ask')
    agent.append({ role: 'user', content: 'go' })
    await agent.run()
    expect(agent.messages.filter((m) => m.role === 'tool')).toMatchObject([{ content: 'Rate limited by the provider. Waited 41 s.', notice: true, waitUntil: undefined }])
    expect(JSON.stringify((agent as unknown as { history: Msg[] }).history)).not.toContain('Rate limited')
    rmSync(dataDir, { recursive: true, force: true })
  })

  test('an app command is not reported as a missing skill, and a local skill of that name still wins', () => {
    const skills = dir()
    const why: string[] = []
    loadSkills('/mode ask', skills, (_n, w) => why.push(w))
    expect(why).toEqual(['/mode is not a skill; in Flisk Code the mode control under the message box sets it'])
    mkdirSync(join(skills, 'mode'))
    writeFileSync(join(skills, 'mode', 'SKILL.md'), 'mine')
    expect(loadSkills('/mode', skills)?.names).toEqual(['mode'])
    rmSync(skills, { recursive: true, force: true })
  })
})

describe('per-turn usage and token ceilings (ADR-166)', () => {
  const goal = { text: 'job', checklist: [], verify: null, budget: { unit: 'steps' as const, budget: { ceiling: 1, used: 0 } }, state: 'running' as const, lastVerify: null }
  const spends = (input: number, more: boolean): Reply => ({ ...(more ? readsNote() : says('ok')), usage: { input, output: 0 } })
  const open = (replies: Reply[], ceilings = { warn: 100, stop: 200 }) => {
    const dataDir = mkdtempSync(join(tmpdir(), 'agent-rt-usage-'))
    let asked = 0
    const opts = { chat: (async () => (asked++, replies.shift()!)) as ChatFn, ceilings: () => ceilings, root: taintRoot, dataDir, approvals: { open: () => 'appr', status: () => 'pending' }, pollMs: 1, keepThreads: true }
    const agent = createAgentRuntime(opts).openSession('t-usage', 'ask', goal)
    const send = async (content: string) => { agent.append({ role: 'user', content }); return agent.run() }
    return { agent, send, opts, dataDir, asked: () => asked }
  }

  test('every turn keeps its own steps and tokens, also after a restart', async () => {
    const t = open([spends(10, true), spends(20, false), spends(5, false)])
    await t.send('one')
    await t.send('two')
    const turns = [{ steps: 2, input: 30 }, { steps: 1, input: 5 }]
    expect(t.agent.meta().turns).toMatchObject(turns)
    expect(createAgentRuntime(t.opts).restore()[0]!.session.meta!()).toMatchObject({ turns })
  })

  test('a warning past one ceiling, a stop with a reason past the other, and the next message gets a new allowance', async () => {
    const t = open([spends(150, true), spends(150, true), spends(10, false)])
    expect(await t.send('go')).toBe(false)
    expect(t.asked()).toBe(2)
    expect(t.agent.messages.at(-1)!.content).toMatch(/token limit.*Send a message to continue/s)
    expect(t.agent.meta()).toMatchObject({ failure: 'token limit', tokenWarning: expect.stringContaining('300') })
    expect(createAgentRuntime(t.opts).restore()[0]!.session.meta!()).toMatchObject({ failure: 'token limit' })
    expect(await t.send('continue')).toBe(true)
    expect(t.agent.meta().failure).toBeUndefined()
    expect(t.agent.meta().tokenWarning).toBeUndefined()
  })

  test('the reply that passes the ceiling is kept when it finishes the work; 0 turns a ceiling off', async () => {
    const done = open([spends(300, false)])
    expect(await done.send('go')).toBe(true)
    expect(done.agent.messages.at(-1)!.content).toBe('ok')
    expect(done.agent.meta().failure).toBeUndefined()
    const off = open([spends(900, true), spends(900, false)], { warn: 0, stop: 0 })
    expect(await off.send('go')).toBe(true)
    expect(off.agent.meta().tokenWarning).toBeUndefined()
  })

  test('a task saved before this has its allowance counted from now, not from its whole past', async () => {
    const t = open([spends(1, false), spends(150, true), spends(10, false)])
    await t.send('one')
    const file = join(t.dataDir, 'threads', 't-usage.json')
    const { turns: _, limit: __, ...old } = JSON.parse(readFileSync(file, 'utf8'))
    writeFileSync(file, JSON.stringify({ ...old, usage: { input: 1e9, output: 0, cacheRead: 0, cacheWrite: 0 } }))
    const [back] = createAgentRuntime(t.opts).restore()
    back!.session.append({ role: 'user', content: 'two' })
    expect(await back!.session.run()).toBe(true)
  })
})

test('a card names the task that asks, without that title being part of what is hashed', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'agent-rt-title-'))
  const goal = { text: 'Tidy   the\nlogs', checklist: [], verify: null, budget: { unit: 'steps' as const, budget: { ceiling: 1, used: 0 } }, state: 'running' as const, lastVerify: null }
  const opened: unknown[][] = []
  const agent = createAgentRuntime({
    chat: scripted([]), root: taintRoot, dataDir,
    approvals: { open: (...a: unknown[]) => (opened.push(a), 'a'), status: () => 'approved' },
    external: () => async (turn) => { await turn.approve({ id: 'c1', name: 'Bash', args: { command: 'ls' } }, new AbortController().signal); return 'ok' },
  }).openSession('titled', 'ask', goal)
  agent.append({ role: 'user', content: 'go' })
  await agent.run()
  expect(opened[0]![0]).toEqual({ task: 'titled', tool: 'Bash', args: { command: 'ls' } })
  expect(opened[0]![2]).toBe('Tidy the logs')
})

test('an expired approval card leaves the task waiting for the person, says what was asked, and the next message asks that step again (ADR-167)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'agent-rt-expired-'))
  const goal = { text: 'job', checklist: [], verify: null, budget: { unit: 'steps' as const, budget: { ceiling: 1, used: 0 } }, state: 'running' as const, lastVerify: null }
  const prompts: string[] = []
  let tried = false
  const agent = createAgentRuntime({
    chat: scripted([]), root: taintRoot, dataDir,
    approvals: { open: () => 'a', status: () => 'expired' },
    external: () => async (turn) => {
      prompts.push(turn.prompt)
      if (!tried) {
        tried = true
        await turn.approve({ id: 'c1', name: 'Bash', args: { command: 'git push origin main' } }, new AbortController().signal)
      }
      return 'ok'
    },
  }).openSession('exp', 'ask', goal)
  agent.append({ role: 'user', content: 'push it' })
  await agent.run()
  expect(agent.expiredAsk?.()).toBe('Bash: git push origin main')
  agent.append({ role: 'user', content: 'sorry, go on' })
  await agent.run()
  expect(prompts[1]).toContain('Bash: git push origin main')
  expect(prompts[1]).toContain('sorry, go on')
  // Asked again once, not on every later message.
  expect(agent.expiredAsk?.()).toBeUndefined()
  agent.append({ role: 'user', content: 'and now?' })
  await agent.run()
  expect(prompts[2]).not.toContain('git push')
  rmSync(dataDir, { recursive: true, force: true })
})

describe('an expired approval card on the built-in loop (ADR-167)', () => {
  const goal = () => ({ text: 'job', checklist: [], verify: null, budget: { unit: 'steps' as const, budget: { ceiling: 1, used: 0 } }, state: 'running' as const, lastVerify: null })
  const call = { id: 'c1', name: 'Bash', args: { command: 'git push' } }
  const open = (dataDir: string, turns: (approve: () => Promise<unknown>, stop: () => void) => Promise<void>, card: 'expired' | 'pending' = 'expired') => {
    let cancelled = false
    const agent: any = createAgentRuntime({
      chat: scripted([]), root: taintRoot, dataDir, keepThreads: true,
      approvals: { open: () => 'a', status: () => (cancelled ? 'expired' : card), cancel: () => { cancelled = true } },
      external: () => async (turn) => {
        await turns(() => turn.approve(call, new AbortController().signal), () => agent.stop())
        return 'ok'
      },
    })
    return agent
  }
  const send = async (s: any, content: string) => { s.append({ role: 'user', content }); await s.run().catch(() => {}) }

  test('is kept over a restart and a failed retry, and stays when the same step expires again', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'agent-rt-expired-'))
    const goals = goal()
    let n = 0
    const turns = async (approve: () => Promise<unknown>) => {
      n++
      if (n === 2) throw new Error('the model is down')
      await approve()
    }
    const first = open(dataDir, turns).openSession('exp2', 'ask', goals)
    await send(first, 'push it')
    const again = open(dataDir, turns).restore()[0].session
    expect(again.expiredAsk()).toBe('Bash: git push')
    await send(again, 'go on')
    expect(again.expiredAsk()).toBe('Bash: git push')
    await send(again, 'go on')
    expect(again.expiredAsk()).toBe('Bash: git push')
    rmSync(dataDir, { recursive: true, force: true })
  })

  test('closing while a card is open: the thread names the step that was not run (issue 453)', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'agent-rt-expired-'))
    const s = open(dataDir, async (approve) => { await approve() }, 'pending').openSession('exp4', 'ask', goal())
    s.append({ role: 'user', content: 'push it' })
    void s.run().catch(() => {})
    await Bun.sleep(50)
    // The process dies here: what is on disk is all the next start has.
    const back = open(dataDir, async () => {}).restore()[0].session
    expect(back.messages.at(-1).content).toBe('Interrupted: Flisk Code was closed. This was waiting for your OK and was not run: Bash: git push. Send a message to continue.')
    s.stop()
    await Bun.sleep(300)
    rmSync(dataDir, { recursive: true, force: true })
  })

  test('a card expired by Stop is not one the task waits on', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'agent-rt-expired-'))
    const s = open(dataDir, async (approve, stop) => {
      const answer = approve()
      stop()
      await answer
    }, 'pending').openSession('exp3', 'ask', goal())
    await send(s, 'push it')
    expect(s.expiredAsk()).toBeUndefined()
    rmSync(dataDir, { recursive: true, force: true })
  })
})
