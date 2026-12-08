import { describe, expect, test } from 'bun:test'
import { PREVIEW_MAX, approvalCards, argsSummary, changeSummaryCard, gitPanel, goalCard, plural, sidebarTasks, pickRows, taskListKey, toolLineView, transcriptKey, liveWork, transcriptRows, truncate, undoCard, relativeTime, toolCalls, duration, stepGroups, turns, ranCommands, matchPath, parallelRuns, diffSegments, langOf, foldRuns, stepSummary, ago, plainText } from './model.js'

describe('truncate and plural', () => {
  test('cuts with an ellipsis only when longer than max', () => {
    expect(truncate('abc', 3)).toBe('abc')
    expect(truncate('abcd', 3)).toBe('ab…')
    expect(truncate(undefined)).toBe('')
    expect(truncate('x'.repeat(PREVIEW_MAX + 5))).toHaveLength(PREVIEW_MAX)
  })

  test('pluralizes by count', () => {
    expect(plural(1, 'file')).toBe('1 file')
    expect(plural(0, 'file')).toBe('0 files')
    expect(plural(2, 'step')).toBe('2 steps')
  })
})

describe('sidebarTasks', () => {
  test('sorts newest first, flags the active task, and labels state', () => {
    const rows = sidebarTasks(
      [
        { id: 'a', title: 'Old', state: 'done', updatedAt: 1 },
        { id: 'b', state: 'running', updatedAt: 5, goal: { text: 'From goal' } },
        { id: 'c', title: 'Bad state', state: 'weird', updatedAt: 3 },
      ],
      'c',
    )
    expect(rows.map((r) => r.id)).toEqual(['b', 'c', 'a'])
    expect(rows[0]).toMatchObject({ title: 'From goal', state: 'running', stateLabel: 'Running', active: false })
    expect(rows[1]).toMatchObject({ state: 'idle', stateLabel: 'Idle', active: true })
    expect(rows[2]).toMatchObject({ title: 'Old', stateLabel: 'Done' })
  })

  test('falls back to Untitled and tolerates no input', () => {
    expect(sidebarTasks([{ id: 'x' }])[0].title).toBe('Untitled task')
    expect(sidebarTasks()).toEqual([])
  })

  test('truncates very long titles', () => {
    const [row] = sidebarTasks([{ id: 'x', title: 't'.repeat(200) }])
    expect(row.title).toHaveLength(60)
  })
})

describe('toolLineView', () => {
  test('a failed or refused call never reads like a success', () => {
    expect(toolLineView('Updated src/math.js Failed')).toMatchObject({ verb: 'Updated', files: ['src/math.js'], failed: true, refused: false })
    expect(toolLineView('Not done: Write NEW.md (not approved)')).toMatchObject({ verb: 'Not done', rest: 'Write NEW.md (not approved)', files: [], refused: true })
    expect(toolLineView('Wrote NEW.md')).toMatchObject({ verb: 'Wrote', files: ['NEW.md'], failed: false, refused: false })
    expect(toolLineView('Ran ls Failed')).toMatchObject({ verb: 'Ran', rest: 'ls', failed: true })
    expect(toolLineView('Updated deep/a.txt +1 -1')).toMatchObject({ files: ['deep/a.txt'], added: '+1', removed: '-1' })
    expect(toolLineView('some output', 'Other')).toMatchObject({ verb: 'Other', rest: 'some output' })
  })
})

describe('transcriptRows', () => {
  test('groups consecutive tool messages into one steps row', () => {
    const rows = transcriptRows([
      { role: 'user', content: 'hi' },
      { role: 'tool', content: 'one' },
      { role: 'tool', content: 'two' },
      { role: 'assistant', content: 'done' },
      { role: 'tool', content: 'three' },
    ])
    expect(rows.map((r) => r.kind)).toEqual(['message', 'steps', 'message', 'steps'])
    expect(rows[1]).toMatchObject({ label: '2 steps' })
    expect(rows[1].items.map((i: { text: string }) => i.text)).toEqual(['one', 'two'])
    expect(rows[2]).toMatchObject({ role: 'assistant', label: 'Assistant', text: 'done' })
    expect(rows[3]).toMatchObject({ label: '1 step' })
  })

  test('labels roles and keeps unknown roles as-is', () => {
    const rows = transcriptRows([
      { role: 'user', content: 'a' },
      { role: 'system' as 'user', content: 'b' },
    ])
    expect(rows[0]).toMatchObject({ label: 'You', text: 'a' })
    expect(rows[1]).toMatchObject({ label: 'system' })
  })

  test('returns text as data, with no markup interpretation', () => {
    const [row] = transcriptRows([{ role: 'assistant', content: '<img src=x onerror=alert(1)>' }])
    expect(row.text).toBe('<img src=x onerror=alert(1)>')
  })

  test('empty input gives no rows', () => expect(transcriptRows()).toEqual([]))
})

describe('approvalCards', () => {
  test('shows tool, title, summary and time left', () => {
    const now = 1_000
    const [card] = approvalCards(
      [{ id: 'ap1', call: { id: 'c1', name: 'run_command', args: { argv: ['bun', 'test'] } }, expiresAt: 4_000 }],
      now,
    )
    expect(card).toEqual({
      id: 'ap1',
      tool: 'run_command',
      title: 'Approve run_command?',
      summary: 'bun test',
      remainingMs: 3_000,
      expired: false,
    })
  })

  test('marks expired approvals and never shows negative time', () => {
    const [card] = approvalCards([{ id: 'ap2', call: { id: 'c', name: 'write_file', args: { path: 'a.txt' } }, expiresAt: 500 }], 1_000)
    expect(card).toMatchObject({ summary: 'a.txt', remainingMs: 0, expired: true })
  })

  test('summarizes arguments by known keys, then JSON', () => {
    expect(argsSummary({ url: 'https://example.com' })).toBe('https://example.com')
    expect(argsSummary({ path: 'p', argv: ['x'] })).toBe('p')
    expect(argsSummary({ command: 'echo hello', cwd: '/p' })).toBe('echo hello')
    expect(argsSummary({ n: 1 })).toBe('{"n":1}')
    expect(argsSummary({ big: 'z'.repeat(1000) })).toHaveLength(400)
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    expect(argsSummary(cyclic)).toBe('[unserializable arguments]')
  })

  test('no pending approvals gives an empty list', () => expect(approvalCards([], 0)).toEqual([]))
})

describe('changeSummaryCard and undoCard', () => {
  const summary = {
    task: 't1',
    files: [
      { path: 'a.ts', added: 3, removed: 1 },
      { path: 'b.ts', added: 0, removed: 2 },
    ],
    added: 3,
    removed: 3,
  }

  test('formats file stats and totals', () => {
    const card = changeSummaryCard(summary)
    expect(card).toMatchObject({ task: 't1', stat: '+3 -3', title: '2 files changed', empty: false })
    expect(card?.files[0]).toEqual({ path: 'a.ts', added: 3, removed: 1, stat: '+3 -1' })
  })

  test('an empty summary is marked empty', () => {
    const card = changeSummaryCard({ task: 't2', files: [], added: 0, removed: 0 })
    expect(card).toMatchObject({ empty: true, title: '0 files changed' })
  })

  test('undone and refused results map to titled cards', () => {
    expect(undoCard({ status: 'undone', summary })).toMatchObject({ status: 'undone', title: 'Changes undone', reason: null })
    expect(undoCard({ status: 'refused', reason: 'b.ts changed', summary })).toMatchObject({
      status: 'refused',
      title: 'Undo refused',
      reason: 'b.ts changed',
    })
  })

  test('null input gives null', () => {
    expect(changeSummaryCard(null)).toBeNull()
    expect(undoCard(undefined)).toBeNull()
  })
})


describe('gitPanel', () => {
  test('clean tree and short commit hashes', () => {
    const panel = gitPanel({ branch: 'main', changes: [], commits: [{ hash: 'abcdef1234', subject: 'feat: x' }] })
    expect(panel).toMatchObject({ branch: 'main', clean: true, title: 'Working tree clean' })
    expect(panel.commits).toEqual([{ hash: 'abcdef1', subject: 'feat: x' }])
  })

  test('labels changes by status code', () => {
    const panel = gitPanel({
      branch: 'feat',
      changes: [
        { path: 'a', status: 'M' },
        { path: 'b', status: '??' },
        { path: 'c', status: 'Z' },
      ],
    })
    expect(panel.clean).toBe(false)
    expect(panel.title).toBe('3 changes')
    expect(panel.changes.map((c) => c.label)).toEqual(['Modified', 'Untracked', 'Z'])
  })

  test('missing branch reads as detached', () => {
    expect(gitPanel({}).branch).toBe('detached')
  })
})

describe('goalCard', () => {
  const base = {
    text: 'Ship the view-model',
    checklist: [
      { id: 'a', label: 'Model', done: true },
      { id: 'b', label: 'Tests', done: false },
    ],
    verify: ['bun', 'test'],
    budget: { unit: 'steps' as const, budget: { ceiling: 10, used: 4 } },
    state: 'running' as const,
    lastVerify: null,
  }

  test('progress, budget and verify availability while running', () => {
    const card = goalCard(base)
    expect(card).toMatchObject({
      text: 'Ship the view-model',
      stateLabel: 'Working',
      tone: 'busy',
      terminal: false,
      canRequestVerify: false,
      verifyArgv: ['bun', 'test'],
      progress: { done: 1, total: 2, percent: 50 },
      budget: { unit: 'steps', used: 4, ceiling: 10, remaining: 6, percent: 40 },
    })
  })

  test('verify is offered only when running and every item is ticked', () => {
    const ticked = goalCard({ ...base, checklist: base.checklist.map((i) => ({ ...i, done: true })) })
    expect(ticked?.canRequestVerify).toBe(true)
    expect(goalCard({ ...base, state: 'verifying' })?.canRequestVerify).toBe(false)
  })

  test('a running goal of an idle task shows Idle, not Working', () => {
    expect(goalCard(base, 'running')?.statusLabel).toBe('Working')
    expect(goalCard(base, 'idle')).toMatchObject({ statusLabel: 'Idle', tone: 'idle' })
  })

  test('a checklist-free goal is fully progressed', () => {
    expect(goalCard({ ...base, checklist: [] })?.progress).toEqual({ done: 0, total: 0, percent: 100 })
  })

  test('last verify result maps to a label and detail', () => {
    const failed = goalCard({ ...base, lastVerify: { passed: false, detail: 'exit 1' } })
    expect(failed?.lastVerify).toEqual({ passed: false, label: 'Verify failed', detail: 'exit 1' })
    expect(goalCard({ ...base, lastVerify: { passed: true } })?.lastVerify).toMatchObject({ label: 'Verify passed', detail: '' })
  })

  test('terminal states are flagged with their tone', () => {
    expect(goalCard({ ...base, state: 'done' })).toMatchObject({ terminal: true, tone: 'ok', stateLabel: 'Done' })
    expect(goalCard({ ...base, state: 'stopped-budget' })).toMatchObject({ terminal: true, tone: 'stopped' })
    expect(goalCard({ ...base, state: 'stopped-user' })).toMatchObject({ terminal: true, stateLabel: 'Stopped by you' })
    expect(goalCard({ ...base, state: 'idle' })).toMatchObject({ terminal: false, tone: 'idle', stateLabel: 'Not started' })
  })

  test('budget at ceiling is capped and remaining never goes negative', () => {
    const card = goalCard({ ...base, budget: { unit: 'tokens', budget: { ceiling: 5, used: 9 } } })
    expect(card?.budget).toEqual({ unit: 'tokens', used: 9, ceiling: 5, remaining: 0, percent: 100 })
  })

  test('verify argv is copied, not shared with the input', () => {
    const card = goalCard(base)
    ;(card?.verifyArgv as string[]).push('extra')
    expect(base.verify).toEqual(['bun', 'test'])
  })

  test('no goal gives null', () => {
    expect(goalCard(null)).toBeNull()
  })
})

describe('render signatures (skip re-rendering unchanged lists)', () => {
  const tasks = [
    { id: 't1', title: 'First', state: 'idle', updatedAt: 1 },
    { id: 't2', title: 'Second', state: 'running', updatedAt: 2 },
  ]

  test('taskListKey is identical for unchanged input and changes on any visible change', () => {
    const base = taskListKey(tasks, 't1')
    expect(taskListKey(structuredClone(tasks), 't1')).toBe(base)
    expect(taskListKey(tasks, 't2')).not.toBe(base)
    expect(taskListKey([{ ...tasks[0], state: 'done' }, tasks[1]], 't1')).not.toBe(base)
    expect(taskListKey([{ ...tasks[0], title: 'Renamed' }, tasks[1]], 't1')).not.toBe(base)
    expect(taskListKey([tasks[0]], 't1')).not.toBe(base)
  })

  test('transcriptKey is stable for unchanged messages and changes when a message is added or edited', () => {
    const messages = [
      { role: 'user', content: 'hi' },
      { role: 'tool', content: 'ran ls' },
      { role: 'assistant', content: 'done' },
    ]
    const base = transcriptKey(messages)
    expect(transcriptKey(structuredClone(messages))).toBe(base)
    expect(transcriptKey([...messages, { role: 'assistant', content: 'more' }])).not.toBe(base)
    expect(transcriptKey([messages[0], messages[1], { role: 'assistant', content: 'done!' }])).not.toBe(base)
    expect(transcriptKey([])).not.toBe(base)
  })
})

describe('bug fixes from the restyle pass', () => {
  test('truncate to zero gives empty text; relativeTime reads now, minutes, hours, days', () => {
    expect(truncate('abc', 0)).toBe('')
    const now = 10 * 86_400_000
    expect([now, now - 2 * 60_000, now - 3_600_000, now - 3 * 86_400_000].map((t) => relativeTime(t, now))).toEqual(['now', '2m', '1h', '3d'])
    expect(relativeTime(undefined, now)).toBe('')
  })

  test('sidebarTasks carries a time label; approvals without a deadline are expired; null args do not throw', () => {
    expect(sidebarTasks([{ id: 'a', updatedAt: 1_000 }], null, 1_000 + 120_000)[0].time).toBe('2m')
    expect(approvalCards([{ id: 'p' }], 1)[0]).toMatchObject({ remainingMs: 0, expired: true })
    expect(argsSummary(null)).toBe('{}')
  })

  test('missing hash, missing change counts, and negative goal progress are clamped or defaulted', () => {
    expect(gitPanel({ commits: [{ subject: 's' }] }).commits[0].hash).toBe('')
    expect(changeSummaryCard({ task: 't', files: [{ path: 'a', added: 2 }], added: undefined })).toMatchObject({ stat: '+2 -0', removed: 0 })
    expect(goalCard({ text: 't', state: 'idle', budget: { budget: { ceiling: 4, used: -2 } } })?.budget.percent).toBe(0)
  })
})

describe('truncate and plural edges', () => {
  test('null and undefined become empty text, exact length is kept', () => {
    expect(truncate(null)).toBe('')
    expect(truncate('abcd', 4)).toBe('abcd')
    expect(truncate(12345, 3)).toBe('12…')
  })

  test('plural treats 0 and many as plural', () => {
    expect(plural(0, 'step')).toBe('0 steps')
    expect(plural(10, 'file')).toBe('10 files')
  })
})

describe('sidebarTasks edges', () => {
  test('unknown or missing state falls back to idle; missing updatedAt sorts last', () => {
    const rows = sidebarTasks([{ id: 'a', state: 'nope', updatedAt: 2 }, { id: 'b', title: 'no time' }, { id: 'c', updatedAt: '9' }])
    expect(rows.map((r) => r.id)).toEqual(['c', 'a', 'b'])
    expect(rows[1]).toMatchObject({ state: 'idle', stateLabel: 'Idle' })
  })

  test('title wins over goal text, and no active id means nothing is flagged', () => {
    const [row] = sidebarTasks([{ id: 'x', title: 'Real', goal: { text: 'Goal' } }], null)
    expect(row).toMatchObject({ title: 'Real', active: false })
  })

  test('long goal text used as title is cut to 60 characters', () => {
    expect(sidebarTasks([{ id: 'x', goal: { text: 'g'.repeat(90) } }])[0].title).toHaveLength(60)
  })
})

describe('transcriptRows edges', () => {
  test('no tool messages means no steps rows; a lone tool message is one step', () => {
    expect(transcriptRows([{ role: 'user', content: 'a' }]).map((r) => r.kind)).toEqual(['message'])
    expect(transcriptRows([{ role: 'tool', content: 'x' }])[0]).toMatchObject({ kind: 'steps', label: '1 step' })
  })

  test('missing content renders as empty text; tool previews are cut at 120', () => {
    const [msg] = transcriptRows([{ role: 'assistant' }])
    expect(msg).toMatchObject({ text: '', label: 'Assistant' })
    const [steps] = transcriptRows([{ role: 'tool', content: 'y'.repeat(200) }])
    expect(steps.items[0].preview).toHaveLength(120)
  })
})

describe('approvalCards and argsSummary edges', () => {
  test('a call with no name or args shows unknown tool and empty object summary', () => {
    const [card] = approvalCards([{ id: 'p', expiresAt: 5 }], 1)
    expect(card).toMatchObject({ tool: 'unknown', title: 'Approve unknown?', summary: '{}' })
  })

  test('expiry is inclusive at the boundary', () => {
    expect(approvalCards([{ id: 'p', expiresAt: 10 }], 10)[0]).toMatchObject({ remainingMs: 0, expired: true })
  })

  test('argv entries are stringified and a non-string path falls back to JSON', () => {
    expect(argsSummary({ argv: [1, 'two'] })).toBe('1 two')
    expect(argsSummary({ path: 7 })).toBe('{"path":7}')
  })
})

describe('change and undo edges', () => {
  test('missing file list is an empty card', () => {
    expect(changeSummaryCard({ task: 't', added: 0, removed: 0 })).toMatchObject({ files: [], empty: true, title: '0 files changed' })
  })

  test('refused undo without a reason gets an empty reason', () => {
    expect(undoCard({ status: 'refused' })).toMatchObject({ status: 'refused', reason: '', summary: null })
  })
})

describe('gitPanel edges', () => {
  test('missing commit list is empty; long subjects are cut to 100', () => {
    expect(gitPanel({ branch: 'b' }).commits).toEqual([])
    expect(gitPanel({ commits: [{ hash: 'abcdefgh', subject: 's'.repeat(150) }] }).commits[0].subject).toHaveLength(100)
  })

  test('status codes A, D and R get their labels', () => {
    const { changes } = gitPanel({ changes: ['A', 'D', 'R'].map((status) => ({ path: status, status })) })
    expect(changes.map((c) => c.label)).toEqual(['Added', 'Deleted', 'Renamed'])
  })
})

describe('goalCard edges', () => {
  test('no checklist gives zero totals; a missing budget reads as full', () => {
    const card = goalCard({ text: 't', state: 'idle' })
    expect(card?.progress).toEqual({ done: 0, total: 0, percent: 100 })
    expect(card?.budget).toMatchObject({ unit: 'steps', ceiling: 0, percent: 100 })
  })

  test('progress rounds to the nearest percent', () => {
    const items = [1, 2, 3].map((n) => ({ id: `${n}`, label: `${n}`, done: n === 1 }))
    expect(goalCard({ text: 't', state: 'idle', checklist: items })?.progress.percent).toBe(33)
  })

  test('overspent budget clamps percent and remaining', () => {
    expect(goalCard({ text: 't', state: 'idle', budget: { budget: { ceiling: 4, used: 8 } } })?.budget).toMatchObject({ percent: 100, remaining: 0 })
  })

  test('verify only offered while running; verifyArgv null without a verify command', () => {
    expect(goalCard({ text: 't', state: 'idle', checklist: [] })?.canRequestVerify).toBe(false)
    expect(goalCard({ text: 't', state: 'running' })?.verifyArgv).toBeNull()
  })

  test('verify detail is cut at 400 characters', () => {
    expect(goalCard({ text: 't', state: 'done', lastVerify: { passed: false, detail: 'e'.repeat(500) } })?.lastVerify?.detail).toHaveLength(400)
  })
})

describe('goalCard render-ready text', () => {
  test('missing text, state and budget never surface as the string "null" or "undefined"', () => {
    const card = goalCard({ text: null, state: null, checklist: [{ id: '1', label: null, done: false }], budget: { unit: null, budget: { ceiling: null, used: null } } })
    expect(card).toMatchObject({ text: '', stateLabel: '', statusLabel: '', tone: 'idle' })
    expect(card?.checklist[0].label).toBe('')
    expect(card?.budget).toMatchObject({ unit: 'steps', used: 0, ceiling: 0 })
    expect([card?.text, card?.stateLabel, card?.statusLabel, card?.meta, card?.budget.unit, card?.checklist[0].label].join('|')).not.toMatch(/null|undefined/)
  })

  test('status label reads Not started, Complete or the running label', () => {
    expect(goalCard({ text: 't', state: 'idle' })?.statusLabel).toBe('Not started')
    expect(goalCard({ text: 't', state: 'done' })?.statusLabel).toBe('Complete')
    expect(goalCard({ text: 't', state: 'running' })?.statusLabel).toBe('Working')
  })

  test('meta line joins steps, elapsed time and tokens, skipping any that are missing', () => {
    const items = [1, 2, 3, 4, 5].map((n) => ({ id: `${n}`, label: `${n}`, done: true }))
    expect(goalCard({ text: 't', state: 'done', checklist: items, elapsedMs: 125_000, tokens: 89_400 })?.meta).toBe('5/5 · 2m · 89K tokens')
    expect(goalCard({ text: 't', state: 'running', checklist: items.slice(0, 2) })?.meta).toBe('2/2')
    expect(goalCard({ text: 't', state: 'idle', tokens: 950 })?.meta).toBe('950 tokens')
    expect(goalCard({ text: 't', state: 'idle' })?.meta).toBe('')
  })

  test('an empty checklist leaves the total at zero for the panel hint', () => {
    expect(goalCard({ text: 't', state: 'idle' })?.progress.total).toBe(0)
    expect(goalCard({ text: 't', state: 'idle', checklist: [{ id: '1', label: 'a', done: false }] })?.progress.total).toBe(1)
  })
})

test('the session start line is a notice, not a model reply', () => {
  const line = 'Claude Code 2.1.332 on this computer, signed in with claude.ai. Mode: plan. What it reads in this project goes to Anthropic under your own account.'
  expect(transcriptRows([{ role: 'assistant', content: line }])[0].role).toBe('notice')
  expect(transcriptRows([{ role: 'assistant', content: 'Claude Code is a tool.' }])[0].role).toBe('assistant')
})

test('tool lines become call rows with status and line counts', () => {
  const calls = toolCalls([{ key: 'a', text: 'Updated app.js +3 -1' }, { key: 'b', text: 'Ran bun test Failed' }])
  expect(calls[0]).toMatchObject({ name: 'Updated', target: 'app.js', status: 'complete', additions: 3, deletions: 1 })
  expect(calls[1]).toMatchObject({ name: 'Ran', target: 'bun test', status: 'error' })
})

// ADR-130: subagents.
test('parallel subagents each keep their own steps and state', () => {
  const rows = transcriptRows([
    { role: 'tool', content: 'Agent one', spawn: 'a' },
    { role: 'tool', content: 'Agent two', spawn: 'b' },
    { role: 'tool', content: 'Ran ls', parent: 'b' },
    { role: 'tool', content: 'Read x.ts', parent: 'a' },
    { role: 'tool', content: '', parent: 'a', done: 'ok', detail: 'found it' },
    { role: 'assistant', content: 'done' },
  ])
  expect(rows.map((r: any) => [r.kind, r.title, r.status, r.steps?.map((s: any) => s.text), r.result])).toEqual([
    ['agent', 'one', 'complete', ['Read x.ts'], 'found it'],
    ['agent', 'two', 'running', ['Ran ls'], undefined],
    ['message', undefined, undefined, undefined, undefined],
  ])
})

test('turns fold the work between the ask and the last answer; calls of one kind group', () => {
  const rows = transcriptRows([
    { role: 'user', content: 'go', at: 1000 },
    { role: 'assistant', content: 'looking' },
    { role: 'tool', content: 'Read a.ts' },
    { role: 'assistant', content: 'done', at: 182000 },
  ])
  const [turn] = turns(rows)
  expect([turn!.ask!.text, turn!.work.length, turn!.answer[0]!.text, duration(turn!.ms!)]).toEqual(['go', 2, 'done', '3m 1s'])
  const groups = stepGroups(toolCalls([{ key: '1', text: 'Read a.ts' }, { key: '2', text: 'Explored foo' }, { key: '3', text: 'Wrote a.ts +4' }, { key: '4', text: 'Wrote b.ts +1' }]))
  expect(groups.map((g) => `${g.verb} ${g.summary}`)).toEqual(['Explored 1 file, 1 search', 'Wrote 2 files'])
})

test('a command with a call id and no result is running, in a row of its own, and stays findable for the panel', () => {
  const messages = [
    { role: 'user', content: 'go' },
    { role: 'tool', content: 'Ran ls', call: 'c1', detail: '' },
    { role: 'tool', content: 'Ran sleep 9', call: 'c2' },
    { role: 'tool', content: 'Agent: look', spawn: 'a' },
    { role: 'tool', content: 'Ran pwd', parent: 'a' },
  ]
  const rows = transcriptRows(messages) as any[]
  const calls = toolCalls(rows[1].items)
  expect(calls.map((c: any) => c.running === true)).toEqual([false, true])
  expect(stepGroups(calls)).toHaveLength(2)
  expect(ranCommands(rows).map((r) => [r.key, r.cmd, r.running])).toEqual([['m-1', 'ls', false], ['m-2', 'sleep 9', true], ['m-4', 'pwd', false]])
  expect(ranCommands([...rows, { role: 'user' }]).some((r) => r.running)).toBe(false)
  expect(matchPath(['src/a.ts', 'b.ts'], 'a.ts')).toBe('src/a.ts')
})

test('sidebar rows carry the working, waiting and archived marks', () => {
  expect(sidebarTasks([{ id: 'a', waiting: true, working: true }])[0]).toMatchObject({ waiting: true, working: true, archived: false })
})

// Parallel execution and Changes.
test('subagents group by the reply that started them, and neighbours group when no reply is named', () => {
  const rows = transcriptRows([
    { role: 'user', content: 'go\nmore', at: 1000 },
    { role: 'tool', content: 'Agent one', spawn: 'a', batch: 'r1', at: 2000 },
    { role: 'tool', content: 'Agent two', spawn: 'b', batch: 'r1', at: 2000 },
    { role: 'tool', content: 'Agent three', spawn: 'c', batch: 'r2', at: 3000 },
    { role: 'tool', content: '', parent: 'a', done: 'ok', detail: 'ok', at: 5000 },
  ])
  const live = parallelRuns(rows, { live: true }).current as any
  expect([live.ask, live.startedAt, live.ms]).toEqual(['go', 1000, undefined])
  expect(live.groups.map((g: any) => [g.label, g.done, g.total])).toEqual([['Group 1', 1, 2], ['Group 2', 0, 1]])
  expect(live.groups[0].agents.map((a: any) => [a.title, a.status, a.ms])).toEqual([['one', 'done', 3000], ['two', 'running', undefined]])
  const lost = parallelRuns(rows) as any
  expect([lost.current, lost.finished[0].groups[0].agents.map((a: any) => a.status)]).toEqual([null, ['done', 'no-result']])
  expect(lost.finished[0].count).toEqual({ running: 0, done: 1, failed: 0 })
  const unnamed = transcriptRows([
    { role: 'tool', content: 'Agent one', spawn: 'a' },
    { role: 'tool', content: 'Agent two', spawn: 'b' },
    { role: 'assistant', content: 'next' },
    { role: 'tool', content: 'Agent three', spawn: 'c' },
  ])
  expect((parallelRuns(unnamed, { live: true }).current as any).groups.map((g: any) => g.total)).toEqual([2, 1])
})

test('a command of ten seconds or more stays after it ends, a quicker one does not, and failures are counted', () => {
  const rows = transcriptRows([
    { role: 'user', content: 'go' },
    { role: 'tool', content: 'Ran sleep 30', call: 'c1', detail: '', at: 1000, endedAt: 31000 },
    { role: 'tool', content: 'Ran ls', call: 'c2', detail: '', at: 1000, endedAt: 10999 },
    { role: 'tool', content: 'Ran make Failed', call: 'c3', detail: 'x', at: 1000, endedAt: 11000 },
    { role: 'tool', content: 'Ran sleep 99', call: 'c4', at: 5000 },
  ])
  const live = parallelRuns(rows, { live: true }) as any
  expect(live.commands.map((c: any) => [c.command, c.status, c.startedAt, c.ms])).toEqual([['sleep 99', 'running', 5000, undefined]])
  expect(live.finished.map((c: any) => [c.command, c.status, c.ms])).toEqual([['make', 'failed', 10000], ['sleep 30', 'done', 30000]])
  expect(live.failed).toBe(1)
  expect(parallelRuns(rows).commands).toEqual([])
})

test('the to-do in progress is kept', () => {
  const card = goalCard({ text: 't', state: 'running', checklist: [{ id: '1', label: 'a', done: false, active: true }, { id: '2', label: 'b', done: false }] }) as any
  expect(card.checklist.map((i: any) => i.active)).toEqual([true, undefined])
})

test('a diff keeps the line numbers of the file on each side, and plain words stay words', () => {
  const patch = ['diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -3,3 +3,3 @@ fn', ' keep', '-old', '+new', ' end', '@@ -10 +10,2 @@', ' ten', '+eleven', ''].join('\n')
  expect(diffSegments(patch).map((s: any) => s.gap ?? [s.start, s.lines.join('|')])).toEqual([
    '@@ -3,3 +3,3 @@ fn',
    [3, ' keep'],
    [4, '-old'],
    [4, '+new| end'],
    '@@ -10 +10,2 @@',
    [10, ' ten|+eleven'],
  ])
  expect([diffSegments('Binary files differ'), diffSegments('')]).toEqual([[{ note: 'Binary files differ' }], []])
  expect([langOf('a/b.mjs'), langOf('README.MD'), langOf('Makefile')]).toEqual(['js', 'md', 'plaintext'])
})

test('finished steps fold into a line worded from the tools; what failed, was refused or warns stays out of it', () => {
  const lines = ['Read src/a.js', 'Read src/b.js', 'Ran ls', 'Not done: Bash rm (not approved)', 'Ran make Failed', 'Skill pdf loaded', 'Skill deploy not loaded: it is off', 'web_fetch https://x', 'mcp__docs__search q', 'Not saved to disk: full', 'Updated a.js +1 -1']
  const runs = foldRuns(toolCalls(lines.map((text, i) => ({ key: `m-${i}`, text })))) as any[]
  expect(runs.map((r) => [r.fold, r.calls.length])).toEqual([[true, 3], [false, 2], [true, 1], [false, 1], [true, 2], [false, 1], [true, 1]])
  expect(runs.filter((r) => r.fold).map((r) => stepSummary(r.calls))).toEqual(['Read 2 files, ran a command', 'Loaded the pdf skill', 'Fetched a page, used docs', 'Updated a.js'])
})

test('a time is said only when it is known, and a reply is read aloud without its Markdown marks', () => {
  expect([ago(undefined), ago(0), ago(1000, 1500), ago(1000, 121_000), ago(1000, 3_601_000), ago(1000, 172_801_000)]).toEqual(['', '', 'just now', '2 minutes ago', '1 hour ago', '2 days ago'])
  expect(plainText('## Title\n\n- **bold** `a_b` [link](http://x)\n\n```sh\nrm\n```').split(/\s*\n+\s*/)).toEqual(['Title', 'bold a_b link', 'Code block.'])
})

test('a running command carries its description to the live line', () => {
  const rows = transcriptRows([{ role: 'user', content: 'go' }, { role: 'tool', content: 'Ran sleep 99', call: 'c1', about: 'Wait for CI', at: 5000 }])
  expect(liveWork(rows).running[0]).toMatchObject({ name: 'sleep 99', about: 'Wait for CI' })
})

test('shift picks a range, cmd toggles, a plain click clears; pinned rows come first', () => {
  const ids = ['a', 'b', 'c', 'd']
  expect(pickRows(ids, [], 'c', 'a', { shift: true })).toEqual({ picked: ['a', 'b', 'c'], anchor: 'c' })
  expect(pickRows(ids, [], 'a', 'c', { toggle: true })).toEqual({ picked: ['a', 'c'], anchor: 'c' })
  expect(pickRows(ids, ['a', 'c'], 'c', 'a', { toggle: true }).picked).toEqual(['c'])
  expect(pickRows(ids, ['a', 'c'], 'c', 'b')).toEqual({ picked: [], anchor: 'b' })
  expect(sidebarTasks([{ id: 'new', updatedAt: 2 }, { id: 'old', updatedAt: 1, pinned: true }]).map((t) => t.id)).toEqual(['old', 'new'])
})
