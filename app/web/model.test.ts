import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { PREVIEW_MAX, wasInterrupted, approvalCards, waitingLine, workText, followUps, argsSummary, changeSummaryCard, gitPanel, goalCard, plural, shortLinks, sidebarTasks, pickRows, taskListKey, toolLineView, transcriptKey, liveWork, transcriptRows, truncate, undoCard, undoQuestion, relativeTime, toolCalls, duration, endedOf, stepGroups, turns, ranCommands, matchPath, localLink, parallelRuns, diffSegments, langOf, bannerShows, groupLine, liveLine, waitText, attention, marks, say, ago, plainText, readableTitle, planNow, commandFailure, resetsLong } from './model.js'
import { fromLink, MESSAGE_LIMIT } from '../astryx/attach'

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
    expect(sidebarTasks([{ id: 'f', state: 'stopped', failure: 'disk full', updatedAt: 1 }])[0]).toMatchObject({ state: 'stopped', stateLabel: 'Stopped: disk full' })
    expect(goalCard({ text: 't', state: 'running', checklist: [] }, 'stopped', [], 'disk full')).toMatchObject({ statusLabel: 'Stopped: disk full', tone: 'stopped' })
    expect(goalCard({ text: 't', state: 'idle', checklist: [] }, 'stopped', [], 'disk full')).toMatchObject({ statusLabel: 'Stopped: disk full', tone: 'stopped' })
    expect(sidebarTasks([{ id: 'o', state: 'idle', outcome: { state: 'not done', note: 'tests fail' }, updatedAt: 1 }])[0]).toMatchObject({ state: 'idle', stateLabel: 'Not done: tests fail' })
    expect(sidebarTasks([{ id: 'o', state: 'idle', outcome: { state: 'needs owner', note: '' }, updatedAt: 1 }])[0]).toMatchObject({ stateLabel: 'Needs you' })
    expect(sidebarTasks([{ id: 'o', state: 'idle', outcome: { state: 'done', note: 'merged' }, updatedAt: 1 }])[0]).toMatchObject({ stateLabel: 'Goal done' })
    expect(rows[2]).toMatchObject({ title: 'Old', stateLabel: 'Done' })
  })

  test('falls back to Untitled and tolerates no input', () => {
    expect(sidebarTasks([{ id: 'x' }])[0].title).toBe('Untitled task')
    expect(sidebarTasks()).toEqual([])
    expect(sidebarTasks([{ id: 'x', title: 'Fix the login bug\n\nAttached image: shot.png' }])[0].title).toBe('Fix the login bug')
    expect(sidebarTasks([{ id: 'x', goal: { text: 'Attached image: shot.png' } }])[0].title).toBe('Untitled task')
  })

  test('truncates very long titles', () => {
    const [row] = sidebarTasks([{ id: 'x', title: 't'.repeat(200) }])
    expect(row.title).toHaveLength(60)
  })
})

describe('toolLineView', () => {
  test('a failed or refused call never reads like a success', () => {
    expect(toolLineView('Worktree fix-ab12cd: branch claude/fix-ab12cd, cut from main. Folder: /x')).toMatchObject({ verb: 'Worktree', rest: 'fix-ab12cd: branch claude/fix-ab12cd, cut from main. Folder: /x' })
    expect(toolLineView('Updated src/math.js Failed')).toMatchObject({ verb: 'Updated', files: ['src/math.js'], failed: true, refused: false })
    expect(toolLineView('Not done: Write NEW.md (not approved)')).toMatchObject({ verb: 'Not done', rest: 'Write NEW.md (not approved)', files: [], refused: true })
    expect(toolLineView('Wrote NEW.md')).toMatchObject({ verb: 'Wrote', files: ['NEW.md'], failed: false, refused: false })
    expect(toolLineView('Ran ls Failed')).toMatchObject({ verb: 'Ran', rest: 'ls', failed: true })
    expect(toolLineView('Ran make x Failed (exit 3)')).toMatchObject({ verb: 'Ran', rest: 'make x', failed: true })
    expect(toolLineView('Ran echo Failed (exit 3) now')).toMatchObject({ rest: 'echo Failed (exit 3) now', failed: false })
    expect(toolLineView('Updated deep/a.txt +1 -1')).toMatchObject({ files: ['deep/a.txt'], added: '+1', removed: '-1' })
    expect(toolLineView('some output', 'Other')).toMatchObject({ verb: 'Other', rest: 'some output' })
  })
})

describe('transcriptRows', () => {
  test('a task without its own worktree says so outside the folded steps (issue 402)', () => {
    const rows = transcriptRows([{ role: 'tool', content: 'WARNING, no worktree was made: disk full. This task works in the SHARED project folder.' }, { role: 'user', content: 'go' }, { role: 'tool', content: 'Read a.ts' }])
    expect(rows.map((r) => [r.kind, r.role])).toEqual([['message', 'notice'], ['message', 'user'], ['steps', undefined]])
    // The person's message comes first, and what the app says about the folder goes under it.
    expect(turns(rows)).toMatchObject([{ ask: { text: 'go' }, work: [{ role: 'notice' }, { kind: 'steps' }] }])
  })
  test('where a new task works is a notice under the first message, also in a thread saved before it was marked (issue 434)', () => {
    const line = 'Worktree fix-ab12cd: branch claude/fix-ab12cd, cut from main. Folder: /x'
    for (const mark of [{}, { notice: true }]) {
      const [first, ...rest] = turns(transcriptRows([{ role: 'tool', content: line, ...mark }, { role: 'user', content: 'go' }, { role: 'assistant', content: 'ok' }]))
      expect(rest).toEqual([])
      expect(first).toMatchObject({ ask: { text: 'go' }, work: [{ role: 'notice', text: line }], answer: [{ text: 'ok' }] })
    }
  })
  test('time a card waited for the person is not time worked (issue 441)', () => {
    const [turn] = turns(transcriptRows([{ role: 'user', content: 'go', at: 1000 }, { role: 'tool', content: 'Ran ls', at: 500_000, waited: 480_000 }, { role: 'assistant', content: 'ok', at: 507_000, waited: 1000 }]))
    expect(turn).toMatchObject({ ms: 25_000, waited: 481_000 })
  })
  test('a folder listing and a git read are not called searches (issue 437)', () => {
    expect(['Listed .', 'Listed src', 'Explored TODO', 'Git read log'].map((text) => say(toolCalls([{ key: 'k', text }])[0]))).toEqual(['listed the project folder', 'listed src', 'searched for TODO', 'read git log'])
    expect(stepGroups(toolCalls(['Read a.ts', 'Listed .', 'Explored x', 'Git read log'].map((text, i) => ({ key: String(i), text }))))[0].summary).toBe('1 file, 1 folder, 1 git read, 1 search')
  })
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

  test('a refusal says each reason once and names every file once (#266)', () => {
    const skipped = [{ path: 'a.ts', reason: 'it was changed after the agent wrote it' }, { path: 'b.ts', reason: 'the last write to it did not finish' }]
    expect(undoCard({ status: 'refused', reason: skipped[0].reason, summary, skipped })?.text).toBe('Undo refused. Not undone: a.ts (it was changed after the agent wrote it), b.ts (the last write to it did not finish).')
    expect(undoCard({ status: 'partial', summary, skipped: skipped.slice(1) })?.text).toBe('Undone, 1 file skipped. Put back: a.ts. Not undone: b.ts (the last write to it did not finish).')
    expect(undoCard({ status: 'partial', summary, skipped: [{ path: 'a.ts', reason: 'cut', partly: true }] })?.text).toBe('Undone, but not all the way back. Put back: a.ts, b.ts. Partly undone: a.ts (cut).')
    expect(undoCard({ status: 'refused', reason: 'Press Stop first.', summary })?.text).toBe('Undo refused: Press Stop first.')
    expect(undoCard({ status: 'undone', summary, commands: ['gen.txt'] })?.text).toBe('Changes undone. Put back: a.ts, b.ts. This task also ran commands. What a command changed is not undone. Git still shows changes in: gen.txt.')
  })

  test('the question before Undo lists the files and what it covers (#406)', () => {
    const files = [...Array.from({ length: 14 }, (_, i) => ({ path: `f${i}.ts`, will: 'restored' })), { path: 'new.ts', will: 'removed' }, { path: 'b.ts', will: 'kept', reason: 'it was changed after the agent wrote it' }]
    const all = undoQuestion({ files, commands: [] }, 'Fix it')
    expect(all.title).toBe('Undo all changes of "Fix it"?')
    expect(all.lines).toEqual([
      'This covers the whole task, not only its last reply.',
      `Restored (14): ${files.slice(0, 12).map((f) => f.path).join(', ')} and 2 more.`,
      'Removed, because the task created them (1): new.ts.',
      'Left as they are (1): b.ts (it was changed after the agent wrote it).',
      'This task also ran commands. What a command changed is not undone.',
    ])
    expect(undoQuestion({ files, turn: 5 }, 'Fix it').title).toBe('Undo the last turn of "Fix it"?')
    expect(undoQuestion({ files: files.slice(0, 1), path: 'f0.ts' }, 'Fix it').title).toBe('Undo the changes to f0.ts?')
    expect(undoQuestion({ files: files.slice(-1) }, 'Fix it')).toMatchObject({ nothing: true, title: 'Nothing can be undone' })
  })

  test('null input gives null', () => {
    expect(changeSummaryCard(null)).toBeNull()
    expect(undoCard({ status: 'partial', summary, skipped: [{ path: 'b.ts', reason: 'b.ts changed' }] })).toMatchObject({
      status: 'partial',
      title: 'Undone, 1 file skipped',
      skipped: [{ path: 'b.ts', reason: 'b.ts changed' }],
    })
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

  test('a running goal of an idle task waits for the person while steps are open, else shows Idle (ADR-149)', () => {
    expect(goalCard(base, 'running')?.statusLabel).toBe('Working')
    expect(goalCard(base, 'idle')).toMatchObject({ statusLabel: 'Waiting for you', tone: 'idle' })
    const ticked = { ...base, checklist: base.checklist.map((i) => ({ ...i, done: true })) }
    expect(goalCard(ticked, 'idle')).toMatchObject({ statusLabel: 'Idle', tone: 'idle' })
    expect(goalCard({ ...base, checklist: [] }, 'idle')?.statusLabel).toBe('Idle')
  })

  test('a task with steps never reads "Not started", also after a turn that failed (issue 204)', () => {
    const back = { ...base, state: 'idle' as const }
    expect(goalCard(back, 'running')).toMatchObject({ statusLabel: 'Working', tone: 'busy' })
    expect(goalCard(back, 'idle')).toMatchObject({ statusLabel: 'Waiting for you', tone: 'idle' })
    expect(goalCard({ ...back, checklist: [] }, 'idle')?.statusLabel).toBe('Not started')
  })

  test('web addresses in a goal are short, and the words around them stay', () => {
    expect(shortLinks('Read https://github.com/o/repo/pull/12/files?x=1#d, then https://www.example.com/a/b?c=1.')).toBe('Read repo#12, then example.com.')
    expect(shortLinks('no link')).toBe('no link')
  })

  test('later requests join the goal, the first message stays its text (ADR-149)', () => {
    const messages = [
      { role: 'user', content: 'Fix the plan card' },
      { role: 'assistant', content: 'On it' },
      { role: 'user', content: 'also fix this blue spinner\n\nAttached image: /tmp/a.png' },
      { role: 'tool', content: 'Ran ls' },
      { role: 'user', content: '  ' },
      { role: 'user', content: 'A' },
    ]
    expect(followUps(messages)).toEqual(['also fix this blue spinner', 'A'])
    expect(followUps([])).toEqual([])
    expect(goalCard(base, null, followUps(messages))).toMatchObject({ text: 'Ship the view-model', followUps: ['also fix this blue spinner', 'A'] })
    expect(goalCard(base)?.followUps).toEqual([])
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
  // A turn that ended on a tool call keeps the model's last words as its answer, unless it is still working.
  const ended = transcriptRows([{ role: 'user', content: 'go' }, { role: 'assistant', content: 'Checking the file now' }, { role: 'tool', content: 'Read a.ts' }])
  expect([turns(ended, false)[0]!.answer.map((r: any) => r.text), turns(ended, false)[0]!.work.length]).toEqual([['Checking the file now'], 1])
  expect(turns(ended)[0]!.answer).toEqual([])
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

// Background tasks and Changes.
test('commands and subagents are tasks: running oldest first, finished newest first, every command kept', () => {
  const rows = transcriptRows([
    { role: 'user', content: 'go', at: 1000 },
    { role: 'tool', content: 'Agent one', spawn: 'a', batch: 'r1', at: 2000 },
    { role: 'tool', content: 'Agent two', spawn: 'b', batch: 'r1', at: 2000 },
    { role: 'tool', content: '', parent: 'a', done: 'ok', detail: 'fine', at: 5000 },
    { role: 'tool', content: 'Ran sleep 30', call: 'c1', about: 'Wait a bit', detail: 'x', at: 1000, endedAt: 31000 },
    { role: 'tool', content: 'Ran ls', call: 'c2', detail: '', at: 1000, endedAt: 1500 },
    { role: 'tool', content: 'Ran make Failed', call: 'c3', detail: 'x', at: 1000, endedAt: 11000 },
    { role: 'tool', content: 'Ran sleep 99', call: 'c4', at: 5000 },
    { role: 'tool', content: 'Ran echo no-provider-times' },
  ])
  const live = parallelRuns(rows, { live: true }) as any
  expect(live.fanout).toBe(true)
  expect(live.running.map((t: any) => [t.kind, t.label, t.startedAt])).toEqual([['agent', 'two', 2000], ['command', 'sleep 99', 5000]])
  expect(live.finished.map((t: any) => [t.label, t.status, t.ms])).toEqual([['echo no-provider-times', 'done', undefined], ['make', 'failed', 10000], ['ls', 'done', 500], ['Wait a bit', 'done', 30000], ['one', 'done', 3000]])
  expect(live.finished[3]).toMatchObject({ command: 'sleep 30', out: 'x' })
  expect(live.failed).toBe(1)
  const lost = parallelRuns(rows) as any
  expect([lost.running, lost.fanout, lost.finished.find((t: any) => t.label === 'two').status]).toEqual([[], false, 'no-result'])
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

test('a group line names the first two different things done, "+N" for the rest, and notices are not counted', () => {
  const calls = (lines: string[]) => toolCalls(lines.map((text, i) => ({ key: `m-${i}`, text })))
  expect(groupLine(calls(['Updated src/calm-working-thread.js +3', 'TaskStop x', 'Updated other.js +1']))).toBe('Edited 2 files, stopped task')
  expect(groupLine(calls(['Ran a', 'Ran b', 'Ran c', 'Read src/a.js']))).toBe('Ran 3 commands, read a.js')
  expect(groupLine(calls(['Read src/a.js']))).toBe('Read a.js')
  expect(groupLine(calls(['Explored .', 'Read index.html']))).toBe('Explored the project, read index.html')
  expect(groupLine(calls(['Wrote app.js +9', 'Wrote a.css +2', 'Wrote index.html +1', 'Ran node --check app.js']))).toBe('Wrote 3 files, ran a command')
  expect(groupLine(calls(['Explored foo', 'mcp__docs__search q', 'web_fetch https://x.dev/p', 'Skill pdf loaded']))).toBe('Searched for foo, used docs +2')
  expect(groupLine(calls(['Read a.js', 'Updated b.js +1']), 2, true)).toBe('Reading a.js, editing b.js')
  expect(groupLine(calls(['Read a.js', 'Not saved to disk: full']))).toBe('Read a.js')
  expect(say(toolCalls([{ key: 'k', text: 'Workflow' }])[0], true)).toBe('running a workflow')
})

test('what needs the person is counted once: failed, refused, timed out, notices, a request, silence', () => {
  const calls = toolCalls([{ key: '1', text: 'Ran make Failed' }, { key: '2', text: 'Not done: Bash rm (not approved)' }, { key: '3', text: 'Ran sleep', detail: 'x\ntimed out' }, { key: '4', text: 'Not saved to disk: full' }, { key: '5', text: 'Read a.js' }])
  const a = attention(calls, { ask: true, quiet: 80_000 })
  expect(a.n).toEqual({ failed: 1, 'not-run': 1, 'timed-out': 1, notice: 1 })
  expect(marks(a, true).map((m) => m.text)).toEqual(['Needs your OK', '1 failed', 'Not run', 'Timed out', '1 notice', 'Quiet 1m 20s'])
  expect(marks(a).map((m) => m.text)[1]).toBe('Failed')
  expect(attention([{ kind: 'agent', status: 'running' }, { kind: 'agent', status: 'error' }], { alive: false }).n).toEqual({ 'no-result': 1, failed: 1 })
  expect(marks(attention([]))).toEqual([])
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

describe('changed-files open state', () => {
  test('starts closed, keeps only what is open, per task', async () => {
    const { readOpen, writeOpen } = await import('./model.js')
    const m = new Map()
    const store = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }
    expect(readOpen('t1', store)).toEqual({})
    writeOpen('t1', { '': true, 'a.ts': true, 'b.ts': false }, store)
    expect(readOpen('t1', store)).toEqual({ '': true, 'a.ts': true })
    expect(readOpen('t2', store)).toEqual({})
    writeOpen('t1', { '': false }, store)
    expect(m.size).toBe(0)
    expect(readOpen('t1', { getItem: () => '{bad' })).toEqual({})
  })
})

test('a wait for the provider is one line that counts down, not a tool step', () => {
  const rows = transcriptRows([{ role: 'user', content: 'go', at: 1000 }, { role: 'tool', notice: true, content: 'Rate limited by the provider, trying again', waitUntil: 61_000, at: 1000 }])
  expect(rows.at(-1)).toMatchObject({ role: 'notice', waitUntil: 61_000 })
  expect(liveLine(rows, 1000)).toEqual({ text: 'Rate limited by the provider, trying again', source: 'wait' })
  expect([waitText(rows.at(-1), 1000), waitText(rows.at(-1), 62_000)]).toEqual(['Rate limited by the provider, trying again in 1m 0s', 'Rate limited by the provider, trying again now'])
  expect(liveWork(rows).activeAt).toBe(61_000) // no "Quiet" while it waits
})

test('the live line follows the model: a command description, a phrase from the call, what it said, else Thinking', () => {
  const at = 100_000
  const rows = (...messages: any[]) => transcriptRows([{ role: 'user', content: 'go', at: 1 }, ...messages])
  const line = (r: any, now = at) => liveLine(r, now)
  expect(line(rows())).toEqual({ text: 'Thinking', source: 'thinking' })
  // 1. a running command says what it is for; several at once: the oldest and "+N", never "Running N actions".
  const one = { role: 'tool', content: 'Ran sleep 9', call: 'a', about: 'Wait for CI', at: at - 50_000 }
  expect(line(rows(one))).toEqual({ text: 'Wait for CI', source: 'about' })
  expect(line(rows(one, { ...one, call: 'b', about: 'Second', at: at - 1000 })).text).toBe('Wait for CI +1')
  expect(line(rows({ role: 'tool', content: 'Ran ls', call: 'c', at: at - 10 })).text).toBe('Running ls')
  // A command that ended a moment ago keeps its words for 10s, then a tool phrase takes over until 15s.
  const done = { role: 'tool', content: 'Ran ls', call: 'c', about: 'List files', detail: 'a', at: at - 12_000, endedAt: at - 11_000 }
  expect(line(rows(done))).toMatchObject({ text: 'Running a command', source: 'tool' })
  expect(line(rows({ ...done, at: at - 5000 }))).toEqual({ text: 'List files', source: 'about' })
  // 2. a phrase from the newest call, while it is fresh.
  const phrase = (text: string) => line(rows({ role: 'tool', content: text, at: at - 2000 })).text
  expect([phrase('Read src/a.js'), phrase('Updated src/b.js +1'), phrase('Explored TODO'), phrase('web_fetch https://x.dev/p'), phrase('mcp__docs__list_pages'), phrase('Skill pdf loaded'), phrase('TaskStop x')])
    .toEqual(['Reading a.js', 'Editing b.js', 'Searching for TODO', 'Fetching x.dev', 'Using docs: list pages', 'Loading the pdf skill', 'Stopping a task'])
  // 3. what the model said last, when newer than the last call: its first clause, without Markdown, and not a scrap.
  const old = { role: 'tool', content: 'Read a.js', at: at - 60_000 }
  expect(line(rows(old, { role: 'assistant', content: 'I will **check** `main` first. Then the rest.' })).text).toBe('I will check main first')
  expect(line(rows(old, { role: 'assistant', content: 'Ok.' })).text).toBe('Thinking')
  // Said after a call that just ended: the words win over the call's phrase.
  expect(line(rows({ role: 'tool', content: 'Read a.js', at: at - 2000 }, { role: 'assistant', content: 'Now the tests, one by one' }))).toEqual({ text: 'Now the tests, one by one', source: 'say' })
  expect(line(rows({ role: 'assistant', content: 'Reading the config, then the tests' }, old)).text).toBe('Thinking')
  expect(line(rows(old, { role: 'assistant', content: 'x'.repeat(30) + ' ' + 'y'.repeat(50) })).text.length).toBeLessThanOrEqual(60)
  for (const r of [rows(), rows(one), rows(old)]) expect(line(r).text).not.toMatch(/^Working$|^Running \d+ actions$/)
})

test('the last finished command keeps what it was for and its raw line', () => {
  const rows = transcriptRows([
    { role: 'user', content: 'go', at: 1 },
    { role: 'tool', content: 'Ran sed -i x', call: 'a', about: 'Edit the seed', detail: 'ok', at: 10, endedAt: 4000 },
  ])
  expect(liveWork(rows).last).toMatchObject({ command: 'sed -i x', about: 'Edit the seed', ms: 3990 })
})

test('the usage banner shows at 100%, or from 80% when no turn works', () => {
  expect([[0.79, false], [0.85, true], [0.85, false], [1, true], [0.99, true]].map(([u, busy]) => bannerShows(u, busy))).toEqual([false, false, true, true, false])
})

test('500 actions: one group line in linear time, and no field is required of an old thread', () => {
  const same = toolCalls(Array.from({ length: 500 }, (_, i) => ({ key: `m-${i}`, text: `Ran echo ${i}`, call: `c${i}` })))
  const start = performance.now()
  expect(groupLine(same)).toBe('Ran 500 commands')
  expect(attention(same).n).toEqual({})
  expect(performance.now() - start).toBeLessThan(200)
  // An old saved call has no `about` and no end time: no made-up time.
  expect(same[0].about).toBeUndefined()
  expect(same[0].ms).toBeUndefined()
  expect(groupLine([])).toBe('0 notices')
})

test('every command that runs side by side is listed, longest first', () => {
  const rows = transcriptRows([
    { role: 'user', content: 'go', at: 1 },
    { role: 'tool', content: 'Ran sleep 2', call: 'b', about: 'Second', running: true, at: 20 },
    { role: 'tool', content: 'Ran sleep 1', call: 'a', about: 'First', running: true, at: 10 },
  ])
  expect(liveWork(rows).running.map((r: any) => r.about)).toEqual(['First', 'Second'])
})

describe('readableTitle', () => {
  test('cuts at a word, first sentence, no attachments', () => {
    const long = 'write adr for this maybe export to ship repo, or like keep it here in the code repo for now'
    expect(readableTitle(long)).toBe('write adr for this maybe export to ship repo, or like keep…')
    expect(readableTitle('Fix the login. Then also update every doc we have in the whole repo please')).toBe('Fix the login.')
    expect(readableTitle('short one')).toBe('short one')
    expect(readableTitle('line one\nline two')).toBe('line one')
    expect(readableTitle('Do it\n\nAttached file: a.txt\nx')).toBe('Do it')
  })
})

test('planNow: marked step, else first unfinished, none when idle', () => {
  const a = [{ done: true }, { done: false }, { done: false }]
  expect(planNow(a, true)).toBe(1)
  expect(planNow([{ done: false }, { done: false, active: true }], true)).toBe(1)
  expect(planNow([{ done: true }], true)).toBe(-1)
  expect(planNow(a, false)).toBe(-1)
})

test('duration shows <1s for sub-second and endedOf tells a timeout or kill from a plain end', () => {
  expect([duration(0), duration(400), duration(280000)]).toEqual(['<1s', '<1s', '4m 40s'])
  expect([endedOf('x\ntimed out'), endedOf('x\nexit 124'), endedOf('exit 143'), endedOf('exit 1'), endedOf('ok')]).toEqual(['timed-out', 'timed-out', 'interrupted', undefined, undefined])
})

test('the banner reset time reads Sat, Dec 12, 1:00 PM in an en-US browser', () => {
  const at = new Date(2026, 11, 12, 13, 0).getTime() / 1000
  if (new Intl.DateTimeFormat().resolvedOptions().locale === 'en-US') expect(resetsLong(at)).toBe('Resets Sat, Dec 12, 1:00 PM')
  else expect(resetsLong(at)).toMatch(/^Resets /)
})

describe('wasInterrupted', () => {
  const note = { role: 'assistant', content: 'Interrupted: Flisk Code was closed. Anything already changed stays.' }
  test('true only while the closing note is the last thing in the thread', () => {
    expect(wasInterrupted([{ role: 'user', content: 'go' }, note])).toBe(true)
    expect(wasInterrupted([note, { role: 'user', content: 'Continue where you stopped.' }])).toBe(false)
    expect(wasInterrupted([{ role: 'assistant', content: 'Stopped by you.' }])).toBe(false)
    expect(wasInterrupted([])).toBe(false)
  })
})

describe('group title names the call waiting for approval', () => {
  test('group title names the call waiting for approval: tool and target', () => {
    const [card] = approvalCards([{ id: 'a', call: { name: 'write_file', args: { path: 'NOTES.md' } }, expiresAt: 9 }], 1)
    expect(waitingLine(card, 'Read a.js')).toBe('write_file NOTES.md')
    expect(waitingLine(null, 'Read a.js')).toBe('Read a.js')
    expect(waitingLine({ tool: 'x', summary: 'a\nb' })).toBe('x a')
  })
  test('Steps and App pass the waiting card through', () => {
    const steps = readFileSync(new URL('../astryx/Steps.tsx', import.meta.url), 'utf8')
    const app = readFileSync(new URL('../astryx/App.tsx', import.meta.url), 'utf8')
    expect(steps).toContain('ask && card ? waitingLine(card)')
    expect(app).toMatch(/<Steps [^\n]*card=\{ask && r === lastGroup \? waiting : null\}/)
  })
})

test('a flisk-code link only brings readable text: no hidden characters, no leading command', () => {
  expect(fromLink('Fix this\r\n> text \u{202e} and \u{E0041}\u{1b}[31m here ')).toBe('Fix this\n> text  and [31m here')
  expect(fromLink(' /compact')).toBe('compact')
  expect(fromLink('! rm -rf .')).toBe('rm -rf .')
  expect(fromLink('a b')).toBe('a\nb')
  expect(fromLink('x'.repeat(MESSAGE_LIMIT + 50)).length).toBe(MESSAGE_LIMIT)
  expect(fromLink(undefined)).toBe('')
})

describe('WorkLine names the call waiting for approval', () => {
  test('WorkLine names the call waiting for approval: visible and screen reader text', () => {
    const [card] = approvalCards([{ id: 'a', call: { name: 'write_file', args: { path: 'NOTES.md' } }, expiresAt: 9 }], 1)
    const text = liveLine([{ role: 'user', content: 'go' }], 1).text
    expect(text).toMatch(/Thinking/)
    const w = workText({ busy: true, ask: true, card, text })
    expect(w.label).toBe('write_file NOTES.md')
    expect(w.say).toBe('write_file NOTES.md')
    expect(workText({ busy: true, ask: true, card, text: 'Read a.js' }).label).not.toContain('Read a.js')
    expect(workText({ busy: true, ask: false, card, text }).label).toBe(text)
    expect(workText({ busy: true, ask: true, card: null, text }).say).toBe(text)
  })
})

test('a link in a reply to a file or a heading stays in the app, a web address does not', () => {
  const paths = ['a.ts', 'src/a.ts', 'my notes.md']
  expect(localLink('src/b.ts', paths)).toEqual({ path: 'src/b.ts' })
  expect(localLink('./src/a.ts#L12', paths)).toEqual({ path: 'src/a.ts' })
  expect(localLink('/home/me/project/src/a.ts:12:3', paths)).toEqual({ path: 'src/a.ts' })
  expect(localLink('my%20notes.md', paths)).toEqual({ path: 'my notes.md' })
  expect(localLink('100%.md', paths)).toEqual({ path: '100%.md' })
  expect(localLink('#what-changed')).toEqual({ id: 'what-changed' })
  for (const web of ['https://example.com/a.ts', 'mailto:a@example.test', '//example.com/x']) expect(localLink(web, paths)).toBeNull()
})
