import { describe, expect, test } from 'bun:test'
import { planningRow, cannotTake, daysShown, goalHint, modeOf, onlySpaces, panelStartsOpen, pendingAll, pendingOf, placeholderFor, restateStopped, rovingNext, routeOf, runOfTask, sendLabelFor, stepsOf, stoppedNote, waitsOn, waitsOnAutopilot } from './factory-steps'

const run = { state: 'running', planTask: 'p', items: [
  { id: 'a', title: 'A', state: 'done', pr: 1 },
  { id: 'b', title: 'B', state: 'person', why: 'a review thread is open', task: 't', reviewTask: 'v' },
  { id: 'c', title: 'C', state: 'owning' },
  { id: 'd', title: 'D', state: 'ready' },
] }

describe('a Factory run in the plan list', () => {
  test('belongs to its planner, owner and verifier tasks only', () => {
    for (const id of ['p', 't', 'v']) expect(runOfTask([run], id)).toBe(run as never)
    expect(runOfTask([run], 'other')).toBeUndefined()
    expect(runOfTask([run], null)).toBeUndefined()
  })
  test('one step per item, saying what it waits for', () => {
    expect(stepsOf(run).map((s) => [s.label, s.done, s.active])).toEqual([
      ['A · #1', true, false],
      ['B · needs you: a review thread is open', false, false],
      ['C · working', false, true],
      ['D', false, false],
    ])
  })
  test('the picker names the mode the message will go to', () => {
    const asking = { ...run, state: 'asking', mode: 'auto' }
    const running = { ...run, mode: 'auto' }
    expect([routeOf(null, running), modeOf(null, running)]).toEqual(['chat', null])
    expect([routeOf(null, asking), modeOf(null, asking)]).toEqual(['answer', 'auto'])
    expect([routeOf('co', asking), modeOf('co', asking)]).toEqual(['goal', 'co'])
    expect([routeOf(null, undefined), modeOf(null, undefined)]).toEqual(['chat', null])
  })
  test('the watch length shows only where something keeps running for it', () => {
    expect(['copilot', 'autopilot', 'factory-co', 'factory-auto'].map(daysShown)).toEqual([false, false, false, false])
    expect(daysShown('babysit')).toBe(true)
  })
  test('takes a goal whole or says why not', () => {
    expect(cannotTake('chat', 'x'.repeat(9000), true)).toBe('')
    expect(cannotTake('goal', 'do it', false)).toBe('')
    // Screenshots go with the goal or the answer to the planner.
    expect(cannotTake('goal', 'do it', true)).toBe('')
    expect(cannotTake('answer', 'see this', true)).toBe('')
    expect(cannotTake('answer', 'x'.repeat(2001), false)).toContain('at most 2000')
  })
  test('a run without a planner task is found again, and a stopped one asks for nothing', () => {
    expect(pendingOf([{ id: 'r', state: 'planning' }])).toEqual({ id: 'r', state: 'planning' })
    expect(pendingOf([{ state: 'planning', planTask: 'p' }, { state: 'proposed' }])).toBeUndefined()
    expect(waitsOn({ ...run, state: 'stopped', items: [{ id: 'a', card: 'x' }] })).toBe('')
  })
  test('says when the person is needed', () => {
    expect(waitsOn(run)).toBe('')
    expect(waitsOn({ ...run, state: 'approval' })).toContain('approve the plan')
    expect(waitsOn({ ...run, items: [{ id: 'a', card: 'x' }] })).toContain('approvals page')
  })
  test('a run being planned keeps its mode picked, and every such run is stopped together', () => {
    const planning = { id: 'r', state: 'planning', mode: 'auto', goal: 'g' }
    expect([routeOf(null, undefined, planning), modeOf(null, undefined, planning)]).toEqual(['goal', 'auto'])
    expect(modeOf('co', undefined, planning)).toBe('co')
    // A person's own pick of a normal mode wins over a run still being planned, but not over a waiting question.
    expect([routeOf('chat', undefined, planning), modeOf('chat', undefined, planning)]).toEqual(['chat', null])
    expect(routeOf('chat', { state: 'asking', mode: 'co' }, undefined)).toBe('answer')
    expect(pendingAll([planning, { ...planning, id: 's' }, { state: 'planning', planTask: 'p' }]).map((r) => r.id)).toEqual(['r', 's'])
  })
  test('a run that has no task yet has a sidebar row with its goal, a long one cut', () => {
    expect(planningRow(null)).toBeNull()
    const row = planningRow({ goal: 'fix   the\nui ' + 'x'.repeat(100) })
    expect(row.label.startsWith('Factory: fix the ui xxx')).toBe(true)
    expect(row.label.length).toBeLessThanOrEqual('Factory: '.length + 60)
    expect(row.detail).toContain('Reading the repository')
  })
  test('a failed planning pass is not called a question', () => {
    expect(waitsOn({ ...run, state: 'asking', questions: ['which db?'] })).toContain('has a question')
    const failed = waitsOn({ ...run, state: 'asking', questions: [], why: 'The planning turn failed 3 times in a row: exit 1' })
    expect(failed).not.toContain('has a question')
    expect(failed).toContain('exit 1')
  })
  test('a stopped run says what to do next and fixes the transcript line that says otherwise', () => {
    const stopped = { ...run, state: 'stopped' }
    expect(stoppedNote(stopped)).toContain('new task')
    expect(stoppedNote(run)).toBe('')
    const rows = [{ kind: 'message', role: 'assistant', text: 'Stopped. What is above is kept. Send a message to continue.' }, { kind: 'message', role: 'user', text: 'Send a message to continue' }]
    expect(restateStopped(rows, stopped).map((r) => r.text)).toEqual(['Stopped. What is above is kept. This Factory run is stopped; start a new run from a new task.', 'Send a message to continue'])
    expect(restateStopped(rows, run)).toBe(rows)
  })
  test('the box and the send button say the message is a goal, per mode', () => {
    expect(placeholderFor('goal', 'co')).toBe('Describe a goal for Co-Factory')
    expect(placeholderFor('goal', 'auto')).toBe('Describe a goal for Auto-Factory')
    expect(placeholderFor('answer', 'auto')).toContain('Factory')
    expect(placeholderFor('chat', null)).toBe('')
    expect([sendLabelFor('goal'), sendLabelFor('answer'), sendLabelFor('chat')]).toEqual(['Start Factory', 'Answer Factory', ''])
  })
  test('the limit and spaces-only hints show only in a Factory mode', () => {
    expect(goalHint('chat', 'x'.repeat(5000))).toBe('')
    expect(goalHint('goal', 'short')).toBe('')
    expect(goalHint('goal', 'x'.repeat(1800))).toBe('1800 of 2000 characters.')
    expect(goalHint('goal', 'x'.repeat(2001))).toContain('1 over the 2000')
    // Files count: the limit is on the whole message.
    expect(goalHint('goal', 'x', 2100)).toContain('100 over')
    expect(goalHint('goal', '   ')).toContain('spaces')
    // The composer reports a box of spaces as empty, so the box's own text is asked.
    expect(goalHint('goal', '', 0, onlySpaces('  ', ''))).toContain('spaces')
    expect([onlySpaces('', ''), onlySpaces('  ', 'a'), onlySpaces(' a', '')]).toEqual([false, false, false])
  })
  test('a Factory mode does not wait for the Autopilot confirmation', () => {
    expect([waitsOnAutopilot(true, null), waitsOnAutopilot(true, 'co'), waitsOnAutopilot(false, null)]).toEqual([true, false, false])
  })
  test('arrow keys move through a list of rows and wrap', () => {
    expect(['ArrowDown', 'ArrowUp', 'Home', 'End', 'a'].map((k) => rovingNext(k, 2, 5))).toEqual([3, 1, 0, 4, 2])
    expect([rovingNext('ArrowDown', 4, 5), rovingNext('ArrowUp', 0, 5)]).toEqual([0, 4])
  })
  test('the side panel starts closed where it would leave no room for the message box', () => {
    expect([375, 768, 899].map(panelStartsOpen)).toEqual([false, false, false])
    expect([900, 1400].map(panelStartsOpen)).toEqual([true, true])
  })
})
