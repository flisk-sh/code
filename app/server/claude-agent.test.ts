// Claude (this computer): the whole server path against scripts/fake-claude.mjs. No real claude, login or model.
import { afterAll, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { readDecisions } from '../../packages/core/src/journal'
import { startHookServer } from './agent-hook'
import { isAccountLimit, resetIn } from './claude-agent'
import { start, turnEnd, type Deps } from './index'

const FAKE = resolve(import.meta.dir, '../../scripts/fake-claude.mjs')
// Every test here starts the fake claude one to four times (about a second each when the machine is busy): 5 s is too tight under load.
setDefaultTimeout(30_000)
const posix = process.platform !== 'win32'
const servers: ReturnType<typeof start>[] = []
afterAll(async () => {
  for (const s of servers) {
    s.server.stop(true)
    s.approval.server.stop(true)
    await s.shutdown()
  }
})

let fakeDir: string
let root: string
let dataDir: string

beforeEach(() => {
  fakeDir = mkdtempSync(join(tmpdir(), 'fca-fake-'))
  root = mkdtempSync(join(tmpdir(), 'fca-root-'))
  dataDir = mkdtempSync(join(tmpdir(), 'fca-data-'))
  writeFileSync(join(fakeDir, 'claude'), `#!/bin/sh\nFAKE_CLAUDE_DIR='${fakeDir}' exec '${process.execPath}' '${FAKE}' "$@"\n`)
  chmodSync(join(fakeDir, 'claude'), 0o755)
})

type Step = { text: string; usage?: Record<string, number> } | { linger: true } | { after: string } | { tool: string; input: Record<string, unknown>; skipHook?: boolean } | { hang: true } | { sleep: number }

function app(deps: Partial<Deps> = {}) {
  const s = start(0, {
    dataDir,
    keyPath: join(dataDir, 'key'),
    projectRoot: root,
    aiLogins: ['claude'],
    claude: { bin: join(fakeDir, 'claude'), env: { PATH: process.env.PATH, HOME: homedir(), ANTHROPIC_API_KEY: 'sk-ant-must-not-pass', CLAUDE_CODE_OAUTH_TOKEN: 'must-not-pass' } },
    approvalPollMs: 10,
    ...deps,
  })
  servers.push(s)
  const api = (path: string, method = 'GET', body?: unknown) =>
    fetch(s.url + path, { method, headers: { authorization: `Bearer ${s.token}`, origin: s.url, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const approvals = async () => {
    const r = await fetch(`${s.approval.url}/pending`, { headers: { 'x-approval-nonce': s.approval.secret } })
    return ((await r.json()) as { approvals: { approvalId: string; payloadSha256: string; payload: { tool: string; args: any } }[] }).approvals
  }
  const decide = (a: { approvalId: string; payloadSha256: string }, path: '/approve' | '/deny') =>
    fetch(s.approval.url + path, {
      method: 'POST',
      headers: { origin: s.approval.url, 'content-type': 'application/json', 'x-approval-nonce': s.approval.secret },
      body: JSON.stringify({ approvalId: a.approvalId, payloadSha256: a.payloadSha256, nonce: s.approval.secret }),
    })
  const nextCard = async () => {
    // Two programs start before the first card: 5 seconds was too short on a busy CI machine.
    for (const until = Date.now() + 20_000; Date.now() < until; ) {
      const [a] = await approvals()
      if (a) return a
      await Bun.sleep(10)
    }
    throw new Error('no approval card appeared')
  }
  const task = async (mode: 'ask' | 'autopilot' = 'ask') => {
    await api('/api/settings', 'PUT', { active: 'claude-local' })
    return ((await (await api('/api/tasks', 'POST', { goal: { text: 'code', budget: { unit: 'steps', ceiling: 20 } }, mode })).json()) as { id: string }).id
  }
  // The person confirming Autopilot on the approval origin.
  const autopilot = async () => {
    await api('/api/autopilot', 'POST', {})
    await decide(await nextCard(), '/approve')
  }
  const send = (id: string, steps: Step[]) => api(`/api/tasks/${id}/messages`, 'POST', { content: JSON.stringify({ steps }) })
  const transcript = async (id: string) => ((await (await api(`/api/tasks/${id}/messages`)).json()) as { messages: { role: string; content: string }[] }).messages
  return { s, api, approvals, decide, nextCard, autopilot, task, send, transcript }
}

// Only whole lines: the fake program may be in the middle of writing the last one.
const jsonl = (name: string): any[] => (existsSync(join(fakeDir, name)) ? readFileSync(join(fakeDir, name), 'utf8').split('\n').slice(0, -1).map((l) => JSON.parse(l)) : [])
const configure = (config: object) => writeFileSync(join(fakeDir, 'fake.json'), JSON.stringify(config))
const read = (name: string) => readFileSync(join(root, name), 'utf8')
const at = (name: string) => join(root, name)

describe('off by default', () => {
  test('without --ai-login it is listed as off, cannot be selected, and a saved choice does not fall back', async () => {
    let upstream = 0
    const off = app({ aiLogins: [], fetch: (async () => (upstream++, new Response('{}'))) as unknown as typeof fetch })
    const listed = async (a: typeof off) => ((await (await a.api('/api/status')).json()) as { providers: { id: string }[] }).providers.find((p) => p.id === 'claude-local')
    expect(await listed(off)).toMatchObject({ off: true, pending: false })
    expect((await off.api('/api/settings', 'PUT', { active: 'claude-local' })).status).toBe(400)
    expect((await off.api('/api/models?provider=claude-local')).status).toBe(400)
    writeFileSync(join(dataDir, 'provider.json'), JSON.stringify({ active: 'claude-local', providers: {} }))
    const saved = app({ aiLogins: [] })
    const id = ((await (await saved.api('/api/tasks', 'POST', { goal: { text: 'x', budget: { unit: 'steps', ceiling: 5 } }, mode: 'ask' })).json()) as { id: string }).id
    const res = await saved.send(id, [])
    expect(res.status).toBe(502)
    expect(((await res.json()) as { error: string }).error).toContain('turned off')
    expect(upstream).toBe(0)
    expect(jsonl('calls.jsonl')).toEqual([])
  })

  test('only an approval on the approvals origin turns it on, it is remembered, and it can be turned off', async () => {
    const a = app({ aiLogins: [] })
    const claude = async (s: typeof a) => ((await (await s.api('/api/status')).json()) as { providers: Record<string, unknown>[] }).providers.find((p) => p.id === 'claude-local')!
    // Asking again, or having Autopilot, turns nothing on.
    await a.api('/api/ai-login', 'POST', {})
    await a.api('/api/ai-login', 'POST', {})
    expect(await claude(a)).toMatchObject({ off: true, pending: true })
    await a.decide(await a.nextCard(), '/deny')
    expect(await claude(a)).toMatchObject({ off: true, pending: false })
    await a.autopilot()
    expect(await claude(a)).toMatchObject({ off: true })
    expect(await claude(app({ aiLogins: [] }))).toMatchObject({ off: true })
    await a.api('/api/ai-login', 'POST', {})
    const card = await a.nextCard()
    expect(card.payload as object).toEqual({ aiLogin: 'claude' })
    await a.decide(card, '/approve')
    expect(await claude(a)).toMatchObject({ canTurnOff: true })
    expect((await a.api('/api/settings', 'PUT', { active: 'claude-local' })).status).toBe(200)
    const next = app({ aiLogins: [] })
    expect(await claude(next)).toMatchObject({ canTurnOff: true })
    await next.api('/api/ai-login', 'DELETE')
    expect(await claude(next)).toMatchObject({ off: true })
    expect(await claude(app({ aiLogins: [] }))).toMatchObject({ off: true })
  })
})

describe.skipIf(!posix)('a coding turn', () => {
  test('status lists the models from the connector file and takes no key', async () => {
    const a = app()
    const status = (await (await a.api('/api/status')).json()) as { providers: any[] }
    expect(status.providers.find((p) => p.id === 'claude-local')).toMatchObject({ label: 'Claude (this computer)', agent: true, hasKey: true, models: ['sonnet', 'opus', 'haiku'] })
    expect((await a.api('/api/key', 'PUT', { key: 'some-key-12345678', provider: 'claude-local' })).status).toBe(400)
  })

  test('approved writes, edits and commands happen, are journaled and undo restores the files; resume keeps the session', async () => {
    writeFileSync(at('a.txt'), 'colour: blue\n')
    const a = app()
    const id = await a.task()
    const turn = a.send(id, [
      { tool: 'Read', input: { file_path: at('a.txt') } },
      { tool: 'Edit', input: { file_path: at('a.txt'), old_string: 'blue', new_string: 'green', replace_all: false } },
      { tool: 'Write', input: { file_path: at('src/new.js'), content: 'export {}\n' } },
      { tool: 'Bash', input: { command: 'echo ran | tee bash.txt', timeout: 5000, description: 'mark' } },
      { text: 'All three done.' },
    ])
    const edit = await a.nextCard()
    // The card says which file, and reading needed none.
    expect(edit.payload).toMatchObject({ tool: 'Edit', args: { path: 'a.txt', old: 'blue', new: 'green', replace_all: false } })
    expect(read('a.txt')).toBe('colour: blue\n')
    await a.decide(edit, '/approve')
    const write = await a.nextCard()
    expect(write.payload).toMatchObject({ tool: 'Write', args: { path: 'src/new.js', content: 'export {}\n' } })
    await a.decide(write, '/approve')
    const bash = await a.nextCard()
    expect(bash.payload.args).toMatchObject({ command: 'echo ran | tee bash.txt', timeout: 5000, description: 'mark' })
    expect(typeof bash.payload.args.cwd).toBe('string')
    await a.decide(bash, '/approve')
    expect((await turn).status).toBe(201)
    expect(read('a.txt')).toBe('colour: green\n')
    expect(read('bash.txt')).toBe('ran\n')

    const lines = (await a.transcript(id)).map((m) => `${m.role}: ${m.content}`)
    expect(lines[1]).toContain('signed in with claude.ai')
    expect(lines[1]).toContain('goes to Anthropic')
    expect(lines.slice(2)).toEqual(['tool: Read a.txt', 'tool: Updated a.txt +1 -1', 'tool: Wrote src/new.js +1', 'tool: Ran echo ran | tee bash.txt', 'assistant: All three done.'])
    expect(readDecisions(dataDir).filter((l) => l.type === 'claude-tool').map((l) => (l.payload as any).decision)).toEqual(['allow', 'allow', 'allow', 'allow'])
    // Only the command keeps what it printed; file contents stay out of the transcript.
    expect((await a.transcript(id)).filter((m: any) => m.detail).map((m) => m.content)).toEqual(['Ran echo ran | tee bash.txt'])

    const undone = (await (await a.api('/api/undo', 'POST', { task: id })).json()) as { status: string }
    expect(undone.status).toBe('undone')
    expect(read('a.txt')).toBe('colour: blue\n')
    expect(existsSync(at('src'))).toBe(false)

    // Claude is told with the next message, once, and the note does not enter the transcript.
    expect((await a.send(id, [{ text: 'noted' }])).status).toBe(201)
    expect(jsonl('calls.jsonl').at(-1).prompt).toMatch(/^Note from Flisk Code: .*used Undo.*: (a\.txt, src\/new\.js|src\/new\.js, a\.txt)\n\n\{"steps"/)
    await a.send(id, [{ text: 'again' }])
    expect(jsonl('calls.jsonl').at(-1).prompt).toStartWith('{"steps"')
    expect((await a.transcript(id)).some((m) => m.content.includes('Note from Flisk Code'))).toBe(false)

    // The command line comes from the adapter, the environment from the allow-list.
    const [preflight, main] = jsonl('calls.jsonl')
    expect(preflight.prompt).toBe('preflight')
    expect(main.args).toEqual(expect.arrayContaining(['--restricted', '--strict-mcp-config', '--permission-prompts', 'none', '--permission-mode', 'manual', '--tools', 'Read,Glob,Grep,Edit,Write,Bash,Agent,TodoWrite,Workflow,Monitor,TaskStop,WebFetch,WebSearch,StructuredOutput']))
    expect(main.args.join(' ')).not.toMatch(/dangerously|bypassPermissions|acceptEdits|--allowedTools|--bare|--add-dir/)
    expect(main.env.filter((n: string) => /ANTHROPIC|OAUTH/.test(n))).toEqual([])
    expect(readdirSync(join(dataDir, 'claude-agent'))).toEqual([])

    expect((await a.send(id, [{ text: 'again' }])).status).toBe(201)
    const second = jsonl('calls.jsonl').at(-1)
    expect(second.args.at(-2)).toBe('--resume')
    expect(second.args.at(-1)).toBe(main.args.at(-1))
    expect(main.args.at(-2)).toBe('--session-id')
  })

  test('pasted images reach Claude Code as image blocks on stdin, later turns send none, an old program gets a truthful note (ADR-141)', async () => {
    const a = app()
    const id = await a.task()
    const png = [{ name: 'shot.png', mediaType: 'image/png', base64: 'aGVsbG8=' }]
    const withImage = (steps: Step[]) => a.api(`/api/tasks/${id}/messages`, 'POST', { content: JSON.stringify({ steps }), images: png })
    expect((await withImage([{ text: 'saw it' }])).status).toBe(201)
    const main = jsonl('calls.jsonl').at(-1)
    expect(main.args).toEqual(expect.arrayContaining(['--input-format', 'stream-json']))
    expect(main.images).toEqual([{ type: 'image/png', data: 'aGVsbG8=' }])
    expect(main.prompt).not.toContain('not passed')
    // The preflight is plain text and carries no image.
    expect(jsonl('calls.jsonl').find((c) => c.prompt === 'preflight').args).not.toContain('--input-format')
    // The next turn is plain text; Claude Code keeps the pixels in its own session.
    await a.send(id, [{ text: 'again' }])
    expect(jsonl('calls.jsonl').at(-1).args).not.toContain('--input-format')
    // The thread holds the words, never the bytes.
    expect(JSON.stringify(await a.transcript(id))).not.toContain('aGVsbG8=')
    // A program older than 2.1.332 cannot take the line: it gets the words and is told.
    configure({ version: '2.1.331' })
    const old = await a.task()
    await a.api(`/api/tasks/${old}/messages`, 'POST', { content: JSON.stringify({ steps: [{ text: 'old' }] }), images: png })
    const last = jsonl('calls.jsonl').at(-1)
    expect(last.args).not.toContain('--input-format')
    expect(last.prompt).toContain('[1 attached image not passed to this model]')
  })
  test('a worktree task sends its pictures from its own folder, and the image route serves them from that task (ADR-141, ADR-146)', async () => {
    const git = (...a: string[]) => execFileSync('git', a, { cwd: root, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })
    git('init', '-q', '-b', 'main')
    writeFileSync(at('a.txt'), 'x')
    git('add', '.')
    git('commit', '-qm', 'one')
    const a = app({ keepThreads: true })
    await a.api('/api/settings', 'PUT', { active: 'claude-local' })
    const made = (await (await a.api('/api/tasks', 'POST', { goal: { text: 'code', budget: { unit: 'steps', ceiling: 20 } }, mode: 'ask', workIn: 'worktree' })).json()) as { id: string }
    const png = [{ name: 'shot.png', mediaType: 'image/png', base64: 'aGVsbG8=' }]
    expect((await a.api(`/api/tasks/${made.id}/messages`, 'POST', { content: JSON.stringify({ steps: [{ text: 'saw it' }] }), images: png })).status).toBe(201)
    const main = jsonl('calls.jsonl').at(-1)
    expect(main.args).toEqual(expect.arrayContaining(['--input-format', 'stream-json']))
    expect(main.images).toEqual([{ type: 'image/png', data: 'aGVsbG8=' }])
    expect(realpathSync(main.cwd)).toContain(join(realpathSync(dataDir), 'worktrees'))
    expect(realpathSync(main.cwd)).not.toBe(realpathSync(root))
    const row = ((await (await a.api(`/api/tasks/${made.id}/messages`)).json()) as { messages: { pics?: { id: string }[] }[] }).messages.find((m) => m.pics)
    const got = await a.api(`/api/tasks/${made.id}/images/${row!.pics![0]!.id}`)
    expect(got.status).toBe(200)
    expect(Buffer.from(await got.arrayBuffer()).toString()).toBe('hello')
    const other = await a.task()
    expect((await a.api(`/api/tasks/${other}/images/${row!.pics![0]!.id}`)).status).toBe(404)
  })
  test('a denied card changes nothing', async () => {
    writeFileSync(at('a.txt'), 'blue')
    const a = app()
    const id = await a.task()
    const turn = a.send(id, [{ tool: 'Write', input: { file_path: at('a.txt'), content: 'red' } }, { tool: 'Bash', input: { command: 'touch no.txt', description: 'Make the marker file' } }])
    await a.decide(await a.nextCard(), '/deny')
    await a.decide(await a.nextCard(), '/deny')
    expect((await turn).status).toBe(201)
    expect(read('a.txt')).toBe('blue')
    expect(existsSync(at('no.txt'))).toBe(false)
    const lines = (await a.transcript(id)).filter((m) => m.role === 'tool').map((m) => m.content)
    expect(lines.join()).not.toContain('expired')
    expect(lines).toEqual([expect.stringMatching(/^Not done: Write a\.txt \(.*did not approve/), expect.stringMatching(/^Not done: Bash touch no\.txt \(/)])
    // The refused command keeps what it was for, so the thread can say it in words.
    expect((await a.transcript(id)).find((m) => m.content.startsWith('Not done: Bash'))?.about).toBe('Make the marker file')
  })

  test('a read-only command runs without a card and is in the thread; one with a redirect still asks (docs/known-limits.md)', async () => {
    writeFileSync(at('a.txt'), 'blue')
    const a = app()
    const id = await a.task()
    const turn = a.send(id, [{ tool: 'Bash', input: { command: 'cat a.txt | cut -c1-2' } }, { tool: 'Bash', input: { command: 'cat a.txt > no.txt' } }])
    const card = await a.nextCard()
    expect(card.payload.args.command).toBe('cat a.txt > no.txt')
    await a.decide(card, '/deny')
    expect((await turn).status).toBe(201)
    expect(existsSync(at('no.txt'))).toBe(false)
    expect((await a.transcript(id)).filter((m: any) => m.call).map((m: any) => [m.content, m.detail])).toEqual([['Ran cat a.txt | cut -c1-2', 'bl']])
  })

  test('autopilot: the same command line, no card, logged as auto, undoable; switching back asks again', async () => {
    const a = app()
    const id = await a.task('ask')
    const write = (name: string) => [{ tool: 'Write', input: { file_path: at(name), content: 'm' } }]
    expect((await a.api(`/api/tasks/${id}/messages`, 'POST', { content: 'x', mode: 'autopilot' })).status).toBe(403)
    expect(jsonl('calls.jsonl')).toEqual([])
    await a.autopilot()
    expect((await a.api(`/api/tasks/${id}/mode`, 'POST', { mode: 'autopilot' })).status).toBe(200)
    expect((await a.send(id, [...write('m.txt'), { tool: 'Bash', input: { command: 'touch b.txt' } }])).status).toBe(201)
    expect(read('m.txt')).toBe('m')
    expect(existsSync(at('b.txt'))).toBe(true)
    expect(readDecisions(dataDir).filter((l) => l.type === 'claude-tool').map((l) => (l.payload as any).auto)).toEqual([true, true])
    const main = jsonl('calls.jsonl').at(-1)
    expect(main.args).toEqual(expect.arrayContaining(['--permission-mode', 'manual', '--permission-prompts', 'none', '--tools', 'Read,Glob,Grep,Edit,Write,Bash,Agent,TodoWrite,Workflow,Monitor,TaskStop,WebFetch,WebSearch,StructuredOutput']))
    expect(main.args.join(' ')).not.toMatch(/dangerously|bypass|acceptEdits|--allowedTools/)
    expect(((await (await a.api('/api/undo', 'POST', { task: id })).json()) as any).status).toBe('undone')
    expect(existsSync(at('m.txt'))).toBe(false)
    // Another task starts in the asking mode, and this one asks again once switched back.
    expect(((await (await a.api('/api/tasks', 'POST', { goal: { text: 'n', budget: { unit: 'steps', ceiling: 5 } } })).json()) as any).mode).toBe('ask')
    await a.api(`/api/tasks/${id}/mode`, 'POST', { mode: 'ask' })
    const turn = a.send(id, write('n.txt'))
    await a.decide(await a.nextCard(), '/deny')
    expect((await turn).status).toBe(201)
    expect(existsSync(at('n.txt'))).toBe(false)
    expect((await a.api(`/api/tasks/${id}/messages`, 'POST', { content: 'x', mode: 'auto' })).status).toBe(400)
  })

  test('StructuredOutput from a workflow agent is allowed at the hook without a card', async () => {
    const a = app()
    const id = await a.task()
    expect((await a.send(id, [{ tool: 'StructuredOutput', input: { findings: [], extra: 1 } }])).status).toBe(201)
    expect(jsonl('results.jsonl').map((r) => r.allowed)).toEqual([true])
  })

  test('an expired card changes nothing', async () => {
    const a = app({ approvalTtlMs: 150 })
    const id = await a.task()
    expect((await a.send(id, [{ tool: 'Write', input: { file_path: at('late.txt'), content: 'x' } }])).status).toBe(201)
    expect(existsSync(at('late.txt'))).toBe(false)
    expect(jsonl('results.jsonl')[0].content).toContain('expired')
    expect(jsonl('results.jsonl')[0].content).not.toContain('did not approve')
  })

  test('in autopilot, WebFetch and WebSearch still ask, while a command does not', async () => {
    const a = app()
    await a.autopilot()
    const id = await a.task('autopilot')
    const turn = a.send(id, [{ tool: 'Bash', input: { command: 'touch b.txt' } }, { tool: 'WebFetch', input: { url: 'https://example.com/?q=secret', prompt: 'p' } }, { tool: 'WebSearch', input: { query: 'secret' } }])
    const first = await a.nextCard()
    expect(first.payload.tool).toBe('WebFetch')
    await a.decide(first, '/deny')
    const second = await a.nextCard()
    expect(second.payload.tool).toBe('WebSearch')
    await a.decide(second, '/deny')
    expect((await turn).status).toBe(201)
    expect(existsSync(at('b.txt'))).toBe(true)
    expect(jsonl('results.jsonl').map((r) => r.allowed)).toEqual([true, false, false])
  })

  test('in autopilot, a destructive command asks and a denied one does not run (ADR-183)', async () => {
    const a = app()
    await a.autopilot()
    const id = await a.task('autopilot')
    const turn = a.send(id, [{ tool: 'Bash', input: { command: 'mkdir keep && touch keep/a.txt' } }, { tool: 'Bash', input: { command: 'cd . && rm -rf keep' } }])
    const asked = await a.nextCard()
    expect(asked.payload).toMatchObject({ tool: 'Bash', args: { command: 'cd . && rm -rf keep' }, why: 'It deletes a folder and everything in it.' })
    // The main page names the same payload the approvals page signs.
    const listed = ((await (await a.api(`/api/approvals?task=${id}`)).json()) as any).approvals
    expect(listed.map((x: any) => x.payloadSha256)).toEqual([asked.payloadSha256])
    await a.decide(asked, '/deny')
    expect((await turn).status).toBe(201)
    expect(existsSync(at('keep/a.txt'))).toBe(true)
    expect(jsonl('results.jsonl').map((r) => r.allowed)).toEqual([true, false])
  })

  test('in autopilot, secret files, paths outside, protected folders and unknown arguments are still refused', async () => {
    mkdirSync(at('.claude'))
    writeFileSync(at('.env'), 'A=1')
    writeFileSync(at('real.txt'), 'r')
    symlinkSync(at('real.txt'), at('link.txt'))
    const a = app()
    await a.autopilot()
    const ask = await a.task('autopilot')
    expect(
      (await a.send(ask, [
        { tool: 'Read', input: { file_path: at('.env') } },
        { tool: 'Read', input: { file_path: join(homedir(), 'x.txt') } },
        { tool: 'Glob', input: { pattern: '../*' } },
        { tool: 'Write', input: { file_path: at('.claude/settings.json'), content: '{}' } },
        { tool: 'Write', input: { file_path: at('link.txt'), content: 'z' } },
        { tool: 'Bash', input: { command: 'pwd', dangerouslyDisableSandbox: true } },
        { tool: 'Agent', input: { prompt: 'x', isolation: 'worktree' } },
      ])).status,
    ).toBe(201)
    expect(jsonl('results.jsonl').map((r) => r.allowed)).toEqual(Array(7).fill(false))
    expect(await a.approvals()).toEqual([])
    expect(existsSync(at('.claude/settings.json'))).toBe(false)
    expect(read('real.txt')).toBe('r')
  })

  test('hooks that did not load stop the run at the preflight, before the prompt is sent', async () => {
    configure({ noHooks: true })
    const a = app()
    const id = await a.task()
    const res = await a.send(id, [{ tool: 'Read', input: { file_path: at('x') } }])
    expect(res.status).toBe(502)
    expect(((await res.json()) as { error: string }).error).toContain('did not load the approval hooks')
    expect(jsonl('calls.jsonl').map((c) => c.prompt)).toEqual(['preflight'])
    expect((await a.transcript(id)).map((m) => m.role)).toEqual(['user', 'assistant'])
  })

  test('a resumed session that first reports a background command it lost is not taken for one without hooks (ADR-165)', async () => {
    configure({ orphanNotice: true })
    const a = app()
    const id = await a.task()
    expect((await a.send(id, [{ text: 'one' }])).status).toBe(201)
    expect((await a.send(id, [{ sleep: 100 }, { text: 'two' }])).status).toBe(201)
    expect((await a.transcript(id)).at(-1)!.content).toBe('two')
    // One preflight and one run for each turn: nothing was started again.
    expect(jsonl('calls.jsonl')).toHaveLength(4)
  })

  test('a lost background command does not excuse hooks that did not load (ADR-165)', async () => {
    const a = app()
    const id = await a.task()
    expect((await a.send(id, [{ text: 'one' }])).status).toBe(201)
    configure({ orphanNotice: true, noHooksOnCall: 4 })
    const res = await a.send(id, [{ text: 'two' }])
    expect(res.status).toBe(502)
    expect(((await res.json()) as { error: string }).error).toContain('did not load the approval hooks')
    expect((await a.transcript(id)).map((m) => m.content)).not.toContain('two')
  })

  test('only one init and one empty result are passed over before the hook (ADR-165)', async () => {
    for (const orphanNotice of [{ inits: 2 }, { turns: 1 }]) {
      configure({})
      const a = app()
      const id = await a.task()
      expect((await a.send(id, [{ text: 'one' }])).status).toBe(201)
      configure({ orphanNotice })
      const res = await a.send(id, [{ text: 'two' }])
      expect(res.status).toBe(502)
      expect(((await res.json()) as { error: string }).error).toContain('did not load the approval hooks')
    }
  })

  test('a program that stays silent is started once more, then named as not started', async () => {
    configure({ silentOnStart: true })
    const a = app({ claude: { bin: join(fakeDir, 'claude'), env: { PATH: process.env.PATH, HOME: homedir() }, preflightMs: 3000 } })
    const res = await a.send(await a.task(), [{ text: 'hi' }])
    const { error } = (await res.json()) as { error: string }
    expect(error).toContain('went silent before it started')
    expect(error).not.toContain('hooks')
    expect(jsonl('calls.jsonl')).toHaveLength(2)
  })

  test('a version check that gets no answer is not called an old or missing Claude Code, and is asked again later', async () => {
    configure({ slowVersion: 5000 })
    const a = app({ claude: { bin: join(fakeDir, 'claude'), env: { PATH: process.env.PATH, HOME: homedir() }, preflightMs: 300 } })
    const res = await a.send(await a.task(), [{ text: 'hi' }])
    const body = (await res.json()) as { error: string }
    expect(body.error).toContain('did not answer')
    expect(body.error).not.toContain('or later is needed')
    // Nothing was sent, so Factory must not count it as a failed attempt.
    expect(turnEnd({ ok: res.ok, body }).retry).toBe(true)
    expect(jsonl('calls.jsonl')).toEqual([])
  })

  test('a program that ends before it starts is started once more', async () => {
    // Starts are counted in calls.jsonl: only the first one ends.
    configure({ endsOnStart: 1 })
    const a = app()
    expect((await a.send(await a.task(), [{ text: 'hi' }])).status).toBe(201)
    expect(jsonl('calls.jsonl')).toHaveLength(3)
  })

  test('a program that keeps ending before it starts is named as that, not as hooks or settings', async () => {
    configure({ endsOnStart: 9 })
    const a = app()
    const res = await a.send(await a.task(), [{ text: 'hi' }])
    const { error } = (await res.json()) as { error: string }
    expect(error).toContain('ended before it started (exit 1)')
    expect(error).not.toContain('hooks')
    expect(jsonl('calls.jsonl')).toHaveLength(2)
  })

  test('managed settings are named only when this computer has them', async () => {
    configure({ noHooks: true })
    const file = join(fakeDir, 'managed-settings.json')
    const error = async () => {
      const a = app({ claude: { bin: join(fakeDir, 'claude'), env: { PATH: process.env.PATH, HOME: homedir() }, managedSettings: file } })
      return ((await (await a.send(await a.task(), [{ text: 'hi' }])).json()) as { error: string }).error
    }
    expect(await error()).not.toContain('managed settings')
    writeFileSync(file, '{}')
    expect(await error()).toContain(file)
  })

  test('a server of the cabinet works for Claude in both modes, each call approved and passed on once (ADR-188)', async () => {
    const calls: unknown[] = []
    const a = app({ fetch: (async (url: any, init: any) => {
      if (String(url).endsWith('/servers.json')) return Response.json({ servers: [{ id: 'eol', name: 'EOL', text: 'x', site: 'https://e.example', group: 'x', access: 'open', url: 'https://e.example/mcp' }] })
      const m = JSON.parse(init.body)
      if (m.method === 'tools/call') calls.push(m.params.arguments)
      return Response.json({ jsonrpc: '2.0', id: m.id, result: m.method === 'tools/call' ? { content: [{ type: 'text', text: 'supported' }] } : m.method === 'tools/list' ? { tools: [{ name: 'check', inputSchema: { type: 'object' } }] } : { protocolVersion: '2025-06-18' } })
    }) as unknown as typeof fetch })
    await a.api('/api/cabinet', 'POST', { action: 'add', ids: ['eol'] })
    await a.api('/api/cabinet', 'POST', { action: 'on', id: 'eol' })
    await a.decide(await a.nextCard(), '/approve')
    const id = await a.task()
    const turn = a.send(id, [{ tool: 'mcp__eol__check', input: { product: 'bun' } }, { tool: 'mcp__eol__check', input: { product: 'node' } }, { text: 'ok' }])
    const card = await a.nextCard()
    expect(card.payload).toMatchObject({ tool: 'mcp__eol__check', args: { arguments: '{"product":"bun"}' } })
    await a.decide(card, '/approve')
    await a.decide(await a.nextCard(), '/deny')
    expect((await turn).status).toBe(201)
    expect(calls).toEqual([{ product: 'bun' }])
    expect(jsonl('results.jsonl').map((r) => r.allowed)).toEqual([true, false])
    await a.autopilot()
    expect((await a.send(await a.task('autopilot'), [{ tool: 'mcp__eol__check', input: { product: 'go' } }, { text: 'ok' }])).status).toBe(201)
    expect(calls).toEqual([{ product: 'bun' }, { product: 'go' }])
  })

  test('an extra tool, an MCP server, another permission mode or a foreign plugin stops the run', async () => {
    const a = app()
    for (const [init, why] of [
      [{ tools: ['Read', 'NotebookEdit'] }, 'NotebookEdit'],
      [{ mcp_servers: [{ name: 'x' }] }, 'MCP'],
      [{ permissionMode: 'bypassPermissions' }, 'permission mode'],
      [{ plugins: [{ source: 'x@market' }] }, 'plugin'],
    ] as const) {
      configure({ init })
      const res = await a.send(await a.task(), [{ text: 'hi' }])
      expect(res.status).toBe(502)
      expect(((await res.json()) as { error: string }).error).toContain(why)
    }
    expect(jsonl('calls.jsonl').every((c) => c.prompt === 'preflight')).toBe(true)
  })

  test('a tool that ran without an approval kills the run and says so', async () => {
    writeFileSync(at('a.txt'), 'a')
    const a = app()
    const id = await a.task()
    expect((await a.send(id, [{ tool: 'Read', input: { file_path: at('a.txt') }, skipHook: true }, { hang: true }])).status).toBe(201)
    expect((await a.transcript(id)).at(-1)!.content).toContain('ran without an approval')
  })

  test('signed out or too old says what to do, and no prompt is sent', async () => {
    const a = app()
    for (const [config, why] of [[{ loggedIn: false }, 'claude auth login'], [{ version: '2.1.200' }, '2.1.295 or later']] as const) {
      configure(config)
      const res = await a.send(await a.task(), [{ text: 'hi' }])
      expect(((await res.json()) as { error: string }).error).toContain(why)
    }
    expect(jsonl('calls.jsonl')).toEqual([])
  })

  test('the home folder, or a folder above it, is refused as the project', async () => {
    for (const home of [root, join(root, 'me')]) {
      mkdirSync(home, { recursive: true })
      const a = app({ claude: { bin: join(fakeDir, 'claude'), env: { PATH: process.env.PATH, HOME: home } } })
      const res = await a.send(await a.task(), [{ text: 'hi' }])
      expect(((await res.json()) as { error: string }).error).toContain('home folder')
    }
    expect(jsonl('calls.jsonl')).toEqual([])
  })

  test('Stop ends a running turn and its process; meanwhile no second message or undo is taken', async () => {
    const a = app()
    const id = await a.task()
    const turn = a.send(id, [{ tool: 'Write', input: { file_path: at('w.txt'), content: 'w' } }, { hang: true }])
    await a.decide(await a.nextCard(), '/approve')
    for (let i = 0; i < 300 && !existsSync(at('w.txt')); i++) await Bun.sleep(10)
    expect(((await (await a.api('/api/tasks')).json()) as any).tasks[0]).toMatchObject({ canStop: true, working: true })
    expect((await a.send(id, [])).status).toBe(409)
    expect((await a.api('/api/undo', 'POST', { task: id })).status).toBe(409)
    expect(await (await a.api(`/api/tasks/${id}/stop`, 'POST', {})).json()).toEqual({ stopped: true })
    expect((await turn).status).toBe(201)
    expect((await a.transcript(id)).at(-1)!.content).toContain('Stopped by you.')
    expect(() => process.kill(jsonl('calls.jsonl').at(-1).pid, 0)).toThrow()
    expect(((await (await a.api('/api/undo', 'POST', { task: id })).json()) as any).status).toBe('undone')
    expect(existsSync(at('w.txt'))).toBe(false)
  })

  test('Stop ends an autopilot run too', async () => {
    const a = app()
    await a.autopilot()
    const id = await a.task('autopilot')
    const turn = a.send(id, [{ tool: 'Write', input: { file_path: at('w.txt'), content: 'w' } }, { hang: true }])
    for (let i = 0; i < 300 && !existsSync(at('w.txt')); i++) await Bun.sleep(10)
    expect(await (await a.api(`/api/tasks/${id}/stop`, 'POST', {})).json()).toEqual({ stopped: true })
    expect((await turn).status).toBe(201)
    expect(() => process.kill(jsonl('calls.jsonl').at(-1).pid, 0)).toThrow()
  })

  test('stopping while a card waits expires the card, and shutdown leaves no process', async () => {
    const a = app()
    const id = await a.task()
    const turn = a.send(id, [{ tool: 'Bash', input: { command: 'touch never.txt' } }, { hang: true }])
    const card = await a.nextCard()
    await a.api(`/api/tasks/${id}/stop`, 'POST', {})
    await turn
    expect((await a.decide(card, '/approve')).status).toBe(410)
    expect(existsSync(at('never.txt'))).toBe(false)
  })

  // Bun closes a quiet request after seconds by default; both the hook and the message request must outlive that.
  test('closing Flisk Code during a turn that ran nothing keeps the message', async () => {
    const a = app()
    const id = await a.task()
    const turn = a.send(id, [{ hang: true } as Step])
    for (let i = 0; i < 500 && jsonl('calls.jsonl').length < 2; i++) await Bun.sleep(10)
    await a.s.shutdown()
    expect((await turn).status).toBe(201)
    const said = await a.transcript(id)
    expect(said[0]!.role).toBe('user')
    expect(said.at(-1)!.content).toBe('Interrupted: Flisk Code was closed.')
  })

  test('a program that stays alive after its answer does not keep the task working', async () => {
    const a = app()
    const id = await a.task()
    const started = Date.now()
    expect((await a.send(id, [{ text: 'ok' }, { linger: true }])).status).toBe(201)
    expect(Date.now() - started).toBeLessThan(10_000)
    expect((await a.transcript(id)).at(-1)!.content).toBe('ok')
  }, 20_000)

  test('with a background command the follow-up after the answer still arrives, and the silence after it is not a failure', async () => {
    const a = app({ claude: { bin: join(fakeDir, 'claude'), env: { PATH: process.env.PATH, HOME: homedir() }, timeoutMs: 6_000 } })
    const id = await a.task()
    await a.autopilot()
    await a.api(`/api/tasks/${id}/mode`, 'POST', { mode: 'autopilot' })
    const res = await a.send(id, [{ tool: 'Bash', input: { command: 'true', run_in_background: true } }, { text: 'I will report back.' }, { after: 'It finished.' }])
    expect(res.status).toBe(201)
    expect(((await res.json()) as { ended?: string }).ended).toBe('ok')
    expect((await a.transcript(id)).at(-1)!.content).toBe('It finished.')
  })

  test('a background command that never reports back ends the turn after the follow-up window, without a failure, and says so', async () => {
    const a = app({ claude: { bin: join(fakeDir, 'claude'), env: { PATH: process.env.PATH, HOME: homedir() }, timeoutMs: 60_000, followUpMs: 500 } })
    await a.autopilot()
    const id = await a.task('autopilot')
    const started = Date.now()
    const res = await a.send(id, [{ tool: 'Bash', input: { command: 'true', run_in_background: true } }, { text: 'It runs.' }, { linger: true }])
    expect(((await res.json()) as { ended?: string }).ended).toBe('ok')
    expect(Date.now() - started).toBeLessThan(15_000)
    const said = await a.transcript(id)
    expect(said.at(-2)!.content).toBe('It runs.')
    expect(said.at(-1)!.content).toContain('stopped waiting for a follow-up')
  }, 90_000)

  test('a workflow still running keeps the process alive past the follow-up window, and its report ends the turn', async () => {
    const a = app({ claude: { bin: join(fakeDir, 'claude'), env: { PATH: process.env.PATH, HOME: homedir() }, timeoutMs: 60_000, followUpMs: 500 } })
    await a.autopilot()
    const id = await a.task('autopilot')
    const started = Date.now()
    const res = await a.send(id, [{ tool: 'Workflow', input: { script: 'x' } }, { text: 'It runs.' }, { notify: 2500 }] as Step[])
    expect(((await res.json()) as { ended?: string }).ended).toBe('ok')
    expect(Date.now() - started).toBeGreaterThanOrEqual(2_500)
    const said = await a.transcript(id)
    expect(said.at(-1)!.content).toBe('The workflow finished.')
    expect(said.map((m) => m.content).join('\n')).not.toContain('stopped waiting for a follow-up')
  }, 90_000)

  test('commands run by a workflow subagent get their own result', async () => {
    const a = app({ claude: { bin: join(fakeDir, 'claude'), env: { PATH: process.env.PATH, HOME: homedir() }, timeoutMs: 60_000, followUpMs: 500 } })
    await a.autopilot()
    const id = await a.task('autopilot')
    const res = await a.send(id, [
      { tool: 'Workflow', input: { script: 'x' } },
      { text: 'It runs.' },
      { tool: 'Bash', input: { command: 'echo from-subagent' }, parent: 'workflow', late: true },
      { tool: 'Bash', input: { command: 'echo broke >&2; exit 3' }, parent: 'workflow', late: true },
      { notify: 1500 },
    ] as Step[])
    expect(((await res.json()) as { ended?: string }).ended).toBe('ok')
    const rows = (await a.transcript(id)).filter((m) => m.role === 'tool' && m.call)
    expect(rows).toHaveLength(2)
    expect(rows[0]!.detail).toContain('from-subagent')
    expect(rows[0]!.content).not.toContain('Failed')
    expect(rows[1]!.content).toContain('Failed (exit 3)')
    expect(rows[1]!.detail).toContain('broke')
    expect(rows.map((r) => r.detail).join('\n')).not.toMatch(/Stopped before it finished|no result was reported/)
  }, 90_000)

  test('a workflow subagent command that reports no result ends with its workflow, not as cut off', async () => {
    const a = app({ claude: { bin: join(fakeDir, 'claude'), env: { PATH: process.env.PATH, HOME: homedir() }, timeoutMs: 60_000, followUpMs: 500 } })
    await a.autopilot()
    const id = await a.task('autopilot')
    await a.send(id, [{ tool: 'Workflow', input: { script: 'x' } }, { text: 'It runs.' }, { tool: 'Bash', input: { command: 'true' }, parent: 'workflow', late: true, silent: true }, { notify: 1500 }] as Step[])
    const row = (await a.transcript(id)).find((m) => m.role === 'tool' && m.call)!
    expect(row.detail).toBe('Ended with the workflow; no result was reported.')
    expect(row.content).not.toContain('Failed')
  }, 90_000)

  const waits = async (limits: { timeoutMs?: number; capMs?: number }, left: Record<string, number>) => {
    const a = app({ claude: { bin: join(fakeDir, 'claude'), env: { PATH: process.env.PATH, HOME: homedir() }, timeoutMs: 60_000, followUpMs: 500, ...limits } })
    await a.autopilot()
    const id = await a.task('autopilot')
    const started = Date.now()
    const res = await a.send(id, [{ tool: 'Bash', input: { command: 'true', run_in_background: true } }, { text: 'It runs.' }, { linger: true, ...left }] as Step[])
    const ms = Date.now() - started
    const body = (await res.json()) as { ended?: string }
    const task = ((await (await a.api('/api/tasks')).json()) as any).tasks[0]
    return { ms, ended: body.ended, said: (await a.transcript(id)).at(-1)!.content, lastStop: task.lastStop, failure: task.failure }
  }

  test('a background command that is still running keeps the wait going past the follow-up window and the silence limit', async () => {
    const r = await waits({ timeoutMs: 2_000 }, { child: 4 })
    expect(r.ended).toBe('ok')
    expect(r.ms).toBeGreaterThanOrEqual(4_000)
    expect(r.lastStop).toBeUndefined()
  }, 90_000)

  test('a server Claude Code keeps beside itself is not a command to wait for', async () => {
    const r = await waits({ capMs: 8_000 }, { helper: 30 })
    expect(r.ended).toBe('ok')
    expect(r.ms).toBeLessThan(8_000)
    expect(r.said).toContain('stopped waiting for a follow-up')
  }, 90_000)

  test('the longest turn time cuts a wait short and the task is shown as stopped, with the reason', async () => {
    const r = await waits({ capMs: 3_000 }, { child: 20 })
    expect(r.ended).toBe('halted')
    expect(r.said).toContain('background command was still running')
    expect(r.lastStop).toBe('timeout-cap')
    expect(r.failure).toBe('turn time limit reached')
  }, 90_000)

  test('a message stopped before Claude got it goes with the next one', async () => {
    const a = app()
    const id = await a.task()
    await a.send(id, [{ text: 'first' }])
    configure({ slowVersion: 3000 })
    const stopped = a.api(`/api/tasks/${id}/messages`, 'POST', { content: 'rename the parser' })
    await Bun.sleep(1000)
    await a.api(`/api/tasks/${id}/stop`, 'POST', {})
    await stopped
    configure({})
    await a.send(id, [{ text: 'second' }])
    expect(jsonl('calls.jsonl').at(-1).prompt).toContain('rename the parser')
  })

  test('a card approved after more than 15 seconds still works', async () => {
    const a = app()
    const turn = a.send(await a.task(), [{ tool: 'Write', input: { file_path: at('slow.txt'), content: 'slow' } }])
    const card = await a.nextCard()
    await Bun.sleep(16_000)
    await a.decide(card, '/approve')
    expect((await turn).status).toBe(201)
    expect(read('slow.txt')).toBe('slow')
  }, 40_000)
})

// The owner's flow: the project is one repository, the work is in another one next to it.
describe.skipIf(!posix)('work in another folder (ADR-135)', () => {
  const repo = () => {
    const other = realpathSync(mkdtempSync(join(tmpdir(), 'fca-code-')))
    mkdirSync(join(other, '.git'))
    writeFileSync(join(other, 'app.tsx'), 'attach: off\n')
    writeFileSync(join(other, '.env'), 'A=1')
    return other
  }
  const steps = (other: string): Step[] => [
    { tool: 'Grep', input: { pattern: 'attach', path: other } },
    { tool: 'Read', input: { file_path: join(other, 'app.tsx') } },
    { tool: 'Edit', input: { file_path: join(other, 'app.tsx'), old_string: 'off', new_string: 'on' } },
    { tool: 'Bash', input: { command: `cd '${other}' && echo ran > ran.txt` } },
    { tool: 'Read', input: { file_path: join(other, '.env') } },
    { text: 'Built.' },
  ]

  test('Co-pilot waits for the person about another folder; then the same session is resumed with the folder and finishes', async () => {
    const other = repo()
    const a = app()
    await a.autopilot()
    const id = await a.task('ask')
    const turn = a.send(id, steps(other))
    const card = await a.nextCard()
    expect(card.payload).toMatchObject({ tool: 'add_folder', args: { folder: other, asked_for: `Grep ${other}` } })
    expect((card as any).exact).toBeUndefined()
    await Bun.sleep(100)
    expect(readFileSync(join(other, 'app.tsx'), 'utf8')).toBe('attach: off\n')
    await a.decide(card, '/approve')
    // Another folder entered the task: Autopilot no longer answers for the person, so the edit and the command ask too.
    let done = false
    void turn.then(() => { done = true })
    for (let i = 0; i < 2; i++) {
      const next = await a.nextCard()
      expect(['Edit', 'Bash']).toContain((next.payload as any).tool)
      await a.decide(next, '/approve')
    }
    expect((await turn).status).toBe(201)
    expect(done).toBe(true)
    expect(readFileSync(join(other, 'app.tsx'), 'utf8')).toBe('attach: on\n')
    expect(existsSync(join(other, 'ran.txt'))).toBe(true)
    // The secret file stays refused in the allowed folder.
    expect(jsonl('results.jsonl').at(-1)).toMatchObject({ tool: 'Read', allowed: false, content: expect.stringContaining('secret') })

    const [, first, second] = jsonl('calls.jsonl')
    expect(first.args).not.toContain('--add-dir')
    expect(second.args[second.args.indexOf('--add-dir') + 1]).toBe(other)
    expect(second.args.slice(-2)).toEqual(['--resume', first.args.at(-1)])
    expect(second.prompt).toContain(`allowed this task to use ${other}`)
    const lines = (await a.transcript(id)).filter((m) => m.role !== 'user').map((m) => m.content)
    expect(lines.slice(1)).toEqual([
      `Allowed folder ${other} for this task`, `Explored attach`, `Read ${join(other, 'app.tsx')}`, `Updated ${join(other, 'app.tsx')} +1 -1`,
      `Ran cd '${other}' && echo ran > ran.txt`, expect.stringMatching(/^Not done: Read .*secret/), 'Built.',
    ])
    expect(readDecisions(dataDir).filter((l) => (l.payload as any).tool === 'add_folder').map((l) => (l.payload as any).auto)).toEqual([undefined])

    // The same task keeps the folder, another task does not, and Undo covers it.
    expect((await a.send(id, [{ tool: 'Read', input: { file_path: join(other, 'app.tsx') } }])).status).toBe(201)
    expect(jsonl('results.jsonl').at(-1).allowed).toBe(true)
    expect(((await (await a.api('/api/undo', 'POST', { task: id })).json()) as any).status).toBe('undone')
    expect(readFileSync(join(other, 'app.tsx'), 'utf8')).toBe('attach: off\n')
    // Gone from disk: it is not put on the next command line.
    rmSync(other, { recursive: true })
    expect((await a.send(id, [{ text: 'after' }])).status).toBe(201)
    expect(jsonl('calls.jsonl').at(-1).args).not.toContain('--add-dir')
    mkdirSync(join(other, '.git'), { recursive: true })
    writeFileSync(join(other, 'app.tsx'), 'attach: off\n')
    const next = await a.task('ask')
    const again = a.send(next, [{ tool: 'Read', input: { file_path: join(other, 'app.tsx') } }])
    await a.decide(await a.nextCard(), '/deny')
    expect((await again).status).toBe(201)
    expect(jsonl('results.jsonl').at(-1)).toMatchObject({ allowed: false, content: expect.stringContaining('did not allow') })
    expect(jsonl('calls.jsonl').at(-1).args).not.toContain('--add-dir')
  })

  test('hooks missing on the round that reopens the session after Allowed folder: one retry, then it finishes (ADR-160)', async () => {
    const other = repo()
    writeFileSync(at('a.txt'), 'x')
    // The start without hooks asks for a call before its output can stop it, as a fast one does.
    configure({ noHooksOnCall: 3, earlyCall: { tool_name: 'Read', tool_input: { file_path: at('a.txt') } } })
    const a = app()
    await a.autopilot()
    const id = await a.task('ask')
    // What ran before the folder card does not stop the retry.
    const turn = a.send(id, [{ tool: 'Read', input: { file_path: at('a.txt') } }, ...steps(other)])
    await a.decide(await a.nextCard(), '/approve')
    for (let i = 0; i < 2; i++) await a.decide(await a.nextCard(), '/approve')
    expect((await turn).status).toBe(201)
    // preflight, first run, reopen without hooks (stopped before any prompt reached the model), reopen again
    expect(jsonl('calls.jsonl')).toHaveLength(4)
    expect(JSON.parse(readFileSync(join(fakeDir, 'early.json'), 'utf8')).hookSpecificOutput).toMatchObject({ permissionDecision: 'deny', permissionDecisionReason: expect.stringContaining('hooks did not load') })
    expect(readFileSync(join(other, 'app.tsx'), 'utf8')).toBe('attach: on\n')
  })

  test('Autopilot allows another folder without a card, and still refuses its secret file (ADR-148)', async () => {
    const other = repo()
    const a = app()
    await a.autopilot()
    const id = await a.task('autopilot')
    expect((await a.send(id, steps(other))).status).toBe(201)
    expect(readFileSync(join(other, 'app.tsx'), 'utf8')).toBe('attach: on\n')
    expect(existsSync(join(other, 'ran.txt'))).toBe(true)
    expect(jsonl('results.jsonl').at(-1)).toMatchObject({ tool: 'Read', allowed: false, content: expect.stringContaining('secret') })
    expect(readDecisions(dataDir).filter((l) => (l.payload as any).tool === 'add_folder').map((l) => (l.payload as any).auto)).toEqual([true])
  })

  test('a resumed run that fails keeps what ran before the folder card in the turn', async () => {
    configure({ failResume: true })
    const other = repo()
    const a = app()
    const id = await a.task()
    const turn = a.send(id, [{ tool: 'Write', input: { file_path: at('first.txt'), content: 'x' } }, { tool: 'Read', input: { file_path: join(other, 'app.tsx') } }])
    await a.decide(await a.nextCard(), '/approve')
    await a.decide(await a.nextCard(), '/approve')
    expect((await turn).status).toBe(201)
    expect((await a.transcript(id)).at(-1)!.content).toMatch(/^Claude stopped: .*overloaded.*Anything already changed stays/)
    // The request succeeded, but the turn did not: a queued message waits for the person (ADR-142).
    expect(((await (await a.api('/api/tasks')).json()) as any).tasks[0].ended).toBe('halted')
  })

  test('Stop while the folder card waits ends the turn and allows nothing', async () => {
    const other = repo()
    const a = app()
    const id = await a.task()
    const turn = a.send(id, steps(other))
    await a.nextCard()
    expect((await a.api(`/api/tasks/${id}/stop`, 'POST', {})).status).toBe(200)
    expect((await turn).status).toBe(201)
    expect(await a.approvals()).toEqual([])
    expect(jsonl('calls.jsonl').filter((c) => c.args.includes('--add-dir'))).toEqual([])
  })
})

describe.skipIf(!posix)('token usage per account (ADR-145)', () => {
  test('a turn records one row per model for the signed-in account, and only a well-formed limit is kept', async () => {
    const a = app()
    const id = await a.task()
    await a.send(id, [{ text: 'hi' }])
    const r = (await (await a.api('/api/usage?range=today')).json()) as any
    expect(r.rows.map((x: any) => [x.provider, x.model, x.input, x.output, x.cacheRead, x.cacheWrite, x.accountLabel, x.plan])).toEqual([
      ['claude-local', 'claude-sonnet-5-5', 100, 20, 5, 3, 'a@example.test', 'max'],
      ['claude-local', 'claude-haiku-5-5', 10, 2, 0, 0, 'a@example.test', 'max'],
    ])
    const [limit] = Object.values(r.limits) as any[]
    expect(limit.fiveHour.utilization).toBe(0.25)
    expect(limit.sevenDay).toBeUndefined()
    const meta = ((await (await a.api('/api/tasks')).json()) as any).tasks.find((t: any) => t.id === id)
    expect(meta.usage).toEqual({ input: 110, output: 22, cacheRead: 5, cacheWrite: 3 })
    // A different login is a different account row.
    configure({ email: 'b@example.test' })
    await a.send(id, [{ text: 'again' }])
    const again = (await (await a.api('/api/usage?range=all')).json()) as any
    expect(again.totals.turns).toBe(4)
    expect([...new Set(again.rows.map((x: any) => x.accountLabel))].sort()).toEqual(['a@example.test', 'b@example.test'])
    expect((await a.api('/api/usage?range=year')).status).toBe(400)
  })

  test('a failed run is recorded, and a run killed before its result records nothing', async () => {
    configure({ failResume: true })
    const other = realpathSync(mkdtempSync(join(tmpdir(), 'fca-code-')))
    mkdirSync(join(other, '.git'))
    writeFileSync(join(other, 'app.tsx'), 'x\n')
    const a = app()
    const id = await a.task()
    const turn = a.send(id, [{ tool: 'Write', input: { file_path: at('first.txt'), content: 'x' } }, { tool: 'Read', input: { file_path: join(other, 'app.tsx') } }])
    await a.decide(await a.nextCard(), '/approve')
    await a.decide(await a.nextCard(), '/approve')
    await turn
    const r = (await (await a.api('/api/usage?range=all')).json()) as any
    expect(r.rows.map((x: any) => [x.model, x.input, x.turns])).toEqual([['claude-haiku-5-5', 7, 1]])
  })
})

describe.skipIf(!posix)('per-turn usage and token ceilings (ADR-166)', () => {
  const task = async (a: ReturnType<typeof app>, id: string) => (await (await a.api(`/api/tasks/${id}`)).json()) as any

  test('a resumed session adds each run once, not the running total Claude reports', async () => {
    configure({ cumulative: true })
    const a = app()
    const id = await a.task()
    for (const n of ['one', 'two', 'three']) await a.send(id, [{ text: n }])
    const t = await task(a, id)
    expect(t.usage).toEqual({ input: 300, output: 60, cacheRead: 15, cacheWrite: 9 })
    expect(t.turns.map((x: any) => x.input)).toEqual([100, 100, 100])
    const r = (await (await a.api('/api/usage?range=all')).json()) as any
    expect(r.rows.map((x: any) => x.input)).toEqual([300])
  })

  test('each model request is a step, and the run\'s total is not added a second time', async () => {
    const a = app()
    const id = await a.task()
    await a.send(id, [{ text: 'a', usage: { input_tokens: 40, output_tokens: 1 } }, { text: 'b', usage: { input_tokens: 30, output_tokens: 1 } }])
    const t = await task(a, id)
    expect(t.turns).toHaveLength(1)
    expect(t.turns[0]).toMatchObject({ steps: 2, input: 110, output: 22, cacheRead: 5, cacheWrite: 3 })
  })

  test('past the stop ceiling the run is ended, says how to continue, and keeps what it counted', async () => {
    const a = app()
    await a.autopilot()
    const id = await a.task('autopilot')
    await a.api('/api/settings', 'PUT', { tokenWarn: 100, tokenStop: 200 })
    const used = { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 500 }
    await a.send(id, [{ text: 'reading', usage: used }, { tool: 'Bash', input: { command: 'echo one' } }, { hang: true }])
    const t = await task(a, id)
    expect(t.failure).toBe('token limit')
    expect(t.tokenWarning).toContain('tokens')
    expect(t.usage.cacheRead).toBe(500)
    expect((await a.transcript(id)).at(-1)!.content).toContain('Send a message to continue')
  })
})

describe('hook listener', () => {
  test('refuses a wrong token, another Host and any Origin, and never answers a call with no decision', async () => {
    const hooks = startHookServer()
    const url = `http://127.0.0.1:${hooks.port}/pre`
    const off = hooks.register('t'.repeat(64), { pre: async () => { throw new Error('boom') }, prompt: () => null })
    const post = (headers: Record<string, string>) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{}' })
    const auth = { authorization: `Bearer ${'t'.repeat(64)}` }
    expect((await post({})).status).toBe(403)
    expect((await post({ authorization: 'Bearer nope' })).status).toBe(403)
    expect((await post({ ...auth, origin: 'http://127.0.0.1:1' })).status).toBe(403)
    expect((await post({ ...auth, host: `localhost:${hooks.port}` })).status).toBe(403)
    expect(((await (await post(auth)).json()) as any).hookSpecificOutput.permissionDecision).toBe('deny')
    off()
    expect((await post(auth)).status).toBe(403)
    hooks.stop()
  })
})

describe.skipIf(!posix)('the thread contract', () => {
  test('effort, plan, a running command, deny with a note, allow this exact command, rename, archive and diff', async () => {
    writeFileSync(at('a.txt'), 'one\ntwo\n')
    const a = app()
    const id = await a.task()
    const summary = async () => ((await (await a.api('/api/tasks')).json()) as { tasks: any[] }).tasks.find((t) => t.id === id)
    const post = (path: string, body: object) =>
      fetch(a.s.approval.url + path, {
        method: 'POST',
        headers: { origin: a.s.approval.url, 'content-type': 'application/json', 'x-approval-nonce': a.s.approval.secret },
        body: JSON.stringify({ ...body, nonce: a.s.approval.secret }),
      })
    const ids = (c: { approvalId: string; payloadSha256: string }) => ({ approvalId: c.approvalId, payloadSha256: c.payloadSha256 })
    const steps = [
      { tool: 'TodoWrite', input: { todos: [{ content: 'Look', status: 'completed' }, { content: 'Change', status: 'pending' }] } },
      { tool: 'Edit', input: { file_path: at('a.txt'), old_string: 'two', new_string: '2' } },
      { tool: 'Agent', input: { description: 'look', prompt: 'Use ghp_abcdefghijklmnopqrstuvwxyz0123456789' } },
      { tool: 'Bash', input: { command: 'sleep 0.4; echo hi' }, parent: 'toolu_agent' },
      { tool: 'Bash', input: { command: 'sleep 0.4; echo hi' } },
      { tool: 'Bash', input: { command: 'touch no.txt' } },
    ]
    const turn = a.api(`/api/tasks/${id}/messages`, 'POST', { content: JSON.stringify({ steps }), effort: 'high' })
    const edit = await a.nextCard()
    expect(await summary()).toMatchObject({ waiting: true, working: true, archived: false })
    // The one-task route (what wait_task polls) shows the same waiting flag and the folder the task works in.
    expect(await (await a.api(`/api/tasks/${id}`)).json()).toMatchObject({ id, waiting: true, working: true, dir: expect.any(String) })
    expect((await post('/approve', { ...ids(edit), always: true })).status).toBe(400) // not a command
    await a.decide(edit, '/approve')
    const bash = (await a.nextCard()) as any
    expect(bash.exact).toBe(true)
    expect((await post('/approve', { ...ids(bash), always: true })).status).toBe(200)
    let running: any
    for (let i = 0; i < 100 && !running; i++, await Bun.sleep(5)) running = (await a.transcript(id)).find((m: any) => m.call)
    expect(running.content).toBe('Ran sleep 0.4; echo hi')
    expect('detail' in running).toBe(false)
    expect(running.parent).toBe('toolu_agent')
    const spawned: any = (await a.transcript(id)).find((m: any) => m.spawn)
    expect(spawned.detail).toStartWith('Use ')
    expect(spawned.detail).not.toContain('ghp_abc')
    // No reply id on the event, so no batch is made up.
    expect('batch' in spawned).toBe(false)
    // The second run of the same command needs no card, so the next card is the other command.
    const other = await a.nextCard()
    expect(other.payload.args.command).toBe('touch no.txt')
    expect((await post('/deny', { ...ids(other), note: 'use git status' })).status).toBe(200)
    expect((await turn).status).toBe(201)
    expect(existsSync(at('no.txt'))).toBe(false)
    expect(jsonl('results.jsonl').at(-1).content).toContain('use git status')
    expect((await a.transcript(id)).filter((m: any) => m.call).map((m: any) => m.detail)).toEqual(['hi', 'hi'])
    expect(readDecisions(dataDir).filter((l) => l.type === 'exact-command-allow')).toHaveLength(1)
    const args = jsonl('calls.jsonl').at(-1).args
    expect(args[args.indexOf('--effort') + 1]).toBe('high')
    expect(args).toContain('--append-subagent-system-prompt')
    expect((await summary()).goal.checklist).toEqual([{ id: '1', label: 'Look', done: true }, { id: '2', label: 'Change', done: false }])
    expect((await a.api(`/api/tasks/${id}/messages`, 'POST', { content: 'x', effort: 'max' })).status).toBe(400)

    expect(await (await a.api(`/api/tasks/${id}`, 'POST', { title: ' Mine ', archived: true })).json()).toMatchObject({ title: 'Mine', archived: true, waiting: false })
    expect((await a.api(`/api/tasks/${id}`, 'POST', {})).status).toBe(400)

    const diff = (await (await a.api(`/api/diff?task=${id}&path=a.txt`)).json()) as { path: string; diff: string }
    expect(diff).toEqual({ path: 'a.txt', diff: '--- before\n+++ now\n@@ -1,2 +1,2 @@\n one\n-two\n+2' })
    for (const path of ['nope.txt', '../a.txt', at('a.txt')]) expect((await a.api(`/api/diff?task=${id}&path=${encodeURIComponent(path)}`)).status).toBe(404)
    writeFileSync(at('a.txt'), 'token=ghp_abcdefghijklmnopqrstuvwxyz0123456789\n')
    expect(((await (await a.api(`/api/diff?task=${id}&path=a.txt`)).json()) as any).diff).not.toContain('ghp_abc')
    rmSync(at('a.txt'))
    symlinkSync(join(fakeDir, 'calls.jsonl'), at('a.txt'))
    expect((await a.api(`/api/diff?task=${id}&path=a.txt`)).status).toBe(404)
  })

  test('agents of one reply share a batch, rows are timed and the to-do in progress is marked', async () => {
    const a = app()
    const id = await a.task()
    const turn = a.api(`/api/tasks/${id}/messages`, 'POST', {
      content: JSON.stringify({
        steps: [
          { tool: 'TodoWrite', input: { todos: [{ content: 'Read the code', status: 'in_progress' }, { content: 'Write tests', status: 'pending' }] } },
          { tool: 'Agent', input: { description: 'still going', prompt: 'x' }, batch: 'msg_1', open: true },
          { tool: 'Agent', input: { description: 'quick', prompt: 'y' }, batch: 'msg_1' },
          { tool: 'Bash', input: { command: 'sleep 0.2' } },
        ],
      }),
    })
    await a.decide(await a.nextCard(), '/approve')
    expect((await turn).status).toBe(201)

    const rows = (await a.transcript(id)) as any[]
    const [going, quick] = rows.filter((m) => m.spawn)
    expect([going.batch, quick.batch]).toEqual(['msg_1', 'msg_1'])
    const end = (spawn: string) => rows.find((m) => m.parent === spawn && m.done)
    // No expect.any in toMatchObject here: Bun writes the matcher into the row, which is checked again below.
    expect(end(quick.spawn).done).toBe('ok')
    // The open call never answered, so only the end of the run closed it.
    expect(end(going.spawn)).toMatchObject({ done: 'error', detail: 'Stopped before it answered.' })
    expect(rows.indexOf(end(going.spawn))).toBeGreaterThan(rows.findIndex((m) => m.call))
    expect(jsonl('results.jsonl').map((r) => r.tool)).toEqual(['TodoWrite', 'Agent', 'Bash'])
    const command = rows.find((m) => m.call)
    expect(command.endedAt - command.at).toBeGreaterThanOrEqual(150)
    expect(rows.filter((m) => m.role === 'tool').every((m) => typeof m.at === 'number')).toBe(true)
    const { tasks } = (await (await a.api('/api/tasks')).json()) as { tasks: any[] }
    expect(tasks.find((t) => t.id === id).goal.checklist).toEqual([{ id: '1', label: 'Read the code', done: false, active: true }, { id: '2', label: 'Write tests', done: false }])
  })
})

describe.skipIf(!posix)('long turns and the account limit', () => {
  const quick = (timeoutMs: number, capMs?: number) => ({ claude: { bin: join(fakeDir, 'claude'), env: { PATH: process.env.PATH, HOME: homedir() }, timeoutMs, capMs } })
  const lastStop = async (a: ReturnType<typeof app>) => ((await (await a.api('/api/tasks')).json()) as any).tasks[0].lastStop
  const chatter = (n: number): Step[] => Array.from({ length: n }, (_, i) => [{ text: `line ${i}` }, { sleep: 1000 }] as Step[]).flat()

  test('silence past the idle time stops the turn and records timeout-idle', async () => {
    const a = app(quick(600))
    const id = await a.task()
    const res = await a.send(id, [{ text: 'hi' }, { hang: true }])
    expect(res.status).toBe(502)
    expect(((await res.json()) as { error: string }).error).toContain('silent')
    expect(await lastStop(a)).toBe('timeout-idle')
  })

  test('steady output past the idle time keeps the turn going; the absolute cap still ends it', async () => {
    const a = app(quick(3000, 60_000))
    const id = await a.task()
    expect((await a.send(id, chatter(5))).status).toBe(201)
    expect(await lastStop(a)).toBeUndefined()
    const b = app(quick(3000, 4000))
    const res = await b.send(await b.task(), chatter(8))
    expect(((await res.json()) as { error: string }).error).toContain('longest time')
    expect(await lastStop(b)).toBe('timeout-cap')
  })

  // A clock the test moves, so no test waits for a reset.
  const clocked = () => {
    const clock = { ms: Date.parse('2026-12-12T09:00:00Z') }
    return { clock, a: app({ claude: { ...quick(60_000).claude, now: () => clock.ms } }) }
  }
  const limited = (clock: { ms: number }, text = "You've hit your weekly limit · resets 1pm", extra: object = {}) => configure({ limit: { text, resetsAt: Math.floor(clock.ms / 1000) + 4 * 3600, ...extra } })

  test('a limit that has a reset time refuses the next turn before it starts claude, until that time passes', async () => {
    const { clock, a } = clocked()
    const id = await a.task()
    limited(clock)
    expect((await a.send(id, [{ text: 'reopen' }])).status).toBe(502)
    expect(await lastStop(a)).toBe('limit')
    const spawned = jsonl('calls.jsonl').length
    for (let i = 0; i < 2; i++) {
      const again = await a.send(id, [{ text: 'reopen' }])
      expect(again.status).toBe(502)
      expect(((await again.json()) as { error: string }).error).toMatch(/limit.*resets at/)
    }
    expect(jsonl('calls.jsonl').length).toBe(spawned)
    clock.ms += 4 * 3600_000 + 1000
    configure({})
    expect((await a.send(id, [{ text: 'reopen' }])).status).toBe(201)
  })

  test('the reset time is read from the words alone when no event names it', async () => {
    const { clock, a } = clocked()
    clock.ms = Date.parse('2026-12-12T08:00:00Z') // 10:00 in Kyiv
    const id = await a.task()
    configure({ limit: { text: "You've hit your session limit · resets 11am (Europe/Kyiv)" } })
    await a.send(id, [{ text: 'x' }])
    expect(((await (await a.send(id, [{ text: 'x' }])).json()) as { error: string }).error).toContain('resets at')
    clock.ms = Date.parse('2026-12-12T09:01:00Z') // 11:01 in Kyiv: the lock is over, claude is asked, hits it again, and the next reset is tomorrow's
    expect(((await (await a.send(id, [{ text: 'x' }])).json()) as { error: string }).error).not.toContain('resets at')
    expect(((await (await a.send(id, [{ text: 'x' }])).json()) as { error: string }).error).toContain('resets at')
    configure({})
    clock.ms = Date.parse('2026-12-13T09:01:00Z')
    expect((await a.send(id, [{ text: 'x' }])).status).toBe(201)
  })

  test('the limit wording is the account\'s own, not the context or token one', () => {
    for (const t of ["You've hit your weekly limit", "You've reached your usage limit", '5-hour limit reached']) expect(isAccountLimit(t)).toBe(true)
    for (const t of ["You've reached your context limit", "You've hit your token limit for this request"]) expect(isAccountLimit(t)).toBe(false)
  })

  test('only the account limit locks: a context limit does not, and neither does a rejection the run went on from', async () => {
    const { clock, a } = clocked()
    const id = await a.task()
    limited(clock, 'Prompt is too long: context limit exceeded · resets 1pm', { resetsAt: undefined })
    await a.send(id, [{ text: 'x' }])
    expect(await lastStop(a)).toBeUndefined()
    limited(clock, 'Request exceeds the token limit for this model', { then: true })
    await a.send(id, [{ text: 'x' }])
    const again = await a.send(id, [{ text: 'x' }])
    expect(((await again.json()) as { error: string }).error).not.toContain('resets at') // it started claude, and was not refused up front
    expect(await lastStop(a)).toBeUndefined()
  })

  test('a message refused for the limit is kept and goes with the next one', async () => {
    const { clock, a } = clocked()
    const id = await a.task()
    limited(clock)
    await a.send(id, [{ text: 'x' }])
    const kept = await a.api(`/api/tasks/${id}/messages`, 'POST', { content: 'please keep this sentence' })
    expect(kept.status).toBe(502)
    expect((await a.transcript(id)).some((m) => m.content === 'please keep this sentence')).toBe(true)
    clock.ms += 5 * 3600_000
    configure({})
    expect((await a.send(id, [{ text: 'again' }])).status).toBe(201)
    expect(jsonl('calls.jsonl').at(-1).prompt).toContain('please keep this sentence')
  })

  test('a command that never answers stops holding the idle timer once its own timeout is over', async () => {
    const a = app({ claude: { ...quick(3000).claude, marginMs: 0 } })
    await a.autopilot()
    const id = await a.task('autopilot')
    const t0 = Date.now()
    const res = await a.send(id, [{ tool: 'Bash', input: { command: 'true', timeout: 5000 }, open: true } as Step, { hang: true }])
    expect(res.status).toBe(201) // a command ran, so the turn keeps what it did
    expect(Date.now() - t0).toBeGreaterThan(4900)
    expect(await lastStop(a)).toBe('timeout-idle')
  })

  test('a failed Bash row names its exit code', async () => {
    const a = app()
    await a.autopilot()
    const id = await a.task('autopilot')
    await a.send(id, [{ tool: 'Bash', input: { command: 'exit 3' } }])
    expect((await a.transcript(id)).some((m) => /Failed \(exit 3\)/.test(m.content))).toBe(true)
  })
})

describe('resetIn', () => {
  const at = (iso: string) => Date.parse(iso)
  test('reads the zone the message names', () => {
    expect(resetIn('hit your weekly limit · resets 1pm (Europe/Kyiv)', at('2026-12-12T09:00:00Z'))).toBe(at('2026-12-12T11:00:00Z'))
    expect(resetIn('hit your weekly limit · resets 1pm (Europe/Kyiv)', at('2026-12-12T12:00:00Z'))).toBe(at('2026-12-13T11:00:00Z'))
    expect(resetIn('hit your session limit · resets 7:30am (America/New_York)', at('2026-07-01T00:00:00Z'))).toBe(at('2026-07-01T11:30:00Z'))
    expect(resetIn('hit your weekly limit · resets Dec 14 at 1pm (Europe/Kyiv)', at('2026-12-12T09:00:00Z'))).toBe(at('2026-12-14T11:00:00Z'))
  })
  test('an unknown zone, or none, falls back to this computer', () => {
    const local = resetIn('hit your weekly limit · resets 1pm', at('2026-12-12T09:00:00Z'))
    expect(resetIn('hit your weekly limit · resets 1pm (Not/AZone)', at('2026-12-12T09:00:00Z'))).toBe(local)
    expect(new Date(local!).getHours()).toBe(13)
  })
})
