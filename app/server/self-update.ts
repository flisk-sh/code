// Self-update: when a newer main exists and nothing is working, rebuild from it and ask the Mac app to relaunch.
// The decision is pure; the runner does the git and bun work and prints the line the Mac app listens for.
import { createHash } from 'node:crypto'
import { accessSync, constants, createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { once } from 'node:events'
import { finished } from 'node:stream/promises'
import type { Ran } from './factory/engine'

/** Run states that mean someone is waiting on the server. done, stopped and proposed do not. */
const BUSY = ['planning', 'asking', 'approval', 'running', 'paused']

export interface UpdateFacts {
  /** The Settings switch. */
  enabled: boolean
  /** origin/main is ahead of what is running. */
  newer: boolean
  runs: { state: string }[]
  /** Some task has a turn in progress. */
  working: boolean
}

export function shouldUpdate(f: UpdateFacts): boolean {
  return f.enabled && f.newer && !f.working && !f.runs.some((r) => BUSY.includes(r.state))
}

/** The line the Mac app reads on the server's output to restart it (mac/FliskCode.swift). */
export const RELAUNCH_LINE = 'relaunch: update'

type Exec = (argv: string[], opts: { cwd: string; timeoutMs?: number }) => Promise<Ran>

/** Fetches main, and if it is ahead of this checkout, fast-forwards and installs. Returns true when the build is newer than the running code. */
export async function rebuild(exec: Exec, repo: string): Promise<boolean> {
  if (!existsSync(join(repo, '.git'))) return false
  const git = (...a: string[]) => exec(['git', ...a], { cwd: repo, timeoutMs: 120_000 })
  const branch = await git('rev-parse', '--abbrev-ref', 'HEAD')
  if (branch.code !== 0 || branch.out.trim() !== 'main') return false
  if ((await git('status', '--porcelain')).out.trim() !== '') return false
  if ((await git('fetch', 'origin', 'main')).code !== 0) return false
  if ((await git('merge', '--ff-only', 'origin/main')).code !== 0) return false
  return (await exec(['bun', 'install'], { cwd: repo, timeoutMs: 300_000 })).code === 0
}

/** True when origin/main holds commits this checkout lacks. Fetches first. */
export async function newerMain(exec: Exec, repo: string): Promise<boolean> {
  if (!existsSync(join(repo, '.git'))) return false
  const git = (...a: string[]) => exec(['git', ...a], { cwd: repo, timeoutMs: 120_000 })
  if ((await git('fetch', 'origin', 'main')).code !== 0) return false
  const ahead = await git('rev-list', '--count', 'HEAD..origin/main')
  return ahead.code === 0 && Number(ahead.out.trim()) > 0
}

/**
 * One check. `pending` stays true once rebuilt, so the line is printed again until the app restarts the server
 * (the app declines while messages wait in its window).
 */
export function createSelfUpdate(deps: {
  exec: Exec
  repo: string
  enabled: () => boolean
  runs: () => Promise<{ state: string }[]>
  working: () => Promise<boolean>
  announce: (line: string) => void
}) {
  let pending = false
  let checking = false
  return {
    async tick(): Promise<'relaunch' | 'rebuilt' | 'idle'> {
      if (checking) return 'idle'
      checking = true
      try {
        const runs = await deps.runs()
        const working = await deps.working()
        const base = { enabled: deps.enabled(), runs, working }
        if (pending) {
          if (!shouldUpdate({ ...base, newer: true })) return 'idle'
          deps.announce(RELAUNCH_LINE)
          return 'relaunch'
        }
        if (!shouldUpdate({ ...base, newer: true })) return 'idle'
        if (!(await newerMain(deps.exec, deps.repo))) return 'idle'
        if (!(await rebuild(deps.exec, deps.repo))) return 'idle'
        pending = true
        deps.announce(RELAUNCH_LINE)
        return 'rebuilt'
      } finally {
        checking = false
      }
    },
  }
}

// The finished app that people download has no checkout. It installs the published release by itself (ADR-191), or after a click (ADR-180).

/** The line that asks the Mac app to put the checked copy in its place. It carries no path: the app knows the one folder. */
export const INSTALL_LINE = 'relaunch: install'
/** The same without a click: the app also waits until the person is not using it. */
export const QUIET_INSTALL_LINE = 'relaunch: install when away'
/** Holds the version and the checksum of the published release. It is read, never run. */
export const INSTALLER_URL = 'https://code.flisk.si/site/install.sh'
const DAY = 24 * 60 * 60 * 1000
const MAX_ZIP = 500 * 1024 * 1024

export function readRelease(script: string): { version: string; sha256: string } | null {
  const version = /^version=(\d{1,4}\.\d{1,4}\.\d{1,4})$/m.exec(script)?.[1]
  const sha256 = /^sha256=([0-9a-f]{64})$/m.exec(script)?.[1]
  return version && sha256 ? { version, sha256 } : null
}

export function isNewer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split('.').map((n) => parseInt(n, 10) || 0)) as [number[], number[]]
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
  return false
}

export interface AppUpdateView {
  current: string
  /** A newer published version. */
  latest?: string
  notes?: string
  step?: 'downloading' | 'waiting'
  /** Nobody clicked: the app installs this one by itself. */
  auto?: true
  /** Why the last check or install did not work. Nothing was changed then. */
  problem?: string
}

export function createAppUpdate(deps: {
  /** The running app, e.g. /Applications/Flisk Code.app, and its version. The Mac app says both. */
  bundle: string
  current: string
  /** <data folder>/update: the download and the checked copy. */
  folder: string
  exec: Exec
  enabled: () => boolean
  /** No task and no Factory run is working. */
  idle: () => Promise<boolean>
  /** A command runs in the person's own terminal. An update that nobody clicked waits for it. */
  terminalBusy?: () => Promise<boolean>
  announce: (line: string) => void
  fetch?: (url: string, init?: RequestInit) => Promise<Response>
  now?: () => number
}) {
  const get = deps.fetch ?? fetch
  const now = deps.now ?? Date.now
  let release: { version: string; sha256: string } | null = null
  let step: AppUpdateView['step']
  let problem = ''
  let checkedAt = -Infinity
  let clicked = false
  // When the last install failed. The Mac app writes it too, and it outlives a restart, so a failing update is not tried in a loop.
  const failedPath = `${deps.folder}-failed`
  const failedAt = () => { try { return Number(readFileSync(failedPath, 'utf8')) || 0 } catch { return -Infinity } }

  const view = (): AppUpdateView => ({
    current: deps.current,
    ...(release ? { latest: release.version, notes: `https://github.com/flisk-sh/code/releases/tag/v${release.version}` } : {}),
    ...(step ? { step, ...(clicked ? {} : { auto: true as const }) } : {}),
    ...(problem ? { problem } : {}),
  })

  async function check(): Promise<AppUpdateView> {
    if (step) return view()
    checkedAt = now()
    problem = ''
    try {
      const r = await get(INSTALLER_URL, { signal: AbortSignal.timeout(15_000) })
      if (!r.ok) throw new Error(`code.flisk.si answered ${r.status}`)
      const found = readRelease((await r.text()).slice(0, 64 * 1024))
      if (!found) throw new Error('code.flisk.si did not name a version')
      release = isNewer(found.version, deps.current) ? found : null
    } catch (e) {
      problem = `Could not check for updates: ${(e as Error).message}.`
    }
    return view()
  }

  async function download(to: string, sha256: string, version: string): Promise<void> {
    const r = await get(`https://github.com/flisk-sh/code/releases/download/v${version}/Flisk-Code-macOS.zip`, { signal: AbortSignal.timeout(20 * 60_000) })
    if (!r.ok || !r.body) throw new Error(`the download answered ${r.status}`)
    const hash = createHash('sha256')
    const file = createWriteStream(to, { mode: 0o600 })
    const done = finished(file)
    done.catch(() => {})
    let size = 0
    for await (const part of r.body as unknown as AsyncIterable<Uint8Array>) {
      size += part.length
      if (size > MAX_ZIP) { file.destroy(); throw new Error('the download is too large') }
      hash.update(part)
      if (!file.write(part)) await Promise.race([once(file, 'drain'), done])
    }
    file.end()
    await done
    if (hash.digest('hex') !== sha256) throw new Error('the download is not the published file')
  }

  async function prepare(r: { version: string; sha256: string }): Promise<void> {
    if (deps.bundle.includes('/AppTranslocation/')) throw new Error('move Flisk Code to the Applications folder first')
    try { accessSync(dirname(deps.bundle), constants.W_OK) } catch { throw new Error(`you cannot write to ${dirname(deps.bundle)}`) }
    rmSync(deps.folder, { recursive: true, force: true })
    mkdirSync(deps.folder, { recursive: true, mode: 0o700 })
    const zip = join(deps.folder, 'app.zip')
    await download(zip, r.sha256, r.version)
    const run = async (why: string, ...argv: string[]) => {
      const got = await deps.exec(argv, { cwd: deps.folder, timeoutMs: 120_000 })
      if (got.code !== 0) throw new Error(why)
      return got.out.trim()
    }
    const app = join(deps.folder, 'Flisk Code.app')
    await run('the download could not be unpacked', '/usr/bin/ditto', '-x', '-k', zip, deps.folder)
    rmSync(zip, { force: true })
    await run('macOS says that the signature of the new app is not valid', '/usr/bin/codesign', '--verify', '--deep', '--strict', app)
    const plist = join(app, 'Contents', 'Info.plist')
    const said = [await run('the new app has no version', '/usr/bin/plutil', '-extract', 'CFBundleIdentifier', 'raw', plist), await run('the new app has no version', '/usr/bin/plutil', '-extract', 'CFBundleShortVersionString', 'raw', plist)]
    if (said[0] !== 'sh.flisk.code' || said[1] !== r.version) throw new Error(`the download is not Flisk Code ${r.version}`)
  }

  /** The app declines while messages wait in its window, so the line is said again on each tick until it restarts. */
  async function offer(): Promise<void> {
    if (step !== 'waiting' || !(await deps.idle())) return
    if (clicked) return deps.announce(INSTALL_LINE)
    if (!(await deps.terminalBusy?.())) deps.announce(QUIET_INSTALL_LINE)
  }

  function start(): void {
    if (step || !release) return
    const r = release
    step = 'downloading'
    problem = ''
    void prepare(r).then(() => { step = 'waiting'; return offer() }).catch((e) => {
      step = undefined
      problem = `The update was not installed: ${(e as Error).message}. Nothing was changed.`
      rmSync(deps.folder, { recursive: true, force: true })
      try { writeFileSync(failedPath, String(now()), { mode: 0o600 }) } catch { /* tried again after a restart */ }
    })
  }

  return {
    view,
    check,
    /** The click. Returns at once; the page reads view() for the rest. */
    install(): AppUpdateView {
      clicked = true
      if (step) void offer().catch(() => {})
      else start()
      return view()
    },
    async tick(): Promise<void> {
      // Switched off before it was installed: the copy that nobody asked for goes away.
      if (step === 'waiting' && !clicked && !deps.enabled()) {
        step = undefined
        rmSync(deps.folder, { recursive: true, force: true })
      }
      if (step) return offer()
      if (!deps.enabled()) return
      if (now() - checkedAt >= DAY) await check()
      if (!release || now() - failedAt() < DAY) return
      clicked = false
      start()
    },
  }
}
