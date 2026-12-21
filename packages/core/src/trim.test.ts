import { expect, test } from 'bun:test'
import { goalLine } from './goal-line'
import { trimEndChars } from './trim'

test('trimEndChars drops only the listed characters at the end, however long the run', () => {
  expect(trimEndChars('https://x.test///', '/')).toBe('https://x.test')
  expect(trimEndChars('a/b', '/')).toBe('a/b')
  expect(trimEndChars('///', '/')).toBe('')
  expect(trimEndChars(`${'/'.repeat(50_000)}a`, '/').length).toBe(50_001)
})

test('goalLine reads the outcome and its reason, and nothing else', () => {
  expect(goalLine('GOAL: done')).toEqual({ state: 'done', note: '' })
  expect(goalLine('> **GOAL:** not done - tests fail')).toEqual({ state: 'not done', note: 'tests fail' })
  expect(goalLine('GOAL: Needs owner: pick a name')).toEqual({ state: 'needs owner', note: 'pick a name' })
  expect(goalLine('goal: done.')).toEqual({ state: 'done', note: '' })
  expect(goalLine('GOAL: done and dusted')).toBeNull()
  expect(goalLine('the GOAL: done')).toBeNull()
})
