import { describe, expect, test } from 'bun:test'
import { cannotTake, daysShown, modeOf, pendingOf, routeOf, runOfTask, stepsOf, waitsOn } from './factory-steps'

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
})
