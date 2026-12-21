#!/usr/bin/env bun
// One-command readiness check: bun bin/smoke.ts [--mock]
// Boots the real server in-process on a temp project, exchanges the launch token for the cookie, runs one
// ask-mode task ("list the files and write a NOTES.md"), waits for it to go idle, then checks the transcript,
// the file and undo. Prints PASS/FAIL per step with timings and exits 1 on any failure.
// The key comes from ~/.flisk-code/key, else FLISK_INFERENCE_KEY. --mock uses scripts/mock-inference.ts instead.
// The key comes from ~/.flisk-code/key, else FLISK_INFERENCE_KEY. --mock uses scripts/mock-inference.ts and approves cards on the approval origin.
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { start } from '../app/server/index'
import { loadKey } from '../packages/core/src/keystore'
import { trustedCommand } from '../packages/core/src/system'

const POLL_TIMEOUT_MS = 120_000
const POLL_INTERVAL_MS = 200
const TASK_TEXT = 'list the files and write a NOTES.md'
const MOCK_KEY = 'mock-smoke-key-123456'

const useMock = process.argv.slice(2).includes('--mock')
const useLive = process.argv.slice(2).includes('--live')
let failed = false
const check = (cond: unknown, msg: string): void => {
  if (!cond) throw new Error(msg)
}

// Runs one named step. After the first failure the rest are printed as SKIP so the first cause stands out.
async function step(name: string, fn: () => Promise<string | void>): Promise<void> {
  if (failed) {
    console.log(`SKIP ${name}`)
    return
  }
  const t0 = performance.now()
  try {
    const note = await fn()
    console.log(`PASS ${name} (${Math.round(performance.now() - t0)} ms)${note ? ` - ${note}` : ''}`)
  } catch (err) {
    failed = true
    console.log(`FAIL ${name} (${Math.round(performance.now() - t0)} ms): ${(err as Error).message}`)
  }
}

// Picks the key file the server reads. The key is never printed. Returns the path and whether it came from env.
function resolveKeyPath(dataDir: string): string {
  const home = join(homedir(), '.flisk-code', 'key')
  if (existsSync(home)) {
    // loadKey throws when the file is readable by others (ADR-106), which is the readiness problem to report.
    check(loadKey(home), `${home} is empty`)
    return home
  }
  const env = process.env.FLISK_INFERENCE_KEY?.trim()
  check(env, 'no key: write ~/.flisk-code/key or set FLISK_INFERENCE_KEY (or run with --mock)')
  const path = join(dataDir, 'key')
  writeFileSync(path, env as string, { mode: 0o600 })
  chmodSync(path, 0o600)
  return path
}

interface MockHandle { url: string; stop(): void }

// scripts/mock-inference.ts is imported only when --mock is passed, so this file works before it exists.
async function startMock(): Promise<MockHandle> {
  const path = resolve(import.meta.dir, '../scripts/mock-inference.ts')
  const mod = (await import(path)) as { start?: (port: number) => Promise<{ url: string; stop?: () => void; server?: { stop(force: boolean): void } }> | { url: string; stop?: () => void; server?: { stop(force: boolean): void } } }
  check(typeof mod.start === 'function', 'scripts/mock-inference.ts must export start(port) returning { url }')
  const h = await mod.start!(0)
  return {
    url: h.url,
    stop: () => (h.stop ? h.stop() : h.server?.stop(true)),
  }
}

// --live: one read-only agent turn against the real endpoint. PASS needs a read_file call and the file text in the answer.
async function live(): Promise<number> {
  const root = mkdtempSync(join(tmpdir(), 'fcsmoke-live-'))
  const dataDir = mkdtempSync(join(tmpdir(), 'fcsmoke-data-'))
  writeFileSync(join(root, 'hello.txt'), 'flisk-ok\n')
  let srv: ReturnType<typeof start> | null = null
  try {
    const keyPath = resolveKeyPath(dataDir)
    const key = loadKey(keyPath) ?? ''
    srv = start(0, { dataDir, keyPath, baseUrl: 'https://inference.flisk.si', projectRoot: root, approvalPollMs: 50 })
    const url = srv.url
    const sess = await fetch(`${url}/session`, { method: 'POST', headers: { origin: url, 'content-type': 'application/json' }, body: JSON.stringify({ token: srv.session.launchToken }) })
    const cookie = (sess.headers.get('set-cookie') ?? '').split(';')[0]
    const api = (path: string, method = 'GET', body?: unknown) =>
      fetch(url + path, { method, headers: { cookie, origin: url, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    const task = (await (await api('/api/tasks', 'POST', { goal: { text: 'live smoke', budget: { unit: 'steps', ceiling: 10 } }, mode: 'ask' })).json()) as { id: string }
    const res = await api(`/api/tasks/${task.id}/messages`, 'POST', { content: 'Read hello.txt and tell me its contents' })
    const { messages } = (await (await api(`/api/tasks/${task.id}/messages`)).json()) as { messages: { role: string; content: string }[] }
    const transcript = messages.map((m) => `${m.role}: ${m.content}`).join('\n').split(key).join('[redacted]')
    const toolRead = messages.some((m) => m.role === 'tool' && m.content.includes('flisk-ok'))
    const last = [...messages].reverse().find((m) => m.role === 'assistant')?.content ?? ''
    const ok = res.status === 201 && toolRead && last.includes('flisk-ok')
    const err = ok ? '' : (await res.text()).slice(0, 200).split(key).join('[redacted]')
    console.log(ok ? 'PASS' : `FAIL (status ${res.status} ${err}, toolRead ${toolRead})\n${transcript}`)
    return ok ? 0 : 1
  } finally {
    srv?.server.stop(true)
    srv?.approval.server.stop(true)
    rmSync(root, { recursive: true, force: true })
    rmSync(dataDir, { recursive: true, force: true })
  }
}

async function main(): Promise<number> {
  console.log(`flisk-code smoke (${useMock ? 'mock inference' : 'real inference'})`)
  const root = mkdtempSync(join(tmpdir(), 'fcsmoke-root-'))
  const dataDir = mkdtempSync(join(tmpdir(), 'fcsmoke-data-'))
  let server: ReturnType<typeof start> | null = null
  let mock: MockHandle | null = null
  let baseUrl = 'https://inference.flisk.si'
  let keyPath = ''

  try {
    await step('project and key', async () => {
      execFileSync(trustedCommand('git'), ['init', '-q'], { cwd: root })
      writeFileSync(join(root, 'README.md'), '# smoke project\n')
      writeFileSync(join(root, 'hello.txt'), 'hello\n')
      if (useMock) {
        keyPath = join(dataDir, 'key')
        writeFileSync(keyPath, MOCK_KEY, { mode: 0o600 })
        chmodSync(keyPath, 0o600)
        mock = await startMock()
        baseUrl = mock.url
        return `mock at ${baseUrl}`
      }
      keyPath = resolveKeyPath(dataDir)
      return 'key file found'
    })

    let url = ''
    let cookie = ''
    await step('boot server', async () => {
      server = start(0, { dataDir, keyPath, baseUrl, projectRoot: root, approvalPollMs: 50 })
      url = server.url
      check(url.startsWith('http://127.0.0.1:'), `unexpected url ${url}`)
      return url
    })

    const api = (path: string, method = 'GET', body?: unknown) =>
      fetch(url + path, {
        method,
        headers: { cookie, origin: url, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })

    await step('launch token to cookie', async () => {
      const res = await fetch(`${url}/session`, {
        method: 'POST',
        headers: { origin: url, 'content-type': 'application/json' },
        body: JSON.stringify({ token: server!.session.launchToken }),
      })
      check(res.status === 200, `POST /session returned ${res.status}`)
      const set = res.headers.get('set-cookie') ?? ''
      check(set.startsWith('fc_session_'), 'no fc_session cookie set')
      cookie = set.split(';')[0]
      return 'cookie set'
    })

    let taskId = ''
    await step('create task', async () => {
      const res = await api('/api/tasks', 'POST', {
        goal: { text: 'smoke: list files and write notes', budget: { unit: 'steps', ceiling: 10 } },
        mode: 'ask',
      })
      check(res.status === 201, `POST /api/tasks returned ${res.status}`)
      taskId = ((await res.json()) as { id: string }).id
      return `task ${taskId.slice(0, 8)}`
    })

    // The message POST resolves only when the turn ends, so keep it pending and poll the transcript meanwhile.
    let sentStatus: number | null = null
    let sentError: string | null = null
    await step('send message', async () => {
      check(taskId !== '', 'no task id')
      api(`/api/tasks/${taskId}/messages`, 'POST', { content: TASK_TEXT }).then(
        (r) => { sentStatus = r.status },
        (e) => { sentError = (e as Error).message },
      )
      return 'sent'
    })

    await step('agent idle', async () => {
      const deadline = Date.now() + POLL_TIMEOUT_MS
      let card = ''
      const decided = new Set<string>()
      while (Date.now() < deadline) {
        if (sentError) throw new Error(`message request failed: ${sentError}`)
        if (sentStatus !== null) {
          check(sentStatus === 201, `agent turn failed with status ${sentStatus}`)
          return card ? `approval card seen: ${card}` : 'turn finished'
        }
        const body = (await (await api(`/api/approvals?task=${taskId}`)).json()) as { approvals: { id: string; tool: string; payloadSha256: string }[] }
        const pending = body.approvals[0]
        if (pending && !card) card = `${pending.tool} ${pending.id.slice(0, 8)}`
        if (useMock && pending && !decided.has(pending.id)) {
          decided.add(pending.id)
          await fetch(`${server!.approval.url}/approve`, {
            method: 'POST',
            headers: { origin: server!.approval.url, 'x-approval-nonce': server!.approval.secret, 'content-type': 'application/json' },
            body: JSON.stringify({ approvalId: pending.id, payloadSha256: pending.payloadSha256, nonce: server!.approval.secret }),
          })
        }
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS))
      }
      throw new Error(
        card
          ? `waiting on approval card ${card}; the smoke never approves cards; decide it on the approval origin (ADR-105) and rerun`
          : `not idle after ${POLL_TIMEOUT_MS / 1000}s`,
      )
    })

    await step('transcript has tool steps', async () => {
      const body = (await (await api(`/api/tasks/${taskId}/messages`)).json()) as { messages: { role: string }[] }
      const tools = body.messages.filter((m) => m.role === 'tool').length
      check(tools > 0, `no tool steps in ${body.messages.length} messages`)
      return `${tools} tool step(s)`
    })

    await step('NOTES.md exists', async () => {
      check(existsSync(join(root, 'NOTES.md')), 'NOTES.md was not written')
      return readFileSync(join(root, 'NOTES.md'), 'utf8').length + ' bytes'
    })

    await step('undo removes NOTES.md', async () => {
      const res = await api('/api/undo', 'POST', { task: taskId })
      const body = (await res.json()) as { status?: string; reason?: string }
      check(res.status === 200 && body.status === 'undone', `undo returned ${res.status} ${body.status ?? body.reason ?? ''}`)
      check(!existsSync(join(root, 'NOTES.md')), 'NOTES.md still present after undo')
      return 'undone'
    })
  } finally {
    server?.server.stop(true)
    server?.approval.server.stop(true)
    mock?.stop()
    rmSync(root, { recursive: true, force: true })
    rmSync(dataDir, { recursive: true, force: true })
  }
  console.log(failed ? 'RESULT FAIL' : 'RESULT PASS')
  return failed ? 1 : 0
}

process.exit(useLive ? await live() : await main())
