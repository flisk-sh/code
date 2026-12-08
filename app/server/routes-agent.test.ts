import { describe, expect, test } from 'bun:test'
import { createGoal, start } from '../../packages/core/src/goal'
import type { PendingApproval } from '../../packages/core/src/session'
import { approvalPayload } from './agent-runtime'
import { payloadHash } from './approval'
import { type AgentSession, createAgentRoutes, MAX_MESSAGE_CHARS } from './routes-agent'

// In-process fakes only: no network, no filesystem, no executor.
function fakeSession(id: string): AgentSession & { pendingList: PendingApproval[] } {
  const messages: { role: 'user' | 'assistant' | 'tool'; content: string }[] = []
  const pendingList: PendingApproval[] = []
  return {
    id,
    messages,
    pendingList,
    append: (m) => { messages.push(m) },
    truncate: (n) => { messages.splice(n) },
    pending: () => pendingList,
  }
}

function setup(overrides: Partial<Parameters<typeof createAgentRoutes>[0]> = {}) {
  const sessions = new Map<string, ReturnType<typeof fakeSession>>()
  const undoCalls: string[] = []
  let undoResult: 'undone' | 'refused' = 'undone'
  let ids = 0
  const handle = createAgentRoutes({
    openSession: (taskId, _mode) => {
      const s = fakeSession(taskId)
      sessions.set(taskId, s)
      return s
    },
    goal: { createGoal, start },
    undo: {
      listChanges: (dir, task) => ({ task, files: [{ path: `${dir}/a.txt`, added: 1, removed: 0 }], added: 1, removed: 0 }),
      undoTask: (_dir, task) => {
        undoCalls.push(task)
        return undoResult === 'undone'
          ? { status: 'undone', summary: { task, files: [], added: 0, removed: 0 } }
          : { status: 'refused', reason: 'changed since write', summary: { task, files: [], added: 0, removed: 0 } }
      },
    },
    approvals: { status: (id) => (id === 'known' ? 'pending' : 'unknown') },
    journalDir: '/journal',
    newId: () => `task-${++ids}`,
    ...overrides,
  })
  const call = (path: string, method = 'GET', body?: unknown) =>
    handle(new Request(`http://127.0.0.1:7777${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    }))
  return { handle, call, sessions, undoCalls, setUndo: (r: 'undone' | 'refused') => { undoResult = r } }
}

const goalBody = { text: 'Fix the parser', budget: { unit: 'steps', ceiling: 10 } }

describe('routing', () => {
  test('paths it does not own return null so the caller can fall through', async () => {
    const { handle } = setup()
    expect(await handle(new Request('http://127.0.0.1:7777/api/status'))).toBeNull()
    expect(await handle(new Request('http://127.0.0.1:7777/'))).toBeNull()
  })

  test('wrong methods on owned paths return 405', async () => {
    const { call } = setup()
    expect((await call('/api/tasks', 'PUT', {})).status).toBe(405)
    expect((await call('/api/approvals', 'PUT')).status).toBe(405)
    expect((await call('/api/undo', 'DELETE')).status).toBe(405)
  })
})

describe('/api/tasks', () => {
  test('POST creates an idle task in the asking mode by default', async () => {
    const { call, sessions } = setup()
    const res = await call('/api/tasks', 'POST', { goal: goalBody })
    expect(res.status).toBe(201)
    const body = (await res.json()) as { id: string; mode: string; goal: { state: string; text: string } }
    expect(body).toMatchObject({ id: 'task-1', mode: 'ask', goal: { state: 'idle', text: 'Fix the parser' } })
    expect(sessions.has('task-1')).toBe(true)
  })

  test('POST accepts ask mode, loads the removed plan mode as ask, refuses unconfirmed autopilot and unknown modes', async () => {
    const { call } = setup()
    expect((await (await call('/api/tasks', 'POST', { goal: goalBody, mode: 'plan' })).json() as { mode: string }).mode).toBe('ask')
    const unconfirmed = await call('/api/tasks', 'POST', { goal: goalBody, mode: 'autopilot' })
    expect(unconfirmed.status).toBe(403)
    expect(await unconfirmed.json()).toMatchObject({ code: 'autopilot-not-confirmed' })
    expect((await (await call('/api/tasks', 'POST', { goal: goalBody, mode: 'ask' })).json() as { mode: string }).mode).toBe('ask')
    const bad = await call('/api/tasks', 'POST', { goal: goalBody, mode: 'autonomous' })
    expect(bad.status).toBe(400)
    expect(await bad.json()).toMatchObject({ code: 'invalid-input' })
  })

  test('POST maps goal validation errors to 400 with the goal error code', async () => {
    const { call } = setup()
    const res = await call('/api/tasks', 'POST', { goal: { text: '   ', budget: { unit: 'steps', ceiling: 1 } } })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ code: 'invalid-input' })
  })

  test('POST rejects malformed JSON and a missing goal', async () => {
    const { call } = setup()
    expect((await call('/api/tasks', 'POST', '{not json')).status).toBe(400)
    expect((await call('/api/tasks', 'POST', {})).status).toBe(400)
    expect((await call('/api/tasks', 'POST', [])).status).toBe(400)
  })

  test('GET lists tasks with their message counts', async () => {
    const { call } = setup()
    await call('/api/tasks', 'POST', { goal: goalBody })
    await call('/api/tasks', 'POST', { goal: { ...goalBody, text: 'Second' } })
    const body = (await (await call('/api/tasks')).json()) as { tasks: { id: string; messages: number }[] }
    expect(body.tasks.map((t) => t.id)).toEqual(['task-1', 'task-2'])
    expect(body.tasks[0].messages).toBe(0)
  })

  test('a session that fails to open returns a generic 500, not the internal message', async () => {
    const { call } = setup({
      openSession: () => { throw new Error('secret path /home/user/.ssh') },
    })
    const res = await call('/api/tasks', 'POST', { goal: goalBody })
    expect(res.status).toBe(500)
    expect(await res.text()).not.toContain('.ssh')
  })
})

describe('/api/tasks/:id/messages', () => {
  test('POST appends a user message and starts an idle goal on the first message only', async () => {
    const { call, sessions } = setup()
    await call('/api/tasks', 'POST', { goal: goalBody })
    const first = await call('/api/tasks/task-1/messages', 'POST', { content: 'hello' })
    expect(first.status).toBe(201)
    expect(await first.json()).toMatchObject({ goal: { state: 'running' }, messages: 1 })
    const second = await call('/api/tasks/task-1/messages', 'POST', { content: 'again' })
    expect(second.status).toBe(201)
    expect(sessions.get('task-1')!.messages).toEqual([
      { role: 'user', content: 'hello' },
      { role: 'user', content: 'again' },
    ])
  })

  test('a rejected runTurn returns 502 turn-failed and leaves the goal idle so a retry restarts it', async () => {
    let fail = true
    const { call } = setup({
      runTurn: async () => {
        if (fail) throw new Error('provider unreachable')
      },
    })
    await call('/api/tasks', 'POST', { goal: goalBody })
    const failed = await call('/api/tasks/task-1/messages', 'POST', { content: 'hello' })
    expect(failed.status).toBe(502)
    expect(await failed.json()).toMatchObject({ code: 'turn-failed' })
    const listed = (await (await call('/api/tasks')).json()) as { tasks: { goal: { state: string } }[] }
    expect(listed.tasks[0].goal.state).toBe('idle')

    fail = false
    const retry = await call('/api/tasks/task-1/messages', 'POST', { content: 'hello' })
    expect(retry.status).toBe(201)
    expect(await retry.json()).toMatchObject({ goal: { state: 'running' } })
  })

  test('an oversized message is refused with 413 before the transcript or a turn is touched', async () => {
    let turns = 0
    const { call, sessions } = setup({ runTurn: async () => { turns += 1 } })
    await call('/api/tasks', 'POST', { goal: goalBody })
    const res = await call('/api/tasks/task-1/messages', 'POST', { content: 'a'.repeat(MAX_MESSAGE_CHARS + 1) })
    expect(res.status).toBe(413)
    expect(await res.json()).toMatchObject({ code: 'message-too-long' })
    expect(sessions.get('task-1')!.messages).toEqual([])
    expect(turns).toBe(0)
    const atLimit = await call('/api/tasks/task-1/messages', 'POST', { content: 'a'.repeat(MAX_MESSAGE_CHARS) })
    expect(atLimit.status).toBe(201)
  })

  test('a turn with no saved key returns 409 no-key with a next step, not the generic retry message', async () => {
    const { call, sessions } = setup({
      runTurn: async () => {
        throw Object.assign(new Error('no key'), { code: 'no-key' })
      },
    })
    await call('/api/tasks', 'POST', { goal: goalBody })
    const res = await call('/api/tasks/task-1/messages', 'POST', { content: 'hello' })
    expect(res.status).toBe(409)
    const body = (await res.json()) as { error: string; code: string }
    expect(body.code).toBe('no-key')
    expect(body.error).toContain('Add one in Settings')
    expect(sessions.get('task-1')!.messages).toEqual([])
  })

  test('a failed turn stays in the transcript and is logged', async () => {
    const lines: string[] = []
    let fail = true
    const { call } = setup({ runTurn: async () => { if (fail) throw new Error('provider unreachable') }, log: (l) => lines.push(l) })
    await call('/api/tasks', 'POST', { goal: goalBody })
    await call('/api/tasks/task-1/messages', 'POST', { content: 'hello' })
    expect(await (await call('/api/tasks/task-1/messages')).json()).toMatchObject({ messages: [{ role: 'user', content: 'hello' }] })
    expect(lines).toEqual(['turn failed for task task-1: Error: provider unreachable'])
    fail = false
    await call('/api/tasks/task-1/messages', 'POST', { content: 'go on' })
    expect((await (await call('/api/tasks/task-1/messages')).json()).messages).toHaveLength(2)
  })

  test('POST rejects empty or non-string content', async () => {
    const { call } = setup()
    await call('/api/tasks', 'POST', { goal: goalBody })
    expect((await call('/api/tasks/task-1/messages', 'POST', { content: '  ' })).status).toBe(400)
    expect((await call('/api/tasks/task-1/messages', 'POST', { content: 7 })).status).toBe(400)
  })

  test('GET returns the message list', async () => {
    const { call } = setup()
    await call('/api/tasks', 'POST', { goal: goalBody })
    await call('/api/tasks/task-1/messages', 'POST', { content: 'hi' })
    const body = (await (await call('/api/tasks/task-1/messages')).json()) as { messages: unknown[] }
    expect(body.messages).toEqual([{ role: 'user', content: 'hi' }])
  })

  test('unknown task ids return 404 for both methods', async () => {
    const { call } = setup()
    expect((await call('/api/tasks/nope/messages')).status).toBe(404)
    expect((await call('/api/tasks/nope/messages', 'POST', { content: 'x' })).status).toBe(404)
  })
})

describe('/api/approvals', () => {
  test('GET lists pending approvals of a task with status from the approval port', async () => {
    const { call, sessions } = setup()
    await call('/api/tasks', 'POST', { goal: goalBody })
    sessions.get('task-1')!.pendingList.push({
      id: 'known',
      call: { id: 'c1', name: 'write_file', args: {} },
      expiresAt: 123,
    })
    const body = (await (await call('/api/approvals?task=task-1')).json()) as { approvals: unknown[] }
    expect(body.approvals).toEqual([{ id: 'known', tool: 'write_file', args: {}, payloadSha256: payloadHash(approvalPayload('task-1', { name: 'write_file', args: {} })), expiresAt: 123, status: 'pending' }])
  })

  test('GET rows expose the arguments and the payload hash the approve page must echo', async () => {
    const { call, sessions } = setup()
    await call('/api/tasks', 'POST', { goal: goalBody })
    const args = { path: 'notes.txt', content: 'hello\n' }
    sessions.get('task-1')!.pendingList.push({
      id: 'known',
      call: { id: 'c1', name: 'write_file', args },
      expiresAt: 123,
    })
    const body = (await (await call('/api/approvals?task=task-1')).json()) as {
      approvals: { args: unknown; payloadSha256: string }[]
    }
    expect(body.approvals[0].args).toEqual(args)
    expect(body.approvals[0].payloadSha256).toBe(payloadHash(approvalPayload('task-1', { name: 'write_file', args })))
  })

  test('GET rows carry exactly the ADR-109 Decision 6 fields, no more', async () => {
    const { call, sessions } = setup()
    await call('/api/tasks', 'POST', { goal: goalBody })
    sessions.get('task-1')!.pendingList.push({
      id: 'known',
      call: { id: 'c1', name: 'write_file', args: {} },
      expiresAt: 123,
    })
    const body = (await (await call('/api/approvals?task=task-1')).json()) as { approvals: Record<string, unknown>[] }
    expect(Object.keys(body.approvals[0]).sort()).toEqual(['args', 'expiresAt', 'id', 'payloadSha256', 'status', 'tool'])
  })

  test('POST is refused: decisions happen on the approval origin, not here', async () => {
    const { call } = setup()
    await call('/api/tasks', 'POST', { goal: goalBody })
    const res = await call('/api/approvals?task=task-1', 'POST', { approvalId: 'known', decision: 'approved' })
    expect(res.status).toBe(405)
  })

  test('GET without a known task returns 404', async () => {
    const { call } = setup()
    expect((await call('/api/approvals')).status).toBe(404)
    expect((await call('/api/approvals?task=missing')).status).toBe(404)
  })
})

describe('/api/undo', () => {
  test('POST undoes a known task and returns 200 when undone', async () => {
    const { call, undoCalls } = setup()
    await call('/api/tasks', 'POST', { goal: goalBody })
    const res = await call('/api/undo', 'POST', { task: 'task-1' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ status: 'undone' })
    expect(undoCalls).toEqual(['task-1'])
  })

  test('POST returns 409 with the refusal when undo is refused', async () => {
    const { call, setUndo } = setup()
    await call('/api/tasks', 'POST', { goal: goalBody })
    setUndo('refused')
    const res = await call('/api/undo', 'POST', { task: 'task-1' })
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ status: 'refused', reason: 'changed since write' })
  })

  test('POST refuses unknown tasks and bad bodies without touching the journal', async () => {
    const { call, undoCalls } = setup()
    expect((await call('/api/undo', 'POST', { task: 'ghost' })).status).toBe(404)
    expect((await call('/api/undo', 'POST', {})).status).toBe(400)
    expect(undoCalls).toEqual([])
  })

  test('GET summarises changes for a known task using the injected journal dir', async () => {
    const { call } = setup()
    await call('/api/tasks', 'POST', { goal: goalBody })
    const body = (await (await call('/api/undo?task=task-1')).json()) as { task: string; files: { path: string }[] }
    expect(body.task).toBe('task-1')
    expect(body.files[0].path).toBe('/journal/a.txt')
    expect((await call('/api/undo')).status).toBe(400)
    expect((await call('/api/undo?task=ghost')).status).toBe(404)
  })
})

test('a failed inference turn carries only status and kind in detail', async () => {
  const err = Object.assign(new Error('inference 402 sk-secret'), { name: 'InferenceError', status: 402, kind: 'client' })
  const { call } = setup({ runTurn: async () => { throw err } })
  await call('/api/tasks', 'POST', { goal: goalBody })
  const r = await call('/api/tasks/task-1/messages', 'POST', { content: 'hi' })
  const text = await r.text()
  expect(JSON.parse(text).detail).toEqual({ status: 402, kind: 'client' })
  expect(text).not.toContain('sk-secret')
})

describe('/api/tasks/:id/fork and /pin', () => {
  test('fork copies up to a message into an asking task, pin marks one, and a reply still being written is refused', async () => {
    let end = () => {}
    let title = ''
    const calls: unknown[][] = []
    const { call, sessions } = setup({
      runTurn: () => new Promise<void>((done) => { end = done }),
      fork: (from, id, upTo) => {
        calls.push(['fork', from, id, upTo])
        return { ...fakeSession(id), meta: () => ({ title, archived: false }), setMeta: (m) => { title = m.title! } }
      },
    })
    await call('/api/tasks', 'POST', { goal: goalBody })
    const session = sessions.get('task-1')!
    session.pin = (index, on) => { calls.push(['pin', index, on]) }
    session.append({ role: 'user', content: 'q' })
    session.append({ role: 'assistant', content: 'a' })
    session.append({ role: 'tool', content: 'Ran ls' })

    const forked = await call('/api/tasks/task-1/fork', 'POST', { upTo: 1 })
    expect(forked.status).toBe(201)
    expect(await forked.json()).toMatchObject({ id: 'task-2', mode: 'ask', title: 'Fix the parser (fork)' })
    expect((await call('/api/tasks/task-1/pin', 'POST', { index: 1, pinned: true })).status).toBe(200)
    expect(calls).toEqual([['fork', 'task-1', 'task-2', 1], ['pin', 1, true]])

    // A tool row, no row at all, and a flag that is not true or false.
    for (const [path, body] of [['fork', { upTo: 2 }], ['fork', { upTo: 9 }], ['pin', { index: 0, pinned: 'yes' }]] as const) {
      expect((await call(`/api/tasks/task-1/${path}`, 'POST', body)).status).toBe(400)
    }
    expect((await call('/api/tasks/task-1/fork')).status).toBe(405)
    expect(await (await call('/api/tasks/task-2', 'POST', { pinned: true })).json()).toMatchObject({ id: 'task-2' })
    expect((await call('/api/tasks/task-2', 'POST', { pinned: 'yes' })).status).toBe(400)
    expect((await call('/api/tasks/task-2', 'DELETE')).status).toBe(200)
    expect((await call('/api/tasks/task-2', 'DELETE')).status).toBe(404)
    expect((await call('/api/tasks/nope/pin', 'POST', { index: 0, pinned: true })).status).toBe(404)

    const turn = call('/api/tasks/task-1/messages', 'POST', { content: 'more' })
    await Bun.sleep(0)
    const busy = await call('/api/tasks/task-1/fork', 'POST', { upTo: 3 })
    expect(busy.status).toBe(409)
    expect(await busy.json()).toMatchObject({ code: 'busy' })
    expect((await call('/api/tasks/task-1/fork', 'POST', { upTo: 1 })).status).toBe(201)
    end()
    await turn
  })
})

describe('how the last turn ended, for the queue in the page (ADR-142)', () => {
  test('ok only after a turn that finished; halted after Stop, an unfinished or a failed one; absent while working', async () => {
    let end: (finished?: boolean) => void = () => {}
    let fail = () => {}
    const { call, sessions } = setup({
      runTurn: () => new Promise<boolean | void>((done, no) => { end = done; fail = () => no(new Error('boom')) }),
    })
    await call('/api/tasks', 'POST', { goal: goalBody })
    sessions.get('task-1')!.stop = () => true
    const listed = async () => ((await (await call('/api/tasks'))!.json()) as { tasks: { ended?: string }[] }).tasks[0]!
    const turn = async (finish: () => unknown) => {
      const posted = call('/api/tasks/task-1/messages', 'POST', { content: 'go' })
      await Bun.sleep(0)
      expect(await listed()).not.toHaveProperty('ended')
      await finish()
      await posted
      return (await listed()).ended
    }
    expect(await listed()).not.toHaveProperty('ended')
    expect(await turn(() => end())).toBe('ok')
    expect(await turn(() => end(false))).toBe('halted')
    expect(await turn(() => fail())).toBe('halted')
    expect(await turn(async () => { await call('/api/tasks/task-1/stop', 'POST', {}); end() })).toBe('halted')
    // A Stop belongs to the turn it stopped, not to the next one.
    expect(await turn(() => end(true))).toBe('ok')
  })
})
