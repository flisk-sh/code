// Checks the README: required sections and commands are present, and every relative link resolves.
import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '..')
const README = join(ROOT, 'README.md')
const text = readFileSync(README, 'utf8')

/** Relative link targets in markdown links, without anchors. External links are skipped. */
function relativeLinks(md: string): string[] {
  const out: string[] = []
  for (const m of md.matchAll(/\]\(([^)\s]+)\)/g)) {
    const target = m[1]!
    if (/^[a-z]+:/i.test(target) || target.startsWith('#')) continue
    out.push(target.split('#')[0]!)
  }
  return out
}

describe('README content', () => {
  test('names the app and its runtime', () => {
    expect(text).toContain('# flisk-code')
    expect(text).toContain('zero runtime dependencies')
  })

  test('quickstart lists every documented command', () => {
    for (const cmd of [
      'bun test',
      'node scripts/check-budget.mjs',
      'bun bin/flisk-code.ts start',
      'bun bin/flisk-code.ts doctor',
      'bun bin/flisk-code.ts version',
    ]) {
      expect(text).toContain(cmd)
    }
  })

  test('security model covers each required control', () => {
    for (const phrase of [
      'Loopback only',
      'Permission gate',
      'Approval card',
      'Secrets deny list',
      'Key file 0600',
      'No tokens in logs',
    ]) {
      expect(text).toContain(phrase)
    }
  })

  test('the quickstart commands exist in the repo', () => {
    expect(existsSync(join(ROOT, 'scripts', 'check-budget.mjs'))).toBe(true)
    expect(existsSync(join(ROOT, 'bin', 'flisk-code.ts'))).toBe(true)
    expect(existsSync(join(ROOT, 'budget', 'budget.json'))).toBe(true)
  })

  test('links to the plan, architecture doc and ADR index', () => {
    expect(text).toContain('](docs/plans/code-plan-v0.4.md)')
    expect(text).toContain('](docs/architecture.md)')
    expect(text).toContain('](docs/adr/README.md)')
  })

  test('lists every ADR file in docs/adr', () => {
    const adrFiles = readdirSync(join(ROOT, 'docs', 'adr'))
      .filter((f) => /^\d{4}-.*\.md$/.test(f))
      .sort()
    expect(adrFiles.length).toBe(37)
    for (const f of adrFiles) {
      expect(text).toContain(`](docs/adr/${f})`)
    }
  })
})

describe('architecture doc names real test files', () => {
  test('every backticked *.test.ts name in docs/architecture.md exists in the repo', () => {
    const names = [...readFileSync(join(ROOT, 'docs', 'architecture.md'), 'utf8').matchAll(/`([\w.-]+\.test\.ts)`/g)].map((m) => m[1]!)
    expect(names.length).toBeGreaterThan(0)
    const found = new Set<string>()
    const walk = (dir: string) => {
      for (const ent of readdirSync(dir, { withFileTypes: true })) {
        if (ent.name === 'node_modules' || ent.name === '.git') continue
        if (ent.isDirectory()) walk(join(dir, ent.name))
        else found.add(ent.name)
      }
    }
    walk(ROOT)
    for (const name of names) expect(found.has(name)).toBe(true)
  })
})

describe('docs do not hard-code test counts', () => {
  test('README and quickstart state no pass count (run bun test instead)', () => {
    for (const file of [README, join(ROOT, 'docs', 'quickstart.md')]) {
      expect(readFileSync(file, 'utf8')).not.toMatch(/(?<![\d.])\d[\d,]*\s+(tests?\s+)?pass(ed|es)?\b/)
    }
  })
})

describe('README links', () => {
  test('every relative link resolves to an existing file', () => {
    const links = relativeLinks(text)
    expect(links.length).toBeGreaterThan(0)
    for (const link of links) {
      const abs = resolve(dirname(README), link)
      expect({ link, exists: existsSync(abs) }).toEqual({ link, exists: true })
    }
  })
})
