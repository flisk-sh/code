import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '..')
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

describe('SECURITY.md', () => {
  const text = read('SECURITY.md')

  test('has the required sections', () => {
    for (const h of ['## Reporting a vulnerability', '## Supported versions', '## In scope', '## Out of scope', '## Known residual risks']) {
      expect(text).toContain(h)
    }
  })

  test('tells reporters not to use a public issue', () => {
    expect(text).toContain('Do not open a public GitHub issue')
  })

  test('names the private channel and holds no placeholder', () => {
    expect(text).toContain('https://github.com/flisk-sh/code/security/advisories/new')
    expect(text).not.toMatch(/OWNER TO FILL|TODO|TBD/)
  })

  test('points at the ADR-117 and ADR-119 residuals, and both files exist', () => {
    expect(text).toContain('0117-secrets-path-deny-list-redaction-residual.md')
    expect(text).toContain('0119-run-command-residual-same-user-secrets.md')
    expect(existsSync(join(ROOT, 'docs/adr/0117-secrets-path-deny-list-redaction-residual.md'))).toBe(true)
    expect(existsSync(join(ROOT, 'docs/adr/0119-run-command-residual-same-user-secrets.md'))).toBe(true)
  })

  test('does not claim the residuals are closed', () => {
    expect(text).toContain('does not state that they are closed')
  })
})

describe('docs/runbook.md', () => {
  const text = read('docs/runbook.md')

  test('has the operating sections', () => {
    for (const h of [
      '## 1. Start the app',
      '## 2. Read the doctor output',
      '## 3. Where the key file and decision log live',
      '## 4. Rotate the paste-key',
      '## 5. Stop a running task and stop the app',
      '## 6. Triage a reported issue',
    ]) {
      expect(text).toContain(h)
    }
  })

  test('explains every doctor check name the CLI prints', () => {
    for (const name of ['`budget`', '`port`', '`key`']) expect(text).toContain(name)
  })

  test('names the key file path and the decision log file', () => {
    expect(text).toContain('~/.flisk-code/key')
    expect(text).toContain('decisions.jsonl')
  })

  test('gives the rotation steps and says the old key must be revoked', () => {
    expect(text).toContain('Revoke the old key')
    expect(text).toContain('chmod 600')
  })

  test('routes security reports to SECURITY.md and not to a public label', () => {
    expect(text).toContain('SECURITY.md')
    expect(text).toMatch(/Do not label it publicly/)
  })

  test('does not tell operators to change budget caps or workflows', () => {
    expect(text).toContain('Do not change budget caps')
    expect(text).toContain('Do not edit `.github/workflows`')
  })

  test('links only to files that exist', () => {
    const links = [...text.matchAll(/`(docs\/[^`]+\.md)`/g)].map((m) => m[1]!)
    for (const rel of links) expect(existsSync(join(ROOT, rel))).toBe(true)
  })
})
