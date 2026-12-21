import { expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { trustedCommand as scriptCommand } from '../../../scripts/trusted-command.mjs'
import { byCodeUnit, trustedCommand } from './system'

test('byCodeUnit keeps the order sort() had, so stored hashes stay the same', () => {
  const names = ['b', 'a', 'B', '_', 'ä', 'a1', 'a']
  expect([...names].sort(byCodeUnit)).toEqual([...names].sort())
})

test('a program is taken from a full, private PATH folder only', () => {
  const root = mkdtempSync(join(tmpdir(), 'flisk-path-'))
  try {
    const dir = (name: string, mode: number) => {
      const d = join(root, name)
      mkdirSync(d)
      writeFileSync(join(d, 'tool'), '#!/bin/sh\n', { mode: 0o755 })
      chmodSync(d, mode)
      return d
    }
    const open = dir('open', 0o777)
    const own = dir('own', 0o755)
    for (const find of [trustedCommand, scriptCommand]) {
      expect(find('tool', `.::${open}:${own}`)).toBe(join(own, 'tool'))
      expect(find('tool', `.:${open}`)).toBe('/usr/bin/tool')
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
