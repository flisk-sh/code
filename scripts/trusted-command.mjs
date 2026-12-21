// The same rule as trustedCommand in packages/core/src/system.ts, for the scripts Node runs without TypeScript.
import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'

export function trustedCommand(name, path = process.env.PATH ?? '') {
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
