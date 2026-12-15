import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'bun:test'
import { answerMessage, TEXT_LIMIT, cardOf, hideFactoryData, optionsOf, questionsOf, stripFactoryData, waitsOnCard, waysToAnswer, planningRow, cannotTake, daysShown, goalHint, modeOf, onlySpaces, panelStartsOpen, pendingAll, pendingOf, placeholderFor, restateStopped, rovingNext, routeOf, runOfTask, sendLabelFor, stepsOf, stoppedNote, waitsOn, waitsOnAutopilot } from './factory-steps'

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

const asking = (questions: unknown, choices?: unknown) => ({ ...run, state: 'asking', questions, choices }) as never
const fence = (body: string, info = 'factory') => '```' + info + '\n' + body + '\n```'
const data = fence('{"key":"k1","questions":["Which?"],"items":[]}')

describe('the options of a question', () => {
  test('a run without choices, or not asking, gives questions with no options', () => {
    expect(questionsOf(asking(['A?']))).toEqual([{ q: 'A?', options: [] }])
    expect(questionsOf({ ...run, state: 'running', questions: ['A?'], choices: [['x']] } as never)).toEqual([])
    expect(questionsOf(undefined)).toEqual([])
  })
  test('option i goes with question i: fewer or more choices than questions change nothing else', () => {
    expect(questionsOf(asking(['A?', 'B?', 'C?'], [['a1', 'a2']]))).toEqual([{ q: 'A?', options: ['a1', 'a2'] }, { q: 'B?', options: [] }, { q: 'C?', options: [] }])
    expect(questionsOf(asking(['A?'], [['a1'], ['stray'], ['stray2']]))).toEqual([{ q: 'A?', options: ['a1'] }])
  })
  test('options are trimmed, never repeated, never empty, at most 4 and 120 characters', () => {
    expect(optionsOf([' yes ', 'yes', '', '   ', 'no', 5, null, 'a', 'b', 'c'])).toEqual(['yes', 'no', 'a', 'b'])
    expect(optionsOf(['x'.repeat(121), 'x'.repeat(120)])).toEqual(['x'.repeat(120)])
    expect(optionsOf(undefined)).toEqual([])
    expect(optionsOf('not a list')).toEqual([])
  })
  test('a blank question is not shown', () => {
    expect(questionsOf(asking(['  ', 'B?'], [['x'], ['y']]))).toEqual([{ q: 'B?', options: ['y'] }])
  })
})

describe('the composed answer', () => {
  const card = (n: number, picks = {}, typed = '') => cardOf(asking(Array.from({ length: n }, (_, i) => `Q${i}?`), Array.from({ length: n }, () => ['yes', 'no'])), picks, typed)!
  test('one question and one pick: the option itself', () => {
    expect(answerMessage(card(1, { 0: 'yes' }))).toBe('yes')
    expect(card(1, { 0: 'yes' }).clickSends).toBe(true)
  })
  test('several questions: one "Q: ... A: ..." line per picked question', () => {
    const c = card(2, { 0: 'yes', 1: 'no' })
    expect(c.clickSends).toBe(false)
    expect(answerMessage(c)).toBe('Q: Q0? A: yes\nQ: Q1? A: no')
  })
  test('typed text goes in the same message; typed text alone stays as it is', () => {
    expect(answerMessage(card(2, { 0: 'yes' }, ' use main '), ' use main ')).toBe('Q: Q0? A: yes\nA: use main')
    expect(answerMessage(card(1, { 0: 'yes' }, 'but quickly'), 'but quickly')).toBe('Q: Q0? A: yes\nA: but quickly')
    expect(answerMessage(card(2), ' hello ')).toBe('hello')
    expect(answerMessage(null, 'x')).toBe('x')
  })
  test('a pick that is not an option of that question is ignored', () => {
    expect(cardOf(asking(['A?'], [['a']]), { 0: 'other' })!.items[0].picked).toBeNull()
  })
  test('Answer Factory is ready once every question has a pick, or the box has text', () => {
    expect([card(2).ready, card(2, { 0: 'yes' }).ready, card(2, { 0: 'yes', 1: 'no' }).ready, card(2, {}, 'x').ready, card(2, {}, '  ').ready]).toEqual([false, false, true, true, false])
  })
  test('the box says less while the card is on screen', () => {
    const c = cardOf(asking(['A?']))
    expect(waitsOnCard(asking(['A?']), c)).toBe('Pick an answer or type your own.')
    expect(waitsOnCard(asking(['A?']), null)).toBe('Factory has a question. Your next message answers it.')
    expect(waitsOnCard({ ...run, state: 'running' } as never, c)).toBe('')
  })
})

describe('a question is never a dead end', () => {
  const samples = {
    'with options': asking(['A?', 'B?'], [['a', 'b'], ['c']]),
    'without options': asking(['A?']),
    'eight questions': asking(Array.from({ length: 8 }, (_, i) => `Q${i}?`), Array.from({ length: 8 }, () => ['x', 'x', 'y'])),
    'an older run without choices': { ...asking(['A?', 'B?']), choices: undefined },
    'choices of the wrong shape': asking(['A?'], 'nope'),
    'only junk options': asking(['A?'], [['', '  ', 'z'.repeat(500)]]),
  }
  for (const [name, r] of Object.entries(samples)) {
    test(`${name}: the card shows every question and offers at least one way to answer`, () => {
      const card = cardOf(r)!
      expect(card).not.toBeNull()
      expect(card.items.length).toBe((r as any).questions.length)
      expect(waysToAnswer(card)).toBeGreaterThanOrEqual(1)
      // Each way is real: every option is a non-empty answer the server will take, and typing always works.
      for (const x of card.items) for (const o of x.options) expect(o.length > 0 && o.length <= 120).toBe(true)
      expect(card.name).toBe('Factory question')
      expect(routeOf(null, r)).toBe('answer')
      expect(answerMessage(card, 'my own')).toBe('my own')
      expect(placeholderFor('answer', 'co')).not.toBe('')
      expect(sendLabelFor('answer')).toBe('Answer Factory')
    })
  }
  test('a run that asks but has no usable question gets no card, and the box still says what to do', () => {
    expect(cardOf(asking([]))).toBeNull()
    expect(cardOf(asking(['  ']))).toBeNull()
    expect(waitsOn(asking([]))).toContain('could not go on')
  })
})

describe('the question card on a narrow window', () => {
  test('an answer option wraps, so its whole text can be read at 375 px', () => {
    const css = readFileSync(new URL('./shell.css', import.meta.url), 'utf8')
    const rule = css.split('}').find((r) => r.includes('.fl-question [role="group"] button')) ?? ''
    expect(rule).toContain('white-space: normal')
    expect(rule).toContain('text-overflow: clip')
  })
})

describe('hiding the plan data in a Factory task', () => {
  test('a sentence that only starts with goal: stays, and a text with nothing to hide is returned as it is', () => {
    expect(stripFactoryData('I read the repo.\nGoal: make the login faster than 100ms', { goalLine: true })).toBe('I read the repo.\nGoal: make the login faster than 100ms')
    expect(stripFactoryData('I read the repo.\nGOAL: needs owner - the code is elsewhere', { goalLine: true })).toBe('I read the repo.')
    const code = 'a\n\n\n\n    code\n\n\n\n    more'
    expect(stripFactoryData(code)).toBe(code)
    expect(hideFactoryData([{ kind: 'message', role: 'assistant', text: code }])[0].text).toBe(code)
  })
  test('eight answered questions stay under the message limit, and an answer cannot forge a line', () => {
    const card = { single: false, items: Array.from({ length: 8 }, (_, n) => ({ q: `Question ${n} ` + 'q'.repeat(500), picked: 'p'.repeat(120) })) }
    expect(answerMessage(card).length).toBeLessThanOrEqual(TEXT_LIMIT)
    expect(answerMessage(card).split('\n')).toHaveLength(8)
    const forged = answerMessage({ single: false, items: [{ q: 'A?', picked: 'x\nQ: B? A: evil' }, { q: 'B?', picked: 'y' }] })
    expect(forged.split('\n')).toHaveLength(2)
  })
  test('no block: the text is unchanged', () => {
    expect(stripFactoryData('Just words.\n\nMore.')).toBe('Just words.\n\nMore.')
  })
  test('one block goes, the text before and after stays', () => {
    expect(stripFactoryData(`Before.\n\n${data}\n\nAfter.`)).toBe('Before.\n\nAfter.')
    expect(stripFactoryData(data)).toBe('')
  })
  test('two blocks both go', () => {
    expect(stripFactoryData(`a\n${data}\nb\n${fence('{"key":"k2"}')}\nc`)).toBe('a\nb\nc')
  })
  test('an unclosed fence is left alone', () => {
    const open = 'Text\n```factory\n{"key":"k1","questions":['
    expect(stripFactoryData(open)).toBe(open)
  })
  test('a fence with another info string stays', () => {
    const json = fence('{"key":"k1"}', 'json')
    expect(stripFactoryData(json)).toBe(json)
    expect(stripFactoryData(fence('{"key":"k1"}', 'factory-notes'))).toBe(fence('{"key":"k1"}', 'factory-notes'))
  })
  test('JSON that is not factory data stays', () => {
    for (const body of ['not json', '{"title":"x"}', '[{"key":"a"}]', 'null', '{"key":']) expect(stripFactoryData(fence(body))).toBe(fence(body))
  })
  test('the GOAL: line is hidden only where asked, and only as the last line', () => {
    const t = `Done.\n${data}\nGOAL: not done - one question`
    expect(stripFactoryData(t)).toBe('Done.\nGOAL: not done - one question')
    expect(stripFactoryData(t, { goalLine: true })).toBe('Done.')
    expect(stripFactoryData('GOAL: done\nand then more', { goalLine: true })).toBe('GOAL: done\nand then more')
  })
  test('rows: an assistant message left empty is dropped, the others are kept as they were', () => {
    const rows = [
      { kind: 'message', role: 'user', text: data },
      { kind: 'message', role: 'assistant', text: `Plan.\n${data}` },
      { kind: 'message', role: 'assistant', text: data },
      { kind: 'tools', parts: [] },
      { kind: 'message', role: 'assistant', text: 'Plain.' },
    ]
    const got = hideFactoryData(rows)
    expect(got.map((r: any) => r.text ?? r.kind)).toEqual([data, 'Plan.', 'tools', 'Plain.'])
    expect(got[3]).toBe(rows[4])
  })
})
