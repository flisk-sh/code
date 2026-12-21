// Pre-push ratchet: the static checks CI would run, on the author's own computer, for the files this push changes.
// CI minutes are spent once per check on GitHub; here they are free, and a red check never reaches a PR.
// Run: bun scripts/pre-push.mjs [--base <ref>] [--dry-run]   (.githooks/pre-push calls it; `bun install` turns the hook on)
// Skip once with `git push --no-verify`. CI still runs the same checks on Linux, so skipping only moves the wait.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

// Absolute path of a program in a fixed system directory, so no PATH entry a project could write to is searched.
const systemBin = (name) => ['/usr/bin', '/opt/homebrew/bin', '/usr/local/bin', '/bin'].map((d) => `${d}/${name}`).find((p) => existsSync(p)) ?? name

// Any of these changing can break any test, so the whole suite runs.
const WIDE = /^(package\.json|bun\.lock|tsconfig\.json|bunfig\.toml|packages\/core\/src\/(session|env|git|paths)\.ts)$/
// Everything the bundles are built from: app/astryx, the app/web modules it imports, and core's redact.ts (main went red once
// on a redact.ts edit that changed the bundle, because only the bundles' own files were listed here).
const BUNDLE_SRC = /^(app\/astryx\/|scripts\/(build-astryx|prune-css)\.mjs$|app\/web\/[^/]+\.(js|css)$|packages\/core\/src\/redact\.ts$)/
const SWIFT = /^mac\/.+\.swift$/
const CODE = /\.(ts|tsx|js|jsx|mjs)$/
const TEST = /\.test\.(ts|tsx|mjs|js)$/
// Above this many test files a targeted run is no faster than the whole suite.
export const MAX_TARGETED = 40

/**
 * The checks for a push that changes `files`. Pure, so it is unit tested.
 * `exists(path)` says whether a file is in the tree; `platform` is process.platform.
 */
export function plan(files, { exists = existsSync, platform = process.platform } = {}) {
  // Typecheck and the budget run on every push from .githooks/pre-push itself, before this.
  const steps = []
  if (files.some((f) => CODE.test(f))) steps.push({ name: 'invariants', cmd: ['bun', 'scripts/check-invariants.mjs'] })
  if (files.some((f) => BUNDLE_SRC.test(f))) {
    steps.push({ name: 'bundles are fresh', cmd: ['bun', 'scripts/build-astryx.mjs'] })
    steps.push({ name: 'bundles are committed', cmd: ['git', 'diff', '--exit-code', '--stat', '--', 'app/web'] })
  }
  if (files.some((f) => SWIFT.test(f))) {
    if (platform === 'darwin') steps.push({ name: 'swift typecheck', cmd: ['xcrun', 'swiftc', '-typecheck', 'mac/FliskCode.swift'] })
    else steps.push({ name: 'swift typecheck', skip: 'needs macOS; CI runs it on macos-latest' })
  }
  const tests = new Set()
  let wide = false
  for (const f of files) {
    if (WIDE.test(f)) wide = true
    else if (TEST.test(f)) { if (exists(f)) tests.add(f) }
    else if (CODE.test(f)) {
      const base = f.replace(/\.(ts|tsx|js|jsx|mjs)$/, '')
      for (const ext of ['ts', 'tsx', 'mjs']) if (exists(`${base}.test.${ext}`)) tests.add(`${base}.test.${ext}`)
    }
  }
  if (wide || tests.size > MAX_TARGETED) steps.push({ name: 'tests (all)', cmd: ['bun', 'test'] })
  else if (tests.size) steps.push({ name: `tests (${tests.size} files)`, cmd: ['bun', 'test', ...[...tests].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map((t) => `./${t}`)] })
  return steps
}

/**
 * The environment for the checks. Git runs hooks with GIT_DIR and friends set to the real repository, so a test
 * that makes its own fixture repo would read and write the real one (it once set core.bare and a core.fsmonitor
 * script in .git/config). Every GIT_* variable is dropped; the checks find the repository from their folder.
 */
export function cleanEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith('GIT_')))
}

/** The files this push changes against `base`, committed or not. An unknown base checks everything it can. */
export function changedFiles(base, git = (args) => execFileSync(systemBin('git'), args, { encoding: 'utf8' })) {
  try {
    const from = git(['merge-base', base, 'HEAD']).trim()
    return git(['diff', '--name-only', from]).split('\n').filter(Boolean)
  } catch {
    return git(['ls-files']).split('\n').filter(Boolean)
  }
}

function main(argv) {
  const i = argv.indexOf('--base')
  const base = i >= 0 ? argv[i + 1] : 'origin/main'
  const env = cleanEnv(process.env)
  const files = changedFiles(base, (args) => execFileSync(systemBin('git'), args, { encoding: 'utf8', env }))
  const steps = plan(files)
  if (argv.includes('--dry-run')) {
    for (const s of steps) console.log(s.skip ? `skip  ${s.name}: ${s.skip}` : `run   ${s.name}: ${s.cmd.join(' ')}`)
    return 0
  }
  if (!existsSync('node_modules')) {
    console.error('pre-push: run `bun install` first (typecheck and tests need it).')
    return 1
  }
  for (const s of steps) {
    if (s.skip) { console.log(`pre-push: skip ${s.name} (${s.skip})`); continue }
    const t = Date.now()
    const r = spawnSync(s.cmd[0], s.cmd.slice(1), { stdio: 'inherit', env })
    if (r.status !== 0) {
      console.error(`\npre-push: ${s.name} failed. Fix it, or push with --no-verify (CI runs it again).`)
      return 1
    }
    console.log(`pre-push: ${s.name} ok (${((Date.now() - t) / 1000).toFixed(1)}s)`)
  }
  return 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exit(main(process.argv.slice(2)))
