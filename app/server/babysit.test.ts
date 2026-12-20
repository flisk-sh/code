import { describe, expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBabysit, type BabysitPr, type Watch } from './babysit'

const MIN = 60_000
const URL1 = 'https://github.com/o/r/pull/7'
const ok = (over: Partial<BabysitPr> = {}): BabysitPr => ({ state: 'OPEN', headRefOid: 'a', headRefName: 'br', baseRefName: 'main', mergeable: 'MERGEABLE', createdAt: 0, title: 't', checks: [{ name: 'Test', status: 'COMPLETED', conclusion: 'SUCCESS' }], threads: [], ...over })

function setup(pr: () => BabysitPr | null) {
  let clock = 10 * MIN
  const fixes: string[] = []
  let views = 0
  const dir = mkdtempSync(join(tmpdir(), 'babysit-'))
  const mk = () => createBabysit({
    dataDir: dir, projectRoot: '/p', now: () => clock,
    prsOf: (t) => (t === 'gone' ? null : [{ url: URL1, state: 'open' }]),
    view: async () => { views++; return pr() },
    fix: async (_w, m) => { fixes.push(m); return {} },
  })
  const b = mk()
  const post = (path: string, body: unknown = {}, method = 'POST') => b.handle(new Request(`http://x${path}`, { method, body: method === 'GET' ? undefined : JSON.stringify(body) }))
  const list = async () => ((await (await post('/api/babysit', {}, 'GET'))!.json()) as { watches: Watch[] }).watches
  const start = async (task = 't') => {
    const w = ((await (await post('/api/babysit', { task, days: 7 }))!.json()) as { watches: Watch[] }).watches[0]!
    await post(`/api/babysit/${w.id}`, { start: true })
    return w.id
  }
  return { b, mk, dir, post, list, start, fixes, views: () => views, advance: (ms: number) => { clock += ms }, now: () => clock }
}

describe('babysit: a green PR keeps being watched', () => {
  test('a PR that turns conflicting after it was green gets a fix turn', async () => {
    let cur = ok()
    const s = setup(() => cur)
    await s.start()
    await s.b.tick()
    expect((await s.list())[0]!.state).toBe('green')
    expect((await s.list())[0]!.next).not.toBeNull()
    cur = ok({ mergeable: 'CONFLICTING', checks: [{ name: 'Test', status: 'COMPLETED', conclusion: 'FAILURE' }] })
    s.advance(61 * MIN)
    await s.b.tick()
    expect(s.fixes.length).toBe(1)
    expect(s.fixes[0]).toContain('merge conflict')
  })

  test('green rechecks back off to hourly, one gh call each', async () => {
    const s = setup(() => ok())
    await s.start()
    await s.b.tick()
    const v = s.views()
    s.advance(10 * MIN)
    await s.b.tick()
    expect(s.views()).toBe(v) // not due yet
    s.advance(60 * MIN)
    await s.b.tick()
    expect(s.views()).toBe(v + 1)
  })

  test('green ends when merged, and at the time limit', async () => {
    let cur = ok()
    const s = setup(() => cur)
    await s.start()
    await s.b.tick()
    cur = ok({ state: 'MERGED' })
    s.advance(61 * MIN)
    await s.b.tick()
    expect((await s.list())[0]!.state).toBe('done')
    const t = setup(() => ok())
    await t.start()
    await t.b.tick()
    t.advance(8 * 86_400_000)
    await t.b.tick()
    const w = (await t.list())[0]!
    expect([w.state, w.why]).toEqual(['done', 'time limit'])
  })

  test('a green watch survives a restart and is still due', async () => {
    const s = setup(() => ok())
    await s.start()
    await s.b.tick()
    const again = s.mk()
    expect(((await (await again.handle(new Request('http://x/api/babysit')))!.json()) as { watches: Watch[] }).watches[0]!.next).not.toBeNull()
  })
})

describe('babysit: other ways a watch stops', () => {
  test('a planned watch is not checked until started', async () => {
    const s = setup(() => ok())
    await s.post('/api/babysit', { task: 't' })
    await s.b.tick()
    expect(s.views()).toBe(1) // only the propose read
    expect((await s.list())[0]!.state).toBe('planned')
  })

  test('gh failure is shown and retried', async () => {
    let cur: BabysitPr | null = ok({ checks: [] , createdAt: 0 })
    const s = setup(() => cur)
    await s.start()
    cur = null
    await s.b.tick()
    const w = (await s.list())[0]!
    expect(w.state).toBe('waiting')
    expect(w.why).toContain('gh')
    expect(w.next).not.toBeNull()
  })

  test('UNKNOWN mergeable waits and is checked again', async () => {
    const s = setup(() => ok({ mergeable: 'UNKNOWN' }))
    await s.start()
    await s.b.tick()
    const w = (await s.list())[0]!
    expect([w.state, w.next === null]).toEqual(['waiting', false])
  })

  test('a watch of another project folder is neither listed nor checked', async () => {
    const s = setup(() => ok())
    await s.start()
    const raw = s.mk()
    const other = createBabysit({ dataDir: s.dir, projectRoot: '/other', now: s.now, prsOf: () => [], view: async () => ok(), fix: async () => ({}) })
    await other.tick()
    expect(await (await other.handle(new Request('http://x/api/babysit')))!.json()).toEqual({ watches: [] })
    expect(raw).toBeDefined()
  })
})
