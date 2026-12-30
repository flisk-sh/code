import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { start } from './index'
import { startTerminal } from './terminal'
import { argvLine as serverArgvLine } from '../../packages/core/src/command'
import { argvLine, commandOutput, keepEnds, pasteable, shellLines } from '../web/model.js'
import { APPROVAL_TTL_MS, canonicalJson, checkHost, checkOrigin, cookieExchange, payloadHash, startApprovalServer, type Decision } from './approval'

const SECRET = 'a'.repeat(64)

function freePort(): number {
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') })
  const port = probe.port as number
  probe.stop(true)
  return port
}

function boot(now = Date.now) {
  const port = freePort()
  const s = startApprovalServer({ port, secret: SECRET, now })
  const origin = `http://127.0.0.1:${port}`
  const payload = { tool: 'run_command', argv: ['bun', 'test'], cwd: '/repo' }
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${origin}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin, 'x-approval-nonce': SECRET, ...headers },
      body: JSON.stringify(body),
    })
  return { s, origin, port, payload, post, stop: () => s.server.stop(true) }
}

describe('the decision log hears each card once (ADR-118)', () => {
  test('approve, deny, expiry and withdrawal, with the payload hash; a log that fails approves nothing', async () => {
    let clock = 1_000
    let broken = false
    const heard: Decision[] = []
    const port = freePort()
    const s = startApprovalServer({ port, secret: SECRET, now: () => clock, ttlMs: 1_000, onDecision: (d) => { if (broken) throw new Error('disk full'); heard.push(d) } })
    const origin = `http://127.0.0.1:${port}`
    const post = (path: string, card: { approvalId: string; payloadSha256: string }) => fetch(`${origin}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin, 'x-approval-nonce': SECRET }, body: JSON.stringify({ ...card, nonce: SECRET }) })
    const cards = Array.from({ length: 5 }, (_, n) => s.mint({ n }))
    await post('/approve', cards[0]!)
    expect((await post('/approve', cards[0]!)).status).toBe(409)
    await post('/deny', cards[1]!)
    s.cancel(cards[2]!.approvalId)
    broken = true
    expect((await post('/approve', cards[3]!)).status).toBe(500)
    expect(s.status(cards[3]!.approvalId)).toBe('pending')
    broken = false
    expect((await post('/approve', cards[3]!)).status).toBe(200)
    // Nobody asks about the last one again: it is heard when it is swept.
    clock = 10_000
    s.mint({ n: 9 })
    s.status(cards[4]!.approvalId)
    expect(heard).toEqual((['approved', 'denied', 'withdrawn', 'approved', 'expired'] as const).map((decision, i) => ({ ...cards[[0, 1, 2, 3, 4][i]!]!, decision, payload: { n: i } })))
    s.server.stop(true)
  })
})

describe('minting', () => {
  test('approval ids are 128-bit hex and unique', () => {
    const { s, payload, stop } = boot()
    const ids = new Set<string>()
    for (let i = 0; i < 200; i++) {
      const { approvalId } = s.mint(payload)
      expect(approvalId).toMatch(/^[0-9a-f]{32}$/)
      ids.add(approvalId)
    }
    expect(ids.size).toBe(200)
    stop()
  })

  test('canonical hash ignores key order and changes with content', () => {
    expect(payloadHash({ a: 1, b: { c: [1, 2], d: 'x' } })).toBe(payloadHash({ b: { d: 'x', c: [1, 2] }, a: 1 }))
    expect(payloadHash({ a: 1 })).not.toBe(payloadHash({ a: 2 }))
    expect(canonicalJson({ z: undefined, y: null })).toBe('{"y":null,"z":null}')
  })

  test('ttlMs option sets the expiry of minted approvals', () => {
    let clock = 5_000
    const port = freePort()
    const s = startApprovalServer({ port, secret: SECRET, now: () => clock, ttlMs: 1_000 })
    const { approvalId } = s.mint({ tool: 'run_command' })
    clock += 999
    expect(s.status(approvalId)).toBe('pending')
    clock += 1
    expect(s.status(approvalId)).toBe('expired')
    s.server.stop(true)
  })

  test('without ttlMs the default APPROVAL_TTL_MS applies', () => {
    let clock = 5_000
    const port = freePort()
    const s = startApprovalServer({ port, secret: SECRET, now: () => clock })
    const { approvalId } = s.mint({ tool: 'run_command' })
    clock += APPROVAL_TTL_MS - 1
    expect(s.status(approvalId)).toBe('pending')
    clock += 1
    expect(s.status(approvalId)).toBe('expired')
    s.server.stop(true)
  })

  test('expired and decided records are evicted so the record count stays bounded', () => {
    let clock = 1_000
    const port = freePort()
    const s = startApprovalServer({ port, secret: SECRET, now: () => clock, ttlMs: 1_000 })
    for (let i = 0; i < 5_000; i++) {
      s.mint({ i })
      clock += 1_000
    }
    expect(s.recordCount()).toBeLessThanOrEqual(4)
    s.server.stop(true)
  })
})

describe('approve and deny', () => {
  test('correct request approves once and the status is read back', async () => {
    const { s, payload, post, stop } = boot()
    const { approvalId, payloadSha256 } = s.mint(payload)
    const res = await post('/approve', { approvalId, payloadSha256, nonce: SECRET })
    expect(res.status).toBe(200)
    expect(s.status(approvalId)).toBe('approved')
    stop()
  })

  test('a token cap is taken from 0.1 to 1000 million, and only by a card that shows one', async () => {
    const { s, payload, post, stop } = boot()
    const run = s.mint({ ...payload, tokenCap: 50_000_000 }), other = s.mint(payload)
    expect((await post('/approve', { ...other, nonce: SECRET, tokens: 5_000_000 })).status).toBe(400)
    for (const tokens of [0, 99_999, 1.5e6 + 0.5, 1_000_000_001, '5000000', null]) expect((await post('/approve', { ...run, nonce: SECRET, tokens })).status).toBe(400)
    expect(s.status(run.approvalId)).toBe('pending')
    expect((await post('/approve', { ...run, nonce: SECRET, tokens: 5_000_000 })).status).toBe(200)
    expect(s.extra(run.approvalId).tokens).toBe(5_000_000)
    stop()
  })

  test('deny path records denied', async () => {
    const { s, payload, post, stop } = boot()
    const { approvalId, payloadSha256 } = s.mint(payload)
    expect((await post('/deny', { approvalId, payloadSha256, nonce: SECRET })).status).toBe(200)
    expect(s.status(approvalId)).toBe('denied')
    stop()
  })

  test('a card the asker gave up on reads as expired, a denied one as denied', async () => {
    const { s, payload, post, stop } = boot()
    const gone = s.mint(payload)
    s.cancel(gone.approvalId)
    expect(s.status(gone.approvalId)).toBe('expired')
    expect((await post('/deny', { ...gone, nonce: SECRET })).status).toBe(410)
    const declined = s.mint(payload)
    await post('/deny', { ...declined, nonce: SECRET })
    s.cancel(declined.approvalId)
    expect(s.status(declined.approvalId)).toBe('denied')
    stop()
  })

  test('replay of a decided id is rejected', async () => {
    const { s, payload, post, stop } = boot()
    const { approvalId, payloadSha256 } = s.mint(payload)
    await post('/approve', { approvalId, payloadSha256, nonce: SECRET })
    const again = await post('/deny', { approvalId, payloadSha256, nonce: SECRET })
    expect(again.status).toBe(409)
    expect(s.status(approvalId)).toBe('approved')
    stop()
  })

  test('stale payloadSha256 is rejected and the approval stays pending', async () => {
    const { s, payload, post, stop } = boot()
    const { approvalId } = s.mint(payload)
    const res = await post('/approve', { approvalId, payloadSha256: payloadHash({ other: 1 }), nonce: SECRET })
    expect(res.status).toBe(409)
    expect(s.status(approvalId)).toBe('pending')
    stop()
  })

  test('unknown id gets 404 and expired id gets 410', async () => {
    let clock = 1_000
    const { s, payload, post, stop } = boot(() => clock)
    const { approvalId, payloadSha256 } = s.mint(payload)
    expect((await post('/approve', { approvalId: 'f'.repeat(32), payloadSha256, nonce: SECRET })).status).toBe(404)
    clock += APPROVAL_TTL_MS
    expect((await post('/approve', { approvalId, payloadSha256, nonce: SECRET })).status).toBe(410)
    expect(s.status(approvalId)).toBe('expired')
    stop()
  })

  test('wrong nonce header or body nonce is rejected', async () => {
    const { s, payload, post, stop } = boot()
    const { approvalId, payloadSha256 } = s.mint(payload)
    const bad = 'b'.repeat(64)
    expect((await post('/approve', { approvalId, payloadSha256, nonce: SECRET }, { 'x-approval-nonce': bad })).status).toBe(403)
    expect((await post('/approve', { approvalId, payloadSha256, nonce: bad })).status).toBe(403)
    expect(s.status(approvalId)).toBe('pending')
    stop()
  })

  test('form and text/plain posts are rejected with 415', async () => {
    const { s, payload, origin, stop } = boot()
    const { approvalId, payloadSha256 } = s.mint(payload)
    const form = await fetch(`${origin}/approve`, {
      method: 'POST', headers: { origin, 'x-approval-nonce': SECRET, 'content-type': 'application/x-www-form-urlencoded' },
      body: `approvalId=${approvalId}`,
    })
    const text = await fetch(`${origin}/approve`, {
      method: 'POST', headers: { origin, 'x-approval-nonce': SECRET, 'content-type': 'text/plain' },
      body: JSON.stringify({ approvalId, payloadSha256, nonce: SECRET }),
    })
    expect(form.status).toBe(415)
    expect(text.status).toBe(415)
    expect(s.status(approvalId)).toBe('pending')
    stop()
  })
})

describe('cross-origin POST rejection (ADR-105 test a)', () => {
  test('a page on another localhost port cannot approve', async () => {
    const { s, payload, post, port, stop } = boot()
    const { approvalId, payloadSha256 } = s.mint(payload)
    for (const origin of ['http://evil.test', 'http://localhost:' + port, 'http://127.0.0.1:1', 'null', 'https://127.0.0.1:' + port]) {
      const res = await post('/approve', { approvalId, payloadSha256, nonce: SECRET }, { origin })
      expect(res.status).toBe(403)
      expect(res.headers.get('access-control-allow-origin')).toBeNull()
    }
    expect(s.status(approvalId)).toBe('pending')
    stop()
  })

  test('a POST with no Origin header is rejected', async () => {
    const { s, payload, port, stop } = boot()
    const { approvalId, payloadSha256 } = s.mint(payload)
    const res = await fetch(`http://127.0.0.1:${port}/approve`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-approval-nonce': SECRET },
      body: JSON.stringify({ approvalId, payloadSha256, nonce: SECRET }),
    })
    expect(res.status).toBe(403)
    expect(s.status(approvalId)).toBe('pending')
    stop()
  })

  test('a cross-site Sec-Fetch-Site is rejected', async () => {
    const { s, payload, post, stop } = boot()
    const { approvalId, payloadSha256 } = s.mint(payload)
    const res = await post('/approve', { approvalId, payloadSha256, nonce: SECRET }, { 'sec-fetch-site': 'cross-site' })
    expect(res.status).toBe(403)
    stop()
  })

  test('a preflight gets no CORS grant', async () => {
    const { origin, port, stop } = boot()
    const res = await fetch(`${origin}/approve`, {
      method: 'OPTIONS',
      headers: { origin: 'http://evil.test', 'access-control-request-method': 'POST', 'access-control-request-headers': 'x-approval-nonce,content-type' },
    })
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
    expect(res.status).toBe(405)
    void port
    stop()
  })

  test('bad Host gets 403 on every route', async () => {
    const { port, stop } = boot()
    try {
      // Raw node:http so the Host header is sent exactly as written (fetch would normalise it).
      const sendRaw = (method: string, path: string) =>
        new Promise<number>((resolve) => {
          const req = request(
            {
              host: '127.0.0.1', port, method, path,
              headers: { host: 'evil.test', origin: `http://127.0.0.1:${port}`, 'x-approval-nonce': SECRET, 'content-type': 'application/json' },
            },
            (res) => { res.resume(); resolve(res.statusCode ?? 0) },
          )
          req.on('error', () => resolve(0))
          req.end(JSON.stringify({ approvalId: 'f'.repeat(32), payloadSha256: 'x', nonce: SECRET }))
        })
      expect(await sendRaw('POST', '/approve')).toBe(403)
      expect(await sendRaw('POST', '/deny')).toBe(403)
      expect(await sendRaw('GET', '/anything')).toBe(403)
      // The helper itself still returns 403 for a bad Host.
      const req = new Request(`http://127.0.0.1:${port}/approve`, { method: 'POST', headers: { host: 'evil.test' } })
      expect(checkHost(req, port)?.status).toBe(403)
    } finally {
      stop()
    }
  })
})

describe('exact Host and Origin helpers', () => {
  test('checkOrigin requires the exact origin string', () => {
    const port = 7777
    const ok = new Request('http://127.0.0.1:7777/x', { headers: { origin: 'http://127.0.0.1:7777' } })
    const bad = new Request('http://127.0.0.1:7777/x', { headers: { origin: 'http://127.0.0.1:7777.evil.test' } })
    expect(checkOrigin(ok, port)).toBeNull()
    expect(checkOrigin(bad, port)?.status).toBe(403)
  })
})

describe('cookie exchange (ADR-121 D3)', () => {
  test('one-time token becomes an HttpOnly SameSite=Strict cookie, then the token is dead', async () => {
    const port = freePort()
    const ex = cookieExchange(port)
    const origin = `http://127.0.0.1:${port}`
    const req = (token: string, o = origin) =>
      new Request(`${origin}/session`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: o, host: `127.0.0.1:${port}` },
        body: JSON.stringify({ token }),
      })
    const token = ex.launchToken
    const first = await ex.exchange(req(token))
    expect(first.status).toBe(200)
    const cookie = first.headers.get('set-cookie') ?? ''
    expect(cookie).toMatch(/^fc_session_\d+=[0-9a-f]{64}; HttpOnly; SameSite=Strict; Path=\/$/)
    expect(cookie).not.toContain(token)
    expect((await ex.exchange(req(token))).status).toBe(403)
    expect((await ex.exchange(req(token, 'http://evil.test'))).status).toBe(403)
  })

  test('a spent link answers "link used", a wrong token before use answers "no token"', async () => {
    const port = freePort()
    const ex = cookieExchange(port)
    const origin = `http://127.0.0.1:${port}`
    const req = (token: string) => new Request(`${origin}/session`, { method: 'POST', headers: { 'content-type': 'application/json', origin, host: `127.0.0.1:${port}` }, body: JSON.stringify({ token }) })
    expect(await (await ex.exchange(req('wrong'))).text()).toBe('no token')
    const token = ex.launchToken
    await ex.exchange(req(token))
    const second = await ex.exchange(req(token))
    expect(second.status).toBe(403)
    expect(await second.text()).toBe('link used')
  })

  test('verify accepts the issued cookie and rejects others', async () => {
    const port = freePort()
    const ex = cookieExchange(port)
    const origin = `http://127.0.0.1:${port}`
    const res = await ex.exchange(new Request(`${origin}/session`, {
      method: 'POST', headers: { origin, host: `127.0.0.1:${port}` }, body: JSON.stringify({ token: ex.launchToken }),
    }))
    const value = (res.headers.get('set-cookie') ?? '').split(';')[0]
    expect(ex.verify(new Request(origin, { headers: { cookie: value } }))).toBe(true)
    expect(ex.verify(new Request(origin, { headers: { cookie: `fc_session_${port}=` + '0'.repeat(64) } }))).toBe(false)
    expect(ex.verify(new Request(origin))).toBe(false)
  })

  test('the cookie name carries the port, so a second instance does not log the first out', async () => {
    const a = freePort(), b = freePort()
    const names = await Promise.all([a, b].map(async (port) => {
      const ex = cookieExchange(port)
      const origin = `http://127.0.0.1:${port}`
      const res = await ex.exchange(new Request(`${origin}/session`, { method: 'POST', headers: { origin, host: `127.0.0.1:${port}` }, body: JSON.stringify({ token: ex.launchToken }) }))
      return (res.headers.get('set-cookie') ?? '').split('=')[0]
    }))
    expect(names).toEqual([`fc_session_${a}`, `fc_session_${b}`])
  })
})

describe('approval page and pending list', () => {
  test('serves the static page without the secret; /pending needs the nonce and lists the payload', async () => {
    const { s, origin, payload, post, stop } = boot()
    const { approvalId, payloadSha256 } = s.mint(payload)
    for (const p of ['/', '/approvals.js', '/approvals.css']) {
      const r = await fetch(`${origin}${p}`)
      expect(r.status).toBe(200)
      expect(r.headers.get('content-security-policy')).toContain("script-src 'self'")
      expect(await r.text()).not.toContain(SECRET)
    }
    // The Astryx card needs its few run-time style rules, allowed by hash: never 'unsafe-inline', and still no other source.
    const csp = (await fetch(`${origin}/`)).headers.get('content-security-policy') ?? ''
    expect(csp).toMatch(/style-src 'self' 'sha256-[^;]+;/)
    expect(csp).not.toContain('unsafe-inline')
    expect(csp.match(/style-src/g)?.length).toBe(1)
    expect((await fetch(`${origin}/pending`)).status).toBe(403)
    expect((await fetch(`${origin}/pending`, { headers: { 'x-approval-nonce': 'b'.repeat(64) } })).status).toBe(403)
    const list = await (await fetch(`${origin}/pending`, { headers: { 'x-approval-nonce': SECRET } })).json() as any
    expect(list.approvals[0]).toMatchObject({ approvalId, payloadSha256, payload })
    expect((await post('/deny', { approvalId, payloadSha256, nonce: SECRET })).status).toBe(200)
    const named = s.mint(payload, false, 'Fix the build')
    expect(named.payloadSha256).toBe(payloadHash(payload))
    const rows = await (await fetch(`${origin}/pending`, { headers: { 'x-approval-nonce': SECRET } })).json() as any
    expect(rows.approvals.find((r: any) => r.approvalId === named.approvalId)).toMatchObject({ task: 'Fix the build', payload })
    expect(rows.approvals[0]).not.toHaveProperty('payload.task')
    s.cancel(named.approvalId)
    expect((await post('/approve', { approvalId, payloadSha256, nonce: 'b'.repeat(64) }, { 'x-approval-nonce': 'b'.repeat(64) })).status).toBe(403)
    const after = await (await fetch(`${origin}/pending`, { headers: { 'x-approval-nonce': SECRET } })).json() as any
    expect(after.approvals).toEqual([])
    const second = s.mint(payload)
    expect((await post('/approve', { ...second, nonce: SECRET })).status).toBe(200)
    expect(s.status(second.approvalId)).toBe('approved')
    stop()
  })
})

// ADR-127: the person's terminal. Same rule as approvals: its own origin, its own secret.
describe('terminal origin', () => {
  const secret = 'terminal-secret'
  const t = startTerminal({ secret, cwd: tmpdir(), chatPort: () => 4100, env: { SHELL: '/bin/sh', PATH: process.env.PATH, ANTHROPIC_API_KEY: 'sk-not-passed' } })
  afterAll(() => t.server.stop(true))
  const open = (origin: string, first: object, then = '') =>
    new Promise<{ opened: boolean; text: string }>((resolve) => {
      const ws = new WebSocket(`${t.url.replace('http', 'ws')}/ws`, { headers: { origin } } as any)
      ws.binaryType = 'arraybuffer'
      let opened = false
      let text = ''
      const done = () => { clearTimeout(timer); ws.close(); resolve({ opened, text }) }
      const timer = setTimeout(done, 4000)
      ws.onopen = () => { opened = true; ws.send(JSON.stringify(first)) }
      ws.onmessage = (e) => {
        text += typeof e.data === 'string' ? e.data : new TextDecoder().decode(e.data)
        if (e.data === 'ready' && then) ws.send(JSON.stringify({ t: 'in', data: then }))
        if (text.includes('END:')) done()
      }
      ws.onclose = done
    })

  test('the chat origin and another localhost port cannot open the socket', async () => {
    for (const origin of ['http://127.0.0.1:4100', 'http://localhost:9']) {
      expect(await open(origin, { t: 'auth', secret })).toEqual({ opened: false, text: '' })
    }
  })

  test('a wrong secret, or input before the secret, starts no shell', async () => {
    expect((await open(t.url, { t: 'auth', secret: 'wrong' })).text).toBe('')
    expect((await open(t.url, { t: 'in', data: 'echo hi\n' })).text).toBe('')
  })

  test('the secret holder gets a shell without the app keys', async () => {
    const { text } = await open(t.url, { t: 'auth', secret }, 'echo "K=[$ANTHROPIC_API_KEY]" EN""D:\n')
    expect(text).toContain('K=[] END:')
  })

  test('it says when a watched command has finished', async () => {
    const ws = new WebSocket(`${t.url.replace('http', 'ws')}/ws`, { headers: { origin: t.url } } as any)
    let busy: Promise<boolean> | undefined
    const started = Date.now()
    await new Promise<void>((resolve) => {
      ws.onopen = () => ws.send(JSON.stringify({ t: 'auth', secret }))
      ws.onmessage = (e) => {
        if (e.data === 'done') resolve()
        if (e.data !== 'ready') return
        ws.send(JSON.stringify({ t: 'in', data: 'sleep 1.2\n' }))
        ws.send(JSON.stringify({ t: 'watch' }))
        // An automatic update waits for this command (ADR-191).
        busy = Bun.sleep(700).then(() => t.busy())
      }
    })
    ws.close()
    expect(await busy).toBe(true)
    await Bun.sleep(50)
    expect(await t.busy()).toBe(false)
    expect(Date.now() - started).toBeGreaterThan(1200)
  })

  test('it says whether the shell is at its prompt, and in which folder (issues 410 and 411)', async () => {
    const ws = new WebSocket(`${t.url.replace('http', 'ws')}/ws`, { headers: { origin: t.url } } as any)
    const said: { idle: boolean; cwd: string }[] = []
    await new Promise<void>((resolve) => {
      const send = (m: object) => ws.send(JSON.stringify(m))
      ws.onopen = () => send({ t: 'auth', secret })
      ws.onmessage = (e) => {
        if (typeof e.data !== 'string') return
        if (e.data === 'ready') return void (send({ t: 'in', data: 'cd / && sleep 1.5\n' }), setTimeout(() => send({ t: 'where' }), 700), setTimeout(() => send({ t: 'where' }), 2500))
        if (said.push(JSON.parse(e.data)) === 2) resolve()
      }
    })
    ws.close()
    expect(said).toEqual([{ idle: false, cwd: '/' }, { idle: true, cwd: '/' }])
  })

  test('long output keeps its start and its end, and says how much is missing (issue 412)', () => {
    const cut = keepEnds(`ERROR first\n${'x'.repeat(9000)}\nlast line`, 4000)
    expect(cut).toStartWith('ERROR first')
    expect(cut).toEndWith('last line')
    expect(cut).toContain('[... 5,022 characters cut here ...]')
    expect(keepEnds('short', 4000)).toBe('short')
  })

  test.each([['page', argvLine], ['server', serverArgvLine]])('an argument list is shown as a shell reads it back, in the %s (issue 431)', (_where, line) => {
    expect(line(['sh', '-c', 'echo hi && rm -rf ./build'])).toBe("sh -c 'echo hi && rm -rf ./build'")
    expect(line(['git', 'commit', '-m', "it's", '', '--a=b'])).toBe("git commit -m 'it'\\''s' '' --a=b")
    expect(line(['A=b', 'x'])).toBe("'A=b' x")
    const odd = ['printf', '%s|', '$HOME', '`id`', '*', '~', 'a\\b', '"q"']
    expect(Bun.spawnSync(['sh', '-c', line(odd)]).stdout.toString()).toBe(`${odd.slice(2).join('|')}|`)
  })

  test('the result keeps the output, not the command line or the prompt', () => {
    expect(commandOutput('\u276f echo hi\nhi\n\ue0b0 \uf07c ~/p', 'echo hi')).toBe('hi')
    expect(commandOutput('$ true', 'true')).toBe('')
    expect(commandOutput('$ date\nMon\n$ date\nTue', 'date')).toBe('Tue')
  })

  test('only the chat origin may frame it', async () => {
    const csp = (await fetch(`${t.url}/`)).headers.get('content-security-policy')!
    expect(csp).toContain('frame-ancestors http://127.0.0.1:4100 http://localhost:4100')
  })

  test('a pasted line can never press a key', () => {
    expect(pasteable('claude mcp add --transport http linear-server https://mcp.linear.app/mcp')).toBe(true)
    for (const bad of ['ls\n', 'ls\r', 'ls\x1b[A', 'a\tb', 'x\x03', 'a\u2028b', 'a\u202eb', '', 'a'.repeat(2001)]) expect(pasteable(bad)).toBe(false)
    expect(shellLines('1. Run:\n\n   ```sh\n   bun test\n   ```\n\n```bash\na\nb\n```')).toEqual(['bun test'])
  })

  test('without the flag there is no terminal, and nothing but the server reaches it', async () => {
    const s = start(0, { dataDir: mkdtempSync(join(tmpdir(), 'fc-noterm-')) })
    expect(s.terminal).toBeNull()
    expect((await fetch(`${s.url}/astryx.html`)).headers.get('content-security-policy')).toContain('frame-src https://inference.flisk.si;') // the microphone's frame, and no terminal
    s.server.stop(true)
    s.approval.server.stop(true)
    const users = ['app/server', 'packages/core/src']
      .flatMap((d) => [...new Bun.Glob('**/*.ts').scanSync(join(import.meta.dir, '../..', d))].map((f) => `${d}/${f}`))
      .filter((f) => !f.endsWith('.test.ts') && /from '.*\/terminal'/.test(readFileSync(join(import.meta.dir, '../..', f), 'utf8')))
    expect(users).toEqual(['app/server/index.ts'])
  })
})
