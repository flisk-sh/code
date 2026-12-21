// Budget check (ADR-102): counts bloat metrics against caps in budget/budget.json. Exits 1 on breach.
// Run: node scripts/check-budget.mjs [--base <ref>]
//   --base <ref>  caps come only from <ref>:budget/budget.json. A missing ref fails; it never falls back to the PR copy.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

// Absolute path of a program in a fixed system directory, so no PATH entry a project could write to is searched.
const systemBin = (name) => ['/usr/bin', '/opt/homebrew/bin', '/usr/local/bin', '/bin'].map((d) => `${d}/${name}`).find((p) => existsSync(p)) ?? name

const BUDGET_PATH = 'budget/budget.json'
const SOURCE_RE = /^(packages|app)\/.*\.(ts|tsx|js|jsx|mjs)$/
const TEST_RE = /\.(test|spec)\.[cm]?[jt]sx?$/
const NATIVE_RE = /\.node$|binding\.gyp$|Cargo\.toml$|\.rs$|\.swift$|\.kt$|\.java$|\.c$|\.cc$|\.h$/
const PATCH_RE = /(^|\/)patches\/|\.patch$|\.diff$/
const PATCH_KEYS = ['patchedDependencies', 'overrides', 'resolutions', 'packageExtensions']
const WORKFLOW_RE = /^\.github\/workflows\/.+\.ya?ml$/
const LOCKFILES = ['pnpm-lock.yaml', 'bun.lock']

const gitFiles = () =>
  execFileSync(systemBin('git'), ['ls-files', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).split('\n').filter(Boolean)
const gitShow = (spec) => execFileSync(systemBin('git'), ['show', spec], { encoding: 'utf8' })

export function parseArgs(argv) {
  const i = argv.indexOf('--base')
  if (i === -1) return { base: null }
  const base = argv[i + 1]
  if (!base || base.startsWith('-')) throw new Error('--base needs a ref name')
  return { base }
}

// Caps are read from the base ref when --base is passed. Reading them from the working tree in that case is refused.
export function loadCaps(base, { show = gitShow, local = () => readFileSync(BUDGET_PATH, 'utf8') } = {}) {
  if (!base) return { caps: JSON.parse(local()), source: 'working tree' }
  let text
  try {
    text = show(`${base}:${BUDGET_PATH}`)
  } catch {
    throw new Error(`cannot read caps from ${base}:${BUDGET_PATH}; refusing to use the PR copy`)
  }
  return { caps: JSON.parse(text), source: `git ${base}` }
}

// Non-blank, non-comment lines (a line-level heuristic, not a parser).
export function loc(text) {
  return text.split('\n').filter((line) => {
    const t = line.trim()
    return t !== '' && !t.startsWith('//') && !t.startsWith('/*') && !t.startsWith('*')
  }).length
}

// pnpm: keys directly under `packages:`. bun: top-level entries of `"packages"` (array values only).
export function lockfilePackages(name, text) {
  if (name === 'bun.lock') return (text.match(/^ {4}"[^"]+": \[/gm) ?? []).length
  let n = 0
  let inPackages = false
  for (const line of text.split('\n')) {
    if (/^\S/.test(line)) inPackages = line.startsWith('packages:')
    else if (inPackages && /^ {2}['"]?[^ ].*:$/.test(line)) n++
  }
  return n
}

// Pure: takes the tracked file list and a reader, returns one row per metric.
export function checkRows(files, read, caps) {
  const count = (re) => files.filter((f) => re.test(f)).length
  const pkgFiles = files.filter((f) => /(^|\/)package\.json$/.test(f))
  const pkgs = pkgFiles.map((f) => JSON.parse(read(f)))
  const prod = files.filter((f) => SOURCE_RE.test(f) && !TEST_RE.test(f))
  const tests = files.filter((f) => TEST_RE.test(f))
  const patchEntries = pkgs.reduce((n, p) => n + PATCH_KEYS.reduce((m, k) => m + Object.keys(p[k] ?? {}).length, 0), 0)
  const deps = pkgs.reduce((n, p) => n + Object.keys(p.dependencies ?? {}).length, 0)
  const lockPkgs = files
    .filter((f) => LOCKFILES.includes(f))
    .reduce((n, f) => n + lockfilePackages(f, read(f)), 0)
  const prodLoc = prod.reduce((n, f) => n + loc(read(f)), 0)
  const testLoc = tests.reduce((n, f) => n + loc(read(f)), 0)
  const ratio = prodLoc ? testLoc / prodLoc : testLoc ? Infinity : 0

  const measured = [
    ['packageJson', pkgFiles.length, 'packageJsonMax'],
    ['patches', count(PATCH_RE) + patchEntries, 'patches'],
    ['nativeMarkers', count(NATIVE_RE), 'nativeMarkers'],
    ['workflows', count(WORKFLOW_RE), 'workflows'],
    ['runtimeDeps', deps, 'runtimeDepsMax'],
    ['lockfilePackages', lockPkgs, 'lockfilePackagesMax'],
    ['sourceFiles', prod.length, 'sourceFilesMax'],
    ['prodLoc', prodLoc, 'prodLocMax'],
    ['testFiles', tests.length, 'testFilesMax'],
    ['testLocRatio', Math.round(ratio * 100) / 100, 'testLocRatioMax'],
  ]
  return measured.map(([name, value, key]) => ({
    name,
    value,
    max: caps[key],
    fail: caps[key] === undefined || value > caps[key],
  }))
}

export function report(rows, log = console.log) {
  let bad = false
  for (const r of rows) {
    bad ||= r.fail
    log(`${r.fail ? 'FAIL' : 'ok  '} ${r.name}: ${r.value} / ${r.max ?? 'no cap'}`)
  }
  return bad
}

function main(argv) {
  try {
    const { base } = parseArgs(argv)
    const { caps, source } = loadCaps(base)
    console.error(`caps from ${source}`)
    const files = gitFiles().filter((f) => existsSync(f))
    return report(checkRows(files, (f) => readFileSync(f, 'utf8'), caps)) ? 1 : 0
  } catch (e) {
    console.log(`FAIL budget: ${e.message}`)
    return 1
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main(process.argv.slice(2))
}
