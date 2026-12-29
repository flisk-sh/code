import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Env, serviceToken } from './fleet'
import { Machine, machineFor, MACHINE_PATH, type Machines, setUp, START_SH, storeFor } from './machines'
import { podDoor } from './pod'

const OK = { status: 200, body: { exitCode: 0 } as Record<string, unknown> }

function world() {
  const pods = new Map<string, { secret: string; owner: string }>()
  const w = { connected: true, gone: false, away: false, runs: OK, calls: [] as string[], time: 1_000_000 }
  // The Durable Objects: one storage for each name. The alarm goes off when the test calls settle().
  const objects = new Map<string, Machine>(), due = new Set<Machine>()
  const all: Machines = { idFromName: (n) => n, get: (id) => objects.get(id as string) ?? make(id as string) }
  const make = (name: string): Machine => {
    const kept = new Map<string, unknown>()
    const storage = { get: async (k: string) => structuredClone(kept.get(k)), put: async (k: string, v: unknown) => void kept.set(k, structuredClone(v)), deleteAll: async () => kept.clear(), setAlarm: async () => void due.add(object) }
    const object: Machine = new Machine({ storage }, { FLISK_HOSTED_SESSION_SECRET: 's'.repeat(40) }, fleetOf)
    objects.set(name, object)
    return object
  }
  const fleetOf = (login: string) => {
    const act = <T>(name: string, v: T) => { w.calls.push(`${login} ${name}`); return Promise.resolve(v) }
    return {
      connections: () => act('connections', { status: 200, body: { connections: w.connected ? { e2b: { hint: 'x', created: 1 } } : {} } }),
      create: () => { const id = `pod${pods.size + 1}`; pods.set(id, { secret: '', owner: login }); return act('create', { status: 201, body: { id } }) },
      write: (id: string, p: string, text: string) => { if (p.endsWith('secret')) pods.get(id)!.secret = text; return act('write', w.gone ? { status: 404, body: { error: 'no such file or pod' } } : OK) },
      run: () => act('run', w.runs),
      share: (id: string) => act('share', { status: 200, body: { url: `https://${id}.example/` } }),
      stop: (id: string) => { pods.delete(id); return act('stop', OK) },
    }
  }
  const go = (login: string, path = '/', init: RequestInit = {}, surface: 'app' | 'approvals' = 'app') => {
    const f = (async (u: string, i: RequestInit) => {
      const id = new URL(u).hostname.split('.')[0]!
      if (w.away) return new Response('asleep', { status: 502 })
      const side = { url: 'http://127.0.0.1:1', headers: {} }
      const door = podDoor({ secret: pods.get(id)!.secret, app: side, approvals: { ...side, key: 'k' }, fetch: (async () => new Response(`app on ${id}`)) as unknown as typeof fetch })
      return door(new Request(u, i))
    }) as unknown as typeof fetch
    return machineFor({ store: storeFor(all, login), fleet: fleetOf(login), login, secret: 's'.repeat(40), fetch: f, now: () => w.time })(new Request(`https://code.flisk.si${path}`, init), surface)
  }
  const text = async (...a: Parameters<typeof go>) => (await go(...a)).text()
  const settle = async () => { const now = [...due]; due.clear(); await Promise.all(now.map((m) => m.alarm())) }
  return { w, go, text, settle, pods }
}

test('each person gets a machine of their own, and only one', async () => {
  const { w, go, text, settle, pods } = world()
  const two = await Promise.all([text('Ann'), text('ann')]) // two tabs at once
  expect(two.every((t) => t.includes('Starting your machine'))).toBe(true)
  await settle()
  expect(await text('ann')).toBe('app on pod1')
  await go('bob')
  await settle()
  expect([await text('bob'), await text('ANN')]).toEqual(['app on pod2', 'app on pod1'])
  expect(w.calls.filter((c) => c.endsWith('create'))).toHaveLength(2)
  expect(pods.get('pod1')!.secret).not.toBe(pods.get('pod2')!.secret)
  expect(pods.get('pod1')!.secret).toMatch(/^[0-9a-f]{64}$/)
})

test('without a connected account nothing starts, and no other page starts one', async () => {
  const { w, go, text } = world()
  w.connected = false
  expect(await text('ann')).toContain('Connect an account in Fleet')
  w.connected = true
  expect([(await go('ann', '/api/status')).status, (await go('ann', '/', {}, 'approvals')).status]).toEqual([503, 503])
  expect(w.calls.some((c) => c.endsWith('create'))).toBe(false)
})

test('a machine that is away is started again and keeps its files; one that has ended says so and waits for the person', async () => {
  const { w, text, settle } = world()
  await text('ann'); await settle()
  w.away = true
  expect(await text('ann')).toContain('Starting your machine')
  w.away = false
  await settle()
  expect(await text('ann')).toBe('app on pod1')
  w.away = w.gone = true
  await text('ann'); await settle()
  expect(await text('ann')).toContain('Its files are gone')
  expect(w.calls.filter((c) => c.endsWith('create'))).toHaveLength(1)
  w.away = w.gone = false
  await text('ann', `${MACHINE_PATH}?do=retry`, { method: 'POST' }); await settle()
  expect(await text('ann')).toBe('app on pod2')
})

test('a failed start shows why and can be tried again on the same machine; delete stops it', async () => {
  const { w, go, text, settle, pods } = world()
  w.runs = { status: 200, body: { exitCode: 1, stderr: 'no <space>' } }
  await text('ann'); await settle()
  expect(await text('ann')).toContain('no &#60;space&#62;')
  w.runs = OK
  await go('ann', `${MACHINE_PATH}?do=retry`, { method: 'POST' }); await settle()
  expect(await text('ann')).toBe('app on pod1')
  expect(await text('ann', `${MACHINE_PATH}?do=delete`)).toContain('Delete my machine') // a link deletes nothing
  expect(pods.size).toBe(1)
  expect(await text('ann', `${MACHINE_PATH}?do=delete`, { method: 'POST' })).toContain('is deleted')
  expect(pods.size).toBe(0)
})

test('a set-up that hangs is started again, and a late machine that nobody wants is stopped', async () => {
  const { w, text, settle } = world()
  await text('ann')
  w.time += 300_000 // the alarm never came
  expect(await text('ann')).toContain('Starting your machine')
  await settle()
  expect(await text('ann')).toBe('app on pod1')
  const stopped: string[] = []
  const fleet = { create: async () => ({ status: 201, body: { id: 'late' } }), stop: async (id: string) => { stopped.push(id); return OK } } as unknown as Parameters<typeof setUp>[1]
  await setUp({ login: 'ann', nonce: 'n', at: 1, state: 'starting' }, fleet, 's', async () => false)
  expect(stopped).toEqual(['late'])
})

test('a call to Fleet is signed with the newest key, for one person and one action', async () => {
  const pair = (await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])) as CryptoKeyPair
  const key = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64url')
  const env: Env = { FS1_KEY_202601010000: 'old', FS1_KEY_202612281359: key }
  const [h, c, s] = (await serviceToken(env, 'ann', 'pod_run', 1000)).split('.') as [string, string, string]
  const read = (x: string) => JSON.parse(Buffer.from(x, 'base64url').toString())
  expect(read(h)).toEqual({ alg: 'EdDSA', typ: 'flisk-service+jwt', kid: '202612281359' })
  expect(read(c)).toMatchObject({ iss: 'code', act: { sub: 'code' }, sub: 'ann', aud: 'https://fleet.flisk.si', scope: 'pod_run', why: 'person', iat: 1000, exp: 1060 })
  expect(await crypto.subtle.verify('Ed25519', pair.publicKey, Buffer.from(s, 'base64url'), Buffer.from(`${h}.${c}`))).toBe(true)
  await expect(serviceToken({}, 'ann', 'pod_run')).rejects.toThrow('no key')
})

test('the start script is valid shell', () => {
  expect(Bun.spawnSync(['sh', '-n'], { stdin: Buffer.from(START_SH) }).exitCode).toBe(0)
})

test('the start script leaves our own door alone, and fails when another program has the port', async () => {
  const secret = 'd'.repeat(64), side = { url: 'http://127.0.0.1:1', headers: {} }
  const door = podDoor({ secret, app: side, approvals: { ...side, key: 'k' }, fetch: (async () => new Response('app')) as unknown as typeof fetch })
  const start = async (answer: (req: Request) => Response | Promise<Response>) => {
    const home = mkdtempSync(join(tmpdir(), 'pod-')), file = join(home, '.flisk-pod/secret')
    mkdirSync(join(home, '.flisk-pod'))
    writeFileSync(file, secret)
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: answer })
    try {
      const run = Bun.spawn(['sh', '-c', START_SH.replaceAll('127.0.0.1:8080', `127.0.0.1:${server.port}`)], { env: { ...process.env, HOME: home }, stderr: 'pipe' })
      return { code: await run.exited, said: await new Response(run.stderr).text(), left: existsSync(file) }
    } finally {
      server.stop(true)
      rmSync(home, { recursive: true, force: true })
    }
  }
  expect(await start(door)).toEqual({ code: 0, said: '', left: false })
  const other = await start(() => new Response('someone else'))
  expect(other).toMatchObject({ code: 1, left: false })
  expect(other.said).toContain('Another program on your machine uses port 8080')
  // A door with another secret would not let the Worker in either.
  expect((await start(podDoor({ secret: 'e'.repeat(64), app: side, approvals: { ...side, key: 'k' } }))).code).toBe(1)
})
