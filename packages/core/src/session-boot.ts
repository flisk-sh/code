// Launch-time session restore (backlog item 9). A thin wrapper over restoreSessions() from session-store.ts.
// It never throws: a failure to read the store is reported as `failed`, and corrupt files are quarantined by
// session-store. Callers log only the counts from bootSummary(); task goals and message content are never logged.
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readdirSync } from 'node:fs'
import { restoreSessions, type RestoredSession } from './session-store'

export type BootRestore = {
  sessions: RestoredSession[]
  /** The app's own tasks on disk. The server loads them a moment later. */
  tasks: number
  quarantinedCount: number
  failed: boolean
}

// The app data dir the server already uses for its key file (~/.flisk-code).
export const defaultAppDataDir = (): string => join(homedir(), '.flisk-code')

function savedTasks(appDataDir: string): number {
  try {
    return readdirSync(join(appDataDir, 'threads')).filter((f) => f.endsWith('.json')).length
  } catch {
    return 0
  }
}

export function bootRestore(appDataDir: string): BootRestore {
  try {
    const { sessions, quarantined } = restoreSessions(appDataDir)
    return { sessions, tasks: savedTasks(appDataDir), quarantinedCount: quarantined.length, failed: false }
  } catch {
    return { sessions: [], tasks: 0, quarantinedCount: 0, failed: true }
  }
}

// One line with counts only. Safe to print: it contains no goals, no messages and no file paths.
export function bootSummary(r: BootRestore): string {
  if (r.failed) return 'session restore skipped: the app data dir could not be read'
  return `found ${r.tasks} saved task(s), restored ${r.sessions.length} terminal session(s), quarantined ${r.quarantinedCount} corrupt file(s)`
}
