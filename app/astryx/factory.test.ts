import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'bun:test'
import { startMode } from './default-mode'
import { planFrom } from '../server/factory/gates'
import { answerMessage, askCardOf, asksCard, cannotTake, canPause, cardFrom, cardOf, daysShown, dependentsOf, goalHint, heldNote, hideAsk, hideFactoryData, isChat, MAX_QUESTIONS, modeOf, needsYou, onlySpaces, optionsOf, panelStartsOpen, parseAsk, pendingAll, pendingOf, placeholderFor, planningRow, questionsOf, queueRows, queuesGoal, restateStopped, routeOf, rovingNext, runOfTask, sendLabelFor, skillKey, skillsClick, stepsOf, stoppedNote, stripFactoryData, TEXT_LIMIT, tokensUsed, waitsOn, waitsOnAutopilot, waitsOnCard, waysToAnswer } from './factory-steps'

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
    // The run owns its tasks while it works: the box says so before the message is sent. Paused, they take messages again.
    expect([routeOf(null, running), modeOf(null, running)]).toEqual(['held', 'auto'])
    expect(routeOf(null, { ...running, state: 'paused' })).toBe('chat')
    expect([routeOf(null, asking), modeOf(null, asking)]).toEqual(['answer', 'auto'])
    // One run per project: while it asks, its thread's message is the answer, also with a Factory mode picked.
    expect([routeOf('co', asking), modeOf('co', asking)]).toEqual(['answer', 'auto'])
    expect([routeOf(null, undefined), modeOf(null, undefined)]).toEqual(['chat', null])
  })
  test('a message in the thread of a live run is never sent as a new goal, and says what the run is doing', () => {
    for (const state of ['planning', 'approval', 'running', 'paused']) {
      const live = { ...run, state, mode: 'co', why: state === 'paused' ? 'the limit of tokens' : undefined }
      expect([state, routeOf('auto', live), modeOf('auto', live)]).toEqual([state, 'held', 'co'])
      expect(cannotTake('held', 'ok', live)).toBe(heldNote(live))
      expect([sendLabelFor('held'), goalHint('held', 'x'.repeat(5000))]).toEqual(['', ''])
    }
    expect(heldNote({ ...run, state: 'running' })).toContain('1 of 4 merged')
    expect(heldNote({ ...run, state: 'running' })).toContain('No reply is needed')
    // Typing never approves (ADR-105): it says where to.
    expect(heldNote({ ...run, state: 'approval' })).toContain('Start the run')
    expect(heldNote({ ...run, state: 'approval' })).toContain('approvals page')
    expect(heldNote({ ...run, items: [{ id: 'a', state: 'checking', card: 'x' }] })).toContain('approvals page')
    expect(heldNote({ ...run, state: 'paused', why: 'the limit of tokens' })).toContain('the limit of tokens')
    // A run that ended, or another thread, takes a new goal as before.
    for (const state of ['done', 'stopped']) expect(routeOf('auto', { ...run, state })).toBe('goal')
    expect(routeOf('auto', undefined)).toBe('goal')
    // A normal mode the person picked is still a chat turn.
    expect(routeOf('chat', { ...run, state: 'running' })).toBe('chat')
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
    // Without the app's own window the terminal link is the only way there; since when it waits is said.
    expect(waitsOn({ ...run, state: 'approval', waitingSince: Date.now() })).toMatch(/link in your terminal.*Waiting since/)
    expect(waitsOn({ ...run, state: 'approval' }, true)).toContain('(⇧⌘A)')
    const over = { ...run, state: 'paused', why: 'the token cap', extend: { card: 'c', what: 'tokens' } }
    expect([asksCard({ ...over, card: 'c' }), asksCard(over), waitsOn({ ...over, decided: true })]).toEqual([true, false, expect.stringContaining('Your answer is in')])
    expect(waitsOn({ ...over, card: 'c' })).toContain('It is paused: the token cap')
  })
  test('an answered card is not asked for again while Factory has not read it yet', () => {
    const merge = { ...run, items: [{ id: 'a', state: 'checking', decided: true }] }
    const plan = { ...run, state: 'approval', decided: true }
    for (const r of [merge, plan]) {
      expect(asksCard(r)).toBe(false)
      expect(waitsOn(r)).toContain('Your answer is in')
      expect(heldNote(r)).toContain('Your answer is in')
    }
    // Another card still waits: that one is asked for.
    const both = { ...run, items: [{ id: 'a', decided: true }, { id: 'b', card: 'x' }] }
    expect([asksCard(both), waitsOn(both)]).toEqual([true, 'Factory waits for you on the approvals page (the “approvals:” link in your terminal).'])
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
  test('no options: Type your answer.', () => {
    const c = cardOf(asking(['A?', 'B?']))
    expect(waitsOnCard(asking(['A?', 'B?']), c)).toBe('Type your answer.')
    const mixed = asking(['A?', 'B?'], [[], ['x']])
    expect(waitsOnCard(mixed, cardOf(mixed))).toBe('Pick an answer or type your own.')
  })
  test('the box says less while the card is on screen', () => {
    const c = cardOf(asking(['A?'], [['a']]))
    expect(waitsOnCard(asking(['A?'], [['a']]), c)).toBe('Pick an answer or type your own.')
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
    expect(rule).toContain('overflow-wrap: anywhere')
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
    // Every task of a run ends its reply with a line for the app (issue 328). A person's words stay, and so does a line in the middle.
    const goal = (role: string, text: string) => hideFactoryData([{ kind: 'message', role, text }])[0]?.text
    expect([goal('assistant', 'Fixed.\nGOAL: done - it is verified'), goal('user', 'GOAL: done'), goal('assistant', 'GOAL: done\nand more')]).toEqual(['Fixed.', 'GOAL: done', 'GOAL: done\nand more'])
  })
})


// ---- The ask block of a chat task (ADR-168) ----
const ask = (body: unknown, label = 'ask', fenceMark = '```') => `${fenceMark}${label}\n${typeof body === 'string' ? body : JSON.stringify(body)}\n${fenceMark}`
const one = { questions: [{ q: 'Which branch?', options: ['main', 'develop'] }] }

describe('parseAsk', () => {
  test('reads a closed ask block at the end and returns the text without it', () => {
    expect(parseAsk(`I can do either.\n\n${ask(one)}\n`)).toEqual({ questions: one.questions, text: 'I can do either.' })
    expect(parseAsk(ask(one))).toEqual({ questions: one.questions, text: '' })
    expect(parseAsk(`Hi\n${ask(one, 'ASK', '~~~~')}`)?.questions).toEqual(one.questions)
  })
  test('an unclosed fence, another label, or text after the block is not an ask', () => {
    expect(parseAsk(`Hi\n\`\`\`ask\n${JSON.stringify(one)}`)).toBeNull()
    expect(parseAsk(`Hi\n${ask(one, 'json')}`)).toBeNull()
    expect(parseAsk(`Hi\n${ask(one, 'factory')}`)).toBeNull()
    expect(parseAsk(`Hi\n${ask(one, 'asking')}`)).toBeNull()
    expect(parseAsk(`${ask(one)}\nAnd one more thing.`)).toBeNull()
    expect(parseAsk(`${ask(one)}\n    `)).not.toBeNull()
  })
  test('an ask block inside another fence, or an ask fence closed by a longer or different fence, is not an ask', () => {
    expect(parseAsk(`\`\`\`text\n${ask(one)}\n\`\`\``)).toBeNull()
    expect(parseAsk(`x\n\`\`\`ask\n${JSON.stringify(one)}\n~~~`)).toBeNull()
    expect(parseAsk(`x\n\`\`\`\`ask\n${JSON.stringify(one)}\n\`\`\``)).toBeNull()
  })
  test('with two ask blocks only the last one, at the end, counts; the first stays in the text', () => {
    const first = { questions: [{ q: 'Old?', options: ['a'] }] }
    const got = parseAsk(`${ask(first)}\nThen I changed my mind.\n${ask(one)}`)!
    expect(got.questions[0].q).toBe('Which branch?')
    expect(got.text).toContain('Old?')
    // An ask block in the middle of a message is not at the end: the message is shown whole, no card.
    expect(parseAsk(`${ask(first)}\nAnd then I carried on.`)).toBeNull()
  })
  test('the body must be a JSON object with a questions array that has a usable question', () => {
    for (const body of ['not json', '[]', 'null', '42', '"x"', '{}', '{"questions":{}}', '{"questions":"a"}', '{"questions":[]}', '{"questions":[null,1,[],{"q":"  "},{"q":5}]}', '{"questions":[', '']) {
      expect(parseAsk(`Hi\n${ask(body)}`)).toBeNull()
    }
  })
  test('clamps: trimmed, one line, 120 characters by characters, no repeat, 4 options, 4 questions, a question needs text, 500 characters', () => {
    const long = '😀'.repeat(130)
    const got = parseAsk(ask({ questions: [{ q: `  ${'q'.repeat(600)}  `, options: [' a\nb ', 'a b', long, '', '  ', 7, 'c', 'd', 'e', 'f'] }, 'plain', { q: '' }, { q: 'x' }, { q: 'y' }, { q: 'z' }] }))!
    // Like the server, only the first four entries are looked at: a blank one among them is lost, not replaced.
    expect(got.questions).toHaveLength(3)
    expect(got.questions[0].q).toHaveLength(500)
    expect(got.questions[0].options).toEqual(['a b', '😀'.repeat(120), 'c', 'd'])
    expect(got.questions[1]).toEqual({ q: 'plain', options: [] })
    expect(got.questions.map((x: any) => x.q)).toEqual([expect.any(String), 'plain', 'x'])
    expect(parseAsk(ask({ questions: ['a', 'b', 'c', 'd', 'e', 'f'] }))!.questions).toHaveLength(MAX_QUESTIONS)
  })
  test('the same clamp as the server applies to a Factory plan question', () => {
    const inputs = [
      [{ q: ' Which? ', options: ['  a  ', 'a', 'b\nc', '😀'.repeat(200), '', null, 'd', 'e', 'f'] }],
      ['just text', '  ', { q: 'z'.repeat(700), options: 'not a list' }, { options: ['x'] }, null, 3],
      [{ q: 'One', options: Array.from({ length: 60 }, (_, i) => `o${i}`) }],
    ]
    for (const questions of inputs) {
      const plan = planFrom({ questions }) as any
      const mine = parseAsk(ask({ questions }))?.questions ?? []
      expect(mine.map((x: any) => x.q)).toEqual(plan.questions.slice(0, MAX_QUESTIONS))
      expect(mine.map((x: any) => x.options)).toEqual(plan.choices.slice(0, MAX_QUESTIONS))
    }
  })
  test('never throws, whatever it is given', () => {
    const hostile = [undefined, null, 5, {}, [], '', '```', '```ask', '```ask\n```', '```ask\n\n```', '~~~ask\n{"questions":[{"q":"a"}]}\n```', '\u0000', '```ask\n{"questions":[{"q":"a","options":{"length":9}}]}\n```', '```ask\n{"questions":[{"q":"a","options":[{"toString":1}]}]}\n```', '```ask\n{"__proto__":{"questions":[{"q":"a"}]}}\n```', 'x'.repeat(100_000), '```ask\n'.repeat(5000)]
    for (const h of hostile) expect(() => parseAsk(h as any)).not.toThrow()
    expect(parseAsk('```ask\n{"__proto__":{"questions":[{"q":"a"}]}}\n```')).toBeNull()
    expect(parseAsk('```ask\n{"questions":[{"q":"a","options":{"length":9}}]}\n```')?.questions[0].options).toEqual([])
  })
  test('markup in a question or an option is kept as plain text, not changed', () => {
    const evil = '<img src=x onerror=alert(1)> **bold** [x](javascript:alert(1))'
    const got = parseAsk(ask({ questions: [{ q: evil, options: [evil, '`code`'] }] }))!
    expect(got.questions[0].q).toBe(evil)
    expect(got.questions[0].options).toEqual([evil, '`code`'])
  })
})

describe('the ask card of a chat task', () => {
  const said = (text: string) => ({ kind: 'message', role: 'assistant', text })
  const you = (text: string) => ({ kind: 'message', role: 'user', text })
  test('the latest assistant message with an ask block gives the card; the block is hidden from the thread', () => {
    const rows = [you('hi'), said(`Pick one.\n${ask(one)}`)]
    const card = askCardOf(rows)!
    expect(card.name).toBe('Question')
    expect(card.items.map((x: any) => x.q)).toEqual(['Which branch?'])
    expect(hideAsk(rows).map((r: any) => r.text)).toEqual(['hi', 'Pick one.'])
    expect(hideAsk(rows)[0]).toBe(rows[0])
  })
  test('a message that is only the block leaves the card alone, no empty message', () => {
    const rows = [you('hi'), said(ask(one))]
    expect(askCardOf(rows)).not.toBeNull()
    expect(hideAsk(rows)).toHaveLength(1)
  })
  test('"hello?" answered with an ask block and a GOAL: line after it: buttons, and no code or GOAL: in the text', () => {
    const rows = [you('hello?'), said(`Hi, I'm here.\n\n${ask(one)}\n\nGOAL: not done - no task given yet`)]
    expect(askCardOf(rows)!.items[0].options).toEqual(['main', 'develop'])
    expect(hideAsk(rows).map((r: any) => r.text)).toEqual(['hello?', "Hi, I'm here."])
    expect(hideAsk([you('hello'), said('Hi.\nGOAL: done')]).map((r: any) => r.text)).toEqual(['hello', 'Hi.'])
    // A real goal keeps its outcome.
    const goal = [you('Fix the parser'), said('Tried.\nGOAL: not done - a test fails')]
    expect(hideAsk(goal)[1]).toBe(goal[1])
  })
  test('a stale card is not shown: a message of the person after it, or a later reply without a block', () => {
    expect(askCardOf([said(ask(one)), you('main')])).toBeNull()
    expect(askCardOf([said(ask(one)), you('main'), said('Done.')])).toBeNull()
    expect(askCardOf([said(ask(one)), { kind: 'tools', parts: [] }, said('Plain.')])).toBeNull()
    // Rows that are not messages after it do not hide it.
    expect(askCardOf([said(ask(one)), { kind: 'tools', parts: [] }])).not.toBeNull()
  })
  test('no card while a turn runs or in a task Factory owns; an earlier ask block of the thread stays hidden', () => {
    expect(askCardOf([said(ask(one))], { hidden: true })).toBeNull()
    const rows = [said(`A\n${ask(one)}`), you('main'), said('B')]
    expect(askCardOf(rows)).toBeNull()
    expect(hideAsk(rows).map((r: any) => r.text)).toEqual(['A', 'main', 'B'])
  })
  test('a message with a malformed block is shown as it is, with no card', () => {
    const rows = [said(`Hm.\n\`\`\`ask\n{"questions":[`)]
    expect(askCardOf(rows)).toBeNull()
    expect(hideAsk(rows)[0]).toBe(rows[0])
  })
  test('one question: a pick sends the option itself; several: Q: ... A: ... lines, as for Factory', () => {
    const card1 = askCardOf([said(ask(one))], {}, { 0: 'develop' })!
    expect(card1.clickSends).toBe(true)
    expect(answerMessage(card1)).toBe('develop')
    const two = { questions: [{ q: 'Branch?', options: ['main', 'dev'] }, { q: 'Tests?', options: ['yes', 'no'] }] }
    const card2 = askCardOf([said(ask(two))], {}, { 0: 'main', 1: 'no' })!
    expect(card2.clickSends).toBe(false)
    expect(card2.sendLabel).toBe('Send answer')
    expect(answerMessage(card2)).toBe('Q: Branch? A: main\nQ: Tests? A: no')
    expect(askCardOf([said(ask(two))], {}, { 0: 'main' })!.ready).toBe(false)
    expect(cardFrom([], 'x', 'y')).toBeNull()
  })
  test('ratchet: every sample ask state gives the person at least one way to answer, and a pick becomes a message', () => {
    const samples = [one, { questions: ['No options at all?'] }, { questions: [{ q: 'A?', options: ['x'] }] }, { questions: Array.from({ length: 9 }, (_, i) => ({ q: `Q${i}`, options: ['p', 'q', 'r', 's', 't'] })) }, { questions: [{ q: 'Long', options: ['y'.repeat(300)] }] }]
    for (const s of samples) {
      const card = askCardOf([said(`Text\n${ask(s)}`)])!
      expect(card).not.toBeNull()
      expect(waysToAnswer(card)).toBeGreaterThanOrEqual(1)
      // Typing is always one way; every option is another, and picking all of them makes a message of the right size.
      const picks = Object.fromEntries(card.items.map((x: any, i: number) => [i, x.options[0]]).filter(([, o]: any) => o))
      const full = askCardOf([said(ask(s))], {}, picks, 'typed')!
      expect(answerMessage(full, 'typed').length).toBeGreaterThan(0)
      expect(answerMessage(askCardOf([said(ask(s))], {}, {}, ' my own ')!, ' my own ')).toBe('my own')
      expect(answerMessage(full, 'typed').length).toBeLessThanOrEqual(TEXT_LIMIT)
    }
  })
})

describe('the Skills row', () => {
  test('Tab picks a skill only when a /word was typed; Enter picks after the button too', () => {
    const lint = { name: 'Lint' }
    expect(skillKey({ key: 'Tab' }, lint, null)).toBe('leave')
    expect(skillKey({ key: 'Tab' }, lint, { query: 'li' })).toBe('choose')
    expect(skillKey({ key: 'Enter' }, lint, null)).toBe('choose')
    expect(skillKey({ key: 'Enter' }, lint, { query: 'li' })).toBe('choose')
    expect(skillKey({ key: 'Enter' }, lint, { query: 'code' })).toBeNull()
    expect(skillKey({ key: 'Enter', shiftKey: true }, lint, null)).toBeNull()
  })
  test('a skill that cannot be used is not picked, so Enter sends', () => {
    for (const key of ['Tab', 'Enter']) expect(skillKey({ key }, { name: 'huge', unavailable: 'too large' }, { query: 'huge' })).toBeNull()
  })
  test('Skills on a page leaves it and opens the menu', () => {
    for (const page of ['usage', 'scheduled', null]) expect(skillsClick(page)).toEqual({ page: null, skillsOpen: true })
  })
})

describe('Changes failure pane', () => {
  test("says a failed request in plain words, apart from git reasons, and shows Flisk Code's sentences", async () => {
    const g = globalThis as any
    const saved = { document: g.document, Node: g.Node }
    g.document = undefined
    g.Node = undefined
    try {
      const [{ ChangesFailure }, { createElement }, { renderToStaticMarkup }] = await Promise.all([import('./Changes'), import('react'), import('react-dom/server')])
      const show = (props: Record<string, unknown>) => renderToStaticMarkup(createElement(ChangesFailure as any, { actions: null, ...props })).replace(/<[^>]*>/g, '\n')
      const req = show({ reason: 'fetch failed /home/x', request: true })
      expect(req).toContain('Could not reach')
      expect(req).not.toContain('/home')
      expect(req).not.toContain('Git status is unavailable')
      expect(show({ reason: 'This repository has no commits yet.' })).toContain('This repository has no commits yet.')
      expect(show({ reason: 'status: output too large' })).toContain('too many changes to show')
      expect(show({ reason: "fatal: x '/home/x/.git'" })).not.toContain('/home')
    } finally {
      g.document = saved.document
      g.Node = saved.Node
    }
  })
})

describe('Factory as the default mode', () => {
  test('a restart starts on the saved Factory pick, and Auto-Factory still asks once for its plan', () => {
    const co = startMode('factory-co', false)
    const auto = startMode('factory-auto', false)
    expect(co.factory).toBe('co')
    expect(auto.factory).toBe('auto')
    // The message is still a goal sent to Factory, whose plan card is the one ask; nothing is granted by the default.
    for (const start of [co, auto]) {
      expect(routeOf(start.factory, undefined, undefined)).toBe('goal')
      expect(modeOf(start.factory, undefined, undefined)).toBe(start.factory)
      expect(start.mode).toBe('ask')
      expect(start.confirm).toBe(false)
    }
  })
  test('a task that exists keeps its own mode, whatever the default is', () => {
    const asking = { state: 'running', mode: 'co', items: [] }
    // An open task shows its run's mode, never the default: that is only for a new task page (useFactory resets to null per task).
    expect(modeOf(null, asking, undefined)).toBe('co')
    expect(routeOf(null, asking, undefined)).toBe('held')
    expect([modeOf(null, undefined), routeOf(null, undefined)]).toEqual([null, 'chat'])
    expect(readFileSync(new URL('./Factory.tsx', import.meta.url), 'utf8')).toContain('taskId == null ? fromDefault : null')
    expect(readFileSync(new URL('./agent.ts', import.meta.url), 'utf8')).toContain("active?.mode ?? 'ask'")
  })
  test('a menu pick leaves the saved value alone', () => {
    const saved = 'factory-auto'
    const pick = startMode('ask', true)
    expect(pick.value).toBe('ask')
    expect(startMode(saved, true).factory).toBe('auto')
  })
})

describe('words that are no goal', () => {
  test('a greeting or a plain question is chat, also in a Factory mode', () => {
    for (const text of ['hello?', 'Hello', 'hi there!', 'hey, are you there?', 'ok', 'Привіт', 'thanks!', 'what does this repo do?', 'Why is the build slow?']) expect([text, isChat(text)]).toEqual([text, true])
  })
  test('anything that asks for work stays a goal', () => {
    for (const text of ['hello, fix the login', 'fix lint', 'Can you fix the tests?', 'what if we add dark mode?', 'test the login page', 'How is this broken?\nFix it.', 'ok merge it', 'Add tests']) expect([text, isChat(text)]).toEqual([text, false])
  })
  test('a waiting run is marked in the task list, one that works or ended is not', () => {
    expect(['asking', 'approval', 'planning', 'running', 'paused', 'done', 'stopped'].filter((state) => needsYou({ state, items: [] }))).toEqual(['asking', 'approval'])
    expect(needsYou({ state: 'asking', items: [], stopped: true })).toBe(false)
  })
  test('a run that stopped on an error offers to try again, not to answer a question', () => {
    expect(placeholderFor('answer', 'auto', { state: 'asking', questions: [] })).toContain('try again')
    expect(placeholderFor('answer', 'auto', { state: 'asking', questions: ['Which?'] })).toContain('question')
  })
})

describe('queued goals', () => {
  test('a goal sent in a live run\'s thread with a Factory mode picked is queued', () => {
    expect(queuesGoal('held', 'co')).toBe(true)
    expect(queuesGoal('held', 'auto')).toBe(true)
    expect(queuesGoal('held', 'chat')).toBe(false)
    expect(queuesGoal('goal', 'auto')).toBe(false)
    expect(queuesGoal('answer', 'co')).toBe(false)
  })
  test('the Progress list shows each queued goal with its mode', () => {
    expect(queueRows({ queue: [{ id: 'q1', goal: 'Fix it', mode: 'auto' }, { id: 'q2', goal: 'x'.repeat(100), mode: 'co' }] })).toEqual([
      { id: 'q1', label: 'Fix it · Auto-Factory' },
      { id: 'q2', label: `${'x'.repeat(80)}… · Co-Factory` },
    ])
    expect(queueRows({})).toEqual([])
    expect(queueRows(undefined)).toEqual([])
  })
  test('the composer says the goal is queued', () => {
    expect(readFileSync(new URL('./Factory.tsx', import.meta.url), 'utf8')).toContain('Queued: Factory starts it when the current run ends')
  })
})

test('dropping an item names what falls with it, and Pause is offered in every live state (ADR-177)', () => {
  const run = { items: [{ id: 'a', state: 'person', deps: [] }, { id: 'c', state: 'ready', deps: ['b'] }, { id: 'b', state: 'ready', deps: ['a'] }, { id: 'd', state: 'ready', deps: [] }, { id: 'e', state: 'done', deps: ['a'] }] }
  expect(dependentsOf(run, 'a').map((i) => i.id)).toEqual(['c', 'b'])
  expect(['proposed', 'planning', 'asking', 'approval', 'running', 'paused', 'done', 'stopped'].filter((state) => canPause({ state }))).toEqual(['planning', 'asking', 'approval', 'running'])
  expect([tokensUsed({ tokensUsed: 1_240_000 }), tokensUsed({ tokensUsed: 900 }), tokensUsed({}), tokensUsed({ tokensUsed: 41_000_000, limits: { tokens: 50_000_000 } })]).toEqual(['1.2M tokens used', '900 tokens used', '', '41.0M of 50M tokens used'])
  expect(stepsOf({ items: [{ id: 'a', title: 'A', state: 'done', dropped: true }] })[0]).toMatchObject({ label: 'A · dropped', done: false })
})
