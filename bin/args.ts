import { trimEndChars } from '../packages/core/src/trim'
// Pure argument parsing for the flisk-code launcher. No I/O, no process access.

export interface LaunchArgs {
  /** 0 asks the OS for a free ephemeral port on every launch. */
  port: number
  /** Open the browser at the launch URL. On by default on macOS, Linux, Windows and WSL; --open and --no-open override it. */
  open: boolean
  help: boolean
}

export type ParseResult = { ok: true; args: LaunchArgs } | { ok: false; error: string }

export const USAGE = `usage: flisk-code [start] [dir] [options]
       flisk-code doctor [--port <0-65535>]
       flisk-code version
       flisk-code help

Commands:
  start             start the chat server (the default when no command is given)
  doctor            check the budget file, the launch port and the key file permissions
  version           print the version from package.json
  help              print this message

Options:
  dir               project folder the agent may read and write (default: current directory)
  --port <n>        bind 127.0.0.1 on port n; 0 (default) picks a free port per launch
  --open            open the launch link in the default browser (default on macOS, Linux, Windows and WSL)
  --no-open         print the launch link only; do not open a browser
  --base-url <url>  inference endpoint, https (or http on localhost); env FLISK_INFERENCE_URL
  --model <id>      model id to request from the inference endpoint
  --key-file <path> inference key file, mode 0600; ~ is expanded; env FLISK_KEY_FILE
  --ai-login claude turn on "Claude (this computer)": your own Claude Code codes in this project, behind approval
                    cards. Off by default (or turn it on in the model picker). For the owner of this computer only.
  --terminal        add your own shell to the Terminal panel. Off by default; open the printed link once.
  --agent-api       write a key file (~/.flisk-code/agent-api.json) so one program of yours, such as the flisk-code
                    MCP, can create, read, message and stop tasks. Co-pilot only: you still approve every change.
  --mcp <name>      with --ai-login claude: one https MCP server you added with "claude mcp add"; every
                    call asks you first, in Co-pilot mode only
  --help            print this message

The launch link is one-time. It is printed to this terminal only.`

const PORT_RE = /^(0|[1-9]\d{0,4})$/

function parsePort(raw: string | undefined): ParseResult {
  if (raw === undefined || raw === '') return { ok: false, error: '--port needs a value' }
  if (!PORT_RE.test(raw) || Number(raw) > 65535) {
    return { ok: false, error: `invalid port: ${raw} (expected 0-65535)` }
  }
  return { ok: true, args: { port: Number(raw), open: false, help: false } }
}

/** Parses launcher argv (without the runtime and script entries). Unknown flags and stray words are errors. */
export function parseArgs(argv: readonly string[]): ParseResult {
  const out: LaunchArgs = { port: 0, open: false, help: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--open') out.open = true
    else if (arg === '--help' || arg === '-h') out.help = true
    else if (arg === '--port') {
      const next = argv[i + 1]
      if (next !== undefined && next.startsWith('--')) return { ok: false, error: '--port needs a value' }
      const r = parsePort(next)
      if (!r.ok) return r
      out.port = r.args.port
      i++
    } else if (arg.startsWith('--port=')) {
      const r = parsePort(arg.slice('--port='.length))
      if (!r.ok) return r
      out.port = r.args.port
    } else {
      return { ok: false, error: `unexpected argument: ${arg}` }
    }
  }
  return { ok: true, args: out }
}

export interface LaunchOptions {
  port: number
  /** Open the launch link in a browser. Defaults to the platform default; --open and --no-open override it. */
  open: boolean
  help: boolean
  /** Project folder as typed, or null for the working directory. */
  dir: string | null
  /** Inference endpoint: --base-url, else FLISK_INFERENCE_URL, else null (the server default). */
  baseUrl: string | null
  /** Model id, or null for the server default. */
  model: string | null
  /** Key file path as typed (--key-file, else FLISK_KEY_FILE), or null for the default. */
  keyFile: string | null
  /** The AI login turned on for this launch, or null. Only "claude" exists. */
  aiLogin: 'claude' | null
  /** --terminal: the person's own shell in the right panel (ADR-127). */
  terminal: boolean
  /** --agent-api: a key file for one outside program to drive tasks (ADR-153). */
  agentApi: boolean
  /** --mcp: one of the person's own MCP servers for Claude, or null. */
  mcp: string | null
}

export type LaunchParseResult = { ok: true; args: LaunchOptions } | { ok: false; error: string }

export interface LaunchEnv {
  defaultOpen: boolean
  /** Only FLISK_INFERENCE_URL and FLISK_KEY_FILE are read. */
  env?: { FLISK_INFERENCE_URL?: string | undefined; FLISK_KEY_FILE?: string | undefined }
}

const MODEL_RE = /^[A-Za-z0-9._:/@+-]{1,100}$/
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * The inference endpoint receives the provider key, so it must be https, or http on a loopback host.
 * Credentials, query strings and fragments are refused. The error never echoes the value.
 */
export function checkBaseUrl(raw: string): { ok: true; value: string } | { ok: false; error: string } {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return { ok: false, error: 'invalid base URL (expected https://host[/path])' }
  }
  if (u.username !== '' || u.password !== '' || u.search !== '' || u.hash !== '') {
    return { ok: false, error: 'invalid base URL: no credentials, query or fragment' }
  }
  const local = LOOPBACK.has(u.hostname)
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) {
    return { ok: false, error: 'invalid base URL: use https, or http on localhost only' }
  }
  return { ok: true, value: `${u.origin}${trimEndChars(u.pathname, '/')}` }
}

/** What the launcher prints about the launch link. The link works once, so opening it in a browser uses it up. */
export function openNotice(open: boolean): string {
  return open
    ? 'asked your browser to open the launch link; it works once. To use another browser, stop and restart with --no-open'
    : 'open the launch link above in your browser to continue'
}

/**
 * Parses `flisk-code` start argv: the start flags plus --no-open, --base-url, --model and one optional
 * project directory. Doctor keeps the stricter parseArgs above. Pure: the platform default and the env come in.
 */
export function parseLaunchArgs(argv: readonly string[], launch: LaunchEnv): LaunchParseResult {
  const out: LaunchOptions = { port: 0, open: launch.defaultOpen, help: false, dir: null, baseUrl: null, model: null, keyFile: null, aiLogin: null, terminal: false, agentApi: false, mcp: null }
  let baseUrlFlag: string | null = null
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    const eq = arg.startsWith('--') ? arg.indexOf('=') : -1
    const name = eq === -1 ? arg : arg.slice(0, eq)
    const inline = eq === -1 ? undefined : arg.slice(eq + 1)
    const isValueFlag = name === '--port' || name === '--base-url' || name === '--model' || name === '--key-file' || name === '--ai-login' || name === '--mcp'
    if (!isValueFlag && !arg.startsWith('-')) {
      if (arg === '') return { ok: false, error: 'project directory is empty' }
      if (out.dir !== null) return { ok: false, error: `unexpected argument: ${arg}` }
      out.dir = arg
      continue
    }
    if (name === '--open' || name === '--no-open' || name === '--help' || name === '-h' || name === '--terminal' || name === '--agent-api') {
      if (inline !== undefined) return { ok: false, error: `${name} takes no value` }
      if (name === '--open' || name === '--no-open') out.open = name === '--open'
      else if (name === '--terminal') out.terminal = true
      else if (name === '--agent-api') out.agentApi = true
      else out.help = true
      continue
    }
    if (!isValueFlag) return { ok: false, error: `unexpected argument: ${arg}` }
    let value = inline
    if (value === undefined) {
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) return { ok: false, error: `${name} needs a value` }
      value = next
      i++
    }
    if (value === '') return { ok: false, error: `${name} needs a value` }
    if (name === '--mcp') {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(value)) return { ok: false, error: 'invalid --mcp name' }
      out.mcp = value
    } else if (name === '--port') {
      const r = parsePort(value)
      if (!r.ok) return r
      out.port = r.args.port
    } else if (name === '--base-url') {
      baseUrlFlag = value
    } else if (name === '--key-file') {
      out.keyFile = value
    } else if (name === '--ai-login') {
      if (value !== 'claude') return { ok: false, error: `unknown AI login: ${value} (only: claude)` }
      out.aiLogin = value
    } else {
      if (!MODEL_RE.test(value)) return { ok: false, error: `invalid model: ${value}` }
      out.model = value
    }
  }
  // --mcp only names a Claude MCP server; without the login the launcher used to ignore it in silence.
  if (out.mcp !== null && out.aiLogin !== 'claude') return { ok: false, error: '--mcp needs --ai-login claude' }
  if (out.keyFile === null && launch.env?.FLISK_KEY_FILE) out.keyFile = launch.env.FLISK_KEY_FILE
  const raw = baseUrlFlag ?? launch.env?.FLISK_INFERENCE_URL ?? null
  if (raw !== null) {
    const r = checkBaseUrl(raw)
    if (!r.ok) return { ok: false, error: baseUrlFlag !== null ? r.error : `${r.error} (from FLISK_INFERENCE_URL)` }
    out.baseUrl = r.value
  }
  return { ok: true, args: out }
}

/** Expands a leading ~ to the home directory. Pure: home comes in. */
export function expandHome(p: string, home: string): string {
  return p === '~' ? home : p.startsWith('~/') ? `${home}${p.slice(1)}` : p
}
