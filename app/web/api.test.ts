import { describe, expect, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ApiError, GOAL_BUDGET, createTask, deleteTask, getBranchChanges, getBranchDiff, getChanges, getFileText, getUndoPlan, listApprovals, listMessages, listTasks, sendMessage, setTaskMode, taskState, toApproval, toTask, undoTask, call } from './api.js'
import { goalCard, sidebarTasks } from './model.js'
import { EFFORTS, EFFORT_TOKENS, MAX_OUTPUT_TOKENS, effortToMaxTokens, isEffort } from './effort.js'

type Seen = { url: string; init: RequestInit }

// Fake fetch: records each call and answers with the canned response. No network is ever used.
function fakeFetch(respond: (url: string) => { status?: number; body?: unknown }) {
  const seen: Seen[] = []
  const impl = async (url: string | URL | Request, init: RequestInit = {}) => {
    seen.push({ url: String(url), init })
    const { status = 200, body = null } = respond(String(url))
    return new Response(body === null ? '' : JSON.stringify(body), { status })
  }
  return { impl: impl as unknown as typeof fetch, seen }
}

describe('state and shape adapters', () => {
  test('a task carries its mode, and a goal nothing is working on is idle', () => {
    const goal = { text: 'x', state: 'running' }
    expect(toTask({ id: 't', mode: 'ask', working: false, goal })).toMatchObject({ mode: 'ask', state: 'idle' })
    expect(toTask({ id: 't', mode: 'autopilot', working: true, goal })).toMatchObject({ mode: 'autopilot', state: 'running' })
    expect(toTask({ id: 't', goal: { text: 'Fix it\n\nAttached image: a.png', state: 'idle' } }).title).toBe('Fix it')
    expect(toTask({ id: 't', goal, pullRequests: [{ url: 'https://github.com/o/r/pull/1', state: 'open' }] }).pullRequests).toHaveLength(1)
    expect(toTask({ id: 't', goal, pullRequests: [] })).not.toHaveProperty('pullRequests')
    expect(toTask({ id: 't', goal, madeBranch: 'claude/mine' }).madeBranch).toBe('claude/mine')
    expect(toTask({ id: 't', goal })).not.toHaveProperty('mode')
  })

  test('maps goal states onto sidebar task states', () => {
    expect(taskState('running')).toBe('running')
    expect(taskState('verifying')).toBe('running')
    expect(taskState('done')).toBe('done')
    expect(taskState('stopped-budget')).toBe('stopped')
    expect(taskState('stopped-user')).toBe('stopped')
    expect(toTask({ id: 't', working: false, failure: 'disk full', goal: { text: 'x', state: 'running' } })).toMatchObject({ state: 'stopped', failure: 'disk full' })
    // A failed first turn puts the goal back to idle: still stopped, not idle (ADR-160).
    expect(toTask({ id: 't', working: false, failure: 'worktree folder gone', goal: { text: 'x', state: 'idle' } })).toMatchObject({ state: 'stopped', failure: 'worktree folder gone' })
    expect(toTask({ id: 't', working: true, failure: 'disk full', goal: { text: 'x', state: 'running' } })).toMatchObject({ state: 'running' })
    expect(toTask({ id: 't', working: false, outcome: { state: 'done', note: 'ok' }, goal: { text: 'x', state: 'running' } })).toMatchObject({ outcome: { state: 'done', note: 'ok' } })
    expect(toTask({ id: 't', outcome: { state: 'bogus', note: 1 }, goal: { text: 'x', state: 'idle' } })).not.toHaveProperty('outcome')
    expect(taskState('idle')).toBe('idle')
    expect(taskState(undefined)).toBe('idle')
  })

  test('turns a task summary into the sidebar input shape', () => {
    const task = toTask({ id: 't1', mode: 'ask', messages: 2, goal: { text: 'Fix login', state: 'done' } })
    expect(task).toEqual({ id: 't1', mode: 'ask', title: 'Fix login', state: 'done', goal: { text: 'Fix login', state: 'done' }, updatedAt: 0 })
    expect(toTask({ id: 't2' }).title).toBe('')
  })

  test('turns an approval row into the card input shape', () => {
    const args = { argv: ['git', 'push'], cwd: '/repo', path: 'src/a.ts' }
    expect(toApproval({ id: 'a1', tool: 'run_command', args, expiresAt: 500, status: 'pending' })).toEqual({
      id: 'a1',
      call: { name: 'run_command', args },
      expiresAt: 500,
    })
    expect(toApproval({ id: 'a2', tool: 'run_command', expiresAt: 500 }).call.args).toEqual({})
  })
})

describe('requests', () => {
  test('lists tasks from GET /api/tasks', async () => {
    const { impl, seen } = fakeFetch(() => ({ body: { tasks: [{ id: 'x', goal: { text: 'Hi', state: 'idle' } }] } }))
    const tasks = await listTasks(impl)
    expect(seen[0].url).toBe('/api/tasks')
    expect(tasks[0].title).toBe('Hi')
  })

  test('encodes task ids in message and query URLs', async () => {
    const { impl, seen } = fakeFetch(() => ({ body: { messages: [], approvals: [] } }))
    await listMessages(impl, 'a/b c')
    await listApprovals(impl, 'a/b c')
    expect(seen[0].url).toBe('/api/tasks/a%2Fb%20c/messages')
    expect(seen[1].url).toBe('/api/approvals?task=a%2Fb%20c')
  })

  test('listMessages asks only for what came after and merges it onto the held transcript', async () => {
    const held = [{ content: 'a' }, { content: 'b' }, { content: 'c' }]
    const { impl, seen } = fakeFetch(() => ({ body: { messages: [{ content: 'c' }, { content: 'd' }], from: 2, total: 4 } }))
    const merged = await listMessages(impl, 't', held)
    expect(seen[0].url).toBe('/api/tasks/t/messages?since=2')
    expect(merged.map((m: { content: string }) => m.content)).toEqual(['a', 'b', 'c', 'd'])
    const whole = fakeFetch(() => ({ body: { messages: [{ content: 'x' }], from: 0, total: 1 } }))
    expect(await listMessages(whole.impl, 't', held)).toEqual([{ content: 'x' }])
  })

  test('keeps only pending approvals', async () => {
    const { impl } = fakeFetch(() => ({
      body: {
        approvals: [
          { id: 'p', tool: 'write_file', expiresAt: 1, status: 'pending' },
          { id: 'q', tool: 'write_file', expiresAt: 1, status: 'approved' },
        ],
      },
    }))
    const pending = await listApprovals(impl, 't')
    expect(pending.map((p) => p.id)).toEqual(['p'])
  })

  test('sends a new task with the goal budget and mode as JSON', async () => {
    const { impl, seen } = fakeFetch(() => ({ status: 201, body: { id: 'new', mode: 'ask', goal: null, messages: 0 } }))
    const created = await createTask(impl, { text: 'Refactor', mode: 'ask' })
    expect(created.id).toBe('new')
    expect(seen[0].init.method).toBe('POST')
    expect(JSON.parse(String(seen[0].init.body))).toEqual({ goal: { text: 'Refactor', budget: GOAL_BUDGET }, mode: 'ask' })
  })

  test('a new task can ask for a worktree, the git routes and delete name the task, and a worktree comes through', async () => {
    const { impl, seen } = fakeFetch(() => ({ status: 201, body: { id: 'new', worktree: { name: 'w', branch: 'claude/w-abc123', path: '/p/w', base: 'main' }, goal: null } }))
    const made = await createTask(impl, { text: 'x', mode: 'ask', workIn: 'worktree' })
    expect(JSON.parse(String(seen[0].init.body)).workIn).toBe('worktree')
    expect(toTask(made).worktree).toMatchObject({ branch: 'claude/w-abc123' })
    expect(toTask({ id: 'a', goal: null }).worktree).toBeUndefined()
    await getBranchChanges(impl, 't 1')
    await getBranchDiff(impl, 'a b.txt', 't1')
    await getFileText(impl, 'a.txt', 't1')
    await getBranchChanges(impl)
    await deleteTask(impl, 't1', true)
    await deleteTask(impl, 't1')
    expect(seen.slice(1).map((r) => r.url)).toEqual(['/api/changes?task=t%201', '/api/changes?path=a%20b.txt&task=t1', '/api/changes?path=a.txt&view=text&task=t1', '/api/changes', '/api/tasks/t1?force=1', '/api/tasks/t1'])
  })

  test('posts a message body as JSON', async () => {
    const { impl, seen } = fakeFetch(() => ({ status: 201, body: { id: 't' } }))
    await sendMessage(impl, 't', 'hello')
    expect(seen[0].url).toBe('/api/tasks/t/messages')
    expect(JSON.parse(String(seen[0].init.body))).toEqual({ content: 'hello' })
  })

  test('throws ApiError with the server message on failure', async () => {
    const { impl } = fakeFetch(() => ({ status: 404, body: { error: 'unknown task' } }))
    const err = await listMessages(impl, 'gone').catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err.status).toBe(404)
    expect(err.message).toBe('unknown task')
  })

  test('reads change summaries from GET /api/undo', async () => {
    const summary = { task: 't', files: [{ path: 'a.txt', added: 1, removed: 0 }], added: 1, removed: 0 }
    const { impl, seen } = fakeFetch(() => ({ body: summary }))
    expect(await getChanges(impl, 't')).toEqual(summary)
    expect(seen[0].url).toBe('/api/undo?task=t')
  })

  test('returns a refused undo result from the 409 body instead of throwing', async () => {
    const refused = { status: 'refused', reason: 'file changed since', summary: null }
    const { impl } = fakeFetch(() => ({ status: 409, body: refused }))
    expect(await undoTask(impl, 't')).toEqual(refused)
  })

  test('undo asks for a plan first, and sends one file or the last turn', async () => {
    const { impl, seen } = fakeFetch(() => ({ body: { status: 'undone', files: [] } }))
    await getUndoPlan(impl, 't', { path: 'a b.txt' })
    await getUndoPlan(impl, 't', { turn: true })
    await undoTask(impl, 't', { turn: 5 })
    expect(seen.map((r) => r.url)).toEqual(['/api/undo?task=t&preview=1&path=a%20b.txt', '/api/undo?task=t&preview=1&turn=1', '/api/undo'])
    expect(JSON.parse(String(seen[2].init?.body))).toEqual({ task: 't', turn: 5 })
  })

  test('throws on an undo request that returns no result body', async () => {
    const { impl } = fakeFetch(() => ({ status: 500, body: null }))
    await expect(undoTask(impl, 't')).rejects.toBeInstanceOf(ApiError)
  })
})

describe('static shell rules', () => {
  const dir = dirname(fileURLToPath(import.meta.url))
  // astryx.js and approvals.js are the generated React bundles: React itself contains these sinks. Our own React sources are scanned below instead.
  const sources = readdirSync(dir).filter((f) => f.endsWith('.js') && f !== 'model.js' && f !== 'astryx.js' && f !== 'approvals.js' && !f.endsWith('.test.js'))

  // Every DOM sink that parses a string as markup. Any of them can bypass text-only rendering of model output.
  const MARKUP_SINK = /innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|srcdoc/
  // Inline event-handler attributes (onclick=, onerror=, ...) and javascript: URLs, both blocked by a strict CSP.
  const INLINE_HANDLER = /\son[a-z]+\s*=/i
  const JS_URL = /javascript:/i

  test('no JavaScript in app/web writes model text through a markup sink', () => {
    for (const f of sources) {
      expect(readFileSync(join(dir, f), 'utf8')).not.toMatch(MARKUP_SINK)
    }
  })

  test('the Astryx React sources never use a markup sink or dangerouslySetInnerHTML', () => {
    const src = join(dir, '..', 'astryx')
    for (const f of readdirSync(src).filter((n) => /\.(tsx?|jsx?)$/.test(n))) {
      const text = readFileSync(join(src, f), 'utf8')
      expect(text).not.toMatch(MARKUP_SINK)
      expect(text).not.toMatch(/dangerouslySetInnerHTML/)
    }
  })

  test('the markup sink guard catches planted sinks and ignores text-only code', () => {
    for (const line of [
      'el.innerHTML = text',
      'el.outerHTML = text',
      'el.insertAdjacentHTML("beforeend", text)',
      'document.write(text)',
      'new DOMParser().parseFromString(text, "text/html")',
      'frame.srcdoc = text',
    ]) {
      expect(line).toMatch(MARKUP_SINK)
    }
    expect('el.textContent = text').not.toMatch(MARKUP_SINK)
  })

  test('index.html has no inline script, inline style, inline event handler or javascript: URL', () => {
    const html = readFileSync(join(dir, 'index.html'), 'utf8')
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/)
    expect(html).not.toMatch(/\sstyle=/)
    expect(html).not.toMatch(INLINE_HANDLER)
    expect(html).not.toMatch(JS_URL)
    expect(html).toContain('<script type="module" src="./app.js">')
  })

  test('the handler guard catches planted inline handlers and javascript: URLs', () => {
    for (const line of ['<button onclick="go()">', '<img src="x" onerror=alert(1)>', '<a href="javascript:go()">']) {
      expect(INLINE_HANDLER.test(line) || JS_URL.test(line)).toBe(true)
    }
    expect(INLINE_HANDLER.test('<button type="button">Send</button>')).toBe(false)
    expect(JS_URL.test('<a href="https://flisk.si">')).toBe(false)
  })

  test('model and effort selects are disabled with a not-available note, since the server never reads them', () => {
    const html = readFileSync(join(dir, 'index.html'), 'utf8')
    expect(html).toMatch(/<select id="model"[^>]*\bdisabled\b/)
    expect(html).toMatch(/<select id="effort"[^>]*\bdisabled\b/)
    expect(html).toContain('not available yet')
  })
})

const here = dirname(fileURLToPath(import.meta.url))
const policySource = readFileSync(join(here, '..', '..', 'packages', 'core', 'src', 'policy.ts'), 'utf8')

// Fake fetch that answers with a raw body string so error paths can return non-JSON bodies.
function rawFetch(status: number, raw: string) {
  const seen: Seen[] = []
  const impl = async (url: string | URL | Request, init: RequestInit = {}) => {
    seen.push({ url: String(url), init })
    return new Response(raw, { status })
  }
  return { impl: impl as unknown as typeof fetch, seen }
}

describe('non-2xx responses', () => {
  test('call reports ok=false with status and parsed error body, without throwing', async () => {
    const { impl } = rawFetch(503, JSON.stringify({ error: 'busy' }))
    expect(await call(impl, '/api/tasks')).toEqual({ ok: false, status: 503, body: { error: 'busy' } })
  })

  test('listTasks throws ApiError carrying the server error message and status', async () => {
    const { impl } = rawFetch(403, JSON.stringify({ error: 'forbidden' }))
    const err = await listTasks(impl).catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err.status).toBe(403)
    expect(err.message).toBe('forbidden')
  })

  test('falls back to an HTTP status message when the error body has no error field', async () => {
    const { impl } = rawFetch(400, JSON.stringify({ detail: 'nope' }))
    const err = await createTask(impl, { text: 'x', mode: 'ask' }).catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err.message).toBe('HTTP 400')
    expect(err.status).toBe(400)
  })

  test('falls back to an HTTP status message when the error body is not JSON', async () => {
    const { impl } = rawFetch(502, '<html>bad gateway</html>')
    const err = await sendMessage(impl, 't', 'hi').catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err.message).toBe('HTTP 502')
    expect(err.status).toBe(502)
  })

  test('undoTask throws ApiError on a 500 with no result body', async () => {
    const { impl } = rawFetch(500, '')
    const err = await undoTask(impl, 't').catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err.status).toBe(500)
  })
})

describe('network failure', () => {
  test('a rejected fetch propagates unchanged from call and from request wrappers', async () => {
    const boom = new TypeError('Failed to fetch')
    const impl = (async () => {
      throw boom
    }) as unknown as typeof fetch
    await expect(call(impl, '/api/tasks')).rejects.toBe(boom)
    await expect(listApprovals(impl, 't')).rejects.toBe(boom)
  })
})

describe('bad JSON', () => {
  test('a 200 with a non-JSON body yields body null and ok=true in call', async () => {
    const { impl } = rawFetch(200, 'not json at all')
    expect(await call(impl, '/api/tasks')).toEqual({ ok: true, status: 200, body: null })
  })

  test('a 200 with a non-JSON body makes listTasks reject with ApiError, not a TypeError', async () => {
    const { impl } = rawFetch(200, '<<<')
    const err = await listTasks(impl).catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err).not.toBeInstanceOf(TypeError)
    expect(err.status).toBe(200)
  })

  test('a 200 with a non-JSON body makes listApprovals reject with ApiError', async () => {
    const { impl } = rawFetch(200, 'oops')
    const err = await listApprovals(impl, 't').catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err.status).toBe(200)
  })

  test('listTasks maps project name and updatedAt from the task payload when present', async () => {
    const { impl } = rawFetch(200, JSON.stringify({ tasks: [{ id: 'a', goal: { text: 'x' }, project: { name: 'flisk' }, updatedAt: 42 }, { id: 'b', project: 'ops' }] }))
    const tasks = await listTasks(impl)
    expect(tasks[0]).toMatchObject({ id: 'a', project: 'flisk', updatedAt: 42 })
    expect(tasks[1]).toMatchObject({ id: 'b', project: 'ops', updatedAt: 0 })
    expect(tasks[1]).not.toHaveProperty('project', undefined)
  })
})

describe('request options', () => {
  test('forwards cookie credentials from the caller to fetch', async () => {
    const { impl, seen } = rawFetch(200, '{"tasks":[]}')
    await call(impl, '/api/tasks', { credentials: 'include' })
    expect(seen[0].init.credentials).toBe('include')
  })

  test('caller headers override defaults and JSON content-type is set only with a body', async () => {
    const { impl, seen } = rawFetch(200, '{}')
    await call(impl, '/a', { headers: { accept: 'text/plain' } })
    await call(impl, '/b', { method: 'POST', body: '{}' })
    expect(seen[0].init.headers).toEqual({ accept: 'text/plain' })
    expect(seen[1].init.headers).toEqual({ accept: 'application/json', 'content-type': 'application/json' })
  })
})

describe('effortToMaxTokens', () => {
  test('low maps to 256', () => {
    expect(effortToMaxTokens('low')).toBe(256)
  })

  test('medium maps to 512', () => {
    expect(effortToMaxTokens('medium')).toBe(512)
  })

  test('high maps to 1024', () => {
    expect(effortToMaxTokens('high')).toBe(1024)
  })

  test('unknown values are rejected with a TypeError', () => {
    expect(() => effortToMaxTokens('extreme')).toThrow(TypeError)
    expect(() => effortToMaxTokens('')).toThrow(TypeError)
    expect(() => effortToMaxTokens(undefined as unknown as string)).toThrow(TypeError)
  })

  test('prototype keys are not treated as efforts', () => {
    expect(() => effortToMaxTokens('toString')).toThrow(TypeError)
    expect(() => effortToMaxTokens('__proto__')).toThrow(TypeError)
    expect(() => effortToMaxTokens('constructor')).toThrow(TypeError)
  })

  test('never exceeds the output cap', () => {
    for (const effort of EFFORTS) {
      expect(effortToMaxTokens(effort)).toBeLessThanOrEqual(MAX_OUTPUT_TOKENS)
    }
  })
})

describe('EFFORTS and isEffort', () => {
  test('lists the three levels in order', () => {
    expect([...EFFORTS]).toEqual(['low', 'medium', 'high'])
  })

  test('accepts only the listed levels', () => {
    expect(isEffort('low')).toBe(true)
    expect(isEffort('medium')).toBe(true)
    expect(isEffort('high')).toBe(true)
    expect(isEffort('max')).toBe(false)
    expect(isEffort(null)).toBe(false)
    expect(isEffort(512)).toBe(false)
  })

  test('the table covers every listed effort and nothing else', () => {
    expect(Object.keys(EFFORT_TOKENS).sort()).toEqual([...EFFORTS].sort())
  })
})

describe('parity with packages/core/src/policy.ts', () => {
  test('the EFFORT_TOKENS table matches core', () => {
    const match = policySource.match(/EFFORT_TOKENS[^=]*=\s*\{([^}]*)\}/)
    expect(match).not.toBeNull()
    const core: Record<string, number> = {}
    for (const [, key, value] of (match?.[1] ?? '').matchAll(/(\w+)\s*:\s*(\d+)/g)) {
      core[key] = Number(value)
    }
    expect(core).toEqual({ low: 256, medium: 512, high: 1024 })
    expect(core).toEqual({ ...EFFORT_TOKENS })
  })

  test('MAX_OUTPUT_TOKENS matches core', () => {
    const match = policySource.match(/MAX_OUTPUT_TOKENS\s*=\s*(\d+)/)
    expect(Number(match?.[1])).toBe(MAX_OUTPUT_TOKENS)
  })

  test('every mapped value matches the core function output', () => {
    expect(effortToMaxTokens('low')).toBe(EFFORT_TOKENS.low)
    expect(effortToMaxTokens('medium')).toBe(EFFORT_TOKENS.medium)
    expect(effortToMaxTokens('high')).toBe(EFFORT_TOKENS.high)
  })
})

describe('sendMessage effort field', () => {
  test('a mode change goes to the task, not with the message', async () => {
    const { impl, seen } = fakeFetch(() => ({ body: {} }))
    await setTaskMode(impl, 't', 'ask')
    expect(JSON.parse(String(seen[0].init.body))).toEqual({ mode: 'ask' })
  })

  test('sends effort in the body when given', async () => {
    const { impl, seen } = fakeFetch(() => ({ body: { ok: true } }))
    await sendMessage(impl, 't', 'hello', 'high')
    expect(JSON.parse(String(seen[0].init.body))).toEqual({ content: 'hello', effort: 'high' })
  })

  test('omits effort from the body when not given', async () => {
    const { impl, seen } = fakeFetch(() => ({ body: { ok: true } }))
    await sendMessage(impl, 't', 'hello')
    expect(JSON.parse(String(seen[0].init.body))).toEqual({ content: 'hello' })
  })

  test('the body carries no key or secret field', async () => {
    const { impl, seen } = fakeFetch(() => ({ body: { ok: true } }))
    await sendMessage(impl, 't', 'hello', 'low')
    const body = JSON.parse(String(seen[0].init.body)) as Record<string, unknown>
    expect(Object.keys(body).sort()).toEqual(['content', 'effort'])
    expect(JSON.stringify(body)).not.toMatch(/key|token|secret|auth/i)
  })
})

describe('describeTurnError', () => {
  test('a failed turn points at the thread, which holds the reason; any other error speaks for itself', async () => {
    const { describeTurnError, FAILED_TURN } = await import('./api.js')
    expect(describeTurnError(new ApiError('The model provider rejected the API key (401).', 502, { status: 401, kind: 'auth' }))).toBe(FAILED_TURN)
    expect(describeTurnError(new ApiError('This task is still working.', 409))).toBe('This task is still working.')
    expect(describeTurnError(new Error('boom'))).toBe('boom')
  })
})

describe('a page that lost its server, and a freshly loaded page', () => {
  test('a refusal keeps its code, and a task says how its last turn ended', async () => {
    const busy = await sendMessage(fakeFetch(() => ({ status: 409, body: { error: 'This task is still working.', code: 'busy' } })).impl, 't', 'hi').catch((e) => e)
    expect(busy).toMatchObject({ name: 'ApiError', status: 409, code: 'busy' })
    expect(toTask({ id: 't', ended: 'halted' })).toMatchObject({ ended: 'halted' })
    expect(toTask({ id: 't' })).not.toHaveProperty('ended')
    expect(toTask({ id: 't', cancelled: true })).toMatchObject({ cancelled: true })
    expect(toTask({ id: 't' })).not.toHaveProperty('cancelled')
  })

  test('a stale session reads as a restart, in words; a refusal with its own sentence does not', async () => {
    const { lostServer, lostServerMessage } = await import('./api.js')
    const stale = await listTasks((async () => new Response('no token', { status: 403 })) as unknown as typeof fetch).catch((e) => e)
    expect(lostServer(stale)).toBe(true)
    stale.hadSession = true
    expect(lostServerMessage(stale, false)).toBe('Flisk Code restarted, so this page no longer works. Open the new link printed in your terminal.')
    expect(lostServerMessage(stale, true)).toContain('Choose Flisk Code, then Restart')
    expect(lostServerMessage(new TypeError('Failed to fetch'), false)).toContain('not answering')
    const refused = await listTasks(fakeFetch(() => ({ status: 403, body: { error: 'Confirm Autopilot first.' } })).impl).catch((e) => e)
    expect(lostServer(refused)).toBe(false)
    expect(refused.message).toBe('Confirm Autopilot first.')
  })

  test('a page that never got an answer says it has no sign-in link, not that the server restarted', async () => {
    const fresh = await import('./api.js?no-session')
    const err = await fresh.listTasks((async () => new Response('no token', { status: 403 })) as unknown as typeof fetch).catch((e: unknown) => e)
    expect(fresh.lostServerMessage(err, false)).toBe('This page has no sign-in link. Open the link printed in your terminal when Flisk Code started.')
    await fresh.listTasks(fakeFetch(() => ({ status: 200, body: { tasks: [] } })).impl)
    const later = await fresh.listTasks((async () => new Response('no token', { status: 403 })) as unknown as typeof fetch).catch((e: unknown) => e)
    expect(fresh.lostServerMessage(later, false)).toContain('restarted')
  })

  test('a page whose launch link was already used says so', async () => {
    const fresh = await import('./api.js?link-used')
    const err = await fresh.listTasks((async () => new Response('no token', { status: 403 })) as unknown as typeof fetch).catch((e: unknown) => e)
    fresh.markLinkUsed()
    expect(fresh.lostServerMessage(err, false)).toBe('This link was already used. Restart flisk-code.')
  })

  test('a launch link opened in the open tab is taken and the page reloads; a cleared hash does nothing', async () => {
    const { reloadOnLaunchLink } = await import('./api.js')
    const handlers: (() => Promise<void>)[] = []
    const log: string[] = []
    const win = { location: { hash: '', reload: () => log.push('reload') }, addEventListener: (_: string, h: () => Promise<void>) => handlers.push(h) }
    reloadOnLaunchLink(win, async () => { log.push('exchange') })
    await handlers[0]()
    expect(log).toEqual([])
    // "Skip to content" is a place on the page: a reload there lost the unsent message (issue 443).
    win.location.hash = '#astryx-app-shell-main'
    await handlers[0]()
    expect(log).toEqual([])
    win.location.hash = `#${'ab12'.repeat(12)}`
    await handlers[0]()
    expect(log).toEqual(['exchange', 'reload'])
  })
})

test('a task carries its turns and its token warning to the page (ADR-166)', () => {
  const turns = [{ steps: 1, input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }]
  expect(toTask({ id: 't', turns, tokenWarning: 'w' })).toMatchObject({ turns, tokenWarning: 'w' })
})

test('an expired approval card shows as waiting with what it asked, in the list and on the goal card (ADR-167)', () => {
  const task = toTask({ id: 't', working: false, waiting: true, asked: 'Bash: ls', goal: { text: 'x', state: 'running' } })
  expect(sidebarTasks([task])[0]).toMatchObject({ waiting: true, stateLabel: 'Waiting for you: Bash: ls' })
  expect(goalCard({ text: 'x', state: 'running' }, task.state, [], '', task.asked)?.stateLabel).toBe('Waiting for you: Bash: ls')
})
