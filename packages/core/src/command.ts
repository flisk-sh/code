import { spawn } from 'node:child_process'
import { basename, isAbsolute, resolve, sep } from 'node:path'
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
  // git_read is read-only by intent: --output would make git write a file anywhere the process can reach.
  if (name === 'git' && args.some((a) => a === '--output' || a.startsWith('--output='))) return deny('git --output writes a file')
  return { ok: true }
}

export interface RunOptions {
  root: string
  signal?: AbortSignal
  source?: Record<string, string | undefined> // env source; defaults to process.env, filtered by childEnv
}
export interface RunResult {
  code: number | null
  signal: string | null
  stdout: string
  stderr: string
  cancelled: boolean
}

// A child has no terminal and no one to answer: git, gh and ssh must fail at once instead of waiting for input.
export const NO_PROMPT = {
  GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GH_PROMPT_DISABLED: '1', GIT_ASKPASS: 'true', SSH_ASKPASS: 'true',
  GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=20', GIT_EDITOR: 'true', GIT_PAGER: 'cat', PAGER: 'cat',
}
export const TIMEOUT_NOTE = 'Stopped: the command ran past its time limit (no answer to a prompt, or a stalled network). Git and gh cannot ask for a password here: sign in first, then retry.'

const MAX_OUTPUT = 1_000_000 // bytes kept per stream
const KILL_GRACE_MS = 2000

// Collects raw bytes up to MAX_OUTPUT. Decoding happens once, on the whole buffer, so a UTF-8
// character split across pipe chunks is not turned into U+FFFD.
function byteSink() {
  const parts: Buffer[] = []
  let size = 0
  return {
    push(chunk: Buffer) {
      if (size >= MAX_OUTPUT) return
      const take = chunk.subarray(0, MAX_OUTPUT - size)
      parts.push(take)
      size += take.length
    },
    text: () => Buffer.concat(parts, size).toString('utf8'),
  }
}

// Runs an approved argv. Rejects with CommandDenied before spawning if the argv fails validation.
export function runCommand(argv: string[], opts: RunOptions): Promise<RunResult> {
  const verdict = validateCommand(argv, opts.root)
  if (!verdict.ok) return Promise.reject(new CommandDenied(verdict.reason))
  const rootAbs = resolve(opts.root)
  const exec = argv[0]
  const hasPathSep = exec.includes('/') || exec.includes('\\') || exec.includes(sep)
  if (hasPathSep || isAbsolute(exec)) {
    const execAbs = resolve(exec)
    if (execAbs !== rootAbs && !execAbs.startsWith(rootAbs + sep)) {
      return Promise.reject(new CommandDenied('Executable path must be inside the project root'))
    }
  }
  return new Promise((done, fail) => {
    const child = spawn(argv[0], argv.slice(1), {
      cwd: resolve(opts.root),
      env: { ...childEnv(opts.source ?? process.env), ...NO_PROMPT },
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
      done({ code, signal, stdout: stdout.text(), stderr: stderr.text(), cancelled })
    })
  })
}
