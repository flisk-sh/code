// Self-update: when a newer main exists and nothing is working, rebuild from it and ask the Mac app to relaunch.
// The decision is pure; the runner does the git and bun work and prints the line the Mac app listens for.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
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
