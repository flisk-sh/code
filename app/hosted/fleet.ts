// Calls Fleet for a signed-in person (ADR-186). Each call carries its own service token: a JWT signed with the key that
// flisk-sh/secrets puts into this Worker as FS1_KEY_<time>. The format is in flisk-sh/fleet src/service-jwt.js.
const FLEET = 'https://fleet.flisk.si'
const b64u = (b: Uint8Array | string) => Buffer.from(b).toString('base64url')

export type Env = Record<string, unknown>
export type Action = 'pod_create' | 'pod_run' | 'pod_write_file' | 'pod_share' | 'pod_stop' | 'connections'
export interface Answer { status: number; body: Record<string, unknown> }

export async function serviceToken(env: Env, login: string, action: Action, now = Math.floor(Date.now() / 1000)): Promise<string> {
  const name = Object.keys(env).filter((k) => /^FS1_KEY_\d+$/.test(k)).sort((a, b) => a.localeCompare(b)).at(-1) // the newest key
  if (!name) throw new Error('no key for Fleet')
  const key = await crypto.subtle.importKey('pkcs8', new Uint8Array(Buffer.from(String(env[name]), 'base64url')), 'Ed25519', false, ['sign'])
  const head = { alg: 'EdDSA', typ: 'flisk-service+jwt', kid: name.slice('FS1_KEY_'.length) }
  const claims = { iss: 'code', act: { sub: 'code' }, sub: login, aud: FLEET, scope: action, why: 'person', iat: now, exp: now + 60, jti: b64u(crypto.getRandomValues(new Uint8Array(16))) }
  const text = `${b64u(JSON.stringify(head))}.${b64u(JSON.stringify(claims))}`
  return `${text}.${b64u(new Uint8Array(await crypto.subtle.sign('Ed25519', key, new TextEncoder().encode(text))))}`
}

export function fleetFor(env: Env, login: string, f: typeof fetch = fetch) {
  const call = async (action: Action, method: string, path: string, body?: unknown): Promise<Answer> => {
    const res = await f(FLEET + path, { method, headers: { authorization: `Bearer ${await serviceToken(env, login, action)}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> }
  }
  const pod = (id: string) => `/v1/pods/${encodeURIComponent(id)}`
  return {
    connections: () => call('connections', 'GET', '/v1/connections'),
    create: () => call('pod_create', 'POST', '/v1/pods', { cpu: 2, ram: 4, public: true }),
    write: (id: string, path: string, content: string) => call('pod_write_file', 'PUT', `${pod(id)}/files`, { path, content }),
    run: (id: string, command: string, timeout: number) => call('pod_run', 'POST', `${pod(id)}/run`, { command, timeout }),
    share: (id: string, port: number) => call('pod_share', 'POST', `${pod(id)}/public`, { port }),
    stop: (id: string) => call('pod_stop', 'DELETE', pod(id)),
  }
}
export type Fleet = ReturnType<typeof fleetFor>
