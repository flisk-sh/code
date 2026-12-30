import { afterAll, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { saveKey } from '../../packages/core/src/keystore'
import { setAsideIn } from '../../packages/core/src/journal'
// @ts-ignore plain JavaScript
import { readableTitle } from '../web/model.js'
import { start } from './index'
import type { GitRead } from '../../packages/core/src/git-panel'
import { handleGit } from './routes-git'
import { ASTRYX_STYLE_HASHES } from './static'
import { claudeAccount, claudeLimits, createUsage, parseUsage, keyAccount } from './usage'
import { line as mcpLine, prs as mcpPrs, watchLine as mcpWatchLine, watchDetail as mcpWatchDetail, pickWatch as mcpPickWatch, babysitBody as mcpBabysitBody, sendMessage as mcpSendMessage, newTask as mcpNewTask, whereItWorks as mcpWhere, usageLines as mcpUsage } from '../../bin/flisk-code-mcp'

const keyPath = join(mkdtempSync(join(tmpdir(), 'fcr-')), 'key')
let sentAuth = ''
const fakeFetch = (async (u: any, init: any) => {
  if (String(u).endsWith('/guest/messages')) return Response.json({ content: [{ type: 'text', text: `trial ${init.headers.authorization ?? 'no key'}` }] })
  sentAuth = init.headers.authorization
  return Response.json({ model: 'm', choices: [{ message: { content: `echo ${sentAuth}` } }] })
}) as unknown as typeof fetch
const s = start(0, { keyPath, fetch: fakeFetch, dataDir: mkdtempSync(join(tmpdir(), 'fcr-data-')) })
afterAll(() => s.server.stop(true))
const call = (path: string, method: string, body?: unknown) =>
  fetch(s.url + path, { method, headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json', origin: s.url }, body: body ? JSON.stringify(body) : undefined })

test('with no key, status says so and chat uses the free trial without one (ADR-189)', async () => {
  expect(await (await call('/api/status', 'GET')).json()).toEqual({ hasKey: true, trial: true, active: 'flisk', model: 'flisk-wolf-chat', baseUrl: 'https://inference.flisk.si', providers: expect.any(Array), attribution: true, defaultMode: 'ask', prePrompt: expect.stringContaining('## Session naming'), prePromptIsDefault: true, tokenWarn: 25_000_000, tokenStop: 75_000_000, factoryTokens: 50_000_000, canUpdate: expect.any(Boolean), ...(process.platform === 'darwin' ? { notify: true } : {}), project: expect.any(String), gitRepo: expect.any(Boolean) })
  const res = await call('/api/chat', 'POST', { messages: [{ role: 'user', content: 'hi' }] })
  expect(await res.text()).toContain('trial no key')
  expect(sentAuth).toBe('')
})
test('damaged settings send nothing until a provider is picked, and a key file others can read is explained (ADR-172)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'fcr-damaged-'))
  const key = join(dataDir, 'key')
  saveKey(key, 'sk-test-123456789')
  writeFileSync(join(dataDir, 'provider.json'), '{"active":"nex')
  let sent = 0
  const go = () => start(0, { keyPath: key, dataDir, fetch: (async () => { sent++; return Response.json({ model: 'm', choices: [{ message: { content: 'hi' } }] }) }) as unknown as typeof fetch })
  const ask = (a: ReturnType<typeof start>, path: string, method = 'GET', body?: unknown) => fetch(a.url + path, { method, headers: { authorization: `Bearer ${a.token}`, 'content-type': 'application/json', origin: a.url }, body: body ? JSON.stringify(body) : undefined })
  go().server.stop(true)
  const a = go()
  try {
    const before = await (await ask(a, '/api/status')).json()
    expect(before.unconfirmed).toContain('Pick a model')
    expect(before.setAside).toEqual([{ file: 'provider.json', copy: expect.stringContaining('provider.json.corrupt-') }])
    expect((await ask(a, '/api/chat', 'POST', { messages: [{ role: 'user', content: 'hi' }] })).status).toBe(409)
    const { id } = await (await ask(a, '/api/tasks', 'POST', { goal: { text: 'hi', budget: { unit: 'steps', ceiling: 10 } } })).json()
    const say = async () => (await ask(a, `/api/tasks/${id}/messages`, 'POST', { content: 'hi' })).text()
    expect(await say()).toContain('Pick a model')
    expect(sent).toBe(0)
    expect((await ask(a, '/api/settings', 'PUT', { attribution: false })).status).toBe(200)
    expect((await (await ask(a, '/api/status')).json()).unconfirmed).toBeDefined()
    expect((await ask(a, '/api/settings', 'PUT', { active: 'flisk' })).status).toBe(200)
    expect((await (await ask(a, '/api/status')).json()).unconfirmed).toBeUndefined()
    expect((await ask(a, '/api/chat', 'POST', { messages: [{ role: 'user', content: 'hi' }] })).status).toBe(200)
    chmodSync(key, 0o644)
    const status = await (await ask(a, '/api/status')).json()
    expect(status).toMatchObject({ hasKey: true, keyProblem: expect.stringContaining(`chmod 600 '${key}'`) })
    expect(await say()).toContain('chmod 600')
  } finally { a.server.stop(true) }
})
test('Claude on this computer has no key file, so none is reported as broken', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'fcr-claude-'))
  writeFileSync(join(dataDir, 'provider.json'), '{"active":"claude-local"}')
  const a = start(0, { keyPath: join(dataDir, 'key'), dataDir })
  try {
    const status = await (await fetch(`${a.url}/api/status`, { headers: { authorization: `Bearer ${a.token}`, origin: a.url } })).json()
    expect(status).toMatchObject({ active: 'claude-local', hasKey: true })
    expect(status.keyProblem).toBeUndefined()
  } finally { a.server.stop(true) }
})
test('default mode: PUT saves it, status serves it, an unknown value is 400', async () => {
  expect((await call('/api/settings', 'PUT', { defaultMode: 'yolo' })).status).toBe(400)
  expect((await call('/api/settings', 'PUT', { defaultMode: 'factory-co' })).status).toBe(200)
  expect(((await (await call('/api/status', 'GET')).json()) as { defaultMode: string }).defaultMode).toBe('factory-co')
  await call('/api/settings', 'PUT', { defaultMode: 'ask' })
})

test('PUT key stores it without echoing; chat uses it and redacts it from output', async () => {
  const put = await call('/api/key', 'PUT', { key: 'fi-secret123456' })
  expect(await put.text()).not.toContain('secret')
  expect(readFileSync(keyPath, 'utf8')).toBe('fi-secret123456')
  const r = await (await call('/api/chat', 'POST', { messages: [{ role: 'user', content: 'hi' }] })).json()
  expect(sentAuth).toBe('Bearer fi-secret123456')
  expect(JSON.stringify(r)).not.toContain('fi-secret123456')
  await call('/api/key', 'PUT', { key: 'Bearer "fi-secret123456"' })
  expect(readFileSync(keyPath, 'utf8')).toBe('fi-secret123456')
})
test('a JSON body that is not an object is a 400 with a clear message, not a raw TypeError', async () => {
  const raw = (path: string, body: string) =>
    fetch(s.url + path, { method: 'PUT', headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json', origin: s.url }, body })
  for (const path of ['/api/key', '/api/settings']) {
    for (const body of ['null', '[]', '"text"', '42']) {
      const res = await raw(path, body)
      const err = ((await res.json()) as { error: string }).error
      expect(res.status).toBe(400)
      expect(err).toBe('body must be a JSON object')
    }
  }
  const chat = await fetch(s.url + '/api/chat', { method: 'POST', headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json', origin: s.url }, body: 'null' })
  expect(chat.status).toBe(400)
  expect(((await chat.json()) as { error: string }).error).not.toContain('evaluating')
})
test('chat route serves the exact CSP and frame headers', async () => {
  const r = await call('/', 'GET')
  expect(r.headers.get('content-security-policy')).toBe(
    "default-src 'self'; script-src 'self'; img-src 'self' blob:; connect-src 'self'; form-action 'none'; base-uri 'none'" +
      `; frame-src https://inference.flisk.si; style-src 'self' ${ASTRYX_STYLE_HASHES.map((h) => `'${h}'`).join(' ')}`,
  )
  expect(r.headers.get('x-frame-options')).toBe('DENY')
  expect(r.headers.get('cache-control')).toBe('no-store')
})
test('API responses carry the same CSP header', async () => {
  const r = await call('/api/status', 'GET')
  expect(r.headers.get('content-security-policy')).toBe(
    "default-src 'self'; script-src 'self'; img-src 'none'; connect-src 'self'; form-action 'none'; base-uri 'none'",
  )
})
test('bad key format and empty messages are rejected; unknown route 404', async () => {
  expect((await call('/api/key', 'PUT', { key: 'x y' })).status).toBe(400)
  expect((await call('/api/chat', 'POST', { messages: [] })).status).toBe(400)
  expect((await call('/nope', 'GET')).status).toBe(404)
})

describe('routes git', () => {
const token = 'test-token-value'
const fakeRead: GitRead = async (call) => {
  if (call.sub === 'status') return { ok: true, stdout: '## main...origin/main [ahead 2]\n M src/a.ts\n?? notes.txt\n', sensitive: [] }
  if (call.sub === 'branch') return { ok: true, stdout: 'main\n', sensitive: [] }
  if (call.sub === 'diff') return { ok: true, stdout: '3\t1\tsrc/a.ts\n', sensitive: [] }
  return { ok: false, reason: 'unexpected', sensitive: [] }
}

// Serves handleGit on a loopback port, so the real Host header and the guard run as in index.ts.
function serve(read?: GitRead, repo?: string) {
  const opts = { port: 0, token }
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (req) => handleGit(req, opts, { read, repo }),
  })
  opts.port = server.port as number
  return { server, url: `http://127.0.0.1:${server.port}` }
}

const servers: { stop(force?: boolean): void }[] = []
afterAll(() => servers.forEach((s) => s.stop(true)))

test('GET /api/git returns the panel data as JSON with the fake read', async () => {
  const s = serve(fakeRead)
  servers.push(s.server)
  const res = await fetch(s.url + '/api/git', {
    headers: { authorization: `Bearer ${token}`, origin: s.url },
  })
  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).toBe('no-store')
  const body = (await res.json()) as any
  expect(body.ok).toBe(true)
  expect(body.branch).toBe('main')
  expect(body.ahead).toBe(2)
  expect(body.behind).toBe(0)
  expect(body.files.map((f: any) => f.path)).toEqual(['src/a.ts', 'notes.txt'])
  expect(body.files[0]).toMatchObject({ status: 'modified', added: 3, deleted: 1, untracked: false })
  expect(body.files[1]).toMatchObject({ status: 'untracked', untracked: true })
  expect(body.totals).toEqual({ files: 2, added: 3, deleted: 1 })
  expect(body.commitDraft).toContain('Update 2 files')
})

test('a request without the token is refused', async () => {
  const s = serve(fakeRead)
  servers.push(s.server)
  const res = await fetch(s.url + '/api/git', { headers: { origin: s.url } })
  expect(res.status).toBe(403)
  expect(await res.text()).toBe('no token')
})

test('a wrong token is refused', async () => {
  const s = serve(fakeRead)
  servers.push(s.server)
  const res = await fetch(s.url + '/api/git', { headers: { authorization: 'Bearer nope', origin: s.url } })
  expect(res.status).toBe(403)
})

test('a foreign Origin is refused even with the token', async () => {
  const s = serve(fakeRead)
  servers.push(s.server)
  const res = await fetch(s.url + '/api/git', {
    headers: { authorization: `Bearer ${token}`, origin: 'http://evil.example' },
  })
  expect(res.status).toBe(403)
  expect(await res.text()).toBe('bad origin')
})

test('a non-GET method is refused with 405 and runs no git call', async () => {
  let calls = 0
  const s = serve(async () => {
    calls++
    return { ok: true, stdout: '', sensitive: [] }
  })
  servers.push(s.server)
  const res = await fetch(s.url + '/api/git', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, origin: s.url },
    body: '{}',
  })
  expect(res.status).toBe(405)
  expect(calls).toBe(0)
})

test('a failed git call comes back as ok false with its reason, not a 500', async () => {
  const s = serve(async (call) =>
    call.sub === 'status' ? { ok: false, reason: 'not a git repository', sensitive: [] } : { ok: true, stdout: '', sensitive: [] },
  )
  servers.push(s.server)
  const res = await fetch(s.url + '/api/git', { headers: { authorization: `Bearer ${token}`, origin: s.url } })
  expect(res.status).toBe(200)
  const body = (await res.json()) as any
  expect(body).toEqual({ ok: false, reason: 'status: not a git repository', sensitive: [] })
})

test('a read that throws becomes an ok false body, the route still answers', async () => {
  const s = serve(async () => {
    throw new Error('spawn failed')
  })
  servers.push(s.server)
  const res = await fetch(s.url + '/api/git', { headers: { authorization: `Bearer ${token}`, origin: s.url } })
  expect(res.status).toBe(200)
  expect(((await res.json()) as any).ok).toBe(false)
})

test('a real repo with one modified and one untracked file, through the git_read wrapper', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'git-route-'))
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@example.invalid',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@example.invalid',
    GIT_CONFIG_GLOBAL: '/dev/null',
  }
  const run = (...args: string[]) => Bun.spawnSync(['git', ...args], { cwd: repo, env })
  run('init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'a.txt'), 'hello\n')
  run('add', 'a.txt')
  run('commit', '-q', '-m', 'init')
  writeFileSync(join(repo, 'a.txt'), 'hello\nworld\n')
  writeFileSync(join(repo, 'b.txt'), 'new\n')

  const s = serve(undefined, repo)
  servers.push(s.server)
  const res = await fetch(s.url + '/api/git', { headers: { authorization: `Bearer ${token}`, origin: s.url } })
  const body = (await res.json()) as any
  expect(body.ok).toBe(true)
  expect(body.branch).toBe('main')
  const a = body.files.find((f: any) => f.path === 'a.txt')
  const b = body.files.find((f: any) => f.path === 'b.txt')
  expect(a).toMatchObject({ status: 'modified', added: 1, deleted: 0 })
  expect(b).toMatchObject({ status: 'untracked', untracked: true })
})
})
describe.skipIf(process.platform === 'win32')('routes changes', () => {
  const SAVED = 'saved-provider-key-123456' // no token shape, so only the exact saved key can be masked
  const temp = (name: string) => mkdtempSync(join(tmpdir(), name))
  const put = (repo: string, name: string, content: string | Uint8Array) => {
    mkdirSync(dirname(join(repo, name)), { recursive: true })
    writeFileSync(join(repo, name), content)
  }
  const gitIn = (cwd: string) => (...args: string[]) => {
    const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
    expect(Bun.spawnSync(['git', ...args], { cwd, env }).exitCode).toBe(0)
  }
  function app(projectRoot: string) {
    const dataDir = temp('fcr-changes-')
    saveKey(join(dataDir, 'key'), SAVED)
    const p = start(0, { dataDir, keyPath: join(dataDir, 'key'), fetch: fakeFetch, projectRoot })
    afterAll(() => {
      p.server.stop(true)
      p.approval.server.stop(true)
    })
    const get = (query = '', headers: Record<string, string> = { authorization: `Bearer ${p.token}`, origin: p.url }) => fetch(`${p.url}/api/changes${query}`, { headers })
    const open = async (path: string) => {
      const res = await get(`?path=${encodeURIComponent(path)}`)
      return { status: res.status, ...((await res.json()) as { diff?: string; note?: string; error?: string }) }
    }
    const list = async () => (await (await get()).json()) as any
    return { p, get, open, list }
  }

  test('a task made with a worktree reads git and changes from that folder, and the project stays clean (ADR-146)', async () => {
    const repo = realpathSync(temp('git-wt-'))
    const git = gitIn(repo)
    git('init', '-q', '-b', 'main')
    put(repo, 'a.txt', 'one\n')
    git('add', '-A')
    git('commit', '-qm', 'init')
    const { p, get } = app(repo)
    const post = (path: string, body: unknown) => fetch(p.url + path, { method: 'POST', headers: { authorization: `Bearer ${p.token}`, origin: p.url, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const made = (await (await post('/api/tasks', { goal: { text: 'Own folder', budget: { unit: 'steps', ceiling: 3 } }, workIn: 'worktree' })).json()) as { id: string; worktree: { path: string; branch: string } }
    expect(made.worktree.branch).toMatch(/^claude\/own-folder-[0-9a-f]{6}$/)
    put(made.worktree.path, 'new.txt', 'hello\n')
    const own = await (await get(`?task=${made.id}`)).json() as any
    expect(own.files.map((f: any) => f.path)).toEqual(['new.txt'])
    expect(own.branch).toBe(made.worktree.branch)
    const panel = await (await fetch(`${p.url}/api/git?task=${made.id}`, { headers: { authorization: `Bearer ${p.token}`, origin: p.url } })).json() as any
    expect(panel.branch).toBe(made.worktree.branch)
    expect(((await (await get()).json()) as any).files).toEqual([])
    expect(Bun.spawnSync(['git', 'status', '--porcelain'], { cwd: repo }).stdout.toString()).toBe('')
  })

  test('lists what differs from origin/main and opens one listed file, never a secret or a link target', async () => {
    const repo = temp('git-changes-')
    const outside = join(temp('git-outside-'), 'private.txt')
    writeFileSync(outside, 'FROM-OUTSIDE\n')
    const git = gitIn(repo)
    git('init', '-q', '-b', 'main')
    for (const name of ['a.txt', 'gone.txt', 'app/[id]/page.tsx', '.pypirc', 'run.sh', 'turned', 'swap', 'café.txt', 'CredentialsForm.tsx']) put(repo, name, 'one\n')
    put(repo, '.gitignore', 'ignored.log\n')
    git('add', '-A')
    git('commit', '-qm', 'init')
    // origin/HEAD without a remote to talk to.
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    git('checkout', '-qb', 'work')
    put(repo, 'a.txt', 'one\ncommitted\n')
    git('commit', '-qam', 'on the branch')

    put(repo, 'app/[id]/page.tsx', 'two\n')
    put(repo, 'café.txt', 'two\n')
    // Code whose name starts with "credentials" is code, so it is listed.
    put(repo, 'CredentialsForm.tsx', 'two\n')
    put(repo, 'empty.txt', '')
    rmSync(join(repo, 'gone.txt'))
    put(repo, '.pypirc', 'password-of-a-tracked-secret\n')
    chmodSync(join(repo, 'run.sh'), 0o755)
    rmSync(join(repo, 'turned'))
    symlinkSync(outside, join(repo, 'turned'))
    // A file replaced by a folder, holding a secret that git's own excludes do not know.
    rmSync(join(repo, 'swap'))
    put(repo, 'swap/.pypirc', 'password-inside-the-folder\n')
    put(repo, 'swap/b.txt', 'b\n')
    git('add', '-A', 'swap')
    put(repo, 'new.txt', 'n1\nn2')
    put(repo, '.env', 'TOKEN=never-listed\n')
    // Names git's excludes keep out of a tracked diff, which an untracked list gets no help with.
    const wider = ['.envrc', '.env-local', '.env_production', 'conf/credentials-prod.json', 'Credentials_backup.txt']
    for (const name of wider) put(repo, name, 'PASSWORD=never-listed\n')
    put(repo, 'ignored.log', 'x\n')
    symlinkSync(outside, join(repo, 'link'))
    put(repo, 'big.js', 'x'.repeat(300_000))
    put(repo, 'long.js', `${'y'.repeat(3_000)}\n`)
    put(repo, 'blob.bin', new Uint8Array([1, 0, 2]))
    put(repo, 'notes.txt', `use ${SAVED} here\n`)
    put(repo, 'pem.txt', '-----BEGIN PRIVATE KEY-----\nMIIabc\n-----END PRIVATE KEY-----\n')

    const a = app(repo)
    const body = await a.list()
    // Left out and counted: .env, .pypirc, swap/.pypirc and the wider names.
    expect(body).toMatchObject({ ok: true, base: 'origin/main', branch: 'work', truncated: false, hidden: 3 + wider.length })
    const files = Object.fromEntries(body.files.map((f: any) => [f.path, `${f.status} ${f.added} ${f.deleted}${f.binary ? ' binary' : ''}`]))
    expect(files).toEqual({
      'a.txt': 'modified 1 0',
      'app/[id]/page.tsx': 'modified 1 1',
      'CredentialsForm.tsx': 'modified 1 1',
      'café.txt': 'modified 1 1',
      'empty.txt': 'untracked 0 0',
      'gone.txt': 'deleted 0 1',
      'run.sh': 'modified 0 0',
      swap: 'deleted 0 1',
      'swap/b.txt': 'added 1 0',
      turned: expect.stringMatching(/^type changed /),
      'big.js': 'untracked 1 0',
      'blob.bin': 'untracked null null binary',
      link: 'untracked null null',
      'long.js': 'untracked 1 0',
      'new.txt': 'untracked 2 0',
      'notes.txt': 'untracked 1 0',
      'pem.txt': 'untracked 3 0',
    })
    const sum = (key: string) => body.files.reduce((n: number, f: any) => n + (f[key] ?? 0), 0)
    expect(body.totals).toEqual({ files: 17, added: sum('added'), deleted: sum('deleted') })

    expect((await a.open('a.txt')).diff).toContain('@@ -1 +1,2 @@\n one\n+committed')
    expect((await a.open('app/[id]/page.tsx')).diff).toContain('-one\n+two')
    expect((await a.open('gone.txt')).diff).toContain('-one')
    expect((await a.open('café.txt')).diff).toContain('-one\n+two')
    expect((await a.open('empty.txt')).note).toBe('An empty file.')
    expect(await a.open('new.txt')).toEqual({ status: 200, path: 'new.txt', diff: '@@ -0,0 +1,2 @@\n+n1\n+n2\n\\ No newline at end of file' } as any)
    expect((await a.open('notes.txt')).diff).toBe('@@ -0,0 +1,1 @@\n+use [redacted] here')
    const notes: Record<string, RegExp> = { 'run.sh': /file mode/, turned: /link/, link: /link/, swap: /folder/, 'big.js': /long/, 'long.js': /long/, 'blob.bin': /binary/, 'pem.txt': /private key/ }
    for (const [path, say] of Object.entries(notes)) {
      const got = await a.open(path)
      expect(got).toEqual({ status: 200, path, note: expect.stringMatching(say) } as any)
    }

    // Only a listed path is opened, whatever git or the disk would give for the one asked for.
    const kept = (path: string) => ({ path, note: 'Not shown: its name says it holds secrets.' })
    for (const path of [...wider, '.env', '.pypirc', 'swap/.pypirc']) expect(await a.open(path)).toEqual({ status: 200, ...kept(path) } as any)
    for (const path of ['ignored.log', 'swap/', './a.txt', '../a.txt', join(repo, 'a.txt'), outside, '.git/config', 'a.*', '']) {
      expect(await a.open(path)).toEqual({ status: 404, error: 'not in the change list' })
    }

    // view=text: the file as it is now, under the same list.
    const text = async (path: string) => (await a.get(`?path=${encodeURIComponent(path)}&view=text`)).json() as Promise<any>
    expect(await text('a.txt')).toEqual({ path: 'a.txt', text: expect.stringContaining('one\ncommitted\n') })
    expect(await text('app/[id]/page.tsx')).toEqual({ path: 'app/[id]/page.tsx', text: 'two\n' })
    expect(await text('gone.txt')).toEqual({ path: 'gone.txt', note: 'This file is no longer there.' })
    expect(await text('turned')).toEqual({ path: 'turned', note: 'A link. It is not followed.' })
    expect(await text('.pypirc')).toEqual(kept('.pypirc'))

    expect((await a.get('', { origin: a.p.url })).status).toBe(403)
    expect((await a.get('', { authorization: `Bearer ${a.p.token}`, origin: 'http://evil.example' })).status).toBe(403)
    const post = await fetch(`${a.p.url}/api/changes`, { method: 'POST', headers: { authorization: `Bearer ${a.p.token}`, origin: a.p.url }, body: '{}' })
    expect(post.status).toBe(405)
  }, 60_000) // every request runs git again, and a git start costs tens of milliseconds on macOS

  test('new files are counted alike in Git and Changes, a rename is one row, and large files show a part (ADR-179)', async () => {
    const repo = temp('git-large-')
    const git = gitIn(repo)
    git('init', '-q', '-b', 'main')
    const row = (i: number) => `line ${i} of the lockfile\n`
    put(repo, 'lock.txt', Array.from({ length: 20_000 }, (_, i) => row(i)).join(''))
    put(repo, 'README.md', 'one\ntwo\nthree\nfour\nfive\n')
    git('add', '-A')
    git('commit', '-qm', 'init')
    git('checkout', '-qb', 'work')
    git('mv', 'README.md', 'RENAMED.md')
    put(repo, 'RENAMED.md', 'one\ntwo\nthree\nfour\nfive\nsix\n')
    put(repo, 'lock.txt', Array.from({ length: 20_000 }, (_, i) => (i === 7 ? 'changed\n' : row(i))).join(''))
    put(repo, 'big.txt', 'row\n'.repeat(300_000))
    put(repo, 'big.bin', new Uint8Array(3_000_000))
    const a = app(repo)
    const body = await a.list()
    expect(body.files.map((f: any) => [f.path, f.from, f.status, f.added, f.deleted])).toEqual([
      ['RENAMED.md', 'README.md', 'renamed', 1, 0], ['lock.txt', undefined, 'modified', 1, 1], ['big.bin', undefined, 'untracked', null, null], ['big.txt', undefined, 'untracked', 300_000, 0],
    ])
    const panel = await (await fetch(`${a.p.url}/api/git`, { headers: { authorization: `Bearer ${a.p.token}`, origin: a.p.url } })).json() as any
    expect(panel.totals).toEqual(body.totals)
    expect(panel.commitDraft).toContain('- untracked big.txt (+300000 -0)')
    expect(panel.commitDraft).toContain('- untracked big.bin\n')
    expect(panel.files.find((f: any) => f.path === 'RENAMED.md')).toMatchObject({ from: 'README.md', status: 'renamed', added: 1, deleted: 0 })
    expect((await a.open('RENAMED.md')).diff).toContain('rename from README.md')
    const big = await a.open('big.txt')
    expect(big.diff!.length).toBeLessThan(200_000)
    expect(big.note).toBe('The first 100 KB of 1.2 MB. The other 1.1 MB are left out here: open the file in an editor to read them.')
    expect((await a.open('big.bin')).note).toBe('A binary file of 3.0 MB.')
    const text = async (path: string) => (await a.get(`?path=${path}&view=text`)).json() as Promise<any>
    expect((await text('big.bin')).note).toBe('A binary file of 3.0 MB.')
    expect(await text('lock.txt')).toMatchObject({ diff: expect.stringContaining('+changed'), note: expect.stringContaining('too large to show whole') })
    // Without a base to compare with it says that committed work is missing (#398).
    git('branch', '-m', 'main', 'default-x')
    expect(await a.list()).toMatchObject({ base: 'HEAD', note: expect.stringContaining('already committed is not shown') })
  }, 60_000)

  test('a conflicted file is listed once with its markers, and core.worktree is not followed', async () => {
    const repo = temp('git-conflict-')
    const git = gitIn(repo)
    git('init', '-q', '-b', 'main')
    put(repo, 'c.txt', 'base\n')
    git('add', '-A')
    git('commit', '-qm', 'base')
    git('checkout', '-qb', 'other')
    put(repo, 'c.txt', 'theirs\n')
    git('commit', '-qam', 'theirs')
    git('checkout', '-q', 'main')
    put(repo, 'c.txt', 'ours\n')
    git('commit', '-qam', 'ours')
    // Stops on the conflict, so its exit code is not 0.
    Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'merge', 'other'], { cwd: repo })
    const a = app(repo)
    expect((await a.list()).files.map((f: any) => `${f.path} ${f.status}`)).toEqual(['c.txt conflicted'])
    expect((await a.open('c.txt')).diff).toContain('+<<<<<<< HEAD')

    const elsewhere = temp('git-elsewhere-')
    put(elsewhere, 'c.txt', 'NOT-IN-THE-PROJECT\n')
    for (const other of [elsewhere, dirname(repo)]) {
      git('config', 'core.worktree', other)
      expect(await a.list()).toMatchObject({ ok: false })
      expect((await a.open('c.txt')).status).toBe(404)
    }
  }, 60_000)

  test('only a repository root with a commit has changes, and the list is cut at 500', async () => {
    const repo = temp('git-changes-')
    const folder = app(repo)
    expect(await folder.list()).toEqual({ ok: false, reason: 'not a git repository' })
    expect((await folder.open('a.txt')).status).toBe(404)
    gitIn(repo)('init', '-q', '-b', 'main')
    expect(await folder.list()).toEqual({ ok: false, reason: 'This repository has no commits yet.' })
    put(repo, 'sub/a.txt', 'a\n')
    expect(await app(join(repo, 'sub')).list()).toMatchObject({ ok: false })
    gitIn(repo)('add', '-A')
    gitIn(repo)('commit', '-qm', 'init')
    for (let i = 0; i < 501; i++) put(repo, `many/f${i}.txt`, 'x\n')
    // A package of a monorepo as the project: its own files only, named from its folder (ADR-179, #400).
    put(repo, 'sub/a.txt', 'a\nb\n')
    put(repo, 'sub/new.txt', 'x\n')
    put(repo, 'other/b.txt', 'x\n')
    const sub = app(join(repo, 'sub'))
    expect((await sub.list()).files).toEqual([expect.objectContaining({ path: 'a.txt', added: 1 }), expect.objectContaining({ path: 'new.txt', added: 1 })])
    expect((await sub.open('a.txt')).diff).toContain('+b')
    expect((await sub.open('new.txt')).diff).toContain('+x')
    expect((await sub.open('../other/b.txt')).status).toBe(404)
    const panel = await (await fetch(`${sub.p.url}/api/git`, { headers: { authorization: `Bearer ${sub.p.token}`, origin: sub.p.url } })).json() as any
    expect(panel.files.map((f: any) => `${f.path} +${f.added} -${f.deleted}`)).toEqual(['a.txt +1 -0', 'new.txt +1 -0'])
    rmSync(join(repo, 'other'), { recursive: true })
    rmSync(join(repo, 'sub/new.txt'))
    put(repo, 'sub/a.txt', 'a\n')
    // No origin: the local main is the base.
    const body = await folder.list()
    expect(body).toMatchObject({ ok: true, base: 'main', branch: 'main', truncated: true, totals: { files: 500, added: 500, deleted: 0 } })
  }, 60_000)
})
test('status reports the project folder basename only', async () => {
  const b = (await (await call('/api/status', 'GET')).json()) as { project: string }
  expect(b.project).not.toContain('/')
  expect(b.project.length).toBeGreaterThan(0)
})
test('/api/git follows projectRoot, not the process cwd', async () => {
  const mk = () => mkdtempSync(join(tmpdir(), 'proj-'))
  const repo = mk()
  Bun.spawnSync(['git', 'init', '-q', '-b', 'master'], { cwd: repo })
  writeFileSync(join(repo, 'add.ts'), 'x\n')
  for (const [dir, check] of [[repo, (b: any) => { expect(b.branch).toBe('master'); expect(b.files.map((f: any) => f.path)).toContain('add.ts') }], [mk(), (b: any) => expect(b.ok).toBe(false)]] as const) {
    const p = start(0, { keyPath, fetch: fakeFetch, projectRoot: dir })
    try {
      check(await (await fetch(p.url + '/api/git', { headers: { authorization: `Bearer ${p.token}`, origin: p.url } })).json())
    } finally { p.server.stop(true) }
  }
})

test('the skill list hides workflow-authoring but still offers the other remote skills', async () => {
  const files: Record<string, string> = {
    'llms.txt': '- [workflow-authoring](x): write workflows\n- [other-skill](y): does things\n',
    'skills/workflow-authoring/SKILL.md': 'body a',
    'skills/other-skill/SKILL.md': 'body b',
  }
  const remoteFetch = (async (u: any) => {
    const body = files[String(u).split(/\/[0-9a-f]{40}\//)[1] ?? '']
    return body === undefined ? new Response('no', { status: 404 }) : new Response(body)
  }) as unknown as typeof fetch
  const t = start(0, { keyPath: join(mkdtempSync(join(tmpdir(), 'fcr-')), 'key'), fetch: remoteFetch, dataDir: mkdtempSync(join(tmpdir(), 'fcr-data-')), skillsDir: mkdtempSync(join(tmpdir(), 'fcr-skills-')) })
  try {
    const res = await fetch(t.url + '/api/skills', { headers: { authorization: `Bearer ${t.token}`, origin: t.url } })
    const names = ((await res.json()) as { skills: { name: string }[] }).skills.map((x) => x.name)
    expect(names).not.toContain('workflow-authoring')
    expect(names).toContain('other-skill')
  } finally {
    t.server.stop(true)
  }
})

describe('token usage store (ADR-145)', () => {
  const acct = { id: 'a1', label: 'a@x.test', kind: 'login' as const }
  const t = (n: number) => ({ input: n, output: 1, cacheRead: 0, cacheWrite: 0 })
  test('keys the rows by provider, account and model; week rolls over; unreported is not estimated; file is 0600', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fcr-usage-'))
    let now = new Date(2026, 5, 10, 12).getTime()
    const u = createUsage(dir, () => now)
    u.record({ provider: 'p', account: acct, model: 'm1', tokens: t(10) })
    u.record({ provider: 'p', account: { ...acct, id: 'a2' }, model: 'm1', tokens: t(5) })
    u.record({ provider: 'p', account: acct, model: 'm1', tokens: null })
    expect(u.report('today').rows.map((r: any) => [r.accountId, r.input, r.turns, r.unreported])).toEqual([['a1', 10, 2, 1], ['a2', 5, 1, 0]])
    now += 3 * 86400_000
    u.record({ provider: 'p', account: acct, model: 'm1', tokens: t(1) })
    expect(u.report('today').totals.input).toBe(1)
    expect(u.report('week').totals.input).toBe(16)
    now += 5 * 86400_000
    expect(u.report('week').totals.input).toBe(1)
    expect(u.report('all').totals.input).toBe(16)
    u.flush()
    expect(statSync(join(dir, 'usage.json')).mode & 0o777).toBe(0o600)
    expect(createUsage(dir, () => now).report('all').totals.input).toBe(16)
  })
  test('a damaged history is kept as a copy; one from a newer version is left alone and said (ADR-172)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fcr-usage-'))
    const file = join(dir, 'usage.json')
    writeFileSync(file, 'oops')
    const u = createUsage(dir)
    u.record({ provider: 'p', account: acct, model: 'm1', tokens: t(10) })
    u.flush()
    const [copy] = setAsideIn(dir)
    expect(copy!.file).toBe('usage.json')
    expect(readFileSync(copy!.copy, 'utf8')).toBe('oops')
    expect(createUsage(dir).report('all').totals.input).toBe(10)
    const newer = JSON.stringify({ version: 2, all: [] })
    writeFileSync(file, newer)
    const v2 = createUsage(dir)
    v2.record({ provider: 'p', account: acct, model: 'm1', tokens: t(10) })
    v2.flush()
    expect(v2.report('all')).toMatchObject({ newer: true })
    expect(readFileSync(file, 'utf8')).toBe(newer)
  })
  test('claude -p /usage text becomes the two windows, only in this computer\'s time zone, and the active login is named', () => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    const now = new Date(2026, 11, 9, 20, 0).getTime()
    const text = `You are using your subscription\n\nCurrent session: 19% used · resets Dec 9 at 10:29pm (${tz})\nCurrent week (all models): 81% used · resets Dec 12 at 12:59pm (${tz})\nCurrent week (Fable): 2% used · resets Dec 12 at 12:59pm (${tz})\n`
    const l = parseUsage(text, now)!
    expect(l.fiveHour).toEqual({ utilization: 0.19, resetsAt: new Date(2026, 11, 9, 22, 30).getTime() / 1000 })
    expect(l.sevenDay).toEqual({ utilization: 0.81, resetsAt: new Date(2026, 11, 12, 13, 0).getTime() / 1000 })
    // The exact time already known wins over the minute-precision text.
    const exact = new Date(2026, 11, 9, 22, 30).getTime() / 1000 + 20
    expect(parseUsage(text, now, { fiveHour: { utilization: 0.1, resetsAt: exact }, seenAt: 1 })!.fiveHour!.resetsAt).toBe(exact)
    expect(parseUsage(text.replaceAll(tz, 'Mars/Base'), now)).toBeNull()
    expect(parseUsage('Using an API key', now)).toBeNull()
    const u = createUsage(mkdtempSync(join(tmpdir(), 'fcr-usage-')), () => now)
    u.limit('a1', l)
    u.setActive({ id: 'a1', label: 'a@x.test', plan: 'max', kind: 'login' })
    expect(u.report('today').active).toEqual({ id: 'a1', label: 'a@x.test', plan: 'max' })
  })
  test('limits are shown only while the window is still open, and only when well formed', () => {
    const now = Date.now()
    const u = createUsage(mkdtempSync(join(tmpdir(), 'fcr-usage-')), () => now)
    u.limit('a1', { fiveHour: { utilization: 0.4, resetsAt: now / 1000 + 60 }, sevenDay: { utilization: 0.1, resetsAt: now / 1000 - 60 } })
    expect(Object.values(u.report('all').limits)[0]).toMatchObject({ fiveHour: { utilization: 0.4 } })
    expect((Object.values(u.report('all').limits)[0] as any).sevenDay).toBeUndefined()
    expect(claudeLimits({ rate_limit_info: { unifiedWindows: { five_hour: { utilization: 50, resetsAt: 5 } } } })).toBeNull()
    expect(claudeLimits({ rate_limit_info: { unifiedWindows: { five_hour: { utilization: 1.2, resetsAt: 5 } } } })).toMatchObject({ fiveHour: { utilization: 1.2 } })
    expect(claudeLimits({})).toBeNull()
  })
  test('account ids are stable, differ per login, and never hold the key or the email', () => {
    expect(claudeAccount({ email: 'a@x.test', orgId: 'o' })!.id).toBe(claudeAccount({ email: 'a@x.test', orgId: 'o' })!.id)
    expect(claudeAccount({ email: 'a@x.test', orgId: 'o' })!.id).not.toBe(claudeAccount({ email: 'b@x.test', orgId: 'o' })!.id)
    expect(claudeAccount({ authMethod: 'api_key' })!.label).toContain('api_key')
    const k = keyAccount('sk-secret-abcdef', 'Nexus')
    expect(JSON.stringify(k)).not.toContain('secret')
    expect(keyAccount('other-key', 'Nexus').id).not.toBe(k.id)
  })
  test('usage survives a restart, counts once, and keeps accounts apart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fcr-usage-'))
    const t = { input: 10, output: 5, cacheRead: 3, cacheWrite: 1 }
    const a = claudeAccount({ email: 'a@x.test', orgId: 'o' })!
    const b = claudeAccount({ email: 'b@x.test', orgId: 'o' })!
    const u = createUsage(dir)
    u.record({ provider: 'claude-local', account: a, model: 'm', tokens: t })
    u.record({ provider: 'claude-local', account: b, model: 'm', tokens: t })
    u.record({ provider: 'claude-local', account: a, model: 'm', tokens: null })
    u.flush()
    const r = createUsage(dir).report('all')
    expect(r.rows.length).toBe(2)
    expect(r.totals).toMatchObject({ input: 20, output: 10, cacheRead: 6, turns: 3, unreported: 1 })
  })
  test('a rotated key keeps its usage account only when told; a key and an account can be removed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fcr-rot-'))
    const r = start(0, { keyPath: join(dir, 'key'), fetch: fakeFetch, dataDir: dir })
    const c = (path: string, method: string, body?: unknown) => fetch(r.url + path, { method, headers: { authorization: `Bearer ${r.token}`, 'content-type': 'application/json', origin: r.url }, body: body ? JSON.stringify(body) : undefined })
    const rows = async () => ((await (await c('/api/usage?range=all', 'GET')).json()) as any).rows.map((x: any) => x.accountId)
    const chat = () => c('/api/chat', 'POST', { messages: [{ role: 'user', content: 'hi' }] })
    await c('/api/key', 'PUT', { key: 'first-key-123456' })
    await chat()
    const first = keyAccount('first-key-123456', 'Flisk inference').id
    expect(await rows()).toEqual([first])
    // Same account: the new key counts into the old account.
    expect(await (await c('/api/key', 'PUT', { key: 'second-key-123456', sameAccount: true })).json()).toEqual({ ok: true, sameAccount: true })
    await chat()
    expect(await rows()).toEqual([first])
    // Not said: a new account, and a mistyped one can be removed unless a saved key still counts into it.
    await c('/api/key', 'PUT', { key: 'typo-key-123456' })
    await chat()
    const typo = keyAccount('typo-key-123456', 'Flisk inference').id
    expect((await rows()).sort()).toEqual([first, typo].sort())
    expect((await c(`/api/usage/account?id=${typo}`, 'DELETE')).status).toBe(409)
    expect((await c('/api/key?provider=flisk', 'DELETE')).status).toBe(200)
    expect(await c('/api/status', 'GET').then((x) => x.json())).toMatchObject({ trial: true })
    expect((await c(`/api/usage/account?id=${typo}`, 'DELETE')).status).toBe(200)
    expect(await rows()).toEqual([first])
    expect((await c('/api/usage/account?id=nope', 'DELETE')).status).toBe(404)
    r.server.stop(true)
  })
  test('two processes on one folder add their counts instead of overwriting each other', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fcr-usage-'))
    const t = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }
    const a = claudeAccount({ email: 'a@x.test', orgId: 'o' })!
    const one = createUsage(dir)
    const two = createUsage(dir)
    one.record({ provider: 'claude-local', account: a, model: 'm', tokens: t })
    two.record({ provider: 'claude-local', account: a, model: 'm', tokens: t })
    one.flush()
    two.flush()
    one.record({ provider: 'claude-local', account: a, model: 'm', tokens: t })
    one.flush()
    expect(createUsage(dir).report('all').totals).toMatchObject({ input: 30, turns: 3 })
  })
  test('GET /api/usage needs the session and a known range', async () => {
    expect((await fetch(s.url + '/api/usage')).status).toBeGreaterThanOrEqual(400)
    expect((await call('/api/usage?range=today', 'GET')).status).toBe(200)
    expect((await call('/api/usage?range=bogus', 'GET')).status).toBe(400)
  })
  test('POST /api/usage/refresh does not start claude while Claude (this computer) is off', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fcr-refresh-'))
    const bin = join(dir, 'claude')
    writeFileSync(bin, `#!/bin/sh\ntouch ${join(dir, 'ran')}\n`, { mode: 0o700 })
    const off = start(0, { dataDir: dir, claude: { bin } })
    try {
      const res = await fetch(off.url + '/api/usage/refresh', { method: 'POST', headers: { authorization: `Bearer ${off.token}`, 'content-type': 'application/json', origin: off.url } })
      expect(res.status).toBe(200)
      expect(existsSync(join(dir, 'ran'))).toBe(false)
    } finally { off.server.stop(true) }
  })
})

test('the file log redacts secrets, is private, and rotates at the limit', async () => {
  const { createFileLog } = await import('./filelog')
  const dir = mkdtempSync(join(tmpdir(), 'flisk-log-'))
  const log = createFileLog(dir, (l) => l.replaceAll('sk-secret', '[redacted]'), 200)
  log.write('boom sk-secret')
  expect(readFileSync(log.path, 'utf8')).toContain('boom [redacted]')
  expect(readFileSync(log.path, 'utf8')).not.toContain('sk-secret')
  expect(statSync(log.path).mode & 0o777).toBe(0o600)
  for (let i = 0; i < 10; i++) log.write('x'.repeat(50))
  expect(statSync(`${log.path}.1`).size).toBeGreaterThan(0)
  rmSync(dir, { recursive: true, force: true })
})

test('a message or a mode change to a task of an ended Factory run is refused with 409 (#537)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fcr-ended-'))
  mkdirSync(join(dir, 'factory'))
  writeFileSync(join(dir, 'factory', 'r1.json'), JSON.stringify({ id: 'r1', state: 'done', goal: 'g', planTask: 'plan-1', items: [{ id: 'i1', task: 'item-1', state: 'done', deps: [], files: [], predicates: [] }], journal: [] }))
  const e = start(0, { keyPath, fetch: fakeFetch, dataDir: dir })
  try {
    const say = 'This Factory run has ended, so its task takes no more messages. Start a new goal to do more.'
    for (const task of ['plan-1', 'item-1']) {
      const m = await fetch(`${e.url}/api/tasks/${task}/messages`, { method: 'POST', headers: { authorization: `Bearer ${e.token}`, 'content-type': 'application/json', origin: e.url }, body: JSON.stringify({ content: 'hi' }) })
      expect([m.status, ((await m.json()) as any).error]).toEqual([409, say])
      const c = await fetch(`${e.url}/api/tasks/${task}/mode`, { method: 'POST', headers: { authorization: `Bearer ${e.token}`, 'content-type': 'application/json', origin: e.url }, body: JSON.stringify({ mode: 'autopilot' }) })
      expect([c.status, ((await c.json()) as any).error]).toEqual([409, say])
    }
  } finally { e.server.stop(true) }
})

test('a task made over MCP gets a worktree unless it asks for the folder, and the answer says where it works (ADR-179)', () => {
  expect(mcpNewTask({ prompt: 'x' })).toMatchObject({ workIn: 'worktree', goal: { text: 'x' } })
  expect(mcpNewTask({ prompt: 'x', workIn: 'folder' })).toMatchObject({ workIn: 'folder' })
  expect(() => mcpNewTask({ prompt: 'x', workIn: 'cloud' })).toThrow('workIn must be')
  expect(mcpWhere({ worktree: { path: '/w/x', branch: 'claude/x' } })).toBe('It works in /w/x on branch claude/x.')
  expect(mcpWhere({ worktreeError: 'disk full' })).toContain('no worktree was made: disk full')
})
describe('the agent key (ADR-153)', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'fcr-api-'))
  const a = start(0, { keyPath, fetch: fakeFetch, dataDir, agentApi: true })
  afterAll(() => a.server.stop(true))
  const key = () => JSON.parse(readFileSync(join(dataDir, 'agent-api.json'), 'utf8')) as { url: string; token: string }
  const drive = (path: string, method = 'GET', body?: unknown, extra: Record<string, string> = {}) =>
    fetch(a.url + path, { method, headers: { authorization: `Bearer ${key().token}`, 'content-type': 'application/json', ...extra }, body: body ? JSON.stringify(body) : undefined })

  test('creates, lists and reads tasks in Co-pilot only, and reaches nothing else', async () => {
    expect(statSync(a.agentApi!).mode & 0o777).toBe(0o600)
    expect(key().url).toBe(a.url)
    const made = await (await drive('/api/tasks', 'POST', { goal: { text: 'hi', budget: { unit: 'steps', ceiling: 5 } }, mode: 'autopilot' })).json() as any
    expect(made.mode).toBe('ask')
    expect(((await (await drive('/api/tasks')).json()) as any).tasks.map((t: any) => t.id)).toContain(made.id)
    expect((await drive(`/api/tasks/${made.id}/messages`)).status).toBe(200)
    expect(((await (await drive(`/api/tasks/${made.id}`)).json()) as any).id).toBe(made.id)
    expect((await drive('/api/tasks/nope')).status).toBe(404)
    for (const [path, method] of [['/api/settings', 'PUT'], ['/api/key', 'PUT'], ['/api/autopilot', 'POST'], ['/api/autopilot', 'DELETE'], [`/api/tasks/${made.id}/mode`, 'POST'], ['/api/approvals', 'GET'], ['/api/undo', 'POST'], [`/api/tasks/${made.id}`, 'POST'], [`/api/tasks/${made.id}`, 'DELETE']]) {
      expect([path, (await drive(path, method, method === 'GET' ? undefined : {})).status]).toEqual([path, 403])
    }
    // A page cannot use it: it would send an Origin.
    expect((await drive('/api/tasks', 'GET', undefined, { origin: a.url })).status).toBe(403)
    expect((await fetch(a.url + '/api/tasks', { headers: { authorization: 'Bearer nope' } })).status).toBe(403)
  })

  test('the MCP lists its tools and the tasks through the key, and the key file goes at shutdown', async () => {
    const mcp = Bun.spawn(['bun', join(import.meta.dir, '../../bin/flisk-code-mcp.ts')], { stdin: 'pipe', stdout: 'pipe', env: { ...process.env, FLISK_AGENT_API: a.agentApi! } })
    const lines = (async function* () { let buf = ''; for await (const c of mcp.stdout) { buf += new TextDecoder().decode(c); let i; while ((i = buf.indexOf('\n')) >= 0) { yield JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1) } } })()
    const ask = async (id: number, method: string, params = {}) => { mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); return (await lines.next()).value }
    expect((await ask(1, 'initialize', { protocolVersion: '2025-06-18' })).result.serverInfo.name).toBe('flisk-code')
    expect((await ask(2, 'tools/list')).result.tools.map((t: any) => t.name)).toEqual(['create_task', 'send_message', 'read_task', 'task_status', 'wait_task', 'list_tasks', 'stop_task', 'factory_propose', 'factory_status', 'babysit_add', 'babysit_list', 'babysit_status'])
    expect((await ask(3, 'tools/call', { name: 'list_tasks', arguments: {} })).result.content[0].text).toContain('model flisk-wolf-chat')
    // task_status is the summary as JSON; read_task cuts a message at 2000 chars unless full is true; 
    const made = await (await drive('/api/tasks', 'POST', { goal: { text: 'long', budget: { unit: 'steps', ceiling: 5 } } })).json() as any
    await drive(`/api/tasks/${made.id}/messages`, 'POST', { content: 'x'.repeat(3000) })
    const tool = async (id: number, name: string, args: object) => (await ask(id, 'tools/call', { name, arguments: { id: made.id, ...args } })).result.content[0].text as string
    expect(JSON.parse(await tool(4, 'task_status', {}))).toMatchObject({ id: made.id, working: false, waiting: false, dir: expect.any(String) })
    expect((await tool(5, 'read_task', {})).match(/x+/)![0]).toHaveLength(2000)
    expect((await tool(6, 'read_task', { full: true })).match(/x+/)![0]).toHaveLength(3000)
    // An idle task does not change by itself, so there is nothing to wait for (issue 369).
    expect(await tool(7, 'wait_task', { timeoutSec: 30 })).toStartWith('not working: ')
    expect(await tool(10, 'task_status', { id: 'nope' })).toContain('no task nope')
    mcp.kill()
    await a.shutdown()
    expect(existsSync(join(dataDir, 'agent-api.json'))).toBe(false)
  })
})

test('the MCP names a refused prompt, bounds read_task, and does not wait for a task that waits for the person (issues 365, 368, 369)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fcr-mcp-'))
  const long = Array.from({ length: 1500 }, (_, i) => ({ role: 'assistant', content: `${i} ${'x'.repeat(1900)}` }))
  let task: Record<string, unknown> = { id: 't1', title: 'one', working: false, waiting: true, messages: 1 }
  const fake = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (req) => {
    const url = new URL(req.url)
    if (req.method === 'POST' && url.pathname === '/api/tasks') return Response.json({ id: 't1' })
    if (req.method === 'POST') return Response.json({ error: 'Add a key first', code: 'no-key' }, { status: 409 })
    if (!url.pathname.endsWith('/messages')) return Response.json(task)
    const from = Number(url.searchParams.get('since'))
    return Response.json({ from, total: long.length, messages: long.slice(from) })
  } })
  writeFileSync(join(dir, 'api.json'), JSON.stringify({ url: `http://127.0.0.1:${fake.port}`, token: 'x' }))
  const mcp = Bun.spawn(['bun', join(import.meta.dir, '../../bin/flisk-code-mcp.ts')], { stdin: 'pipe', stdout: 'pipe', env: { ...process.env, FLISK_AGENT_API: join(dir, 'api.json') } })
  const lines = (async function* () { let buf = ''; for await (const c of mcp.stdout) { buf += new TextDecoder().decode(c); let i; while ((i = buf.indexOf('\n')) >= 0) { yield JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1) } } })()
  const tool = async (name: string, args: object) => { mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { id: 't1', ...args } } })}\n`); const { result } = (await lines.next()).value; return { text: result.content[0].text as string, isError: !!result.isError } }
  try {
    const made = await tool('create_task', { prompt: 'go' })
    expect(made.isError).toBe(true)
    expect(made.text).toMatch(/^Created task t1, but it has not started\. Not sent: .*no-key/)

    const newest = (await tool('read_task', {})).text
    expect(newest.length).toBeLessThan(61_000)
    expect(newest).toContain('[1499] assistant: 1499 ')
    expect(newest).toMatch(/Earlier messages 0\.\.\d+ are not shown: read them with since: 0\.$/)
    const page = (await tool('read_task', { since: 10, limit: 2 })).text
    expect(page.match(/^\[\d+\]/gm)).toEqual(['[10]', '[11]'])
    expect(page).toEndWith('1488 more messages: go on with since: 12.')
    expect((await tool('read_task', { limit: 1 })).text.match(/^\[\d+\]/gm)).toEqual(['[1499]'])
    expect((await tool('read_task', { limit: 0 })).isError).toBe(true)

    const t0 = Date.now()
    expect((await tool('wait_task', { timeoutSec: 20 })).text).toStartWith('the person is needed: t1  waiting for your approval')
    expect(Date.now() - t0).toBeLessThan(5000)
    // A task that works is waited for: to its timeout, or until it changes.
    task = { ...task, waiting: false, working: true }
    expect((await tool('wait_task', { timeoutSec: 0.2 })).text).toStartWith('timed out')
    const waiting = tool('wait_task', { timeoutSec: 30 })
    await Bun.sleep(300)
    task = { ...task, working: false }
    expect((await waiting).text).toStartWith('changed: ')
  } finally {
    mcp.kill()
    fake.stop(true)
    rmSync(dir, { recursive: true, force: true })
  }
}, 20_000)

// bin/flisk-code-mcp.ts: what list_tasks and read_task say about a task.
test('list_tasks and read_task show the pull requests Flisk Code linked to a task, with their state', () => {
  const t = { id: 't1', title: 'fix the badge', pullRequests: [{ url: 'https://github.com/o/r/pull/860', number: 860, state: 'open' }, { url: 'https://github.com/o/r/pull/9' }] }
  expect(mcpPrs(t)).toBe('https://github.com/o/r/pull/860 (open) https://github.com/o/r/pull/9')
  expect(mcpLine(t)).toBe('t1  idle  fix the badge  PR https://github.com/o/r/pull/860 (open) https://github.com/o/r/pull/9')
})

test('list_tasks and read_task say whether the task reached its goal (ADR-164)', () => {
  expect(mcpLine({ id: 't3', title: 'x', outcome: { state: 'needs owner', note: 'approve the merge' } })).toBe('t3  idle, goal needs owner: approve the merge  x')
  expect(mcpLine({ id: 't3', title: 'x', outcome: { state: 'done', note: '' } })).toBe('t3  idle, goal done  x')
  expect(mcpLine({ id: 't3', title: 'x', working: true, outcome: { state: 'done', note: '' } })).toBe('t3  working  x')
})

test('a task without pull requests, or with junk in the list, adds nothing', () => {
  expect(mcpLine({ id: 't2', title: 'x' })).toBe('t2  idle  x')
  expect(mcpPrs({ pullRequests: [null, { number: 3 }, 'https://github.com/o/r/pull/1'] })).toBe('')
})

test('babysit_list and babysit_status describe a watch in one line, times in local HH:MM', () => {
  const hm = (ms: number) => new Date(ms).toTimeString().slice(0, 5)
  const at = new Date(2026, 0, 5, 14, 3).getTime()
  const w = { id: 'w1', task: 't9', url: 'https://github.com/o/r/pull/12', number: 12, days: 1, openedAt: 0, addedAt: 0, state: 'needs-you', why: 'CI is red twice', next: at, step: 2, fixes: 1, until: at + 1000, plan: [at, at + 3600_000] }
  expect(mcpWatchLine(w)).toBe(`#12 needs you  https://github.com/o/r/pull/12  task t9  next ${hm(at)}  — CI is red twice`)
  expect(mcpWatchLine({ ...w, state: 'done', next: null, why: undefined })).toBe('#12 done  https://github.com/o/r/pull/12  task t9  ended')
  expect(mcpWatchDetail(w)).toBe(`${mcpWatchLine(w)}\nplanned ${hm(at)}, ${hm(at + 3600_000)}`)
  expect(mcpWatchDetail({ ...w, plan: [], why: undefined })).toBe(`#12 needs you  https://github.com/o/r/pull/12  task t9  next ${hm(at)}\nplanned none`)
})

test('a planned or fixing watch is not called ended; status prefers the live, newest watch; bad input is refused', () => {
  const hm = (ms: number) => new Date(ms).toTimeString().slice(0, 5)
  const at = new Date(2026, 0, 5, 14, 3).getTime()
  const w = { id: 'w1', task: 't9', url: 'https://github.com/o/r/pull/12', number: 12, state: 'planned', next: null, plan: [at], addedAt: 1 }
  expect(mcpWatchLine(w)).toBe(`#12 planned  https://github.com/o/r/pull/12  task t9  not started, first check ${hm(at)}`)
  expect(mcpWatchLine({ ...w, state: 'fixing' })).toBe('#12 fixing  https://github.com/o/r/pull/12  task t9  fixing now')
  expect(mcpWatchLine({ ...w, state: 'green' })).toBe('#12 green  https://github.com/o/r/pull/12  task t9  ended')
  const old = { ...w, id: 'old', state: 'done', addedAt: 5 }
  const live = { ...w, id: 'live', state: 'waiting', addedAt: 2 }
  expect(mcpPickWatch([old, live], { url: w.url })).toEqual([live])
  expect(mcpPickWatch([old], { url: w.url })).toEqual([old])
  expect(mcpPickWatch([old, live, { ...live, id: 'other', task: 't2' }], { url: w.url }).map((x: any) => x.id)).toEqual(['live', 'other'])
  expect(mcpPickWatch([old, live], { id: 'old' })).toEqual([old])
  expect(mcpBabysitBody({ task: 't9' })).toEqual({ task: 't9' })
  expect(mcpBabysitBody({ task: 't9', days: 3, urls: [w.url] })).toEqual({ task: 't9', days: 3, urls: [w.url] })
  expect(() => mcpBabysitBody({ task: 't9', days: '3' })).toThrow('days must be 1, 3 or 7')
  expect(() => mcpBabysitBody({ task: 't9', urls: w.url })).toThrow('urls must be a non-empty list of pull request links')
  expect(() => mcpBabysitBody({ task: 't9', urls: [] })).toThrow('urls must be a non-empty list')
})

test('list_tasks names a task as the sidebar does and says when its turn did not finish', () => {
  const text = 'https://github.com/flisk-sh/code/actions/runs/123456789012/job/98765432101234567890 failed again, find out why it did'
  expect(mcpLine({ id: 't', goal: { text }, ended: 'halted' })).toBe(`t  halted  ${readableTitle(text)}`)
  // A turn that failed for the machine is not idle: the agent API says why (ADR-160).
  expect(mcpLine({ id: 't', goal: { text }, ended: 'halted', failure: 'disk full' })).toBe(`t  stopped: disk full  ${readableTitle(text)}`)
})

test('/loop makes one routine per prompt, only once a message was accepted, and the thread shows what was typed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fcr-loop-'))
  const sent: string[] = []
  const model = (async (_u: any, init: any) => { sent.push(init.body); return Response.json({ model: 'm', choices: [{ message: { content: 'ok' } }] }) }) as unknown as typeof fetch
  const file = join(dir, 'key')
  const app = start(0, { keyPath: file, fetch: model, dataDir: join(dir, 'data'), projectRoot: dir, baseUrl: 'https://own.example' }) // no free trial there
  const api = async (path: string, method = 'GET', body?: unknown) => (await (await fetch(app.url + path, { method, headers: { authorization: `Bearer ${app.token}`, 'content-type': 'application/json', origin: app.url }, body: body ? JSON.stringify(body) : undefined })).json()) as any
  const { id } = await api('/api/tasks', 'POST', { goal: { text: 'loop', budget: { unit: 'steps', ceiling: 5 } } })
  const typed = '/loop 10m check the build'
  await api(`/api/tasks/${id}/messages`, 'POST', { content: typed })
  expect((await api('/api/routines')).routines).toHaveLength(0) // no key: nothing was sent
  saveKey(file, 'fi-secret123456')
  await api(`/api/tasks/${id}/messages`, 'POST', { content: typed })
  await api(`/api/tasks/${id}/messages`, 'POST', { content: typed })
  expect((await api('/api/routines')).routines).toHaveLength(1)
  expect((await api(`/api/tasks/${id}/messages`)).messages.filter((m: any) => m.role === 'user').map((m: any) => m.content)).toEqual([typed, typed])
  expect(sent[0]).toContain('made a routine')
  // A typed /loop for the same task takes the new interval and turns a paused routine on; no key takes that back.
  const [made] = (await api('/api/routines')).routines
  await api(`/api/routines/${made.id}`, 'POST', { enabled: false })
  await api(`/api/tasks/${id}/messages`, 'POST', { content: '/loop 5m check the build' })
  const after = (await api('/api/routines')).routines
  expect(after).toHaveLength(1)
  expect(after[0]).toMatchObject({ enabled: true, schedule: { every: 'minutes', interval: 5 } })
  expect(sent.at(-1)).toContain('it now runs every 5 minutes')
  app.server.stop(true)
  app.approval.server.stop(true)
  await app.shutdown()
  rmSync(dir, { recursive: true, force: true })
})

test('send_message throws when the server refuses the message (a working task), and says Sent only when it was taken (#207)', async () => {
  const busy = (async () => { throw new Error('POST /api/tasks/t1/messages: 409 {"error":"This task is still working. Wait for it, or press Stop.","code":"busy"}') }) as any
  await expect(mcpSendMessage('t1', 'hi', busy, 50)).rejects.toThrow(/Not sent: task t1 is still working/)
  const gone = (async () => { throw new Error('POST /api/tasks/nope/messages: 404 {"error":"unknown task"}') }) as any
  await expect(mcpSendMessage('nope', 'hi', gone, 50)).rejects.toThrow(/Not sent: .*404/)
  // The turn runs long: the POST is still open after the grace, which is a message taken.
  const running = (() => new Promise(() => {})) as any
  expect(await mcpSendMessage('t1', 'hi', running, 50)).toStartWith('Sent.')
})

// End to end for #207: a real server with a turn in flight, and the real MCP code path (no mocked POST).
test('send_message to a task whose turn is running throws "Not sent" and the message is not in the transcript (#207)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fcr-e2e-'))
  saveKey(join(dir, 'key'), 'fi-secret123456')
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const slowFetch = (async () => { await gate; return Response.json({ model: 'm', choices: [{ message: { content: 'done' } }] }) }) as unknown as typeof fetch
  const p = start(0, { keyPath: join(dir, 'key'), fetch: slowFetch, dataDir: dir, agentApi: true })
  const key = JSON.parse(readFileSync(join(dir, 'agent-api.json'), 'utf8')) as { url: string; token: string }
  const api = (path: string, method = 'GET', body?: unknown) => fetch(p.url + path, { method, headers: { authorization: `Bearer ${key.token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  try {
    const made = await (await api('/api/tasks', 'POST', { goal: { text: 'long', budget: { unit: 'steps', ceiling: 5 } } })).json() as any
    const first = api(`/api/tasks/${made.id}/messages`, 'POST', { content: 'first' })
    for (let i = 0; i < 50 && !((await (await api(`/api/tasks/${made.id}`)).json()) as any).working; i++) await Bun.sleep(50)
    expect(((await (await api(`/api/tasks/${made.id}`)).json()) as any).working).toBe(true)
    // The MCP's own `call` reads the key file named at import time (the person's real one), so the POST goes to this server by hand.
    const post = (async (method: string, path: string, body?: unknown) => {
      const res = await api(path, method, body)
      const text = await res.text()
      if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 300)}`)
      return text ? JSON.parse(text) : {}
    }) as any
    await expect(mcpSendMessage(made.id, 'second', post)).rejects.toThrow(/Not sent: task .* is still working/)
    const rows = ((await (await api(`/api/tasks/${made.id}/messages`)).json()) as any).messages.map((m: any) => m.content)
    expect(rows).toContain('first')
    expect(rows).not.toContain('second')
    release()
    await first
  } finally {
    release()
    await p.shutdown()
  }
}, 20_000)

test('read_task says what each turn used, and passes on the warning (ADR-166)', () => {
  const turns = [{ steps: 3, input: 1000, output: 200, cacheRead: 2_000_000, cacheWrite: 0 }]
  expect(mcpUsage({ usage: turns[0], turns, tokenWarning: 'This task passed 1M tokens.' })).toBe('usage: 2.0M tokens in all\n  turn: 3 steps, 2.0M tokens (input 1.0K, output 200, cache read 2.0M, cache write 0)\nWARNING: This task passed 1M tokens.')
  expect(mcpUsage({})).toBe('')
})
