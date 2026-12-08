import { expect, test } from 'bun:test'
import { CLEAN, afterResult, canAutoWrite, clearTaint, decideCall, finalDecision, isExecSensitive, schemasFor, TOOLS } from './modes'

const names = (s: { name: string }[]) => s.map((t) => t.name)

test('the model is offered every tool, with no internal class field', () => {
  expect(names(schemasFor())).toEqual(TOOLS.map((t) => t.name))
  expect(schemasFor().length).toBe(16)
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

test('execution-sensitive paths are detected at any depth where the rule applies', () => {
  for (const p of ['.git/config', 'sub/.git/HEAD', '.github/workflows/check.yml', '.claude/settings.json', 'sub/.mcp.json', 'package.json', 'pkg/Makefile', 'bun.lock', 'a/.npmrc', '.github\\workflows\\x.yml']) {
    expect(isExecSensitive(p)).toBe(true)
  }
  for (const p of ['src/a.ts', 'docs/github.md', 'notes/package.json.bak.txt']) expect(isExecSensitive(p)).toBe(false)
})

test('T3: auto write needs autonomous, clean taint, inside root, not denied, not sensitive', () => {
  const ok = { autonomous: true, taint: CLEAN, rel: 'src/a.ts', inRoot: true, denied: false }
  expect(canAutoWrite(ok)).toBe(true)
  expect(canAutoWrite({ ...ok, autonomous: false })).toBe(false)
  expect(canAutoWrite({ ...ok, taint: { tainted: true } })).toBe(false)
  expect(canAutoWrite({ ...ok, inRoot: false })).toBe(false)
  expect(canAutoWrite({ ...ok, denied: true })).toBe(false)
  expect(canAutoWrite({ ...ok, rel: 'package.json' })).toBe(false)
})
