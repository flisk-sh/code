import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'

/** The default order of sort(), said out loud: by code unit, the same on every machine (hashes depend on it). */
export const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/**
 * The full path of a program on PATH. Relative entries ('', '.') and folders anyone may write to are skipped, so a
 * project folder or a shared folder cannot stand in for it. Nothing found: /usr/bin.
 */
export function trustedCommand(name: string, path = process.env.PATH ?? ''): string {
  for (const dir of path.split(delimiter)) {
    if (!isAbsolute(dir)) continue
    const file = join(dir, name)
    try {
      if (statSync(dir).mode & 0o002) continue
      accessSync(file, constants.X_OK)
      if (statSync(file).isFile()) return file
    } catch {
      // not in this folder
    }
  }
  return join('/usr/bin', name)
}
