import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { isoOrEmpty, renderTasks } from './panels.js'
import { ageLabel, buildTaskList, keepsWorktree, pullRequestLinks } from './tasks-list.js'

import { ageLabel, buildTaskList } from './tasks-list.js'
import { buildSchedule, describeSchedule, draftOf, findRepeat, hintIdle, hintQuote, stripAttachments, lastRunLabel, nameProblem, nextRunLabel, normalizePrompt, repeatTasks, scheduleFields, similar, skippedLabel, typedText } from './routines.js'
import { createRoutine, dismissRepeat, listRoutines, runRoutine } from './api.js'

// Fake DOM for renderTasks: panels.js reads the global document through dom.js and builds nodes with instanceof Node.
class FakeNode {
  tag: string
  text: string | null
  attrs = new Map<string, string>()
  className = ''
  children: FakeNode[] = []
  textContent = ''
  constructor(tag: string, text: string | null = null) {
    this.tag = tag
    this.text = text
  }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, v)
  }
  append(...nodes: FakeNode[]) {
    this.children.push(...nodes)
  }
  replaceChildren(...nodes: FakeNode[]) {
    this.children = [...nodes]
  }
  addEventListener() {}
}

const textOf = (n: FakeNode): string => n.text ?? n.children.map(textOf).join('')
const findAll = (n: FakeNode, tag: string, out: FakeNode[] = []): FakeNode[] => {
  if (n.tag === tag) out.push(n)
  n.children.forEach((c) => findAll(c, tag, out))
  return out
}

const g = globalThis as Record<string, unknown>
const saved = { document: g.document, Node: g.Node }
const nodes = new Map<string, FakeNode>()

beforeAll(() => {
  g.Node = FakeNode
  g.document = {
    createElement: (tag: string) => new FakeNode(tag),
    createElementNS: (_ns: string, tag: string) => new FakeNode(tag),
    createTextNode: (s: string) => new FakeNode('#text', s),
    getElementById: (id: string) => nodes.get(id) ?? null,
  }
})

afterAll(() => {
  g.document = saved.document
  g.Node = saved.Node
  nodes.clear()
})

function mount() {
  nodes.clear()
  nodes.set('task-list', new FakeNode('ul'))
  nodes.set('sidebar-status', new FakeNode('p'))
  return nodes
}

const ms = (agoMs: number) => Date.now() - agoMs
const row = (id: string, title: string, agoMs: number) => ({ id, title, state: 'idle', goal: null, updatedAt: ms(agoMs) })

const NOW = Date.parse('2026-12-02T12:00:00.000Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

const task = (id: string, goal: string, updatedAt: string) => ({
  id,
  goal,
  checklist: [],
  createdAt: updatedAt,
  updatedAt,
})

test('ageLabel renders just now, minutes, hours and days from an explicit now', () => {
  expect(ageLabel(ago(0), NOW)).toBe('just now')
  expect(ageLabel(ago(59_999), NOW)).toBe('just now')
  expect(ageLabel(ago(5 * MIN), NOW)).toBe('5m')
  expect(ageLabel(ago(3 * HOUR + 10 * MIN), NOW)).toBe('3h')
  expect(ageLabel(ago(2 * DAY), NOW)).toBe('2d')
  expect(ageLabel(ago(2 * DAY), new Date(NOW))).toBe('2d')
})

test('ageLabel is empty for bad input and treats future times as just now', () => {
  expect(ageLabel('not a date', NOW)).toBe('')
  expect(ageLabel(new Date(NOW + HOUR).toISOString(), NOW)).toBe('just now')
  expect(() => ageLabel(ago(0))).toThrow(TypeError)
})

test('buildTaskList puts pinned first, then most recent, hides archived by default', () => {
  const tasks = [
    task('aaaaaaaaaaaaaaaa', 'old', ago(2 * DAY)),
    task('bbbbbbbbbbbbbbbb', 'recent', ago(MIN)),
    task('cccccccccccccccc', 'pinned old', ago(3 * DAY)),
    task('dddddddddddddddd', 'archived', ago(0)),
  ]
  const flags = {
    cccccccccccccccc: { pinned: true, archived: false },
    dddddddddddddddd: { pinned: false, archived: true },
  }
  const rows = buildTaskList(tasks, flags, { now: NOW })
  expect(rows.map((r) => r.goal)).toEqual(['pinned old', 'recent', 'old'])
  expect(rows[0]).toEqual({
    id: 'cccccccccccccccc',
    goal: 'pinned old',
    pinned: true,
    archived: false,
    updatedAt: ago(3 * DAY),
    age: '3d',
  })
})

test('includeArchived shows archived rows in the same ordering', () => {
  const tasks = [
    task('aaaaaaaaaaaaaaaa', 'live', ago(HOUR)),
    task('bbbbbbbbbbbbbbbb', 'gone', ago(0)),
  ]
  const flags = { bbbbbbbbbbbbbbbb: { pinned: false, archived: true } }
  const rows = buildTaskList(tasks, flags, { now: NOW, includeArchived: true })
  expect(rows.map((r) => [r.goal, r.archived, r.age])).toEqual([
    ['gone', true, 'just now'],
    ['live', false, '1h'],
  ])
})

test('missing flags mean both off, equal times fall back to id order, now is required', () => {
  const same = ago(MIN)
  const tasks = [task('bbbbbbbbbbbbbbbb', 'B', same), task('aaaaaaaaaaaaaaaa', 'A', same)]
  const rows = buildTaskList(tasks, {}, { now: NOW })
  expect(rows.map((r) => r.id)).toEqual(['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb'])
  expect(rows.every((r) => !r.pinned && !r.archived)).toBe(true)
  expect(() => buildTaskList(tasks)).toThrow(TypeError)
})

test('an inherited key in flags does not leak a pin', () => {
  const rows = buildTaskList([task('aaaaaaaaaaaaaaaa', 'x', ago(0))], {}, { now: NOW })
  expect(rows[0].pinned).toBe(false)
})

test('isoOrEmpty turns epoch milliseconds into ISO text and returns empty for unknown times', () => {
  expect(isoOrEmpty(NOW)).toBe('2026-12-02T12:00:00.000Z')
  expect(isoOrEmpty(0)).toBe('')
  expect(isoOrEmpty(undefined)).toBe('')
  expect(isoOrEmpty('nope')).toBe('')
  expect(isoOrEmpty(8.64e15 + 1)).toBe('')
})

test('renderTasks shows pinned rows first with a Pinned marker and age labels', () => {
  const box = mount()
  renderTasks(
    [row('aaaaaaaaaaaaaaaa', 'old', 2 * DAY), row('bbbbbbbbbbbbbbbb', 'recent', 5 * MIN), row('cccccccccccccccc', 'pinned', 3 * HOUR)],
    'bbbbbbbbbbbbbbbb',
    { cccccccccccccccc: { pinned: true, archived: false } },
  )
  const items = findAll(box.get('task-list')!, 'button')
  expect(items.map((b) => b.attrs.get('data-id'))).toEqual(['cccccccccccccccc', 'bbbbbbbbbbbbbbbb', 'aaaaaaaaaaaaaaaa'])
  expect(items[0].className).toBe('task-item state-idle pinned')
  expect(items[1].className).toBe('task-item state-idle active')
  expect(items[1].attrs.get('aria-current')).toBe('true')
  expect(textOf(items[0])).toContain('Pinned')
  const ages = findAll(box.get('task-list')!, 'span').filter((s) => s.className === 'task-age muted small')
  expect(ages.map(textOf)).toEqual(['3h', '5m', '2d'])
  expect(box.get('sidebar-status')!.textContent).toBe('')
})

test('renderTasks hides archived rows and reports an empty sidebar', () => {
  const box = mount()
  renderTasks([row('aaaaaaaaaaaaaaaa', 'gone', 0)], null, { aaaaaaaaaaaaaaaa: { pinned: false, archived: true } })
  expect(box.get('task-list')!.children).toHaveLength(0)
  expect(box.get('sidebar-status')!.textContent).toBe('No tasks yet.')
})

test('renderTasks writes titles as text and omits the age when the time is unknown', () => {
  const box = mount()
  const hostile = '<img src=x onerror=alert(1)>'
  renderTasks([{ id: 'aaaaaaaaaaaaaaaa', title: hostile, state: 'idle', goal: null, updatedAt: 0 }], null)
  const list = box.get('task-list')!
  expect(findAll(list, 'img')).toHaveLength(0)
  expect(textOf(findAll(list, 'span').find((s) => s.className === 'task-title')!)).toBe(hostile)
  expect(findAll(list, 'span').some((s) => s.className === 'task-age muted small')).toBe(false)
})

test('panels.js renderTasks source never builds HTML strings', () => {
  const src = readFileSync(new URL('./panels.js', import.meta.url), 'utf8')
  expect(src).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/)
})

test('pullRequestLinks keeps https pull request links, labels them, and drops duplicates and junk', () => {
  const links = pullRequestLinks({
    pullRequests: [
      'https://github.com/flisk-sh/code/pull/99',
      { url: 'https://github.com/flisk-sh/code/pull/99' },
      { url: 'https://github.com/flisk-sh/code/pull/7/', title: 'Fix it' },
      'http://insecure.example/pull/1',
      'javascript:alert(1)',
      'not a url',
      { url: 'https://example.com/review/abc' },
    ],
  })
  expect(links.map((l) => l.label)).toEqual(['#99', '#7', 'PR'])
  expect(links[1].title).toBe('Fix it')
  expect(pullRequestLinks({ pullRequests: [{ url: 'https://github.com/o/r/pull/5', branch: 'feat' }, 'https://github.com/o/r/pull/6'] }).map((l) => l.branch)).toEqual(['feat', undefined])
  expect(pullRequestLinks({})).toEqual([])
  expect(pullRequestLinks(undefined)).toEqual([])
})

test('renderTasks shows a PR icon with its state only on rows with linked PRs', () => {
  const box = mount()
  renderTasks(
    [
      { ...row('aaaaaaaaaaaaaaaa', 'none', MIN) },
      { ...row('bbbbbbbbbbbbbbbb', 'merged one', 2 * MIN), pullRequests: [{ url: 'u', state: 'closed' }, { url: 'v', state: 'merged' }] },
      { ...row('cccccccccccccccc', 'open one', 3 * MIN), pullRequests: [{ url: 'u', state: 'open' }] },
    ],
    null,
  )
  const badges = findAll(box.get('task-list')!, 'span').filter((s) => s.className.startsWith('task-pr '))
  expect(badges.map((b) => b.className)).toEqual(['task-pr pr-merged', 'task-pr pr-open'])
  expect(badges[0].attrs.get('aria-label')).toBe('2 linked pull requests, merged')
})

// Scheduled routines on the page (ADR-144): repeat detection, labels and the form.
describe('repeat detection', () => {
  const ask = 'Summarize the open issues in this repo'
  test('normalizes case, punctuation and spacing', () => {
    expect(normalizePrompt('  Summarize   the OPEN issues, please!  ')).toBe('summarize the open issues please')
    expect(similar(normalizePrompt('Fix the build.'), normalizePrompt('fix the build'))).toBe(true)
    expect(similar('fix the build', 'write a poem about cats')).toBe(false)
  })
  test('three near-duplicates across tasks are a repeat; two are not', () => {
    expect(findRepeat([ask, ask])).toBeNull()
    const found = findRepeat([ask, 'Summarize the open issues in this repo!', 'something else entirely different here', 'summarize the open issues in this repo please'])
    expect(found).toMatchObject({ count: 3, prompt: 'summarize the open issues in this repo please' })
    expect(found?.key).toBe(normalizePrompt(ask))
  })
  test('very different prompts are not grouped, and short replies never count', () => {
    expect(findRepeat(['Fix the login bug in auth', 'Fix the logout bug in auth page', 'Write tests for the parser module'])).toBeNull()
    expect(findRepeat(['continue', 'continue', 'continue', 'ok thanks', 'ok thanks', 'ok thanks'])).toBeNull()
  })
  test('attachment lines and pasted blocks are ignored, so a shared screenshot name is not a repeat', () => {
    const shot = (t: string) => `${t}\nAttached image: Screenshot 2026-12-09 at 10.00.00.png`
    expect(findRepeat([shot('fix the header spacing'), shot('add a dark mode toggle'), shot('rename the export button')])).toBeNull()
    expect(findRepeat(['Attached image: Screenshot 2026-12-09 at 10.00.00.png', 'Attached image: Screenshot 2026-12-09 at 10.00.01.png', 'Attached image: Screenshot 2026-12-09 at 10.00.02.png'])).toBeNull()
    expect(typedText('look at this\n```\nlong pasted log line\n```\nAttached file: a.txt\n```\nbody\n```')).toBe('look at this')
    expect(findRepeat([shot(ask), ask, shot(ask)])?.count).toBe(3)
  })
  test('the biggest group wins', () => {
    const other = 'Check the weather report for Ljubljana'
    expect(findRepeat([ask, ask, ask, other, other, other, other])?.count).toBe(4)
  })
  test('a dismissed group or one that already has a routine stays quiet, even when reworded', () => {
    const prompts = [ask, ask, ask]
    expect(findRepeat(prompts, { dismissed: [normalizePrompt(ask)] })).toBeNull()
    expect(findRepeat(prompts, { dismissed: [normalizePrompt('Summarize the open issues in this repo now')] })).toBeNull()
    expect(findRepeat(prompts, { routines: [{ prompt: 'summarize the open issues in this repo' }] })).toBeNull()
    expect(findRepeat(prompts, { dismissed: [normalizePrompt('Check the weather report for Ljubljana')] })).not.toBeNull()
  })
})

describe('repeat tip ignores factory tasks', () => {
  const ask = 'Summarize the open issues in this repo'
  const mk = (title: string) => ({ title, goal: { text: ask } })
  test('the helper drops factory and scheduled titles, keeps a person\'s own', () => {
    const kept = repeatTasks([mk('[factory: goal] item'), mk('Run (scheduled)'), mk('Summarize issues'), mk('[factory'), { goal: { text: ask } }])
    expect(kept.map((t) => t.title)).toEqual(['Summarize issues', '[factory', undefined])
    const factory = [mk('[factory: a]'), mk('[factory: b]'), mk('[factory: c]')]
    expect(findRepeat(repeatTasks(factory).map((t) => t.goal.text))).toBeNull()
    expect(findRepeat(repeatTasks([mk('x'), mk('y'), mk('z')]).map((t) => t.goal.text))?.count).toBe(3)
  })
  test('useRepeat in Scheduled.tsx calls the helper', () => {
    const src = readFileSync(new URL('../astryx/Scheduled.tsx', import.meta.url), 'utf8')
    const body = src.slice(src.indexOf('export function useRepeat'), src.indexOf('const EVERY'))
    expect(body).toContain('repeatTasks(rawTasks)')
  })
})

describe('converting a task prefills the dialog', () => {
  const text = 'Check the open pull requests every morning\n\nAttached image: a.png\n\nAttached file: b.md\n````\nx\n````'
  test('attachments are cut off', () => expect(stripAttachments(text)).toBe('Check the open pull requests every morning'))
  test('the first real user message wins, then the goal text', () => {
    const task = { title: 'PR check', goal: { text: 'goal words' } }
    expect(draftOf(task, [{ role: 'assistant', content: 'hi' }, { role: 'user', content: text }])).toEqual({ name: 'PR check', prompt: 'Check the open pull requests every morning' })
    expect(draftOf({ goal: { text } }, [])).toEqual({ name: 'Check the open pull requests every morning', prompt: 'Check the open pull requests every morning' })
    // The title of an unnamed task is its goal text, so an attachment marker must not leak into the name.
    expect(draftOf({ title: 'Fix the login bugAttached image: shot.png', goal: { text: 'Fix the login bug\n\nAttached image: shot.png' } }, []).name).toBe('Fix the login bug')
    expect(draftOf({ title: 'Attached image: Screenshot 1.png', goal: { text: 'Attached image: Screenshot 1.png' } }, [])).toEqual({ name: '', prompt: '' })
    // The server takes a name of at most 100 characters.
    const goal = 'word '.repeat(60).trim()
    expect(draftOf({ title: goal, goal: { text: goal } }, [])).toEqual({ name: goal.slice(0, 99), prompt: goal })
  })
})

describe('routine labels and form', () => {
  const NOW = Date.parse('2026-12-09T12:00:00Z')
  test('describes each kind of schedule in plain English', () => {
    expect(describeSchedule({ every: 'hour', minute: 5 })).toBe('Every hour at 05 minutes past')
    expect(describeSchedule({ every: 'minutes', interval: 10 })).toBe('Every 10 minutes')
    expect(buildSchedule({ every: 'minutes', time: '10' })).toEqual({ every: 'minutes', interval: 10 })
    expect(buildSchedule({ every: 'minutes', time: '3' })).toBeNull()
    expect(scheduleFields({ every: 'minutes', interval: 10 }).time).toBe('10')
    // What /loop 2h and /loop 12h made can be opened in the form and saved again.
    for (const interval of [120, 720]) expect(buildSchedule(scheduleFields({ every: 'minutes', interval }))).toEqual({ every: 'minutes', interval })
    expect(buildSchedule({ every: 'minutes', time: '721' })).toBeNull()
    expect(describeSchedule({ every: 'day', hour: 9, minute: 0 })).toBe('Every day at 09:00')
    expect(describeSchedule({ every: 'week', weekday: 1, hour: 17, minute: 30 })).toBe('Every Monday at 17:30')
  })
  test('last and next run labels', () => {
    expect(lastRunLabel(undefined, NOW)).toBe('Never run')
    expect(lastRunLabel(NOW - 5_000, NOW)).toBe('Ran just now')
    expect(lastRunLabel(NOW - 3 * 3_600_000, NOW)).toBe('Ran 3h ago')
    expect(nextRunLabel({ enabled: false, nextRun: null }, NOW)).toBe('Paused')
    expect(nextRunLabel({ enabled: true, nextRun: NOW - 1 }, NOW)).toBe('Due now')
    expect(nextRunLabel({ enabled: true, nextRun: NOW - 1, active: true }, NOW)).toBe('Next run waits for this task to end')
    expect(nextRunLabel({ enabled: true, nextRun: NOW - 1, active: true, waiting: true }, NOW)).toBe('Next run waits for your answer')
    expect(skippedLabel({}, NOW)).toBe('')
    expect(skippedLabel({ skipped: 1, lastSkipped: NOW }, NOW)).toBe('1 run skipped, the last just now, because its task had not ended.')
    expect(skippedLabel({ skipped: 3, lastSkipped: NOW - 3 * 3_600_000 }, NOW)).toBe('3 runs skipped, the last 3h ago, because its task had not ended.')
    expect(nameProblem('n'.repeat(100))).toBe('')
    expect(nameProblem('n'.repeat(101))).toBe('At most 100 characters. This is 101.')
    expect(describeSchedule({ every: 'minutes', interval: 90 })).toBe('Every 90 minutes')
    expect(describeSchedule({ every: 'minutes', interval: 120 })).toBe('Every 2 hours')
    expect(nextRunLabel({ enabled: true, nextRun: NOW + 26 * 3_600_000 }, NOW)).toBe('Next run in 1d')
  })
  test('builds a schedule from the form fields and refuses a bad time', () => {
    expect(buildSchedule({ every: 'day', time: '9:05' })).toEqual({ every: 'day', hour: 9, minute: 5 })
    expect(buildSchedule({ every: 'week', weekday: '3', time: '18:00' })).toEqual({ every: 'week', weekday: 3, hour: 18, minute: 0 })
    expect(buildSchedule({ every: 'hour', time: '30' })).toEqual({ every: 'hour', minute: 30 })
    for (const bad of [{ every: 'day', time: '24:00' }, { every: 'day', time: '9' }, { every: 'hour', time: '60' }, { every: 'week', weekday: '9', time: '09:00' }, { every: 'month', time: '09:00' }]) {
      expect(buildSchedule(bad)).toBeNull()
    }
    expect(buildSchedule(scheduleFields({ every: 'week', weekday: 2, hour: 7, minute: 8 }))).toEqual({ every: 'week', weekday: 2, hour: 7, minute: 8 })
    expect(buildSchedule(scheduleFields(undefined))).toEqual({ every: 'day', hour: 9, minute: 0 })
  })
})

describe('routine calls', () => {
  const reply = (status: number, body: unknown) => async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? 'GET', body: init.body as string | undefined })
    return new Response(JSON.stringify(body), { status })
  }
  const calls: { url: string; method: string; body?: string }[] = []
  test('send the routine to the routes the server owns', async () => {
    calls.length = 0
    expect(await listRoutines(reply(200, { routines: [], dismissed: [] }))).toEqual({ routines: [], dismissed: [] })
    await createRoutine(reply(201, { id: 'r1' }), { prompt: 'p', schedule: { every: 'day', hour: 9, minute: 0 } })
    await runRoutine(reply(202, { id: 'r/1' }), 'r/1')
    await dismissRepeat(reply(200, { dismissed: ['k'] }), 'k')
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['GET /api/routines', 'POST /api/routines', 'POST /api/routines/r%2F1/run', 'POST /api/routines/dismiss'])
    expect(JSON.parse(calls[3]!.body!)).toEqual({ key: 'k' })
  })
  test('an older server that does not know the routes says to restart', async () => {
    await expect(listRoutines(reply(404, { error: 'not found' }))).rejects.toThrow('Restart Flisk Code')
  })
})

describe('repeat hint', () => {
  test('shows only when idle: no turn, no approval', () => {
    expect(hintIdle({ approvals: [], active: { state: 'idle' } })).toBe(true)
    expect(hintIdle({ approvals: [], running: true })).toBe(false)
    expect(hintIdle({ approvals: [], active: { state: 'running' } })).toBe(false)
    expect(hintIdle({ approvals: [{ expired: false }], active: {} })).toBe(false)
    expect(hintIdle({ approvals: [{ expired: true }], active: {} })).toBe(true)
  })
  test('quote ends on a whole word', () => {
    expect(hintQuote('short ask')).toBe('short ask')
    const q = hintQuote('Summarize the open issues in this repo and list which ones are ready for an agent to pick up today')
    expect(q).toBe('Summarize the open issues in this repo and list which ones are ready for an agent to pick...')
    expect(hintQuote('x'.repeat(200))).toBe(`${'x'.repeat(90)}...`)
  })
})

describe('keepsWorktree (ADR-162)', () => {
  const wt = { path: '/w/a', name: 'a', branch: 'claude/a' }
  test('only a task that is not archived and alone in a worktree on disk is held', () => {
    expect(keepsWorktree('1', [{ id: '1', worktree: wt }])).toBe(true)
    expect(keepsWorktree('1', [{ id: '1', worktree: wt, archived: true }])).toBe(false)
    expect(keepsWorktree('1', [{ id: '1', worktree: { ...wt, missing: true } }])).toBe(false)
    expect(keepsWorktree('1', [{ id: '1' }])).toBe(false)
    expect(keepsWorktree('2', [{ id: '1', worktree: wt }])).toBe(false)
  })
  test('a fork in the same folder keeps it, so either one can go', () => {
    const both = [{ id: '1', worktree: wt }, { id: '2', worktree: { ...wt, shared: true } }]
    expect(both.map((t) => keepsWorktree(t.id, both))).toEqual([false, false])
  })
})
