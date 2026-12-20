import { describe, expect, test } from 'bun:test'
import { createSelfRebuild } from './self-rebuild'

function world(over: { enabled?: boolean; busy?: boolean; head?: string; main?: string; behind?: boolean; build?: number } = {}) {
  const w = { enabled: true, busy: false, head: 'aaa', main: 'bbb', behind: true, build: 0, ran: [] as string[], restarts: 0, ...over }
  const rb = createSelfRebuild({
    enabled: () => w.enabled,
    busy: async () => w.busy,
    exec: async (argv) => {
      const cmd = argv.join(' ')
      w.ran.push(cmd)
      if (cmd === 'git rev-parse HEAD') return { code: 0, out: w.head + '\n' }
      if (cmd === 'git rev-parse origin/main') return { code: 0, out: w.main + '\n' }
      if (cmd.startsWith('git merge-base')) return { code: w.behind ? 0 : 1, out: '' }
      if (cmd === 'sh mac/build.sh') return { code: w.build, out: '' }
      return { code: 0, out: '' }
    },
    restart: () => { w.restarts++ },
  })
  return { w, rb }
}

describe('the Mac app rebuilds from a newer main', () => {
  test('idle, switch on, main ahead: merges, builds, restarts', async () => {
    const { w, rb } = world()
    expect(await rb.tick()).toBe('rebuilt')
    expect(w.ran).toContain('git merge --ff-only origin/main')
    expect(w.ran).toContain('sh mac/build.sh')
    expect(w.restarts).toBe(1)
  })
  test('switch off: nothing runs', async () => {
    const { w, rb } = world({ enabled: false })
    expect(await rb.tick()).toBe('off')
    expect(w.ran).toEqual([])
  })
  test('a run or task working: no fetch, no restart', async () => {
    const { w, rb } = world({ busy: true })
    expect(await rb.tick()).toBe('busy')
    expect(w.ran).toEqual([])
    expect(w.restarts).toBe(0)
  })
  test('already on main, or ahead of it: nothing changes', async () => {
    const same = world({ main: 'aaa' })
    expect(await same.rb.tick()).toBe('current')
    const ahead = world({ behind: false })
    expect(await ahead.rb.tick()).toBe('current')
    expect(ahead.w.ran).not.toContain('sh mac/build.sh')
    expect(ahead.w.restarts + same.w.restarts).toBe(0)
  })
  test('a failed build does not restart', async () => {
    const { w, rb } = world({ build: 1 })
    expect(await rb.tick()).toBe('failed')
    expect(w.restarts).toBe(0)
  })
})
