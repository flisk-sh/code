import { describe, expect, test } from 'bun:test'
import { createSelfUpdate, RELAUNCH_LINE, shouldUpdate } from './self-update'

const idle = { enabled: true, newer: true, runs: [{ state: 'done' }, { state: 'stopped' }], working: false }

describe('shouldUpdate', () => {
  test('a newer main and idle runs update', () => expect(shouldUpdate(idle)).toBe(true))
  test('switch off does not', () => expect(shouldUpdate({ ...idle, enabled: false })).toBe(false))
  test('no newer main does not', () => expect(shouldUpdate({ ...idle, newer: false })).toBe(false))
  test('a working task does not', () => expect(shouldUpdate({ ...idle, working: true })).toBe(false))
  for (const state of ['planning', 'asking', 'approval', 'running', 'paused']) {
    test(`a ${state} run does not`, () => expect(shouldUpdate({ ...idle, runs: [{ state }] })).toBe(false))
  }
})

describe('createSelfUpdate', () => {
  const repoDir = import.meta.dir + '/../..'
  const make = (over: { enabled?: boolean; states?: string[]; working?: boolean }) => {
    const calls: string[] = []
    const said: string[] = []
    const exec = async (argv: string[]) => {
      calls.push(argv.join(' '))
      const out = argv[1] === 'rev-parse' ? 'main\n' : argv[1] === 'rev-list' ? '2\n' : ''
      return { code: 0, out, err: '' }
    }
    const u = createSelfUpdate({ exec, repo: repoDir, enabled: () => over.enabled ?? true, runs: async () => (over.states ?? []).map((state) => ({ state })), working: async () => over.working ?? false, announce: (l) => said.push(l) })
    return { u, calls, said }
  }
  test('idle with a newer main rebuilds and asks the app to relaunch', async () => {
    const t = make({})
    expect(await t.u.tick()).toBe('rebuilt')
    expect(t.said).toEqual([RELAUNCH_LINE])
    expect(t.calls).toContain('bun install')
    expect(await t.u.tick()).toBe('relaunch')
  })
  test('switch off does nothing', async () => {
    const t = make({ enabled: false })
    expect(await t.u.tick()).toBe('idle')
    expect(t.calls).toEqual([])
  })
  test('a busy run does nothing', async () => {
    const t = make({ states: ['running'] })
    expect(await t.u.tick()).toBe('idle')
    expect(t.calls).toEqual([])
  })
  test('a working task does nothing', async () => {
    const t = make({ working: true })
    expect(await t.u.tick()).toBe('idle')
    expect(t.said).toEqual([])
  })
})
