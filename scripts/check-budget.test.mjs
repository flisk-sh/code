import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkRows, loadCaps, loc, lockfilePackages, parseArgs, report } from './check-budget.mjs'
import { changedFiles, cleanEnv, MAX_TARGETED, plan } from './pre-push.mjs'
import { adrs, adrViolations, sources, violations } from './check-invariants.mjs'

const SCRIPT = fileURLToPath(new URL('./check-budget.mjs', import.meta.url))
const CAPS = {
  packageJsonMax: 3,
  patches: 0,
  nativeMarkers: 0,
  workflows: 1,
  runtimeDepsMax: 12,
  lockfilePackagesMax: 700,
  sourceFilesMax: 150,
  prodLocMax: 10000,
  testFilesMax: 60,
  testLocRatioMax: 1.5,
}

// Build a fake repo: a map of path -> text. Files list is the keys.
const repo = (tree) => ({ files: Object.keys(tree), read: (f) => tree[f] })
const rowsFor = (tree, caps = CAPS) => {
  const { files, read } = repo(tree)
  return checkRows(files, read, caps)
}
const byName = (rows, name) => rows.find((r) => r.name === name)

describe('parseArgs', () => {
  test('no --base gives null', () => {
    expect(parseArgs([])).toEqual({ base: null })
  })

  test('reads the ref after --base', () => {
    expect(parseArgs(['--base', 'origin/main'])).toEqual({ base: 'origin/main' })
  })

  test('rejects a missing or flag-like ref', () => {
    expect(() => parseArgs(['--base'])).toThrow('--base needs a ref name')
    expect(() => parseArgs(['--base', '--output=x'])).toThrow('--base needs a ref name')
  })
})

describe('loadCaps', () => {
  test('without --base, reads the working tree copy', () => {
    const { caps, source } = loadCaps(null, { local: () => '{"patches":0}' })
    expect(caps).toEqual({ patches: 0 })
    expect(source).toBe('working tree')
  })

  test('with --base, reads caps from that ref and never touches the working tree', () => {
    let local = 0
    const shown = []
    const show = (spec) => {
      shown.push(spec)
      return '{"patches":0}'
    }
    const { caps, source } = loadCaps('origin/main', { show, local: () => ((local += 1), '{}') })
    expect(shown).toEqual(['origin/main:budget/budget.json'])
    expect(caps).toEqual({ patches: 0 })
    expect(source).toBe('git origin/main')
    expect(local).toBe(0)
  })

  test('with --base, a ref that cannot be read is an error, not a fallback to the PR copy', () => {
    let local = 0
    const show = () => {
      throw new Error('bad ref')
    }
    expect(() => loadCaps('nope', { show, local: () => ((local += 1), '{}') })).toThrow(
      'refusing to use the PR copy',
    )
    expect(local).toBe(0)
  })
})

describe('loc', () => {
  test('counts code lines only', () => {
    const text = ['const a = 1', '', '// note', '/* block', ' * still comment', '*/', '  return a', '   '].join('\n')
    expect(loc(text)).toBe(2)
  })
})

describe('lockfilePackages', () => {
  test('counts pnpm package keys under packages: only', () => {
    const text = [
      "lockfileVersion: '9.0'",
      'importers:',
      '  .:',
      '    dependencies:',
      '      zod:',
      "packages:",
      "  '@scope/a@1.0.0':",
      '    resolution: {integrity: x}',
      '  zod@3.23.0:',
      '    resolution: {integrity: y}',
      'snapshots:',
      '  zod@3.23.0: {}',
    ].join('\n')
    expect(lockfilePackages('pnpm-lock.yaml', text)).toBe(2)
  })

  test('counts bun.lock array entries and skips workspace objects', () => {
    const text = [
      '{',
      '  "workspaces": {',
      '    "": {',
      '      "name": "x",',
      '    },',
      '  },',
      '  "packages": {',
      '    "react": ["react@18.2.0", "", {}, "sha"],',
      '    "zod": ["zod@3.23.0", "", {}, "sha"],',
      '  }',
      '}',
    ].join('\n')
    expect(lockfilePackages('bun.lock', text)).toBe(2)
  })
})

describe('checkRows', () => {
  test('passes a small clean repo', () => {
    const rows = rowsFor({
      'package.json': '{"dependencies":{"zod":"^3"}}',
      'packages/core/src/a.ts': 'export const a = 1\nexport const b = 2\n',
      'packages/core/src/a.test.ts': 'import {a} from "./a"\ntest("a", () => a)\n',
    })
    expect(rows.some((r) => r.fail)).toBe(false)
    expect(byName(rows, 'testLocRatio').value).toBe(1)
    expect(byName(rows, 'runtimeDeps').value).toBe(1)
    expect(byName(rows, 'sourceFiles').value).toBe(1)
    expect(byName(rows, 'testFiles').value).toBe(1)
  })

  test('counts overrides, patchedDependencies, resolutions and packageExtensions as patch entries', () => {
    const rows = rowsFor({
      'package.json': '{"overrides":{"a":"1"},"patchedDependencies":{"b@1":"p"},"resolutions":{"c":"2"}}',
      'packages/x/package.json': '{"packageExtensions":{"d":{}}}',
    })
    expect(byName(rows, 'patches')).toMatchObject({ value: 4, max: 0, fail: true })
  })

  test('counts patch files and diff files', () => {
    const rows = rowsFor({ 'patches/a.patch': 'x', 'tools/b.diff': 'y' })
    expect(byName(rows, 'patches').value).toBe(2)
  })

  test('counts native markers', () => {
    const rows = rowsFor({ 'app/x.rs': 'fn', 'app/y.h': 'h', 'app/ok.ts': 'x' })
    expect(byName(rows, 'nativeMarkers').value).toBe(2)
  })

  test('test LOC over production LOC is capped at the ratio', () => {
    const rows = rowsFor({
      'packages/core/src/a.ts': 'a\nb\n',
      'packages/core/src/a.test.ts': 'a\nb\nc\nd\ne\n',
    })
    expect(byName(rows, 'testLocRatio')).toMatchObject({ value: 2.5, fail: true })
  })

  test('test files are excluded from production source and LOC', () => {
    const rows = rowsFor({
      'app/a.mjs': 'x\n',
      'app/a.spec.tsx': 'y\nz\n',
    })
    expect(byName(rows, 'sourceFiles').value).toBe(1)
    expect(byName(rows, 'prodLoc').value).toBe(1)
    expect(byName(rows, 'testFiles').value).toBe(1)
  })

  test('lockfile package count is capped when a lockfile is present', () => {
    const rows = rowsFor({ 'bun.lock': '{\n  "packages": {\n    "a": ["a@1", "", {}, ""],\n  }\n}' }, { ...CAPS, lockfilePackagesMax: 0 })
    expect(byName(rows, 'lockfilePackages')).toMatchObject({ value: 1, fail: true })
  })

  test('a cap missing from the caps source fails the row', () => {
    const { lockfilePackagesMax, ...partial } = CAPS
    const rows = rowsFor({ 'a.txt': 'x' }, partial)
    expect(byName(rows, 'lockfilePackages')).toMatchObject({ max: undefined, fail: true })
  })
})

describe('report', () => {
  test('prints the existing row format and returns breach status', () => {
    const lines = []
    const bad = report(
      [
        { name: 'patches', value: 0, max: 0, fail: false },
        { name: 'workflows', value: 2, max: 1, fail: true },
      ],
      (l) => lines.push(l),
    )
    expect(lines).toEqual(['ok   patches: 0 / 0', 'FAIL workflows: 2 / 1'])
    expect(bad).toBe(true)
  })
})

describe('script end to end', () => {
  test('--base in a directory without git fails with exit 1 and does not use the local budget', () => {
    const dir = mkdtempSync(join(tmpdir(), 'budget-nogit-'))
    mkdirSync(join(dir, 'budget'))
    writeFileSync(join(dir, 'budget', 'budget.json'), '{"packageJsonMax":999}')
    const res = spawnSync(process.execPath, [SCRIPT, '--base', 'origin/main'], { cwd: dir, encoding: 'utf8' })
    expect(res.status).toBe(1)
    expect(res.stdout).toContain('refusing to use the PR copy')
  })

  test('--base reads caps from the committed ref, not the loosened working copy', () => {
    const dir = mkdtempSync(join(tmpdir(), 'budget-git-'))
    const git = (...args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' })
    const env = ['-c', 'user.email=t@example.invalid', '-c', 'user.name=budget-test']
    git('init', '-q')
    mkdirSync(join(dir, 'budget'))
    writeFileSync(join(dir, 'budget', 'budget.json'), JSON.stringify(CAPS))
    git(...env, 'add', '.')
    git(...env, 'commit', '-q', '-m', 'caps')
    // The PR loosens its own copy. The check must ignore it when --base is given.
    writeFileSync(join(dir, 'budget', 'budget.json'), JSON.stringify({ ...CAPS, workflows: 999 }))

    const res = spawnSync(process.execPath, [SCRIPT, '--base', 'HEAD'], { cwd: dir, encoding: 'utf8' })
    expect(res.status).toBe(0)
    expect(res.stdout).toContain('ok   workflows: 0 / 1')
    expect(res.stdout).not.toContain('999')
  })
})

// The pre-push hook (scripts/pre-push.mjs): which checks a push runs, from the files it changes.
const tree = (...paths) => (p) => paths.includes(p)
const names = (steps) => steps.map((s) => s.name)
const cmdOf = (steps, prefix) => steps.find((s) => s.name.startsWith(prefix))?.cmd

describe('pre-push plan', () => {
  test('a docs-only change adds nothing to the hook\'s own typecheck and budget', () => {
    expect(names(plan(['docs/adr/0001.md'], { exists: tree() }))).toEqual([])
  })

  test('the hook itself still runs typecheck and the budget on every push', () => {
    const hook = readFileSync(join(fileURLToPath(new URL('..', import.meta.url)), '.githooks/pre-push'), 'utf8')
    expect(hook).toContain('\nbun run typecheck\n')
    expect(hook).toContain('\nnode scripts/check-budget.mjs --base origin/main\n')
  })

  test('a source change runs its own test file, and a changed test runs itself', () => {
    expect(names(plan(['app/server/pull-requests.ts'], { exists: tree() }))).toContain('invariants')
    const steps = plan(['app/server/pull-requests.ts', 'bin/flisk-code-mcp.test.ts'], { exists: tree('app/server/pull-requests.test.ts', 'bin/flisk-code-mcp.test.ts') })
    expect(cmdOf(steps, 'tests')).toEqual(['bun', 'test', './app/server/pull-requests.test.ts', './bin/flisk-code-mcp.test.ts'])
  })

  test('a deleted test file is not passed to bun test', () => {
    expect(cmdOf(plan(['app/web/gone.test.ts'], { exists: tree() }), 'tests')).toBeUndefined()
  })

  test('a lockfile, package.json or a shared core module runs the whole suite', () => {
    for (const f of ['bun.lock', 'package.json', 'packages/core/src/session.ts']) expect(cmdOf(plan([f], { exists: tree() }), 'tests')).toEqual(['bun', 'test'])
  })

  test('more test files than the targeted cap runs the whole suite', () => {
    const files = Array.from({ length: MAX_TARGETED + 1 }, (_, i) => `app/x${i}.test.ts`)
    expect(cmdOf(plan(files, { exists: () => true }), 'tests')).toEqual(['bun', 'test'])
  })

  test('an astryx source change rebuilds the bundles and fails on a diff in app/web', () => {
    const steps = plan(['app/astryx/App.tsx'], { exists: tree() })
    expect(cmdOf(steps, 'bundles are fresh')).toEqual(['bun', 'scripts/build-astryx.mjs'])
    expect(cmdOf(steps, 'bundles are committed')).toEqual(['git', 'diff', '--exit-code', '--stat', '--', 'app/web'])
  })

  test('a change to a module the bundles import (app/web/*.js, core redact.ts) rebuilds them too', () => {
    for (const f of ['app/web/model.js', 'packages/core/src/redact.ts']) expect(cmdOf(plan([f], { exists: tree() }), 'bundles are fresh')).toEqual(['bun', 'scripts/build-astryx.mjs'])
  })

  test('a Swift change is typechecked on a Mac and named as skipped elsewhere', () => {
    expect(cmdOf(plan(['mac/FliskCode.swift'], { exists: tree(), platform: 'darwin' }), 'swift')).toEqual(['xcrun', 'swiftc', '-typecheck', 'mac/FliskCode.swift'])
    expect(plan(['mac/FliskCode.swift'], { exists: tree(), platform: 'linux' }).find((s) => s.name === 'swift typecheck').skip).toContain('macOS')
  })
})

describe('pre-push changedFiles', () => {
  test('diffs against the merge base with the base ref', () => {
    const calls = []
    const git = (args) => { calls.push(args); return args[0] === 'merge-base' ? 'abc\n' : 'a.ts\nb.ts\n' }
    expect(changedFiles('origin/main', git)).toEqual(['a.ts', 'b.ts'])
    expect(calls).toEqual([['merge-base', 'origin/main', 'HEAD'], ['diff', '--name-only', 'abc']])
  })

  test('an unknown base falls back to every tracked file, so nothing is skipped', () => {
    const git = (args) => { if (args[0] === 'merge-base') throw new Error('bad ref'); return 'x.ts\n' }
    expect(changedFiles('nope', git)).toEqual(['x.ts'])
  })
})

test('pre-push: the checks run without the GIT_* variables a hook gets, so fixture repos cannot touch the real one', () => {
  expect(cleanEnv({ GIT_DIR: '/r/.git', GIT_INDEX_FILE: 'i', GIT_CONFIG_PARAMETERS: 'x', PATH: '/bin', HOME: '/h' })).toEqual({ PATH: '/bin', HOME: '/h' })
})

describe('invariants', () => {
  const real = sources(fileURLToPath(new URL('..', import.meta.url)))
  const broken = (path, from, to) => {
    expect(real[path]).toMatch(from)
    return violations({ ...real, [path]: real[path].replace(from, to) })
  }

  test('the tree holds every invariant', () => expect(violations(real)).toEqual([]))

  test.each([
    ['another spelling of the closed-app note', 'app/server/threads.ts', /\$\{INTERRUPTED\} Send/, 'Flisk Code closed while this was running. Send', 'threads.ts'],
    ['a page that looks for other words', 'app/web/model.js', 'Interrupted: Flisk Code was closed.', 'Interrupted: the app was closed.', 'model.js'],
    ['a goal changed behind the session', 'app/server/routes-agent.ts', 'setGoal(task, goalBefore)', 'task.goal = goalBefore', 'setGoal'],
    ['only the last reply read', 'app/server/routes-agent.ts', 'const HEADERS', "const last = (m) => m.findLast((x) => x.role === 'assistant')\nconst HEADERS", 'last reply'],
    ['a rewritten message request', 'app/server/index.ts', 'const routed', 'req = new Request(req.url, {})\n      const routed', 'rewritten'],
    ['a turn judged by its status', 'app/server/index.ts', '.then(turnEnd)', '.then((sent) => sent)', 'turnEnd'],
    ['a composer command the loader does not know', 'app/astryx/SkillPicker.tsx', "name: 'model'", "name: 'theme'", '/theme'],
    ['a command row cut without its git steps', 'packages/core/src/claude-code.ts', 'commandLine(target)', 'target.slice(0, 200)', 'commandLine'],
    ['raw text as a task name over MCP', 'bin/flisk-code-mcp.ts', 'readableTitle(t', 'String(t', 'readableTitle'],
    ['a failed turn called idle', 'bin/flisk-code-mcp.ts', "t.ended === 'halted'", 'false', 'not reported'],
    ['a typed message stored with its link secrets', 'app/server/agent-runtime.ts', 'maskOwnLinks(msg.content)', 'msg.content', 'maskOwnLinks'],
    ['a silent retry wait', 'packages/core/src/provider.ts', 'o.onWait?.(', 'o.log?.(', 'onWait'],
    ['no composer command list', 'app/astryx/SkillPicker.tsx', 'const COMMANDS = [', 'const CMDS = [', 'no composer command'],
    ['no union of endings', 'app/server/routes-agent.ts', /ended\?:/g, 'outcome?:', "no 'ended?:' union"],
    ['no turn started by the server', 'app/server/index.ts', /ask\('POST', `\/api\/tasks|\.then\(turnEnd\)/g, 'x', 'turnEnd'],
    ['no retry sleep', 'packages/core/src/provider.ts', /await sleep\(|onWait\?\.\(/g, 'x', 'onWait'],
  ])('finds %s', (_name, path, from, to, said) => {
    expect(broken(path, from, to).join('\n')).toContain(said)
  })
})

describe('ADR statuses (ADR-181)', () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  test('every ADR has one of the four statuses, and the index agrees', () => {
    expect(adrViolations(adrs(root), readFileSync(join(root, 'docs/adr/README.md'), 'utf8'))).toEqual([])
  })
  test.each([
    ['no status', '# x\n', 'Accepted', 'write one line'],
    ['another word', '**Status:** Done\n', 'Accepted', 'write one line'],
    ['no bold', 'Status: Accepted\n', 'Accepted', 'write one line'],
    ['superseded by nothing', '**Status:** Superseded by ADR-999\n', 'Superseded by ADR-999', 'ADR-999 does not exist'],
    ['an index that says otherwise', '**Status:** Accepted (a remark)\n', 'Proposed', 'is "Proposed" in the index and "Accepted"'],
  ])('finds %s', (_name, text, row, said) => {
    expect(adrViolations({ '0001-x.md': text }, `| 0001 | X | ${row} | [0001-x.md](0001-x.md) |`).join()).toContain(said)
    expect(adrViolations({ '0001-x.md': '**Status:** Accepted (a remark)\n' }, '| 0001 | X | Accepted | [0001-x.md](0001-x.md) |')).toEqual([])
  })
})
