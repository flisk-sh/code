import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ERROR_CODES,
  KEY_PATTERN,
  KEY_STATES,
  MESSAGES,
  createKeyScreen,
  errorState,
  saveResultToState,
  statusToState,
  validateKey,
} from './key-screen.js'

const here = dirname(fileURLToPath(import.meta.url))
const keystoreSource = readFileSync(join(here, '..', '..', 'packages', 'core', 'src', 'keystore.ts'), 'utf8')

const SECRET = 'sk-test-SECRET-1234567890'

type Seen = { url: string; init: RequestInit }

// Fake fetch: records each call and answers from a canned route table. Never touches the network.
function fakeFetch(route: (url: string, init: RequestInit) => { status?: number; body?: unknown } | 'throw') {
  const seen: Seen[] = []
  const impl = async (url: string | URL | Request, init: RequestInit = {}) => {
    seen.push({ url: String(url), init })
    const answer = route(String(url), init)
    if (answer === 'throw') throw new TypeError('network down')
    return new Response(JSON.stringify(answer.body ?? null), { status: answer.status ?? 200 })
  }
  return { impl: impl as unknown as typeof fetch, seen }
}

describe('states and messages', () => {
  test('the four screen states are listed', () => {
    expect([...KEY_STATES]).toEqual(['no-key', 'saving', 'saved', 'error'])
  })

  test('every error code has a fixed message', () => {
    for (const code of ERROR_CODES) {
      expect(typeof MESSAGES[code]).toBe('string')
      expect(MESSAGES[code].length).toBeGreaterThan(0)
    }
  })

  test('unknown error codes fall back to the save failure message', () => {
    const state = errorState('whatever')
    expect(state.code).toBe('saveFailed')
    expect(state.message).toBe(MESSAGES.saveFailed)
  })

  test('states are frozen so callers cannot mutate them', () => {
    expect(Object.isFrozen(errorState('empty'))).toBe(true)
    expect(Object.isFrozen(statusToState({ ok: true, status: 200, body: { hasKey: true } }))).toBe(true)
  })
})

describe('validateKey', () => {
  test('rejects a missing, empty or blank value as empty', () => {
    expect(validateKey(undefined)).toEqual({ ok: false, code: 'empty' })
    expect(validateKey(null)).toEqual({ ok: false, code: 'empty' })
    expect(validateKey('')).toEqual({ ok: false, code: 'empty' })
    expect(validateKey('   \n\t ')).toEqual({ ok: false, code: 'empty' })
  })

  test('rejects too-short, illegal-character and too-long keys as malformed', () => {
    expect(validateKey('short')).toEqual({ ok: false, code: 'malformed' })
    expect(validateKey('has space in it')).toEqual({ ok: false, code: 'malformed' })
    expect(validateKey('https://not-a-key.example')).toEqual({ ok: false, code: 'malformed' })
    expect(validateKey('a'.repeat(4097))).toEqual({ ok: false, code: 'malformed' })
  })

  test('accepts a well-formed key and returns it trimmed', () => {
    expect(validateKey('  sk-abc_def.12345  \n')).toEqual({ ok: true, key: 'sk-abc_def.12345' })
  })

  test('accepts the boundary lengths 8 and 4096', () => {
    expect(validateKey('a'.repeat(8)).ok).toBe(true)
    expect(validateKey('a'.repeat(4096)).ok).toBe(true)
  })

  test('failure results never contain any part of the input', () => {
    const inputs = ['', 'x y ' + SECRET, SECRET.slice(0, 5) + ' ' + SECRET.slice(5)]
    for (const raw of inputs) {
      const result = validateKey(raw)
      expect(JSON.stringify(result)).not.toContain(SECRET.slice(3, 12))
    }
  })

  test('parity: the pattern matches saveKey() in packages/core/src/keystore.ts', () => {
    const match = keystoreSource.match(/!\/\^(.+?)\$\/\.test\(key\)/)
    expect(match).not.toBeNull()
    expect(String(KEY_PATTERN)).toBe(`/^${match?.[1]}$/`)
  })
})

describe('statusToState (GET /api/status)', () => {
  test('hasKey true means saved', () => {
    const state = statusToState({ ok: true, status: 200, body: { hasKey: true, model: 'm' } })
    expect(state.state).toBe('saved')
    expect(state.message).toBe(MESSAGES.saved)
  })

  test('hasKey false means no-key', () => {
    const state = statusToState({ ok: true, status: 200, body: { hasKey: false, model: 'm' } })
    expect(state.state).toBe('no-key')
    expect(state.code).toBeNull()
  })

  test('an HTTP error or a malformed body is a load failure', () => {
    expect(statusToState({ ok: false, status: 500, body: null })).toMatchObject({ state: 'error', code: 'loadFailed' })
    expect(statusToState({ ok: true, status: 200, body: { hasKey: 'yes' } })).toMatchObject({ code: 'loadFailed' })
    expect(statusToState(undefined as never)).toMatchObject({ code: 'loadFailed' })
  })
})

describe('saveResultToState (PUT /api/key)', () => {
  test('{ ok: true } is saved', () => {
    expect(saveResultToState({ ok: true, status: 200, body: { ok: true } }).state).toBe('saved')
  })

  test('a 400 is malformed, with the fixed message and not the server text', () => {
    const state = saveResultToState({ ok: false, status: 400, body: { error: 'invalid key format' } })
    expect(state).toMatchObject({ state: 'error', code: 'malformed', message: MESSAGES.malformed })
  })

  test('any other failure is a save failure', () => {
    expect(saveResultToState({ ok: false, status: 500, body: null })).toMatchObject({ code: 'saveFailed' })
    expect(saveResultToState({ ok: true, status: 200, body: {} })).toMatchObject({ code: 'saveFailed' })
  })
})

describe('createKeyScreen controller', () => {
  test('starts in no-key before any request', () => {
    const { impl, seen } = fakeFetch(() => ({ body: {} }))
    const screen = createKeyScreen(impl)
    expect(screen.getState().state).toBe('no-key')
    expect(seen).toHaveLength(0)
  })

  test('refresh reads GET /api/status and maps hasKey', async () => {
    const { impl, seen } = fakeFetch((url) => (url === '/api/status' ? { body: { hasKey: true, model: 'x' } } : { status: 404 }))
    const screen = createKeyScreen(impl)
    const state = await screen.refresh()
    expect(state.state).toBe('saved')
    expect(screen.getState()).toBe(state)
    expect(seen[0].url).toBe('/api/status')
  })

  test('refresh turns a network throw into a load failure', async () => {
    const { impl } = fakeFetch(() => 'throw')
    const screen = createKeyScreen(impl)
    expect(await screen.refresh()).toMatchObject({ state: 'error', code: 'loadFailed' })
  })

  test('an empty or malformed paste never sends a request', async () => {
    const { impl, seen } = fakeFetch(() => ({ body: { ok: true } }))
    const screen = createKeyScreen(impl)
    expect(await screen.save('   ')).toMatchObject({ code: 'empty' })
    expect(await screen.save('no spaces allowed ok')).toMatchObject({ code: 'malformed' })
    expect(seen).toHaveLength(0)
  })

  test('a valid paste sends one PUT /api/key with the trimmed key and ends saved', async () => {
    const { impl, seen } = fakeFetch(() => ({ body: { ok: true } }))
    const screen = createKeyScreen(impl)
    const state = await screen.save(`  ${SECRET}\n`)
    expect(state.state).toBe('saved')
    expect(seen).toHaveLength(1)
    expect(seen[0].url).toBe('/api/key')
    expect(seen[0].init.method).toBe('PUT')
    expect(JSON.parse(String(seen[0].init.body))).toEqual({ key: SECRET })
  })

  test('the screen is saving while the request is in flight', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    const impl = (async (url: string | URL | Request) => {
      await gate
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as unknown as typeof fetch
    const screen = createKeyScreen(impl)
    const pending = screen.save(SECRET)
    expect(screen.getState().state).toBe('saving')
    release?.()
    expect((await pending).state).toBe('saved')
  })

  test('a server rejection maps to malformed and keeps the key out of state', async () => {
    const { impl } = fakeFetch(() => ({ status: 400, body: { error: 'invalid key format' } }))
    const screen = createKeyScreen(impl)
    const state = await screen.save(SECRET)
    expect(state).toMatchObject({ state: 'error', code: 'malformed' })
    expect(JSON.stringify(screen.getState())).not.toContain(SECRET)
  })

  test('a network throw on save maps to save failure', async () => {
    const { impl } = fakeFetch(() => 'throw')
    const screen = createKeyScreen(impl)
    expect(await screen.save(SECRET)).toMatchObject({ code: 'saveFailed' })
  })

  test('no state, message or error text ever contains the pasted key', async () => {
    const { impl } = fakeFetch((url) => {
      if (url === '/api/key') return { status: 500, body: { error: `boom ${SECRET}` } }
      return { body: { hasKey: false } }
    })
    const screen = createKeyScreen(impl)
    const seenStates: string[] = []
    seenStates.push(JSON.stringify(await screen.save(SECRET)))
    seenStates.push(JSON.stringify(await screen.save(`${SECRET} extra`)))
    seenStates.push(JSON.stringify(await screen.save('x')))
    seenStates.push(JSON.stringify(screen.getState()))
    for (const text of seenStates) {
      expect(text).not.toContain(SECRET)
      expect(text).not.toContain(SECRET.slice(3, 15))
    }
  })
})
