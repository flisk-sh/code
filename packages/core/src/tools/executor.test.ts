import { beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CLEAN, type TaintState } from '../modes'
import { Session, type ToolCall } from '../session'
import { createExecutor, type ExecutorState } from './executor'
import { markerFor, truncateOutput } from './truncate'
import type { ToolEnv } from './registry'
import type { FetchRequest, FetchResponse } from './web-fetch'

let base: string
let root: string
let env: ToolEnv
let taint: TaintState
let ran: string[]

const call = (name: string, args: Record<string, unknown> = {}, id = `c-${name}`): ToolCall => ({ id, name, args })
const parse = (s: string) => JSON.parse(s) as Record<string, unknown>
const state = (): ExecutorState => ({ taint })
const chunked = (text: string): AsyncIterable<Uint8Array> =>
  (async function* () {
    yield new TextEncoder().encode(text)
  })()

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'executor-test-')))
  root = join(base, 'proj')
  mkdirSync(root)
  writeFileSync(join(root, 'a.txt'), 'alpha beta\n')
  taint = CLEAN
  ran = []
  env = {
    root,
    dataDir: join(base, 'data'),
    webFetch: {
      fetch: async (_req: FetchRequest): Promise<FetchResponse> => ({ status: 200, contentType: 'text/plain', body: chunked('remote') }),
      resolve: async () => ['93.184.216.34'],
    },
    runCommand: async (argv: string[]) => (ran.push(argv.join(' ')), { code: 0, signal: null, stdout: 'out', stderr: '', cancelled: false }),
  }
})

const exec = () => createExecutor({ env, state, taskId: 'task-1' })

describe('dispatch by name', () => {
  test('a read tool runs and returns the adapter output', async () => {
    const out = await exec()(call('read_file', { path: 'a.txt' }))
    expect(parse(out.output).text).toBe('alpha beta\n')
    expect(out.outsideRoot).toBeUndefined()
  })

  test('an unknown tool is refused without throwing', async () => {
    const out = await exec()(call('no_such_tool'))
    expect(parse(out.output).ok).toBe(false)
    expect(out.outsideRoot).toBeUndefined()
  })

  test('a bad argument becomes a result instead of a throw', async () => {
    const out = await exec()(call('read_file', {}))
    expect(parse(out.output).ok).toBe(false)
    expect(parse(out.output).error).toBe('path must be a non-empty string')
  })

  test('a non-object args value is treated as empty args', async () => {
    const out = await exec()({ id: 'x', name: 'list_dir', args: 'oops' as unknown as Record<string, unknown> })
    expect(parse(out.output).ok).toBe(true)
  })

  test('a failing adapter call returns a result, not a throw', async () => {
    const out = await exec()(call('read_file', { path: 'missing.txt' }))
    expect(parse(out.output).ok).toBe(false)
    expect(out.outsideRoot).toBeUndefined()
  })
})

describe('gating from decideCall', () => {
  test('a card decision runs the call (approval happened in Session)', async () => {
    const out = await exec()(call('edit_file', { path: 'a.txt', old: 'alpha', new: 'omega' }))
    expect(parse(out.output).ok).toBe(true)
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('omega beta\n')
  })

  test('tainted state does not change a read call', async () => {
    taint = { tainted: true }
    const out = await exec()(call('read_file', { path: 'a.txt' }))
    expect(parse(out.output).ok).toBe(true)
  })

})

describe('outsideRoot', () => {
  test('web_fetch results are marked outsideRoot', async () => {
    const out = await exec()(call('web_fetch', { url: 'https://example.com/' }))
    expect(out.outsideRoot).toBe(true)
    expect(parse(out.output).body).toBe('remote')
  })

  test('a refused web_fetch (private address) is still marked outsideRoot', async () => {
    const priv = createExecutor({ env: { ...env, webFetch: { fetch: env.webFetch!.fetch, resolve: async () => ['127.0.0.1'] } }, state })
    const out = await priv(call('web_fetch', { url: 'https://example.com/' }))
    expect(out.outsideRoot).toBe(true)
    expect(parse(out.output).ok).toBe(false)
  })

})

describe('Session integration', () => {
  test('a card call waits for approval, then the executor runs it', async () => {
    const session = new Session({ id: 's1', mode: 'ask', tokenCeiling: 1000, executor: exec() })
    const pending = session.run(call('run_command', { argv: ['ls'] }))
    await Promise.resolve()
    const [p] = session.pending()
    expect(p).toBeDefined()
    expect(session.resolve(p!.id, true)).toBe(true)
    const r = await pending
    expect(r.status).toBe('ran')
    expect(ran).toEqual(['ls'])
  })

  test('a denied card never reaches the executor', async () => {
    const session = new Session({ id: 's2', mode: 'ask', tokenCeiling: 1000, executor: exec() })
    const pending = session.run(call('run_command', { argv: ['ls'] }))
    await Promise.resolve()
    session.resolve(session.pending()[0]!.id, false)
    expect(await pending).toEqual({ status: 'denied', reason: 'user' })
    expect(ran).toEqual([])
  })

  test('a web_fetch result taints the session through the executor outcome', async () => {
    const session = new Session({ id: 's4', mode: 'ask', tokenCeiling: 1000, executor: exec() })
    const pending = session.run(call('web_fetch', { url: 'https://example.com/' }))
    await Promise.resolve()
    session.resolve(session.pending()[0]!.id, true)
    expect((await pending).status).toBe('ran')
    expect(session.tainted).toBe(true)
  })
})

describe('redaction at the executor boundary', () => {
  const GHP = `ghp_${'a'.repeat(36)}`

  test('run_command stdout with a token shape is redacted in the outcome', async () => {
    const leaky = { ...env, runCommand: async () => ({ code: 0, signal: null, stdout: `token=${GHP}\n`, stderr: '', cancelled: false }) }
    const out = await createExecutor({ env: leaky, state })(call('run_command', { argv: ['ls'] }))
    expect(out.output).not.toContain(GHP)
    expect(out.output).toContain('[redacted]')
    expect(parse(out.output).ok).toBe(true)
  })

  test('git_read stdout with a token shape is redacted in the outcome', async () => {
    const leaky = { ...env, repo: root, gitRead: async () => ({ ok: true as const, stdout: `AKIA${'B'.repeat(16)}`, sensitive: [] }) }
    const out = await createExecutor({ env: leaky, state })(call('git_read', { args: { sub: 'show', revs: ['HEAD:x'] } }))
    expect(out.output).not.toContain('AKIA')
    expect(out.output).toContain('[redacted]')
  })

  test('a tool output echoing the stored paste key is masked (ADR-117)', async () => {
    const PASTE = 'pastekey-ABCDEF123456'
    const leaky = { ...env, runCommand: async () => ({ code: 0, signal: null, stdout: `key=${PASTE}\n`, stderr: '', cancelled: false }) }
    const out = await createExecutor({ env: leaky, state, knownKeys: () => [PASTE] })(call('run_command', { argv: ['ls'] }))
    expect(out.output).not.toContain(PASTE)
    expect(out.output).toContain('[redacted]')
  })

  test('the stored key is read on every call, so a key saved later is masked', async () => {
    const PASTE = 'latekey-ZYXWVU987654'
    const leaky = { ...env, runCommand: async () => ({ code: 0, signal: null, stdout: PASTE, stderr: '', cancelled: false }) }
    let keys: string[] = []
    const dyn = createExecutor({ env: leaky, state, knownKeys: () => keys })
    expect((await dyn(call('run_command', { argv: ['ls'] }))).output).toContain(PASTE)
    keys = [PASTE]
    expect((await dyn(call('run_command', { argv: ['ls'] }, 'c2'))).output).not.toContain(PASTE)
  })

  test('a known key that is a substring of the marker fails closed without leaking output or key text', async () => {
    const leaky = { ...env, runCommand: async () => ({ code: 0, signal: null, stdout: 'secret-output', stderr: '', cancelled: false }) }
    const out = await createExecutor({ env: leaky, state, knownKeys: () => ['act'] })(call('run_command', { argv: ['ls'] }))
    expect(parse(out.output).ok).toBe(false)
    expect(parse(out.output).error).toBe('redaction failed')
    expect(out.output).not.toContain('secret-output')
    expect(out.output).not.toContain('substring')
  })
})

{
// Unknown tool names fail inside the executor without touching env, so no IO happens here.
const env = {} as ToolEnv
const state = (): ExecutorState => ({ taint: CLEAN })
const call = (name: string): ToolCall => ({ id: 'c1', name, args: {} })
const raw = JSON.stringify({ ok: false, error: 'denied by gate: no_such_tool' })

describe('executor truncate hook', () => {
  test('without a hook the outcome is unchanged', async () => {
    const out = await createExecutor({ env, state })(call('no_such_tool'))
    expect(out).toEqual({ output: raw })
  })

  test('with a hook the output is passed through it', async () => {
    const out = await createExecutor({ env, state, truncate: (o) => truncateOutput(o, 10).text })(call('no_such_tool'))
    expect(out.output).toBe('{"ok":fals' + markerFor(raw.length - 10))
  })

  test('a hook result replaces the output and keeps the outcome shape', async () => {
    const out = await createExecutor({ env, state, truncate: () => 'cut' })(call('no_such_tool'))
    expect(out).toEqual({ output: 'cut' })
  })
})
}
