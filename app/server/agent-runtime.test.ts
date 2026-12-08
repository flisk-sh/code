// Regression: a user message appended while a turn is still awaiting chat must survive into the next turn's context.
import { mkdirSync, realpathSync, statSync, symlinkSync } from 'node:fs'
import { createAgentRuntime } from './agent-runtime'
import { listSkills, loadSkills } from './skills'
import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChatFn } from '../../packages/core/src/loop'
import type { Reply } from '../../packages/core/src/provider'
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
      { chat: scripted([fan(), says('answer A'), says('answer B'), says('final')]), root, dataDir: data, approvals: { open: () => 'appr', status: () => 'pending' }, pollMs: 1 },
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
    const wf = (): Reply => ({ text: '', model: 'test', toolCalls: [{ id: 'w1', name: 'workflow', args: { script } }] })
    const agent = new TaskAgent(
      { chat: scripted([wf(), says('answer 1'), says('answer 2'), says('final')]), root, dataDir: data, approvals: { open: () => 'appr', status: () => 'pending', autopilot: () => 'on' }, pollMs: 1 },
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
    rmSync(root, { recursive: true, force: true })
    rmSync(data, { recursive: true, force: true })
  })

  test('a workflow script that does not compile fails with a sentence, not a crash', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agent-rt-wf2-root-'))
    const data = mkdtempSync(join(tmpdir(), 'agent-rt-wf2-data-'))
    const wf = (): Reply => ({ text: '', model: 'test', toolCalls: [{ id: 'w2', name: 'workflow', args: { script: 'this is not javascript(' } }] })
    const agent = new TaskAgent(
      { chat: scripted([wf(), says('final')]), root, dataDir: data, approvals: { open: () => 'appr', status: () => 'pending', autopilot: () => 'on' }, pollMs: 1 },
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
    expect(chatCalls[0]).toEqual([{ role: 'user', content: 'u1' }])
    const secondContents = chatCalls[1].map((m) => m.content)
    expect(secondContents).toContain('u2')
    expect(secondContents).toContain('u1')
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
    expect(seen[1]).toEqual(['retry'])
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

  test('anything else is left as typed', () => {
    for (const message of ['hello/fast', '/missing', '/../real', '/fast/../x', '/Users/me/file', '/']) expect(loadSkills(message, dir)).toBeNull()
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
  expect(back!.session.session.mode).toBe('ask')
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
    expect(agent.messages.at(-1)).toEqual({ role: 'tool', content: 'Ran sleep 5', call: 'c1', at: expect.any(Number) })
    expect(agent.stop()).toBe(true)
    await turn
    expect(asked).toBe(1)
    expect(agent.messages.map((m) => m.content)).toEqual(['wait', 'Ran sleep 5 Failed', 'Stopped by you.'])
    // The same row, ended in place: when it started and when its result landed.
    const row = agent.messages[1]!
    expect(row.endedAt! - row.at!).toBeGreaterThanOrEqual(50)
    expect(agent.busy()).toBe(false)
  })

  test('autopilot never answers a call that sends text to a connector', async () => {
    let cards = 0
    const agent = new TaskAgent({ chat: scripted([]), root: taintRoot, dataDir: taintData, approvals: { open: () => String(++cards), status: () => 'denied', autopilot: () => 'on' }, pollMs: 1 }, 'task-conn', 'autopilot')
    expect(await (agent as any).awaitApproval({ id: 'x', name: 'maps_find_place', args: { q: 'bistros' } })).toBe(false)
    expect(cards).toBe(1)
  })

  test('autopilot never answers a call to the person\'s MCP server', async () => {
    let cards = 0
    const agent = new TaskAgent({ chat: scripted([]), root: taintRoot, dataDir: taintData, approvals: { open: () => String(++cards), status: () => 'denied', autopilot: () => 'on' }, pollMs: 1 }, 'task-mcp', 'ask')
    agent.setMode('autopilot')
    expect(await (agent as any).awaitApproval({ id: 'x', name: 'mcp__linear__delete_issue', args: {} })).toBe(false)
    expect(cards).toBe(1)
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
