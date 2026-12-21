import { existsSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'

// git from an absolute PATH entry only, so one planted in the current folder is never started.
export const GIT = (process.env.PATH ?? '').split(delimiter).filter((d) => isAbsolute(d)).map((d) => join(d, process.platform === 'win32' ? 'git.exe' : 'git')).find((p) => existsSync(p)) ?? 'git'
