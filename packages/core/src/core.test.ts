import { expect, test } from 'bun:test'
import { gate, gateCall, type Decision, type ToolClass } from './gate'
import { childEnv, envNameRefusal } from './env'

test('reads are auto; writes and shell reach the approval step, even when tainted', () => {
  expect(gate('read')).toBe('auto')
  expect(gate('write', true)).toBe('card')
  expect(gate('shell')).toBe('card')
})
test('child env keeps HOME and the user, and drops secrets', () => {
  const e = childEnv({ PATH: '/bin', HOME: '/h', USER: 'me', SSH_AUTH_SOCK: '/tmp/s', FLISK_KEY: 'x', GH_TOKEN: 't' })
  expect(e).toEqual({ PATH: '/bin', HOME: '/h', USER: 'me', SSH_AUTH_SOCK: '/tmp/s' })
})
test('child env carries proxy and build variables without a login, and no name that holds a secret (ADR-175)', () => {
  const src = { HTTPS_PROXY: 'http://me:p@ss@proxy.corp:8080', https_proxy: 'me:pw@proxy:1', NO_PROXY: '.corp', JAVA_HOME: '/java', CI: '1', NODE_ENV: 'test', NPM_TOKEN: 't', LD_PRELOAD: '/x' }
  expect(childEnv(src)).toEqual({ HTTPS_PROXY: 'http://proxy.corp:8080', https_proxy: 'proxy:1', NO_PROXY: '.corp', JAVA_HOME: '/java', CI: '1' })
  expect(childEnv(src, ['NODE_ENV', 'NPM_TOKEN', 'LD_PRELOAD'])).toMatchObject({ NODE_ENV: 'test' })
  for (const n of ['NPM_TOKEN', 'AWS_SECRET_X', 'LD_PRELOAD', 'NODE_OPTIONS', 'GIT_DIR', 'A B', '']) expect(envNameRefusal(n)).not.toBeNull()
  expect(Object.keys(childEnv(src, ['NPM_TOKEN', 'LD_PRELOAD']))).not.toContain('NPM_TOKEN')
})

// gateCall table: [label, class, taint, denyResult, expected]
const CALL_TABLE: Array<[string, ToolClass | 'network', boolean, boolean, Decision]> = [
  ['read, clean', 'read', false, false, 'auto'],
  ['read, tainted stays auto', 'read', true, false, 'auto'],
  ['secret-path read denied', 'read', false, true, 'deny'],
  ['secret-path read denied even when tainted', 'read', true, true, 'deny'],
  ['write, clean', 'write', false, false, 'card'],
  ['write, tainted never auto', 'write', true, false, 'card'],
  ['write to deny-listed path (.git) denied', 'write', false, true, 'deny'],
  ['shell, tainted never auto', 'shell', true, false, 'card'],
  ['unknown class denied', 'network', false, false, 'deny'],
]

for (const [label, cls, taint, denied, expected] of CALL_TABLE) {
  test(`gateCall: ${label} -> ${expected}`, () => {
    const call = { name: 'tool', class: cls as ToolClass, resolvedPath: '/proj/file' }
    expect(gateCall(call, taint, denied)).toBe(expected)
  })
}

test('gateCall defaults denyResult to not denied', () => {
  expect(gateCall({ name: 'read_file', class: 'read' }, false)).toBe('auto')
  expect(gateCall({ name: 'write_file', class: 'write' }, false)).toBe('card')
})
