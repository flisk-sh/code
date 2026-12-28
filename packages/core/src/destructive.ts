// The short list of commands that ask also in Autopilot (ADR-183): they delete or overwrite what undo cannot bring back.
// A seat belt against a slip, not a sandbox: a script, an alias or a program that deletes by itself is not seen here.
// Pure: no IO. Nothing here refuses a command; a match only brings the approval card.

const BUILD = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', 'target', '.next', '.nuxt', '.turbo', '.cache', '.parcel-cache', '.vite', '.svelte-kit', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', 'DerivedData'])
/** Programs that run the program after them, each with its one-letter options that take the next word as a value. */
const RUNNERS: Record<string, string> = {
  sudo: 'ughpCDRTr', doas: 'uC', env: 'uCS', xargs: 'InPLsdEa', timeout: 'ks', nice: 'n', stdbuf: 'ioe', exec: 'a', caffeinate: 'tw',
  nohup: '', time: '', command: '', builtin: '', setsid: '', npx: 'p', bunx: '', ssh: 'bcDEeFIiJLlmOopQRSWw',
}
const SHELL = /^(?:ba|z|da|k|fi|a)?sh$/
/** The shell's own words that can stand before a program. */
const KEYWORDS = new Set(['{', '!', 'if', 'then', 'elif', 'else', 'while', 'until', 'do'])
const MAX_DEPTH = 20
const TANGLED = 'It is nested too deep to check.'

type Command = { words: string[]; stdin?: string }

/** The commands of a shell line, `$(...)` and backticks included. Quoted text and here-documents stay text. */
function commandsOf(line: string): Command[] {
  const all: Command[] = []
  let i = 0
  const parse = (closer: string, depth: number): void => {
    if (depth > MAX_DEPTH) throw new Error('too deep')
    let now: Command = { words: [] }
    let word: string | null = null
    let skip = false // the next word is a file a redirection names
    const docs: { end: string; tabs: boolean; of: Command }[] = []
    const endWord = () => {
      if (word !== null && !skip) now.words.push(word)
      if (word !== null) skip = false
      word = null
    }
    const endCommand = () => {
      endWord()
      if (now.words.length) all.push(now)
      now = { words: [] }
      skip = false
    }
    // At a $( or a backtick: what is inside runs, and its output is not known.
    const inner = (): boolean => {
      if (line[i] === '`' && closer !== '`') { i++; parse('`', depth + 1) } else if (line.startsWith('$(', i)) { i += 2; parse(')', depth + 1) } else return false
      word = `${word ?? ''}$()`
      return true
    }
    while (i < line.length) {
      const c = line[i]!
      if (c === closer) { i++; break }
      if (inner()) continue
      i++
      if (c === '\\') {
        if (line[i] !== '\n') word = (word ?? '') + (line[i] ?? '')
        i++
      } else if (c === "'") {
        const end = line.indexOf("'", i)
        word = (word ?? '') + line.slice(i, end < 0 ? undefined : end)
        i = end < 0 ? line.length : end + 1
      } else if (c === '"') {
        word ??= ''
        while (i < line.length && line[i] !== '"') {
          if (inner()) continue
          if (line[i] === '\\') i++
          word += line[i++] ?? ''
        }
        i++
      } else if (c === '#' && word === null) {
        while (i < line.length && line[i] !== '\n') i++
      } else if (c === '<' && line[i] === '<' && line[i + 1] !== '<') {
        endWord()
        const m = /^<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([^\s;&|<>()]+))/.exec(line.slice(i, i + 200))
        i += m?.[0].length ?? 1
        if (m) docs.push({ end: m[2] ?? m[3] ?? m[4] ?? '', tabs: m[1] === '-', of: now })
      } else if (c === '<' || c === '>' || (c === '&' && line[i] === '>')) {
        if (/^\d+$/.test(word ?? '')) word = null
        endWord()
        while (/[<>&|]/.test(line[i] ?? '')) i++
        skip = true
      } else if (c === '\n') {
        endCommand()
        for (const doc of docs.splice(0)) {
          const from = i
          let body = line.length
          while (i < line.length) {
            const eol = line.indexOf('\n', i)
            const row = line.slice(i, eol < 0 ? undefined : eol)
            const at = i
            i = eol < 0 ? line.length : eol + 1
            if ((doc.tabs ? row.replace(/^\t+/, '') : row) === doc.end) { body = at; break }
          }
          doc.of.stdin = line.slice(from, body)
        }
      } else if (c === '(') { endCommand(); parse(')', depth + 1) } else if (/[;&|)]/.test(c)) endCommand()
      else if (/\s/.test(c)) endWord()
      else word = (word ?? '') + c
    }
    endCommand()
  }
  while (i < line.length) parse('', 0)
  return all
}

/** A folder that a build makes again, or one inside the system's temporary folder. */
function throwaway(path: string): boolean {
  if (path.length > 4096) return false
  const parts = path.split('/')
  while (parts.length > 1 && /^\*?$/.test(parts.at(-1)!)) parts.pop()
  if (parts.includes('..')) return false
  if (/^(?:\/private)?\/(?:var\/)?tmp\/[\w.-]/.test(path)) return true
  return BUILD.has(parts.at(-1)!) || (!/^[/~$]/.test(path) && parts.some((p) => BUILD.has(p)))
}

const FOLDER = 'It deletes a folder and everything in it.'
const CLOUD = 'It deletes something in a cloud, a cluster or a hosted service.'
const CLOUD_CLI = new Set(['gcloud', 'az', 'kubectl', 'oc', 'wrangler', 'doctl', 'flyctl', 'fly'])
const SQL_CLI = new Set(['psql', 'mysql', 'mariadb', 'sqlite3', 'duckdb', 'wrangler'])

/** Whether a short option is there, alone or in a group such as -rf. */
const short = (args: string[], letters: string) => args.some((a) => new RegExp(`^-[a-zA-Z]*[${letters}]`).test(a))
const long = (args: string[], start: string) => args.some((a) => a.startsWith(start))

function git(args: string[]): string | null {
  let at = 0
  while (args[at]?.startsWith('-')) at += /^(?:-[cC]|--git-dir|--work-tree|--namespace)$/.test(args[at]!) ? 2 : 1
  const [sub, ...rest] = args.slice(at)
  if (sub === 'push' && (short(rest, 'f') || long(rest, '--forc') || long(rest, '--mirror') || rest.some((a) => /^\+./.test(a)))) return 'It force-pushes: commits on the remote can be lost.'
  if (sub === 'reset' && long(rest, '--har')) return 'It throws away uncommitted changes, and can drop commits.'
  if (sub === 'clean' && (short(rest, 'f') || long(rest, '--forc')) && !short(rest, 'n') && !long(rest, '--dry')) return 'It deletes files git does not track.'
  return null
}

/** `own`: how the project's own commands start. `more`: words that are not on the line are added when it runs (xargs). */
function check(words: string[], depth: number, own: string[][], more = false): string | null {
  let at = 0
  while (KEYWORDS.has(words[at] ?? '') || /^\w+\+?=/.test(words[at] ?? '')) at++
  if (at >= words.length) return null
  if (depth > MAX_DEPTH) return TANGLED
  const name = words[at]!.replace(/^.*\//, '')
  const args = words.slice(at + 1)
  if (own.some(([first, ...next]) => first === name && next.every((w, n) => args[n] === w))) return 'It is on the list in .flisk/ask.'

  if (Object.hasOwn(RUNNERS, name)) {
    if (name === 'command' && short(args, 'vV')) return null
    let k = 0
    for (; args[k]?.startsWith('-') || /^\w+=/.test(args[k] ?? ''); k++) if (args[k]!.length === 2 && args[k] !== '--' && RUNNERS[name]!.includes(args[k]![1]!)) k++
    if (name === 'timeout' || name === 'ssh') k++ // the time, or the host
    const rest = args.slice(k)
    return name === 'ssh' ? line(rest.join(' '), depth + 1, own) : check(rest, depth + 1, own, more || name === 'xargs')
  }
  if (name === 'eval') return line(args.join(' '), depth + 1, own)
  if (SHELL.test(name)) {
    const code = args.findIndex((a) => /^-[a-z]+$/.test(a) && a.includes('c'))
    return code < 0 ? null : line(args.slice(code + 1).find((a) => !a.startsWith('-')) ?? '', depth + 1, own)
  }

  const has = (w: string) => args.includes(w)
  const all = args.join(' ')
  if (name === 'rm') {
    const end = args.indexOf('--')
    const options = end < 0 ? args : args.slice(0, end)
    if (!short(options, 'rR') && !long(options, '--r')) return null
    const targets = args.filter((a, n) => (end >= 0 && n > end) || !a.startsWith('-'))
    return !more && targets.length > 0 && targets.every(throwaway) ? null : FOLDER
  }
  if (name === 'find') {
    const first = args.findIndex((a) => /^[-(!]/.test(a))
    const from = args.slice(0, first < 0 ? undefined : first)
    if (has('-delete') && !(from.length > 0 && from.every(throwaway))) return 'It deletes every file it finds.'
    for (let n = 0; n < args.length; n++) {
      if (!/^-(?:exec|execdir|ok|okdir)$/.test(args[n]!)) continue
      const start = n + 1
      while (++n < args.length && args[n] !== ';' && args[n] !== '+');
      const why = check(args.slice(start, n), depth + 1, own)
      if (why) return why
    }
    return null
  }
  if (name === 'git') return git(args)
  if (name === 'terraform' || name === 'tofu' || name === 'pulumi' || name === 'terragrunt') return !has('plan') && args.some((a) => /^-{0,2}destroy$/.test(a)) ? 'It destroys the infrastructure this project describes.' : null
  if (name === 'helm') return has('uninstall') || has('delete') ? CLOUD : null
  if (name === 'aws') return (has('s3') && (has('rb') || (has('rm') && has('--recursive')))) || args.some((a) => /^(?:delete|terminate)-[a-z-]+$/.test(a)) ? CLOUD : null
  if (name === 'gh') return (has('repo') && has('delete')) || (has('api') && /(?:-X ?|--method[ =])DELETE\b/i.test(all) && args.some((a) => /^\/?repos\/[^/]+\/[^/]+$/.test(a))) ? 'It deletes a GitHub repository.' : null
  if (CLOUD_CLI.has(name) && (has('delete') || has('destroy'))) return CLOUD
  if (name === 'dropdb' || (SQL_CLI.has(name) && /\b(?:drop\s+(?:table|database|schema)|truncate\s+(?:table\s+)?\w)/i.test(all))) return 'It deletes a database or a table.'
  if (/^mkfs(?:\.|$)/.test(name) || (name === 'diskutil' && /^(?:erase|partition)/i.test(args[0] ?? '')) || (name === 'dd' && args.some((a) => /^of=\/dev\/(?!null$|stdout$|stderr$)/.test(a)))) return 'It overwrites a disk.'
  return null
}

function line(text: string, depth: number, own: string[][]): string | null {
  if (depth > MAX_DEPTH) return TANGLED
  for (const { words, stdin } of commandsOf(text)) {
    const why = check(words, depth, own) ?? (stdin !== undefined && SHELL.test(words[0]!.replace(/^.*\//, '')) ? line(stdin, depth + 1, own) : null)
    if (why) return why
  }
  return null
}

/** The commands a project adds in .flisk/ask: how each starts, one a line, # starts a comment. */
export const askList = (text: string): string[][] => text.split('\n').map((l) => l.replace(/(^|\s)#.*$/, '').trim().split(/\s+/)).filter((w) => w[0] !== '')

/** Why this call asks also in Autopilot, in words for the card, or null when it runs without asking. */
export function whyAsk(tool: string, args: unknown, own: string[][] = []): string | null {
  let a = (args ?? {}) as { command?: unknown; argv?: unknown }
  if (tool === 'run_command' && typeof a.argv === 'string') { // some models send a line, or a JSON list as text (parseArgv in tools/registry.ts)
    const text = a.argv
    try { a = { argv: JSON.parse(text) } } catch { a = { argv: text.trim().split(/\s+/) } }
  }
  if (tool === 'run_command' && Array.isArray(a.argv)) return check(a.argv.map(String), 0, own)
  if ((tool !== 'Bash' && tool !== 'Monitor') || typeof a.command !== 'string') return null
  try {
    return line(a.command, 0, own)
  } catch {
    return TANGLED
  }
}
