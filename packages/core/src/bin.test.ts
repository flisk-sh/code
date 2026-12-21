import { expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { bin } from './bin'

test.skipIf(process.platform === 'win32')('a program is found on the absolute PATH entries only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bin-'))
  writeFileSync(join(dir, 'tool'), '')
  expect(bin('tool', ['', '.', dir].join(delimiter))).toBe(join(dir, 'tool'))
  expect(bin('tool', '.')).toBe('tool')
})
