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

  test('does not list shipped ADR features as missing', () => {
    const missingLine = text.split('\n').find((line) => line.includes('missing compared with Claude Code')) ?? ''
    expect(missingLine).not.toBe('')
    for (const shipped of ['skills', 'subagents', 'autonomous mode']) {
      expect(missingLine.toLowerCase()).not.toContain(shipped)
    }
    expect(missingLine).not.toMatch(/\bmcp\b(?! client)/i)
  })

  test('status line does not claim early M0 to M1 work', () => {
    expect(text).not.toContain('early milestone work (M0 to M1)')
    expect(text).toContain('](docs/known-limits.md)')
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
    expect(adrFiles.length).toBe(69)
    const adrIndex = readFileSync(join(ROOT, 'docs', 'adr', 'README.md'), 'utf8')
    for (const f of adrFiles) {
      expect(text).toContain(`](docs/adr/${f})`)
      const id = f.slice(0, 4)
      expect(adrIndex).toContain(`| ${id} |`)
      expect(adrIndex).toContain(`](${f})`)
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

describe('the documented open default matches the code', () => {
  test('the launcher opens the link by default on macOS and Linux, and README, quickstart and --help say so', () => {
    const launcher = readFileSync(join(ROOT, 'bin', 'flisk-code.ts'), 'utf8')
    expect(launcher).toContain("defaultOpen: process.platform === 'darwin' || process.platform === 'linux'")
    expect(text).not.toContain('opens nothing until you ask it to')
    expect(text).toContain('also opens that link in your default browser')
    expect(readFileSync(join(ROOT, 'docs', 'quickstart.md'), 'utf8')).toContain('opens the one-time link in your browser by default')
    expect(readFileSync(join(ROOT, 'bin', 'args.ts'), 'utf8')).toContain('(default on macOS and Linux)')
  })
})

describe('docs state the values the code uses', () => {
  const read = (...p: string[]) => readFileSync(join(ROOT, ...p), 'utf8')
  const limits = read('docs', 'known-limits.md')
  const architecture = read('docs', 'architecture.md')

  test('the step limit and the request timeout of a turn', () => {
    const steps = read('app', 'server', 'agent-runtime.ts').match(/const MAX_STEPS = (\d+)/)![1]
    expect(limits).toContain(`stops after ${steps} model steps`)
    expect(architecture).toContain(`stops after ${steps} replies`)
    const ms = read('app', 'server', 'index.ts').match(/maxTokens: MAX_TOKENS_CAP, timeoutMs: ([\d_]+)/)![1]!
    expect(limits).toContain(`with a ${Number(ms.replaceAll('_', '')) / 1000} second timeout`)
  })

  test('the variables a command inherits', () => {
    const allow = read('packages', 'core', 'src', 'env.ts').match(/const ALLOW = \[([^\]]+)\]/)![1]!.replaceAll("'", '').split(',').map((v) => v.trim())
    expect(architecture).toContain(`(${allow.map((v) => `\`${v}\``).join(', ')}; ADR-139)`)
  })

  test('what Autopilot asks and remembers (ADR-148, ADR-163)', () => {
    expect(read('app', 'server', 'index.ts')).toContain("join(dataDir, 'autopilot')")
    expect(read('app', 'server', 'agent-runtime.ts')).toContain("const sendsOut = call.name === 'WebFetch' || call.name === 'WebSearch'\n")
    for (const [name, md] of [['README', text], ['known-limits', limits], ['quickstart', read('docs', 'quickstart.md')]] as const) {
      expect({ name, stale: md.match(/is never saved|after a launch|`web_fetch` (still )?asks|even in Autopilot/g) }).toEqual({ name, stale: null })
    }
    expect(text).toContain('`~/.flisk-code/autopilot`')
  })

  test('the launch link and the page it opens', () => {
    const page = read('app', 'server', 'index.ts').match(/\$\{s\.url\}\/([\w.]+)#/)![1]
    expect(text).toContain(`http://127.0.0.1:PORT/${page}#token`)
    expect(architecture).toContain(`\`/\` serves \`${page}\``)
  })
})

describe('docs do not hard-code test counts', () => {
  test('README and quickstart tell a fresh clone to install the dev dependencies before bun test', () => {
    for (const file of [README, join(ROOT, 'docs', 'quickstart.md')]) {
      const text = readFileSync(file, 'utf8')
      expect(text.indexOf('bun install --frozen-lockfile')).toBeGreaterThan(-1)
      expect(text.indexOf('bun install --frozen-lockfile')).toBeLessThan(text.indexOf('\nbun test'))
      expect(text).not.toContain('There is no install step for the runtime')
    }
  })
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
