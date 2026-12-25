import { spawn } from 'node:child_process'
import { basename, isAbsolute, resolve } from 'node:path'
import { childEnv } from './env'

// run_command (ADR-114, ADR-119): argv array only, shell:false, cwd fixed to the project root,
// env allowlist, process-group kill on cancel. This is not a sandbox: an approved argv can still
// read same-user secrets (ADR-119 residual). The card is the only control on what runs.

export type Verdict = { ok: true } | { ok: false; reason: string }
export class CommandDenied extends Error {}

const deny = (reason: string): Verdict => ({ ok: false, reason })

// Shells run a string as code: denied by name, with or without flags.
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh', 'ash', 'mksh', 'yash', 'rbash'])
// Programs that exec another program from their argv: denied outright.
const WRAPPERS = new Set([
  'eval', 'exec', 'env', 'xargs', 'nohup', 'command', 'builtin', 'sudo', 'doas', 'su',
  'nice', 'timeout', 'stdbuf', 'time', 'busybox',
  'bunx', 'pnpx', 'uvx', 'pipx', // package runners: fetch and run code
  'awk', 'gawk', 'mawk', 'nawk', // awk programs can call system()
])
// Interpreters, matched by family so versioned names (python3.12, node22) are covered. Group 1 is the family.
const INTERPRETER = /^(node(?:js)?|bun|deno|python|pypy|ruby|jruby|perl|php|lua(?:jit)?|tclsh|jshell|groovy)[\d.]*w?$/
const INLINE_LONG = /^--(eval|print|require|import|preload|loader|experimental-loader)(=|$)/
// Long options that take a value as the next argv item (only when written without '=').
const LONG_VALUED = new Set(['conditions', 'env-file', 'title', 'input-type'])
// Per interpreter: `letters` are short flags that mean inline code, `valued` are short flags whose value
// is the rest of the token or the next item, `stop` ends the interpreter's own options (python -m MODULE).
// p, r and E are inline only where the interpreter means it (node -p/-r, perl -E, php -r).
type InterpSpec = { letters: string; valued: string; stop?: string }
const DEFAULT_SPEC: InterpSpec = { letters: 'ce', valued: '' }
const SPECS: Record<string, InterpSpec> = {
  python: { letters: 'c', valued: 'WX', stop: 'm' },
  node: { letters: 'cepr', valued: 'C' },
  bun: { letters: 'ep', valued: '' },
  deno: { letters: 'e', valued: '' },
  perl: { letters: 'ceE', valued: 'IM' },
  ruby: { letters: 'ce', valued: 'CIr' },
  php: { letters: 'cr', valued: 'd' },
  lua: { letters: 'e', valued: 'l' },
}
const specFor = (name: string): InterpSpec => {
  const fam = /^(python|pypy)/.test(name) ? 'python' : /^node/.test(name) ? 'node' : /^(ruby|jruby)/.test(name)
    ? 'ruby' : /^perl/.test(name) ? 'perl' : /^php/.test(name) ? 'php' : /^lua/.test(name) ? 'lua'
    : /^(bun|deno)/.test(name) ? name.slice(0, name.search(/\d|$/)) : undefined
  return (fam !== undefined && SPECS[fam]) || DEFAULT_SPEC
}
// Walks only the interpreter's own options: stops at the first positional item (script, subcommand, module).
// Value-taking options consume their value, so `python -W ignore -c x` is still seen as inline code.
const runsInlineCode = (name: string, args: string[]): boolean => {
  const spec = specFor(name)
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--' || a === '-' || !a.startsWith('-')) return false
    if (a.startsWith('--')) {
      if (INLINE_LONG.test(a)) return true
      if (!a.includes('=') && LONG_VALUED.has(a.slice(2))) i++
      continue
    }
    let skipNext = false
    for (let j = 1; j < a.length; j++) {
      const c = a[j]
      if (spec.stop?.includes(c)) return false
      if (spec.letters.includes(c)) return true
      if (spec.valued.includes(c)) {
        skipNext = j === a.length - 1
        break
      }
    }
    if (skipNext) i++
  }
  return false
}

// find actions that run an argv given after them; git flags that run config- or path-supplied commands.
const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir'])
const isGitExecFlag = (a: string) => a === '-c' || a.startsWith('--config-env') || a.startsWith('--exec-path')
// git subcommands whose argv names a command string or tool to run (matched by token, conservatively).
const gitRunsCommand = (args: string[]) => {
  const has = (w: string) => args.includes(w)
  if (has('filter-branch') || has('difftool')) return true
  if (has('submodule') && has('foreach')) return true
  if (has('bisect') && has('run')) return true
  if (has('rebase') && args.some((a) => a === '-x' || a === '--exec' || a.startsWith('--exec='))) return true
  return has('help') && args.some((a) => a === '-w' || a === '--web' || a === '--browser')
}
// npx runs a package from the registry with -y/-p/-c; without them it runs project-local bins (tsc, eslint).
const isNpxFetchFlag = (a: string) => {
  const long = a.split('=')[0]
  if (long === '--yes' || long === '--package' || long === '--call') return true
  return /^-[a-zA-Z]*[ycp]/.test(a)
}
// sed: -e and -f carry a script; the first positional argument is the script otherwise. An e command runs a shell command.
const isSedScriptFlag = (a: string) => {
  if (a.startsWith('--')) return a.split('=')[0] === '--expression' || a.split('=')[0] === '--file'
  return /^-[a-zA-Z]*[ef]/.test(a)
}
const SED_E_CMD = /(^|[\n;{}!\s\d$\/,])e/
// make: -f/-C/--eval select or run other makefiles and code; $( expands via shell in command-line variables.
const isMakeCodeArg = (a: string) =>
  /^--(file|makefile|directory|eval)(=|$)/.test(a) || /^-[a-zA-Z]*[fC]/.test(a) || a.includes('$(')

// Flags with which an ordinary program starts another one, matched on the arguments joined by NUL. This stops the obvious
// ways only (ADR-173): build tools, package scripts and editors' files run code too. The approval card is the control.
const RUNS_ANOTHER: readonly [RegExp, RegExp][] = [
  [/^rg$/, /\0--(?:pre|hostname-bin)[=\0]/],
  [/^fd(?:find)?$/, /\0(?:-[HIusipLga0l]*[xX]|--exec(?:-batch)?[=\0])/],
  [/^(?:g|bsd)?tar$/, /\0(?:--(?:checkpoint-action|to-command|use-compress-program|info-script|new-volume-script|rsh-command)[=\0]|-[a-zA-Z]*I)/],
  [/^(?:ssh|scp|sftp)$/, /(?:Proxy|Local|KnownHosts)Command/i],
  [/^rsync$/, /\0(?:-[a-zA-Z]*e(?!\0?ssh[ \0])|--rsh[=\0](?!ssh[ \0])|--rsync-path[=\0])/],
  [/^(?:npm|pnpm|yarn|bun)$/, /^\0(?:exec|dlx|x)\0/],
  [/^git$/, /\0grep\0(?:.*\0)?(?:--open-files-in-pager|-O)/s],
  [/^(?:n?vim?|view|ex)$/, /\0(?:-c|--cmd|-S|\+)/],
  [/^emacs(?:client)?$/, /\0(?:-e|--?eval|--?execute|-l|--load|-f|--funcall|--script)/],
  [/^(?:gdb|lldb)$/, /\0(?:-ex|-iex|--?eval-command|-o|--one-line|-x|--command|-s|--source)[=\0]/],
  [/^(?:less|more)$/, /\0\+/],
  [/^man$/, /\0(?:-[a-zA-Z]*[PH]|--(?:pager|html)[=\0])/],
  [/^tcpdump$/, /\0-[a-zA-Z]*z/],
  [/^(?:osascript|expect)$/, /\0-[ec]/],
  [/^sqlite3$/, /\0\s*\.(?:shell|system)\b/],
]

// Pure check: no IO. The run_command contract from ADR-114 section 1-4.
export function validateCommand(argv: unknown, root: string, cwd?: string): Verdict {
  if (!isAbsolute(root)) return deny('project root must be absolute')
  if (cwd !== undefined && resolve(cwd) !== resolve(root)) return deny('cwd must be the project root')
  if (!Array.isArray(argv) || argv.length === 0) return deny('argv must be a non-empty array')
  if (!argv.every((a) => typeof a === 'string' && !a.includes('\0'))) return deny('argv must be strings without NUL')
  const [prog, ...args] = argv as string[]
  if (prog === '') return deny('empty program name')
  const name = basename(prog)
  if (SHELLS.has(name) || WRAPPERS.has(name)) return deny(`${name} runs other programs`)
  const family = INTERPRETER.exec(name)?.[1]
  if (family === 'deno' && args[0] === 'eval') return deny('deno eval runs inline code')
  if (family !== undefined && runsInlineCode(name, args)) return deny(`${name} inline code flag`)
  if (name === 'find' && args.some((a) => FIND_EXEC.has(a))) return deny('find -exec runs other programs')
  if (name === 'git' && args.some(isGitExecFlag)) return deny('git -c, --config-env and --exec-path run configured commands')
  if (name === 'git' && gitRunsCommand(args)) return deny('git subcommand runs a command string or tool')
  if (name === 'npx' && args.some(isNpxFetchFlag)) return deny('npx -y, -p and -c run packages or shell strings')
  if (name === 'sed' && args.some(isSedScriptFlag)) return deny('sed -e and -f take scripts that can run commands')
  if (name === 'sed' && SED_E_CMD.test(args.find((a) => !a.startsWith('-')) ?? '')) return deny('sed e command runs a shell command')
  if (name === 'make' && args.some(isMakeCodeArg)) return deny('make -f, -C, --eval and $( run other makefiles or code')
  const line = `\0${args.join('\0')}\0`
  if (RUNS_ANOTHER.some(([program, flag]) => program.test(name) && flag.test(line))) return deny(`${name} with this option runs another program`)
  // git_read is read-only by intent: --output would make git write a file anywhere the process can reach.
  if (name === 'git' && args.some((a) => a === '--output' || a.startsWith('--output='))) return deny('git --output writes a file')
  return { ok: true }
}

export interface RunOptions {
  root: string
  signal?: AbortSignal
  source?: Record<string, string | undefined> // env source; defaults to process.env, filtered by childEnv
  allowEnv?: readonly string[] // more variable names the person allowed in Settings (ADR-175)
}
export interface RunResult {
  code: number | null
  signal: string | null
  stdout: string
  stderr: string
  /** Bytes left out of the middle of each stream. */
  lost?: { stdout: number; stderr: number }
  cancelled: boolean
}

// A child has no terminal and no one to answer: git, gh and ssh must fail at once instead of waiting for input.
export const NO_PROMPT = {
  GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GH_PROMPT_DISABLED: '1', GIT_ASKPASS: 'true', SSH_ASKPASS: 'true',
  GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=20', GIT_EDITOR: 'true', GIT_PAGER: 'cat', PAGER: 'cat',
}
export const timeoutNote = (seconds: number): string =>
  `Stopped: the command was still running at its limit of ${seconds} seconds. If it needs longer, run it again with a higher timeout_seconds (at most 1800). If it was waiting for a password or an answer: nothing here can type one, so sign in first.`

const MAX_OUTPUT = 1_000_000 // bytes kept per stream
const KILL_GRACE_MS = 2000

/** Text over `max` bytes keeps its first quarter and its last three: a failure is at the end. `lost` bytes are already gone from the middle. */
export function headTail(text: string, max: number, lost = 0): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, 'utf8')
  if (buf.length <= max && lost === 0) return { text, truncated: false }
  const head = Math.min(Math.floor(max / 4), buf.length)
  const tail = Math.min(max - head, buf.length - head)
  const whole = (b: Buffer) => b.toString('utf8').replace(/^\uFFFD{1,3}|\uFFFD{1,3}$/g, '') // a character cut in half at the edge
  const mark = `\n[... ${buf.length - head - tail + lost} bytes left out here ...]\n`
  return { text: `${whole(buf.subarray(0, head))}${mark}${tail ? whole(buf.subarray(buf.length - tail)) : ''}`, truncated: true }
}

// Collects raw bytes: the first quarter of MAX_OUTPUT and the newest three quarters. Decoding happens once, on the whole
// buffer, so a UTF-8 character split across pipe chunks is not turned into U+FFFD.
function byteSink() {
  const HEAD = MAX_OUTPUT / 4
  const head: Buffer[] = []
  const tail: Buffer[] = []
  let headSize = 0
  let tailSize = 0
  let lost = 0
  return {
    push(chunk: Buffer) {
      const first = chunk.subarray(0, HEAD - headSize)
      if (first.length) head.push(first)
      headSize += first.length
      const rest = chunk.subarray(first.length)
      if (rest.length) tail.push(rest)
      tailSize += rest.length
      while (tail.length > 1 && tailSize - tail[0]!.length >= MAX_OUTPUT - HEAD) {
        lost += tail[0]!.length
        tailSize -= tail.shift()!.length
      }
    },
    text: () => Buffer.concat([...head, ...tail]).toString('utf8'),
    lost: () => lost,
  }
}

// Runs an approved argv. Rejects with CommandDenied before spawning if the argv fails validation.
export function runCommand(argv: string[], opts: RunOptions): Promise<RunResult> {
  const verdict = validateCommand(argv, opts.root)
  if (!verdict.ok) return Promise.reject(new CommandDenied(verdict.reason))
  return new Promise((done, fail) => {
    const child = spawn(argv[0], argv.slice(1), {
      cwd: resolve(opts.root),
      env: { ...childEnv(opts.source ?? process.env, opts.allowEnv), ...NO_PROMPT },
      shell: false,
      detached: true, // own process group, so cancel can kill grandchildren too
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const stdout = byteSink()
    const stderr = byteSink()
    let cancelled = false
    let killTimer: ReturnType<typeof setTimeout> | undefined
    const killGroup = (sig: NodeJS.Signals) => {
      if (child.pid === undefined) return
      try {
        process.kill(-child.pid, sig)
      } catch {
        // group already gone
      }
    }
    const onAbort = () => {
      cancelled = true
      killGroup('SIGTERM')
      killTimer = setTimeout(() => killGroup('SIGKILL'), KILL_GRACE_MS)
    }
    if (opts.signal?.aborted) onAbort()
    else opts.signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout.on('data', (b: Buffer) => stdout.push(b))
    child.stderr.on('data', (b: Buffer) => stderr.push(b))
    child.on('error', (err) => {
      clearTimeout(killTimer)
      opts.signal?.removeEventListener('abort', onAbort)
      fail(err)
    })
    child.on('close', (code, signal) => {
      // Keep the SIGKILL fallback armed for grandchildren that outlived the leader; do not hold the loop open.
      killTimer?.unref?.()
      opts.signal?.removeEventListener('abort', onAbort)
      done({ code, signal, stdout: stdout.text(), stderr: stderr.text(), lost: { stdout: stdout.lost(), stderr: stderr.lost() }, cancelled })
    })
  })
}

/** An argument list as a shell reads it back. The page has the same function in app/web/model.js; a test holds them together. */
export const argvLine = (argv: readonly unknown[]): string =>
  argv.map(String).map((a, i) => (/^[\w@%+:,./=-]+$/.test(a) && !(i === 0 && a.includes('=')) ? a : `'${a.replaceAll("'", `'\\''`)}'`)).join(' ')
