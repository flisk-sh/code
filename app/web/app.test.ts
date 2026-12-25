import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

// app.js wires the real DOM on import. These tests run it against a small in-memory DOM and a scripted fetch,
// so no browser or network is used. Only the globals app.js touches are provided.

class FakeNode {}

class FakeEl extends FakeNode {
  tagName: string
  attrs: Record<string, string> = {}
  listeners: Record<string, Array<(event: unknown) => unknown>> = {}
  children: unknown[] = []
  textContent = ''
  hidden = false
  value = ''
  className = ''
  constructor(tag = 'div') {
    super()
    this.tagName = tag
  }
  addEventListener(type: string, fn: (event: unknown) => unknown) {
    ;(this.listeners[type] ??= []).push(fn)
  }
  setAttribute(key: string, value: string) {
    this.attrs[key] = String(value)
  }
  getAttribute(key: string) {
    return this.attrs[key] ?? null
  }
  append(...nodes: unknown[]) {
    this.children.push(...nodes)
  }
  replaceChildren(...nodes: unknown[]) {
    this.children = nodes
  }
  closest() {
    return null
  }
}

const elements = new Map<string, FakeEl>()
const el = (id: string) => {
  let node = elements.get(id)
  if (!node) {
    node = new FakeEl()
    elements.set(id, node)
  }
  return node
}

// While set, every request for task A waits on this promise, which keeps A's refresh in flight.
let gateA: Promise<void> | null = null
// While set, a sent message gets no answer: its turn is still running.
let gateTurn: Promise<void> | null = null
const confirms: string[] = []
let confirmAnswer = false
// Every request URL in arrival order, and the refresh callback app.js registers with setInterval.
const requested: string[] = []
// Every POST URL in arrival order, so a double submit can be counted.
const posts: string[] = []
// Callers waiting for a URL to be requested. Each is resolved by the fake fetch the moment that URL arrives.
let waiters: Array<{ url: string; done: () => void }> = []
let tick: (() => unknown) | null = null

function routeBody(url: string): unknown {
  if (url === '/api/tasks') {
    return {
      tasks: [
        { id: 'A', goal: { text: 'Task A', state: 'done' } },
        { id: 'B', goal: { text: 'Task B', state: 'done' } },
      ],
    }
  }
  if (url.startsWith('/api/tasks/')) return { messages: [] }
  if (url.startsWith('/api/approvals')) return { approvals: [] }
  if (url === '/api/undo?task=A') return { task: 'A', files: [{ path: 'a.txt', added: 1, removed: 0 }], added: 1, removed: 0 }
  if (url === '/api/undo?task=B&preview=1') return { files: [{ path: 'b.txt', will: 'restored' }] }
  if (url === '/api/undo?task=B') return { task: 'B', files: [], added: 0, removed: 0 }
  return {}
}

const originals = {
  fetch: globalThis.fetch,
  setInterval: globalThis.setInterval,
  document: (globalThis as any).document,
  location: (globalThis as any).location,
  history: (globalThis as any).history,
  window: (globalThis as any).window,
  Node: (globalThis as any).Node,
}

beforeAll(async () => {
  ;(globalThis as any).Node = FakeNode
  ;(globalThis as any).document = {
    getElementById: (id: string) => el(id),
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
    createTextNode: (text: string) => Object.assign(new FakeEl('#text'), { textContent: text }),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }
  ;(globalThis as any).location = { hash: '', pathname: '/', search: '' }
  ;(globalThis as any).history = { replaceState: () => undefined }
  ;(globalThis as any).window = {
    confirm: (message: string) => {
      confirms.push(message)
      return confirmAnswer
    },
  }
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url)
    requested.push(u)
    if (init?.method === 'POST') posts.push(u)
    const hit = waiters.filter((w) => w.url === u)
    waiters = waiters.filter((w) => w.url !== u)
    hit.forEach((w) => w.done())
    const match = u.match(/task=([AB])|tasks\/([AB])/)
    const task = match?.[1] ?? match?.[2]
    if (task === 'A' && gateA) await gateA
    if (gateTurn && init?.method === 'POST' && u.endsWith('/messages')) await gateTurn
    return new Response(JSON.stringify(routeBody(u)), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  // app.js starts a 3 s refresh interval on import; stub it so the tests control every refresh.
  globalThis.setInterval = ((fn: () => unknown) => {
    tick = fn
    return 0
  }) as unknown as typeof setInterval
  await import('./app.js')
  globalThis.setInterval = originals.setInterval
  await settle()
})

afterAll(() => {
  globalThis.fetch = originals.fetch
  globalThis.setInterval = originals.setInterval
  ;(globalThis as any).document = originals.document
  ;(globalThis as any).location = originals.location
  ;(globalThis as any).history = originals.history
  ;(globalThis as any).window = originals.window
  ;(globalThis as any).Node = originals.Node
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

// Resolves true as soon as `url` has been requested, or false after `timeoutMs` if it never is.
// Waits on the fetch itself rather than polling, so a regression fails fast with a clear assertion.
function requestSeen(url: string, timeoutMs = 2000): Promise<boolean> {
  return new Promise((resolve) => {
    if (requested.includes(url)) return resolve(true)
    const waiter = {
      url,
      done: () => {
        clearTimeout(timer)
        resolve(true)
      },
    }
    const timer = setTimeout(() => {
      waiters = waiters.filter((w) => w !== waiter)
      resolve(false)
    }, timeoutMs)
    waiters.push(waiter)
  })
}

function clickTask(id: string) {
  const handler = el('task-list').listeners.click[0]
  return handler({ target: { closest: () => ({ getAttribute: () => id }) } })
}

describe('task selection during an in-flight refresh', () => {
  test('re-renders for the newly selected task instead of keeping the previous one', async () => {
    let release: () => void = () => undefined
    gateA = new Promise<void>((resolve) => {
      release = resolve
    })

    const clickA = clickTask('A')
    await settle()
    // A's refresh is now blocked on the gate. The user selects B while it is still in flight.
    const clickB = clickTask('B')
    await settle()

    release()
    gateA = null
    await Promise.all([clickA, clickB])
    await settle()

    expect(el('active-title').textContent).toBe('Task B')
    expect(el('undo-button').hidden).toBe(true)
  })

  test('a task picked during a poll loads its data without waiting for the next tick', async () => {
    await clickTask('A')
    await settle()

    let release: () => void = () => undefined
    gateA = new Promise<void>((resolve) => {
      release = resolve
    })
    // A poll starts and blocks on A's requests. The user then picks B while the poll is still in flight.
    requested.length = 0
    const poll = tick!()
    // Wait until the poll has reached its per-task requests, so B is picked while the poll is blocked on A.
    const sawA = await requestSeen('/api/undo?task=A')
    const requestedBeforeB = [...requested]
    if (!sawA) {
      // Release the gate so the poll finishes, then fail with the assertion below.
      release()
      gateA = null
      await poll
    }
    expect(requestedBeforeB).toContain('/api/undo?task=A')
    requested.length = 0
    await clickTask('B')
    release()
    gateA = null
    await poll
    await settle()

    // No further tick fires in this test, so B's data must have been fetched by the refresh that ran after the poll.
    expect(requested).toContain('/api/tasks/B/messages')
    expect(requested).toContain('/api/approvals?task=B')
    expect(requested).toContain('/api/undo?task=B')
  })

  test('a double submit of the new-task form creates one task', async () => {
    const submit = el('new-task-form').listeners.submit[0]
    el('new-task-text').value = 'build it'
    posts.length = 0
    // Two submits fire before the first createTask resolves, like a double Enter.
    const first = submit({ preventDefault: () => undefined })
    const second = submit({ preventDefault: () => undefined })
    await Promise.all([first, second])
    await settle()

    expect(posts.filter((u) => u === '/api/tasks')).toHaveLength(1)
  })

  test('a double submit of the composer sends one message', async () => {
    await clickTask('A')
    await settle()
    const submit = el('composer').listeners.submit[0]
    el('composer-text').value = 'hello'
    posts.length = 0
    const first = submit({ preventDefault: () => undefined })
    const second = submit({ preventDefault: () => undefined })
    await Promise.all([first, second])
    await settle()

    expect(posts.filter((u) => u === '/api/tasks/A/messages')).toHaveLength(1)
  })

  test('while a turn runs, both forms still take the next task or message', async () => {
    let end = () => {}
    gateTurn = new Promise((resolve) => (end = resolve))
    posts.length = 0
    for (const text of ['one', 'two']) {
      el('new-task-text').value = text
      void el('new-task-form').listeners.submit[0]({ preventDefault: () => undefined })
      await settle()
    }
    for (const id of ['A', 'B']) {
      await clickTask(id)
      el('composer-text').value = 'hello'
      void el('composer').listeners.submit[0]({ preventDefault: () => undefined })
      await settle()
    }
    end()
    gateTurn = null
    await settle()

    expect(posts.filter((u) => u === '/api/tasks')).toHaveLength(2)
    expect(posts).toContain('/api/tasks/A/messages')
    expect(posts).toContain('/api/tasks/B/messages')
  })

  test('undo confirmation names the task whose changes will be undone', async () => {
    await clickTask('B')
    await settle()
    confirms.length = 0
    confirmAnswer = false

    await el('undo-button').listeners.click[0]({})

    expect(confirms).toHaveLength(1)
    expect(confirms[0]).toContain('Task B')
    expect(confirms[0]).toContain('Restored (1): b.txt.')
  })
})
