import { printed } from './agent-runtime'
// End-to-end over HTTP: the real index.ts server, the agent loop, the executor, the journal and the approval
// origin. Inference is a scripted fake fetch. No network, no real key.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveKey } from '../../packages/core/src/keystore'
import { readDecisions } from '../../packages/core/src/journal'
import { payloadHash } from './approval'
import { approvalPayload } from './agent-runtime'
import { start } from './index'

type Scripted = Record<string, unknown>
const writeCall = (id: string, path: string, content: string): Scripted => ({
  role: 'assistant',
  content: '',
  tool_calls: [{ id, type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path, content }) } }],
})
const says = (content: string): Scripted => ({ role: 'assistant', content })

// Each inference call pops the next scripted message; every request body is recorded for assertions.
function scriptedInference(replies: Scripted[]) {
  const bodies: any[] = []
  const f = (async (_url: unknown, init: any) => {
    bodies.push(JSON.parse(init.body))
    const message = replies.shift() ?? says('(no more scripted replies)')
    return Response.json({ model: 'flisk-wolf-chat', choices: [{ message, finish_reason: 'stop' }] })
  }) as unknown as typeof fetch
  return { f, bodies }
}

const root = mkdtempSync(join(tmpdir(), 'fce2e-root-'))
const dataDir = mkdtempSync(join(tmpdir(), 'fce2e-data-'))
const keyPath = join(dataDir, 'key')
saveKey(keyPath, 'fi-e2e-test-key-123456')

let s: ReturnType<typeof start>
let inference: ReturnType<typeof scriptedInference>
function boot(replies: Scripted[]) {
  inference = scriptedInference(replies)
  s = start(0, { keyPath, dataDir, projectRoot: root, approvalPollMs: 10, fetch: inference.f })
}
afterAll(() => {
  s?.server.stop(true)
  s?.approval.server.stop(true)
})

const chatHeaders = () => ({ authorization: `Bearer ${s.token}`, origin: s.url, 'content-type': 'application/json' })
const api = (path: string, method = 'GET', body?: unknown) =>
  fetch(s.url + path, { method, headers: chatHeaders(), body: body === undefined ? undefined : JSON.stringify(body) })

async function newTask(mode: 'ask') {
  const res = await api('/api/tasks', 'POST', { goal: { text: 'write a note', budget: { unit: 'steps', ceiling: 10 } }, mode })
  expect(res.status).toBe(201)
  return (await res.json()) as { id: string }
}

// Waits until the agent is blocked on an approval card for this task, then returns its id.
async function waitForCard(taskId: string): Promise<{ id: string; tool: string }> {
  for (let i = 0; i < 400; i++) {
    const body = (await (await api(`/api/approvals?task=${taskId}`)).json()) as { approvals: { id: string; tool: string }[] }
    if (body.approvals.length > 0) return body.approvals[0]
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error('no approval card appeared')
}

// Plays the approval page: posts the decision to the approval origin with the per-launch secret.
function decide(taskId: string, call: { name: string; args: unknown }, approvalId: string, verdict: 'approve' | 'deny') {
  const payloadSha256 = payloadHash(approvalPayload(taskId, call))
  return fetch(`${s.approval.url}/${verdict === 'approve' ? 'approve' : 'deny'}`, {
    method: 'POST',
    headers: { origin: s.approval.url, 'x-approval-nonce': s.approval.secret, 'content-type': 'application/json' },
    body: JSON.stringify({ approvalId, payloadSha256, nonce: s.approval.secret }),
  })
}

describe('autopilot', () => {
  test('refused until confirmed on the approval origin; then writes run with no card, are logged as auto and undo', async () => {
    boot([writeCall('a1', 'auto.txt', 'hi\n'), says('done'), writeCall('a2', '.claude/settings.json', '{}'), writeCall('a3', '.env', 'X=1'), says('refused')])
    const task = await newTask('ask')
    const send = () => api(`/api/tasks/${task.id}/messages`, 'POST', { content: 'go', mode: 'autopilot' })
    expect((await send()).status).toBe(403)
    expect((await api(`/api/tasks/${task.id}/mode`, 'POST', { mode: 'autopilot' })).status).toBe(403)
    expect(await (await api('/api/autopilot', 'POST', {})).json()).toEqual({ state: 'pending' })
    expect((await send()).status).toBe(403)
    expect(inference.bodies).toEqual([])

    const nonce = { 'x-approval-nonce': s.approval.secret }
    const { approvals } = (await (await fetch(`${s.approval.url}/pending`, { headers: nonce })).json()) as { approvals: { approvalId: string; payloadSha256: string; payload: unknown }[] }
    expect(approvals.map((a) => a.payload)).toEqual([{ autopilot: true }])
    const { approvalId, payloadSha256 } = approvals[0]
    // The main origin's token and cookie are no use on the approval origin.
    const forged = await fetch(`${s.approval.url}/approve`, { method: 'POST', headers: { ...chatHeaders(), origin: s.approval.url }, body: JSON.stringify({ approvalId, payloadSha256, nonce: s.token }) })
    expect(forged.status).toBe(403)
    await fetch(`${s.approval.url}/approve`, { method: 'POST', headers: { ...nonce, origin: s.approval.url, 'content-type': 'application/json' }, body: JSON.stringify({ approvalId, payloadSha256, nonce: s.approval.secret }) })
    expect(await (await api('/api/autopilot')).json()).toEqual({ state: 'on' })

    expect((await send()).status).toBe(201)
    expect(readFileSync(join(root, 'auto.txt'), 'utf8')).toBe('hi\n')
    expect(readDecisions(dataDir).at(-1)).toMatchObject({ type: 'autopilot-tool', payload: { tool: 'write_file', decision: 'allow', auto: true } })
    expect((await send()).status).toBe(201)
    expect(existsSync(join(root, '.claude')) || existsSync(join(root, '.env'))).toBe(false)
    expect(((await (await api('/api/undo', 'POST', { task: task.id })).json()) as { status: string }).status).toBe('undone')
    expect(existsSync(join(root, 'auto.txt'))).toBe(false)
  })
  test('a confirmation survives a restart, a mere request does not, and without the file a restored task asks (ADR-163)', async () => {
    const kept = mkdtempSync(join(tmpdir(), 'fce2e-kept-'))
    const file = join(kept, 'autopilot')
    const restart = (replies: Scripted[] = []) => {
      s?.server.stop(true)
      s?.approval.server.stop(true)
      s = start(0, { keyPath, dataDir: kept, projectRoot: root, approvalPollMs: 10, keepThreads: true, fetch: scriptedInference(replies).f })
    }
    const state = async () => ((await (await api('/api/autopilot')).json()) as { state: string }).state

    restart()
    await api('/api/autopilot', 'POST', {})
    restart()
    expect(existsSync(file)).toBe(false)
    expect(await state()).toBe('off')
    const status = async () => ((await (await api('/api/status')).json()) as { autopilot?: { since: number; kept?: boolean } }).autopilot
    expect(await status()).toBeUndefined()

    await api('/api/autopilot', 'POST', {})
    const nonce = { 'x-approval-nonce': s.approval.secret }
    const { approvals } = (await (await fetch(`${s.approval.url}/pending`, { headers: nonce })).json()) as { approvals: { approvalId: string; payloadSha256: string }[] }
    const { approvalId, payloadSha256 } = approvals[0]!
    await fetch(`${s.approval.url}/approve`, { method: 'POST', headers: { ...nonce, origin: s.approval.url, 'content-type': 'application/json' }, body: JSON.stringify({ approvalId, payloadSha256, nonce: s.approval.secret }) })
    // Confirmed in this launch is no news; left on by an earlier one is said.
    expect(await status()).toEqual({ since: expect.any(Number) })
    restart([says('hello')])
    expect(await state()).toBe('on')
    expect(await status()).toEqual({ since: expect.any(Number), kept: true })
    const listed = async (id: string) => ((await (await api('/api/tasks')).json()) as { tasks: { id: string; mode: string }[] }).tasks.find((t) => t.id === id)?.mode

    const task = await newTask('ask')
    expect((await api(`/api/tasks/${task.id}/messages`, 'POST', { content: 'hi', mode: 'autopilot' })).status).toBe(201)
    restart()
    expect(await listed(task.id)).toBe('autopilot')
    expect(await (await api('/api/autopilot', 'DELETE')).json()).toEqual({ state: 'off' })
    expect(existsSync(file)).toBe(false)
    expect(await listed(task.id)).toBe('ask')
    expect(await status()).toBeUndefined()
    expect((await api(`/api/tasks/${task.id}/mode`, 'POST', { mode: 'autopilot' })).status).toBe(403)
    expect(readDecisions(kept).map((l) => [l.type, (l.payload as any).tool ?? (l.payload as any).mode])).toEqual([['approval', 'turn on Autopilot'], ['mode', 'autopilot'], ['mode', 'ask'], ['autopilot-withdrawn', undefined]])
    restart([writeCall('k1', 'kept.txt', 'x'), says('done')])
    expect(await state()).toBe('off')
    const sent = api(`/api/tasks/${task.id}/messages`, 'POST', { content: 'write it' })
    const card = await waitForCard(task.id)
    expect(existsSync(join(root, 'kept.txt'))).toBe(false)
    await decide(task.id, { name: 'write_file', args: { path: 'kept.txt', content: 'x' } }, card.id, 'deny')
    expect(readDecisions(kept).at(-1)).toMatchObject({ type: 'approval', payload: { approvalId: card.id, decision: 'denied', tool: 'write_file', task: task.id, payloadSha256: payloadHash(approvalPayload(task.id, { name: 'write_file', args: { path: 'kept.txt', content: 'x' } })) } })
    expect((await sent).status).toBe(201)
    expect(existsSync(join(root, 'kept.txt'))).toBe(false)
  })
})

describe('ask mode', () => {
  test('a write waits for approval on the approval origin, then writes through the journal; undo removes it', async () => {
    boot([writeCall('call-w1', 'notes.txt', 'hello\n'), says('saved')])
    const task = await newTask('ask')
    const sent = api(`/api/tasks/${task.id}/messages`, 'POST', { content: 'write notes.txt' })
    const card = await waitForCard(task.id)
    expect(card.tool).toBe('write_file')
    expect(existsSync(join(root, 'notes.txt'))).toBe(false) // still waiting

    const verdict = await decide(task.id, { name: 'write_file', args: { path: 'notes.txt', content: 'hello\n' } }, card.id, 'approve')
    expect(verdict.status).toBe(200)
    expect((await sent).status).toBe(201)
    expect(readFileSync(join(root, 'notes.txt'), 'utf8')).toBe('hello\n')
    expect(existsSync(join(dataDir, 'journal'))).toBe(true)

    const changes = (await (await api(`/api/undo?task=${task.id}`)).json()) as { files: { path: string; added: number }[] }
    // With a projectRoot, GET /api/undo reports project-relative paths (routes-agent.ts strips the root prefix).
    expect(changes.files.map((f) => f.path)).toContain('notes.txt')

    const undone = await api('/api/undo', 'POST', { task: task.id })
    expect(undone.status).toBe(200)
    expect(((await undone.json()) as { status: string }).status).toBe('undone')
    expect(existsSync(join(root, 'notes.txt'))).toBe(false)
  })

  test('undo restores the bytes a file had before the agent overwrote it', async () => {
    writeFileSync(join(root, 'keep.txt'), 'original\n')
    boot([writeCall('call-k1', 'keep.txt', 'replaced\n'), says('done')])
    const task = await newTask('ask')
    const sent = api(`/api/tasks/${task.id}/messages`, 'POST', { content: 'overwrite keep.txt' })
    const card = await waitForCard(task.id)
    await decide(task.id, { name: 'write_file', args: { path: 'keep.txt', content: 'replaced\n' } }, card.id, 'approve')
    await sent
    expect(readFileSync(join(root, 'keep.txt'), 'utf8')).toBe('replaced\n')
    const undone = (await (await api('/api/undo', 'POST', { task: task.id })).json()) as { status: string }
    expect(undone.status).toBe('undone')
    expect(readFileSync(join(root, 'keep.txt'), 'utf8')).toBe('original\n')
  })

  test('a denied card writes nothing and the model is told the user declined', async () => {
    boot([writeCall('call-d1', 'declined.txt', 'x'), says('ok, skipped')])
    const task = await newTask('ask')
    const sent = api(`/api/tasks/${task.id}/messages`, 'POST', { content: 'write declined.txt' })
    const card = await waitForCard(task.id)
    await decide(task.id, { name: 'write_file', args: { path: 'declined.txt', content: 'x' } }, card.id, 'deny')
    expect((await sent).status).toBe(201)
    expect(existsSync(join(root, 'declined.txt'))).toBe(false)
    const msgs = (await (await api(`/api/tasks/${task.id}/messages`)).json()) as { messages: { content: string }[] }
    expect(msgs.messages.some((m) => m.content.includes('did not approve'))).toBe(true)
  })

  test('the chat origin cannot decide an approval; the approval origin rejects it', async () => {
    boot([writeCall('call-x1', 'cross.txt', 'x'), says('done')])
    const task = await newTask('ask')
    const sent = api(`/api/tasks/${task.id}/messages`, 'POST', { content: 'write cross.txt' })
    const card = await waitForCard(task.id)
    const wrong = await fetch(`${s.approval.url}/approve`, {
      method: 'POST',
      headers: { origin: s.url, 'x-approval-nonce': s.approval.secret, 'content-type': 'application/json' },
      body: JSON.stringify({ approvalId: card.id, payloadSha256: 'x', nonce: s.approval.secret }),
    })
    expect(wrong.status).toBe(403)
    expect(existsSync(join(root, 'cross.txt'))).toBe(false)
    await decide(task.id, { name: 'write_file', args: { path: 'cross.txt', content: 'x' } }, card.id, 'deny')
    await sent
  })
})

describe('guard and static UI over the same server', () => {
  test('agent routes refuse a request without the bearer token', async () => {
    boot([])
    const res = await fetch(`${s.url}/api/tasks`, { headers: { origin: s.url } })
    expect(res.status).toBe(403)
  })

  test('classic.html and app.js are public, carry the chat CSP, and the page has no inline script', async () => {
    boot([])
    const page = await fetch(`${s.url}/classic.html`, { headers: { origin: s.url } })
    expect(page.status).toBe(200)
    expect(page.headers.get('content-security-policy')).toBe(
      "default-src 'self'; script-src 'self'; img-src 'none'; connect-src 'self'; form-action 'none'; base-uri 'none'",
    )
    const html = await page.text()
    expect(html).toContain('<script type="module" src="./app.js"></script>')
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/)
    expect(html).not.toMatch(/\son[a-z]+=/i)
    const js = await fetch(`${s.url}/app.js`)
    expect(js.status).toBe(200)
    expect(js.headers.get('content-type')).toContain('javascript')
  })

  test('a static path with a foreign Origin is refused, and "/" still needs the token', async () => {
    boot([])
    expect((await fetch(`${s.url}/app.js`, { headers: { origin: 'http://evil.test' } })).status).toBe(403)
    expect((await fetch(`${s.url}/`)).status).toBe(403)
    const withToken = await fetch(`${s.url}/`, { headers: { authorization: `Bearer ${s.token}` } })
    expect(withToken.status).toBe(200)
    expect(await withToken.text()).toContain('<title>flisk-code</title>')
  })
})

test('a command row shows what it printed, not the result JSON', () => {
  expect(printed('{"ok":true,"code":0,"stdout":"a.txt\\n","stderr":""}')).toEqual({ text: 'a.txt', failed: false })
  expect(printed('{"ok":true,"code":2,"stdout":"","stderr":"no"}')).toEqual({ text: 'no\nexit 2', failed: true })
  expect(printed('error: nope')).toEqual({ text: 'error: nope', failed: true })
})
