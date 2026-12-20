// The Mac app follows main: when nothing is working and origin/main is ahead of this checkout, rebuild from it and ask the app to restart.
export interface Ran { code: number; out: string }

export interface RebuildDeps {
  /** The Settings switch. Read at each tick. */
  enabled: () => boolean
  /** True while a Factory run or a task is working. */
  busy: () => Promise<boolean>
  /** Runs a command in the checkout. */
  exec: (argv: string[]) => Promise<Ran>
  /** Called once the new build is in place: the app restarts. */
  restart: () => void
  log?: (line: string) => void
}

export function createSelfRebuild(deps: RebuildDeps) {
  let running = false
  const git = async (...args: string[]) => deps.exec(['git', ...args])
  /** Returns what happened, for the log and the tests. */
  async function tick(): Promise<'off' | 'busy' | 'current' | 'rebuilt' | 'failed'> {
    if (running) return 'busy'
    if (!deps.enabled()) return 'off'
    running = true
    try {
      if (await deps.busy()) return 'busy'
      if ((await git('fetch', '--quiet', 'origin', 'main')).code !== 0) return 'failed'
      const head = await git('rev-parse', 'HEAD')
      const main = await git('rev-parse', 'origin/main')
      if (head.code !== 0 || main.code !== 0 || head.out.trim() === main.out.trim()) return 'current'
      // Only a newer main counts: a checkout that is ahead of it, or has diverged, is somebody's work.
      if ((await git('merge-base', '--is-ancestor', 'HEAD', 'origin/main')).code !== 0) return 'current'
      // Work started while the fetch ran wins: check again right before the checkout changes.
      if (await deps.busy()) return 'busy'
      if ((await git('merge', '--ff-only', 'origin/main')).code !== 0) return 'failed'
      if ((await deps.exec(['sh', 'mac/build.sh'])).code !== 0) { deps.log?.('self-rebuild: the build failed, staying on this version'); return 'failed' }
      deps.log?.(`self-rebuild: rebuilt from ${main.out.trim().slice(0, 7)}, restarting`)
      deps.restart()
      return 'rebuilt'
    } finally { running = false }
  }
  return { tick }
}
