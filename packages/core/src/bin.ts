import { existsSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'

/**
 * The full path of a program on PATH. Only absolute PATH entries count, so a program planted in the folder a command runs
 * in (an empty or "." entry) is never started. Unfound, the bare name is returned and spawn reports it as before.
 */
export function bin(name: string, path = process.env.PATH ?? ''): string {
  const file = process.platform === 'win32' ? `${name}.exe` : name
  return path.split(delimiter).filter((dir) => isAbsolute(dir)).map((dir) => join(dir, file)).find((p) => existsSync(p)) ?? name
}
