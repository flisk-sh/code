// Pure dispatch from launcher argv to a subcommand, plus the version reader. No I/O of its own:
// the file reader is injected. Exit codes: 0 ok, 1 a check failed or the version could not be read, 2 usage.

export const EXIT = { ok: 0, fail: 1, usage: 2 } as const

export type Dispatch =
  | { kind: 'start'; argv: string[] }
  | { kind: 'doctor'; argv: string[] }
  | { kind: 'version' }
  | { kind: 'help' }
  | { kind: 'usage'; error: string }

export const SUBCOMMAND_USAGE = `usage: flisk-code [start] [dir] [options]
       flisk-code doctor [--port <0-65535>]
       flisk-code version
       flisk-code help

  start    start the chat server (the default when no command is given); dir is the project folder
  doctor   check the budget file, the launch port and the key file permissions
  version  print the version from package.json
  help     print this message`

/** A word that starts with . or ~, or holds a path separator, names a folder rather than a command. */
export function isPathLike(word: string): boolean {
  return word.startsWith('.') || word.startsWith('~') || word.includes('/') || word.includes('\\')
}

const KNOWN = new Set(['start', 'doctor', 'version', 'help'])

/** One insertion, deletion, substitution or adjacent transposition: keep hints conservative. */
function oneEditAway(word: string, command: string): boolean {
  const [short, long] = word.length <= command.length ? [word, command] : [command, word]
  if (long.length - short.length > 1) return false
  let i = 0
  while (i < short.length && short[i] === long[i]) i++
  if (short.length !== long.length) return short.slice(i) === long.slice(i + 1)
  if (i === short.length) return false
  return short.slice(i + 1) === long.slice(i + 1) ||
    (short[i] === long[i + 1] && short[i + 1] === long[i] && short.slice(i + 2) === long.slice(i + 2))
}

/**
 * Chooses a subcommand from launcher argv (without the runtime and script entries).
 * No command word, or a leading flag, means start, so the old invocations keep working.
 * Only the first positional word picks the command; the rest goes to that command's parser.
 */
export function dispatch(argv: readonly string[], isDir: (word: string) => boolean = () => false): Dispatch {
  const [first, ...rest] = argv
  if (first === undefined || first.startsWith('-')) {
    if (argv.length === 1 && (first === '--version' || first === '-v')) return { kind: 'version' }
    return { kind: 'start', argv: [...argv] }
  }
  if (first === 'start') return { kind: 'start', argv: rest }
  // A folder path is not a command word: "./serve" or "/abs/dir" starts the launcher with that folder.
  if (isPathLike(first) || (!KNOWN.has(first) && isDir(first))) return { kind: 'start', argv: [...argv] }
  if (first === 'doctor') return { kind: 'doctor', argv: rest }
  if (first === 'help') {
    if (rest.length > 0) return { kind: 'usage', error: `help takes no arguments, got: ${rest[0]}` }
    return { kind: 'help' }
  }
  if (first === 'version') {
    if (rest.length > 0) return { kind: 'usage', error: `version takes no arguments, got: ${rest[0]}` }
    return { kind: 'version' }
  }
  const nearby = [...KNOWN].filter((command) => oneEditAway(first, command))
  const hint = nearby.length === 1 ? `. Did you mean ${nearby[0]}?` : ''
  return { kind: 'usage', error: `unknown command: ${first}${hint}` }
}

export type VersionResult = { ok: true; version: string } | { ok: false; error: string }

/** Reads the top-level "version" field of a package.json through an injected reader. Never throws. */
export function readVersion(readText: (path: string) => string, pkgPath: string): VersionResult {
  let pkg: unknown
  try {
    pkg = JSON.parse(readText(pkgPath))
  } catch {
    return { ok: false, error: `cannot read version from ${pkgPath}` }
  }
  const version = typeof pkg === 'object' && pkg !== null ? (pkg as { version?: unknown }).version : undefined
  if (typeof version !== 'string' || version === '') {
    return { ok: false, error: `no version field in ${pkgPath}; add "version" to the root package.json` }
  }
  return { ok: true, version }
}
