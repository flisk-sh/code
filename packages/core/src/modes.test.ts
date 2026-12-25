import { expect, test } from 'bun:test'
import { CLEAN, afterResult, clearTaint, decideCall, finalDecision, schemasFor, TOOLS } from './modes'

const names = (s: { name: string }[]) => s.map((t) => t.name)

test('the model is offered every tool, with no internal class field', () => {
  expect(names(schemasFor())).toEqual(TOOLS.map((t) => t.name))
  expect(schemasFor().length).toBe(17)
  for (const s of schemasFor()) expect(Object.keys(s).sort()).toEqual(['description', 'name', 'parameters'])
})

test('every W call is carded, reads are auto', () => {
  for (const w of ['write_file', 'edit_file', 'run_command', 'git_write', 'web_fetch']) expect(decideCall(w, CLEAN)).toBe('card')
  for (const r of ['read_file', 'list_dir', 'search', 'git_read']) expect(decideCall(r, { tainted: true })).toBe('auto')
})

test('unknown tool names are denied', () => {
  expect(decideCall('rm_everything', CLEAN)).toBe('deny')
})

test('content-bearing results taint; write results do not', () => {
  for (const t of ['read_file', 'list_dir', 'search', 'git_read', 'web_fetch', 'run_command', 'git_write', 'mystery_tool']) {
    expect(afterResult(CLEAN, t).tainted).toBe(true)
  }
  expect(afterResult(CLEAN, 'write_file').tainted).toBe(false)
  expect(afterResult(CLEAN, 'edit_file').tainted).toBe(false)
})

test('a result from outside the root taints even for a write tool', () => {
  expect(afterResult(CLEAN, 'write_file', { outsideRoot: true }).tainted).toBe(true)
})

test('taint is sticky: a later clean result does not clear it', () => {
  const t = afterResult(CLEAN, 'read_file')
  expect(afterResult(t, 'write_file').tainted).toBe(true)
})

test('only a UI action clears taint; the model cannot', () => {
  const t = afterResult(CLEAN, 'search')
  expect(clearTaint(t, 'model').tainted).toBe(true)
  expect(clearTaint(t, 'ui')).toEqual(CLEAN)
})

test('tainted non-read calls never come out auto', () => {
  expect(finalDecision('auto', 'write', { tainted: true })).toBe('card')
  expect(finalDecision('auto', 'shell', { tainted: true })).toBe('card')
  expect(finalDecision('auto', 'read', { tainted: true })).toBe('auto')
  expect(finalDecision('deny', 'write', { tainted: true })).toBe('deny')
  expect(finalDecision('auto', 'write', CLEAN)).toBe('auto')
})
