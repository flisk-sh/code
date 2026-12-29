// Runs the person's own, unmodified `claude` as a coding agent in the project (ADR-125). Every tool call is judged
// by claude-code.ts and, for writes and commands, waits on an approval card. The run is killed as soon as it stops
// looking like what was asked for. This module never reads Claude's credentials and never runs its login.
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { checkInit, claudeArgs, claudeEnv, decide, hookSettings, imagesSupported, INIT_MODE, mcpEntry, readDefinition, toolLine, userLine, versionAtLeast, type Where } from '../../packages/core/src/claude-code'
import { appendDecision, beginWrite, heldWrites, settleWrite } from '../../packages/core/src/journal'
import { isInside, linkedRoots, realpathOfExisting } from '../../packages/core/src/paths'
import type { ToolCall } from '../../packages/core/src/provider'
import { redact } from '../../packages/core/src/redact'
import { INTERRUPTED, type Message } from '../../packages/core/src/session'
import type { Mode } from '../../packages/core/src/gate'
import type { ChecklistItem } from '../../packages/core/src/goal'
import type { Effort } from '../../packages/core/src/policy'
import { startHookServer, type HookDecision, type HookServer } from './agent-hook'
import { CARD_MAX_CHARS } from './approval'
import { claudeAccount, claudeLimits, parseUsage, claudeUsage, runUsage, type Account, type Tokens, type UsageStore } from './usage'

// A tool_result carries a string or a list of text blocks.
const resultText = (content: unknown): string =>
  (typeof content === 'string' ? content : Array.isArray(content) ? content.map((c) => String((c as { text?: unknown })?.text ?? '')).join('\n') : '').trim()

// Claude's to-do tool sends the whole list each time.
export function planOf(input: unknown, clean: (s: string) => string): ChecklistItem[] {
  const todos = (input as { todos?: unknown })?.todos
  return (Array.isArray(todos) ? todos : []).slice(0, 100).flatMap((t, i) => {
    const label = clean(String(t?.content ?? '')).trim().slice(0, 500)
    return label ? [{ id: String(i + 1), label, done: t?.status === 'completed', ...(t?.status === 'in_progress' ? { active: true } : {}) }] : []
  })
}

// The account's own usage-limit wording ("You've hit your weekly limit", "5-hour limit reached", "usage limit"): a context or token limit is not it.
export const isAccountLimit = (text: string) => /\b(?:hit|reached|reach) your (?!(?:context|token|output)\b).{0,24}\blimit\b|\busage limit\b|\b(?:5-hour|five-hour|weekly|session|opus) limit\b/i.test(text)

/** The reset time of "You've hit your weekly limit · resets 1pm (Europe/Kyiv)", or "resets Dec 14 at 1pm": the next such moment, in the zone the text names (else this computer's). */
export function resetIn(text: string, now = Date.now()): number | null {
  const m = text.match(/\blimit\b.*?resets (?:([A-Z][a-z]{2}) (\d{1,2}) at )?(\d{1,2})(?::(\d{2}))?\s?([ap]m)(?:\s*\(([A-Za-z_]+(?:\/[A-Za-z_+-]+)*)\))?/i)
  if (!m) return null
  let zone = m[6]
  try {
    if (zone) new Intl.DateTimeFormat('en-US', { timeZone: zone })
  } catch {
    zone = undefined
  }
  const hour = (+m[3]! % 12) + (m[5]!.toLowerCase() === 'pm' ? 12 : 0)
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
  const field = (ms: number) => Object.fromEntries(parts.formatToParts(ms).map((p) => [p.type, +p.value])) as Record<'year' | 'month' | 'day' | 'hour' | 'minute' | 'second', number>
  // The moment that shows these wall-clock numbers in the zone: guess it as UTC, then take off the zone's offset (twice, for a change of clock).
  const at = (y: number, mo: number, d: number) => {
    const wall = Date.UTC(y, mo - 1, d, hour, +(m[4] ?? 0))
    let t = wall
    for (let i = 0; i < 2; i++) {
      const f = field(t)
      t += wall - Date.UTC(f.year, f.month - 1, f.day, f.hour, f.minute)
    }
    return t
  }
  const today = field(now)
  const dated = m[1] ? { month: new Date(`${m[1]} 1 2000`).getMonth() + 1, day: +m[2]! } : null
  let t = at(today.year, dated?.month ?? today.month, dated?.day ?? today.day)
  if (t < now) t = dated ? at(today.year + 1, dated.month, dated.day) : at(today.year, today.month, today.day + 1)
  return t
}

// A turn ends after this much silence on the stream, or at the cap however busy it is.
export const RUN_TIMEOUT_MS = 30 * 60 * 1000
export const RUN_CAP_MS = 4 * 3600_000
/** Why a run ended before it was done: shown in the task summary as `lastStop`. */
export type StopWhy = 'timeout-idle' | 'timeout-cap' | 'stopped' | 'closed' | 'limit' | 'not-started'
const PREFLIGHT_TIMEOUT_MS = 60_000
const KILL_GRACE_MS = 3_000
const MAX_LINE_CHARS = 20_000_000
// Claude Code takes its folders from the command line only: the run is ended and its session resumed with the new one.
const REOPEN = 'reopening with the folder you allowed'
// Returned by onLine when the answer is complete and nothing runs in the background: the process gets a moment to exit by itself, then is ended without a failure.
// Claude Code can stay alive after its result (a background command, a monitor), and the task would show as working for the whole timeout.
const DONE = 'done'
const RESULT_GRACE_MS = 3_000
// After an answer that left something in the background, a follow-up has this long to start (stdout refreshes it, and a command of the task still running renews it, ADR-161). Then the
// process is ended without a failure, and the background command with it. Returned by onLine: LINGER arms it, WORKING disarms it.
const FOLLOW_UP_MS = 5 * 60_000
const LINGER = 'linger'
const WORKING = 'working'
const reopened = (folders: readonly string[]) =>
  `Note from Flisk Code: the person allowed this task to use ${folders.join(', ')}. You have it now: read, edit and run commands there, and carry on with what they asked. Earlier refusals about it no longer apply. Read its AGENTS.md first if it has one.`
const NO_HOOKS = 'Claude Code did not load the approval hooks, so it was stopped'
// Where an administrator's settings, which can turn hooks off, live on macOS and Linux.
const MANAGED_SETTINGS = process.platform === 'darwin'
  ? ['/Library/Application Support/ClaudeCode/managed-settings.json', '/Library/Managed Preferences/com.anthropic.claudecode.plist']
  : ['/etc/claude-code/managed-settings.json']

/** A failure with a sentence that is safe to show: no token, no credential, no raw program output beyond a result line. */
export class AgentError extends Error {
  readonly hint: string
  constructor(hint: string) {
    super(`claude-local: ${hint}`)
    this.name = 'AgentError'
    this.hint = hint
  }
}

export interface ClaudeTurn {
  taskId: string
  /** Claude Code's session for this task. `started` turns true once Claude has answered in it. */
  session: { id: string; started: boolean; used?: Record<string, Tokens> }
  prompt: string
  /** Pasted screenshots of this turn (ADR-141). Sent as image blocks when Claude Code can take them; never logged. */
  images?: readonly { name: string; mediaType: string; base64: string }[]
  mode: Mode
  effort?: Effort
  /** The folder this task works in: its own worktree (ADR-146). Absent: the project root. */
  root?: string
  /** Real paths of other folders the person allowed for this task (ADR-135). In memory only. */
  folders: string[]
  /** Folders of the skills the person named in this task: read-only (ADR-140). */
  skillFolders?: readonly string[]
  say(message: Message): void
  /** A message already said was updated in place. */
  changed(): void
  /** Claude's to-do list, as it is now. */
  plan(items: ChecklistItem[]): void
  /** 'auto' means Autopilot answered the approval step itself (ADR-126). `{ note }` is a refusal with what to do instead. */
  approve(call: ToolCall, gone: AbortSignal): Promise<boolean | 'auto' | { note: string; system?: true; expired?: true }>
  /** Aborted by the Stop button. */
  signal: AbortSignal
  /** Servers of the cabinet, as entries of an --mcp-config file (ADR-188). In every mode. */
  mcp?: Record<string, unknown>
  /** The turn returns an answer but did not finish: Claude stopped part way. */
  halt?(): void
  /** The turn ended before the prompt was sent, so the message goes with the next one. */
  notSent?(): void
  /** Why this run ended early (Stop, a timeout, closing, the account limit). */
  stopped?(why: StopWhy): void
  /** Tokens spent: each model request as it is answered (a step), then what the run's result adds to that. */
  onUsage?(tokens: Tokens, steps?: number): void
  /** Called before Claude goes on to another request; the task may end the run here (ADR-166). */
  checkpoint?(): void
}

export interface ClaudeOpts {
  /** The connector file (app/connectors/claude-local.json). */
  definition: unknown
  root: string
  dataDir: string
  /** Where PATH and HOME come from. Only an allow-list reaches claude. */
  env: Record<string, string | undefined>
  /** The program to run. Defaults to `claude` found on PATH, never inside the project. */
  bin?: string
  /** Silence on the stream that ends a turn. Default 30 minutes. */
  timeoutMs?: number
  /** Longest a turn may run, however busy. Default 4 hours. */
  capMs?: number
  /** Extra silence allowed past a command's own timeout before it counts as stuck. Default 1 minute. */
  marginMs?: number
  /** Quiet time after an answer for a background follow-up to start. Default 5 minutes. */
  followUpMs?: number
  /** The clock, for tests. */
  now?: () => number
  knownKeys?: () => readonly string[]
  /** Name of one of the person's own MCP servers to hand to claude in Co-pilot mode (--mcp, ADR-128). */
  mcp?: string
  /** Where tokens and limits are counted per account (ADR-145). */
  usage?: UsageStore
  /** The administrator's settings file named when hooks did not load, if it exists. For tests. */
  managedSettings?: string
  /** Silence that ends the preflight. Default 1 minute; for tests. */
  preflightMs?: number
  /** Read at each turn, so a change in Settings applies to the next turn. Default on. */
  attribution?: () => boolean
  /** The pre-prompt from Settings, read at each turn (ADR-152). */
  prePrompt?: () => string
}

type Event = Record<string, any>

export function createClaudeAgent(o: ClaudeOpts) {
  const attributed = () => o.attribution?.() !== false
  // The person's own server (--mcp) goes only with a card for each call.
  const ownMcp = (t: ClaudeTurn) => (t.mode === 'autopilot' ? undefined : o.mcp)
  const mcpFor = (t: ClaudeTurn): string[] => [...new Set([...Object.keys(t.mcp ?? {}), ...(ownMcp(t) ? [ownMcp(t)!] : [])])]
  const mcpArgs = (t: ClaudeTurn, settingsPath: string) => (mcpFor(t).length ? { mcpConfig: `${settingsPath}.mcp` } : {})
  const definition = readDefinition(o.definition)
  const children = new Set<ChildProcess>()
  const openPaths = new Map<string, string>() // real path -> journal key of a write that has not reported back
  let hooks: HookServer | null = null
  let closing = false // shutdown(): a turn cut off by it keeps its message and steps

  const home = o.env.HOME ?? homedir()
  const searchPath = (): string => {
    const dirs = [...(o.env.PATH ?? '').split(delimiter), join(home, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', join(home, '.npm-global/bin')]
    const root = realpathOfExisting(o.root)
    // Relative entries and the project's own folders could hand us a program the project ships.
    return [...new Set(dirs.filter((d) => isAbsolute(d) && !isInside(root, safeReal(d))))].join(delimiter)
  }
  const safeReal = (p: string): string => {
    try {
      return realpathOfExisting(p)
    } catch {
      return p
    }
  }
  const locate = (): string | null => o.bin ?? Bun.which('claude', { PATH: searchPath() })

  const signalGroup = (child: ChildProcess, signal: NodeJS.Signals) => {
    if (child.pid === undefined) return
    try {
      process.kill(-child.pid, signal)
    } catch {
      /* the group is already gone */
    }
  }
  // Claude Code starts each Bash and Monitor command in a process group of its own, and keeps helpers such as MCP servers in
  // its own group. So a descendant outside that group is a command still running (ADR-161).
  const hasOwnCommand = (child: ChildProcess) => {
    try {
      const rows = Bun.spawnSync(['ps', '-A', '-o', 'pid=,ppid=,pgid=']).stdout.toString().split('\n').map((l) => l.trim().split(/\s+/).map(Number))
      const tree = new Set([child.pid])
      for (let size = 0; size < tree.size; ) {
        size = tree.size
        for (const [pid, ppid] of rows) if (tree.has(ppid)) tree.add(pid)
      }
      return rows.some(([pid, , pgid]) => tree.has(pid) && pgid !== child.pid)
    } catch {
      return false
    }
  }
  // SIGTERM first: Claude Code then stops its own running commands.
  const kill = (child: ChildProcess) => {
    signalGroup(child, 'SIGTERM')
    setTimeout(() => signalGroup(child, 'SIGKILL'), KILL_GRACE_MS).unref()
  }
  const killAllNow = () => {
    for (const child of children) signalGroup(child, 'SIGKILL')
  }
  process.on('exit', killAllNow)

  const noHooks = (): string => {
    const file = (o.managedSettings ? [o.managedSettings] : MANAGED_SETTINGS).find((f) => existsSync(f))
    return file ? `${NO_HOOKS}. Managed settings on this computer (${file}) may turn hooks off` : NO_HOOKS
  }

  // Per account: until when (ms) its Claude limit is used up. No turn starts before then.
  const limitedUntil = new Map<string, number>()
  const now = o.now ?? Date.now
  const at = (ms: number) => new Date(ms).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })

  /** Starts one claude process. `onLine` may return a reason to stop it. It is stopped after `ms` of silence, or at `cap`. `busy`: a command is running, so silence is expected. */
  function launch(bin: string, args: string[], env: Record<string, string>, input: string, onLine: (line: string) => string | null, signal: AbortSignal, ms: number, cwd = o.root, cap = ms, busy = () => false, open = () => false) {
    return new Promise<{ code: number | null; failure: string | null; why?: StopWhy; lingered: boolean; cut: boolean }>((done) => {
      let failure: string | null = null
      let why: StopWhy | undefined
      let quiet: ReturnType<typeof setTimeout> | undefined, lingered = false, cut = false
      const waiting = () => quiet !== undefined && (open() || hasOwnCommand(child)) // answered, and its own command still runs
      let buffer = ''
      const child = spawn(bin, args, { cwd, env, stdio: ['pipe', 'pipe', 'ignore'], detached: true })
      children.add(child)
      const stop = (reason: string, because?: StopWhy) => {
        if (failure !== null) return
        failure = reason
        why = because
        kill(child)
      }
      const idle = setTimeout(() => (busy() || waiting() ? idle.refresh() : stop('it went silent for too long', 'timeout-idle')), ms)
      const hard = setTimeout(() => ((cut = waiting()), stop(`it ran past the longest time a turn may take${cut ? ' while its background command was still running. Send a message and Claude picks up in the same session' : ''}`, 'timeout-cap')), cap)
      const onAbort = () => stop('stopped')
      signal.addEventListener('abort', onAbort)
      const finish = (code: number | null) => {
        if (!children.delete(child)) return
        clearTimeout(idle)
        clearTimeout(hard)
        clearTimeout(quiet)
        signal.removeEventListener('abort', onAbort)
        signalGroup(child, 'SIGTERM') // whatever a command left behind in the same group
        child.stdout?.destroy()
        done({ code, failure, why, lingered, cut })
      }
      const feed = (line: string) => {
        if (failure !== null || line.trim() === '') return
        try {
          const reason = onLine(line)
          if (reason === DONE) setTimeout(() => kill(child), RESULT_GRACE_MS).unref()
          else if (reason === LINGER || reason === WORKING) {
            clearTimeout(quiet)
            const wait = (): ReturnType<typeof setTimeout> => setTimeout(() => (open() || hasOwnCommand(child) ? quiet!.refresh() : ((lingered = true), kill(child))), o.followUpMs ?? FOLLOW_UP_MS)
            quiet = reason === LINGER ? wait() : undefined
          } else if (reason !== null) stop(reason)
        } catch {
          stop('its output could not be handled')
        }
      }
      child.stdout!.setEncoding('utf8')
      child.stdout!.on('data', (chunk: string) => {
        idle.refresh()
        quiet?.refresh()
        buffer += chunk
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        lines.forEach(feed)
        if (buffer.length > MAX_LINE_CHARS) stop('it printed a line that is too long')
      })
      child.stdin!.on('error', () => undefined)
      child.stdin!.end(input)
      child.on('error', () => {
        failure ??= 'it could not be started'
        finish(null)
      })
      // 'close' comes after the last of stdout. A leftover grandchild can hold the pipe open, so 'exit' has a deadline.
      child.on('close', (code) => {
        feed(buffer)
        finish(code)
      })
      child.on('exit', (code) => setTimeout(() => finish(code), KILL_GRACE_MS).unref())
      if (signal.aborted) onAbort()
    })
  }

  const eventOf = (line: string): Event | null => {
    try {
      const v = JSON.parse(line)
      return v !== null && typeof v === 'object' ? v : null
    } catch {
      return null
    }
  }

  // Version and sign-in, checked before any prompt is sent. Only two fields of the status are read. These two commands
  // take no --restricted, so they run outside the project: its settings files must not be loaded.
  async function checkProgram(bin: string, cwd: string, signal: AbortSignal, notStarted?: () => void): Promise<{ version: string; auth: string; account: Account | null }> {
    const ask = async (args: string[]) => {
      const lines: string[] = []
      const r = await launch(bin, args, claudeEnv(o.env, searchPath()), '', (l) => (lines.push(l), null), signal, o.preflightMs ?? PREFLIGHT_TIMEOUT_MS, cwd)
      const text = lines.join('\n')
      // No answer says nothing about the version or the sign-in: on a busy computer the program is only slow to start.
      if (text.trim() === '') {
        notStarted?.()
        throw new AgentError(`Claude Code did not answer (${args.join(' ')}): ${r.failure ?? `it ended with exit ${r.code}`}. This computer may be too busy. Nothing was sent. Try again in a moment.`)
      }
      return { ...r, text }
    }
    const version = (await ask(['--version'])).text.trim().split(' ')[0] ?? ''
    if (!versionAtLeast(version, definition.minVersion)) {
      throw new AgentError(`Claude Code ${definition.minVersion} or later is needed (found ${version.slice(0, 20) || 'none'}). Update it, then try again.`)
    }
    const status: Event | null = eventOf((await ask(['auth', 'status', '--json'])).text)
    if (!status) throw new AgentError('Could not check the Claude sign-in. Run claude auth status in a terminal.')
    if (status.loggedIn !== true) throw new AgentError(`Claude Code is not signed in on this computer. Run ${definition.signIn} in a terminal, then try again.`)
    const method = String(status.authMethod ?? '')
    return { version, auth: /^[\w. -]{1,40}$/.test(method) ? method : 'unknown', account: claudeAccount(status) }
  }

  function checkRoot(at: string): void {
    const root = realpathSync(at)
    if ([home, homedir()].some((h) => isInside(root, safeReal(h)))) {
      throw new AgentError('Claude (this computer) does not run with your home folder, or a folder above it, as the project. Choose a project folder.')
    }
    if (isInside(root, safeReal(o.dataDir))) throw new AgentError('The Flisk Code data folder is inside the project. Choose another project folder.')
  }

  // Settings that fail validation are dropped silently, hooks and all. So the same command line is first run with a
  // prompt the hook blocks: no request is sent to the model unless the hooks are missing, and then it is stopped.
  async function preflight(bin: string, server: HookServer, settingsPath: string, model: string, t: ClaudeTurn, version: string, again = true): Promise<void> {
    const token = randomBytes(32).toString('hex')
    let hooked = false
    let checked = false
    let began = false // it reported its tools or answered: only then does a missing hook say something about hooks
    const off = server.register(token, {
      prompt: () => {
        hooked = true
        return 'flisk-code preflight'
      },
      pre: async () => ({ decision: 'deny', reason: 'preflight' }),
    })
    try {
      const args = claudeArgs({ model, settingsPath, sessionId: randomUUID(), resume: false, version, addDirs: t.folders, attribution: attributed(), ...mcpArgs(t, settingsPath) })
      const r = await launch(bin, args, claudeEnv(o.env, searchPath(), token), 'preflight', (line) => {
        const ev = eventOf(line)
        if (ev?.type === 'assistant' && !hooked) return (began = true), noHooks()
        if (ev?.type === 'result' && ev.num_turns !== 0) return (began = true), noHooks()
        if (ev?.type !== 'system' || ev.subtype !== 'init') return null
        checked = began = true
        return hooked ? checkInit(ev, mcpFor(t)) : noHooks()
      }, t.signal, o.preflightMs ?? PREFLIGHT_TIMEOUT_MS, t.root)
      if (t.signal.aborted) return
      // A slow or broken start (a busy computer, a full disk) says nothing about hooks. Nothing was sent: one more try.
      if (!began && again) return await preflight(bin, server, settingsPath, model, t, version, false)
      if (!began && (r.failure === null || r.why === 'timeout-idle')) {
        const how = r.failure === null ? `ended before it started (exit ${r.code})` : 'went silent before it started'
        t.stopped?.('not-started')
        throw new AgentError(`Claude Code ${how}. Check free disk space, then send your message again.`)
      }
      if (r.failure !== null) throw new AgentError(`${r.failure}.`)
      if (!hooked || !checked) throw new AgentError(`${noHooks()}.`)
    } finally {
      off()
    }
  }

  /** One claude process. Null means the session must be started again: the person allowed another folder, or that new start had no hooks. */
  async function work(bin: string, server: HookServer, settingsPath: string, model: string, t: ClaudeTurn, info: { version: string; auth: string; account: Account | null }, done: { ran: boolean; acted: boolean; retry?: boolean }): Promise<string | null> {
    const root = t.root ?? o.root
    const where: Where = { root, dataDir: o.dataDir, maxChars: CARD_MAX_CHARS, mcp: mcpFor(t), folders: [...t.folders], readRoots: linkedRoots((t.skillFolders ?? []).map(safeReal).filter((d) => existsSync(d))) }
    const asking = new Map<string, ReturnType<ClaudeTurn['approve']>>()
    const reopening = new Set<string>()
    const clean = (s: string) => redact(s, o.knownKeys?.() ?? [])
    const token = randomBytes(32).toString('hex')
    const sessionId = t.session.id
    const over = new AbortController()
    const seen = new Set<string>()
    const allowed = new Set<string>()
    const uses = new Map<string, { name: string; input: unknown; parent?: string }>()
    const refusals = new Map<string, string>()
    const writes = new Map<string, { path: string; key: string }>()
    let hooked = false
    // Where a resumed session is in reporting a background command that ended with its last run, before the hook.
    let lost: 'no' | 'noticed' | 'begun' = 'no'
    let started = false
    let result: Event | null = null
    let lastText = ''
    // Replies already counted, and what they added up to; the result fills in the rest (ADR-166).
    const replies = new Set<string>()
    const live = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
    let unapproved = false
    let limited = false
    const flows = new Set<string>() // workflows that ran and have not reported back: they run inside Claude, in no process group of their own
    let background = false // a background command, monitor or workflow was started: its follow-up comes after a result
    let rejectedAt: number | undefined
    const deadline = new Map<string, number>() // when a shell command's own timeout (and a margin) is over
    const running = new Set<string>() // subagents that have not answered yet
    const commands = new Map<string, Message>() // rows of shell commands that have not answered yet
    // Updated in place: the transcript holds this same object.
    const ended = (id: string, patch: Partial<Message>) => {
      Object.assign(commands.get(id)!, patch, { endedAt: Date.now() })
      commands.delete(id)
      t.changed()
    }
    const resumed = t.session.started

    const log = (tool: string, id: string, decision: string, detail: string, auto = false) =>
      appendDecision(o.dataDir, 'claude-tool', { task: t.taskId, tool, call: id, decision, detail: clean(detail).slice(0, 500), ...(auto ? { auto } : {}) })

    const settle = (id: string) => {
      const w = writes.get(id)
      if (!w) return
      writes.delete(id)
      openPaths.delete(w.path)
      try {
        settleWrite(o.dataDir, w.key)
      } catch {
        log('journal', id, 'error', 'could not record the result of a write')
      }
    }

    async function pre(body: Record<string, unknown>, gone: AbortSignal): Promise<HookDecision> {
      const id = String(body.tool_use_id ?? '')
      const tool = String(body.tool_name ?? '').slice(0, 60)
      const no = (reason: string): HookDecision => {
        refusals.set(id, reason)
        log(tool, id.slice(0, 128), 'deny', reason)
        return { decision: 'deny', reason }
      }
      if (over.signal.aborted) return no('the run is over')
      // The prompt's hook always answers before the model is asked. A call without it can get here before the output that stops the run.
      if (!hooked) return no('the approval hooks did not load')
      if (body.session_id !== sessionId || body.permission_mode !== INIT_MODE) return no('this request is not from the run that was started')
      if (!/^[\w-]{1,128}$/.test(id) || seen.has(id)) return no('missing or repeated tool call id')
      seen.add(id)
      let v = decide(tool, body.tool_input, { ...where, cwd: typeof body.cwd === 'string' ? body.cwd : undefined, session: sessionId })
      if (v.kind === 'deny') return no(v.reason)
      if (v.kind === 'folder') {
        const { dir, target } = v
        if (!t.folders.includes(dir)) {
          const left = AbortSignal.any([gone, over.signal, t.signal])
          // Calls made together share one card.
          const ask = asking.get(dir) ?? t.approve({ id, name: 'add_folder', args: { folder: dir, asked_for: `${tool} ${target}` } }, left)
          asking.set(dir, ask)
          const yes = await ask
          if (left.aborted) return no('nobody is waiting for this call any more')
          // The person's yes, or Autopilot's (ADR-148).
          if (yes !== true && yes !== 'auto') return no(`the person did not allow the folder ${dir}${typeof yes === 'object' ? `. They said what to do instead: ${yes.note}` : ''}`)
          if (!t.folders.includes(dir)) {
            log('add_folder', id, 'allow', dir, yes === 'auto')
            t.folders.push(dir)
            t.say({ role: 'tool', content: clean(`Allowed folder ${dir} for this task`) })
          }
        }
        reopening.add(id)
        return { decision: 'deny', reason: `the person allowed ${dir}. Flisk Code is reopening this session with it` }
      }
      let auto = false
      if (v.kind === 'card') {
        const left = AbortSignal.any([gone, over.signal, t.signal])
        const args = tool === 'Bash' ? { ...v.args, cwd: String(body.cwd ?? root) } : v.args
        const yes = await t.approve({ id, name: tool, args }, left)
        if (left.aborted) return no('nobody is waiting for this call any more')
        if (typeof yes === 'object') return no(yes.system || yes.expired ? yes.note : `the person did not approve it. They said what to do instead: ${yes.note}`)
        if (!yes) return no('the person did not approve it')
        const path = v.write?.path
        for (let i = 0; path && openPaths.has(path) && i < 60; i++) await Bun.sleep(50)
        if (path && openPaths.has(path)) return no('another change to this file is still running; try again')
        // The project may have changed while the card waited.
        const again = decide(tool, body.tool_input, where)
        if (again.kind !== 'card' || again.target !== v.target || left.aborted) return no('the target changed while the approval waited')
        v = again
        auto = yes === 'auto'
        done.acted = true
        if (v.write) {
          const key = `${t.taskId}:${id}`
          beginWrite(o.dataDir, key, v.write.path, v.write.after)
          heldWrites.add(key)
          openPaths.set(v.write.path, key)
          writes.set(id, { path: v.write.path, key })
        }
      }
      allowed.add(id)
      done.ran = true
      log(tool, id, 'allow', v.target, auto)
      if (tool === 'Bash') {
        const parent = uses.get(id)?.parent
        const about = clean(String((body.tool_input as { description?: unknown })?.description ?? '')).slice(0, 200)
        const row: Message = { role: 'tool', content: clean(toolLine(tool, body.tool_input, root)), call: id, ...(about ? { about } : {}), ...(parent ? { parent } : {}) }
        commands.set(id, row)
        // Bash stops a command at its own timeout (10 minutes at most): silence past that is not a long command.
        const own = Number((body.tool_input as { timeout?: unknown })?.timeout)
        deadline.set(id, Date.now() + Math.min(own > 0 ? own : 120_000, 600_000) + (o.marginMs ?? 60_000))
        t.say(row)
      }
      return { decision: 'allow', reason: 'allowed by Flisk Code' }
    }

    function onLine(line: string): string | null {
      const ev = eventOf(line)
      if (!ev) return null
      // Claude Code reports those first, as a turn of its own with no model call: init and an empty result, and only then
      // the prompt hook of this run (recorded 2.1.332, ADR-165). Anything else before the hook means there is none.
      if (!hooked) {
        if (resumed && ev.type === 'system' && ev.subtype === 'task_notification' && lost === 'no') lost = 'noticed'
        if (ev.type === 'result' && ev.num_turns !== 0) return noHooks()
        if (lost === 'begun' && ev.type === 'result') {
          lost = 'no'
          return null
        }
      }
      if (ev.type === 'system' && ev.subtype === 'init') {
        if (!hooked && lost !== 'noticed') return noHooks()
        const problem = checkInit(ev, mcpFor(t))
        if (problem) return problem
        if (!hooked) {
          lost = 'begun'
          return null
        }
        started = true
        const source = String(ev.apiKeySource ?? 'none').slice(0, 40)
        const auth = source === 'none' ? `signed in with ${info.auth}` : `using an API key (${source}), which is billed to that key`
        if (!t.session.started) {
          t.say({ role: 'assistant', content: `Claude Code ${info.version} on this computer, ${auth}. What it reads in this project goes to Anthropic under your own account.` })
        }
        return null
      }
      if (ev.type === 'system' && ev.subtype === 'task_notification') {
        const own = typeof ev.tool_use_id === 'string' ? ev.tool_use_id : ''
        // The workflow is over: its subagents' commands that never reported are not running any more, and a workflow that did not complete cut them off.
        const over = own ? (flows.has(own) ? [own] : []) : [...flows]
        const cut = ev.status === 'failed' || ev.status === 'stopped' || ev.status === 'killed'
        for (const [id, row] of commands) {
          if (row.parent && over.includes(row.parent)) ended(id, cut ? { content: `${row.content} Failed`, detail: 'Stopped before it finished.' } : { detail: 'Ended with the workflow; no result was reported.' })
        }
        for (const f of over) flows.delete(f)
      }
      if (ev.type === 'system' && ev.subtype === 'permission_denied') settle(String(ev.tool_use_id))
      if (ev.type === 'result') {
        result = ev
        // Only the account's own limit locks: a context or token limit does not, and a rejection that the run went on from does not count.
        const until = ev.is_error === true && (rejectedAt !== undefined || isAccountLimit(String(ev.result))) ? (rejectedAt ?? resetIn(String(ev.result), now())) : null
        if (until && until > now()) limitedUntil.set(info.account?.id ?? '', until), (limited = true)
        if (running.size === 0) return background || flows.size > 0 ? LINGER : DONE
      }
      if (ev.type === 'rate_limit_event') rejectedAt = ev.rate_limit_info?.status === 'rejected' && typeof ev.rate_limit_info.resetsAt === 'number' ? ev.rate_limit_info.resetsAt * 1000 : undefined
      else if (ev.type === 'assistant' || ev.type === 'user') rejectedAt = undefined
      if (ev.type === 'rate_limit_event' && info.account) {
        const l = claudeLimits(ev)
        if (l) o.usage?.limit(info.account.id, l)
      }
      if (ev.type !== 'assistant' && ev.type !== 'user') return null
      if (!hooked) return noHooks()
      if (!started) return 'Claude Code answered before it reported its tools'
      // One event per block of a reply, each with the reply's id and usage: counted once, as it arrives.
      const reply = ev.type === 'assistant' && ev.message?.usage && typeof ev.message.id === 'string' ? String(ev.message.id) : ''
      if (ev.type === 'user' || (reply && !replies.has(reply))) t.checkpoint?.()
      if (reply && !replies.has(reply)) {
        replies.add(reply)
        const [used] = claudeUsage({ usage: ev.message.usage })
        if (used) {
          for (const f of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) live[f] += used.tokens[f]
          t.onUsage?.(used.tokens, 1)
        }
      }
      // Set on everything a subagent says or does: the tool call that started it.
      const parent = typeof ev.parent_tool_use_id === 'string' ? ev.parent_tool_use_id : undefined
      for (const block of Array.isArray(ev.message?.content) ? (ev.message.content as Event[]) : []) {
        if (ev.type === 'assistant') {
          if (!t.session.started) {
            // Saved at once: after a crash the next turn must resume this session, not create it.
            t.session.started = true
            t.changed()
          }
          if (!parent && block.type === 'text' && String(block.text).trim() !== '') {
            lastText = clean(String(block.text))
            t.say({ role: 'assistant', content: lastText })
          }
          if (block.type === 'tool_use') {
            const id = String(block.id)
            uses.set(id, { name: String(block.name), input: block.input, parent })
            // The hook can get here before this line does.
            const row = commands.get(id)
            if (row && parent) {
              row.parent = parent
              t.changed()
            }
            // Shown as soon as it starts, so running subagents are visible.
            if (block.name === 'Agent') {
              running.add(id)
              const asked = clean(String(block.input?.prompt ?? '')).slice(0, 8000)
              // Agents started by one reply share its id, so the page can show them as one group.
              const batch = typeof ev.message.id === 'string' ? { batch: ev.message.id } : {}
              t.say({ role: 'tool', content: clean(toolLine('Agent', block.input, root)), spawn: id, ...(asked ? { detail: asked } : {}), ...batch })
            }
          }
        } else if (block.type === 'tool_result') {
          const id = String(block.tool_use_id)
          // The session now holds this call and its answer, so it can be resumed.
          if (reopening.has(id)) return REOPEN
          const use = uses.get(id)
          const ran = block.is_error !== true
          // Input errors and deny rules never call the hook, but they always fail. A success without an allow is not ours.
          if (ran && !allowed.has(id) && use?.name !== 'EndConversation') {
            unapproved = true
            return 'a tool ran without an approval from Flisk Code'
          }
          settle(id)
          // Only a call that ran can leave something behind to report later.
          background ||= ran && (use?.name === 'Monitor' || (use?.input as Event | undefined)?.run_in_background === true)
          if (ran && use?.name === 'Workflow') flows.add(id)
          // Without an allow the call never ran. With one it ran and failed.
          const refused = ran || allowed.has(id) ? undefined : (refusals.get(id) ?? 'Claude Code did not run it')
          if (use?.name === 'Agent') {
            running.delete(id)
            // Claude Code appends its own bookkeeping (an agent id and usage) to the answer.
            const said = clean(refused ?? resultText(block.content).split('\nagentId: ')[0]!.trimEnd()).slice(0, 8000)
            t.say({ role: 'tool', content: '', parent: id, done: ran ? 'ok' : 'error', ...(said ? { detail: said } : {}) })
            continue
          }
          if (use?.name === 'TodoWrite' && ran) {
            if (!parent) t.plan(planOf(use.input, clean))
            continue
          }
          // Command output and error text only: file contents are not copied into the transcript.
          const printed = use?.name === 'Bash' || !ran ? clean(resultText(block.content)).slice(0, 8000) : ''
          if (!use || use.name === 'EndConversation') continue
          const exit = use.name === 'Bash' && !ran && refused === undefined ? /^Exit code (\d+)/.exec(printed)?.[1] : undefined
          const failed = !ran && refused === undefined ? ` Failed${exit ? ` (exit ${exit})` : ''}` : ''
          // A command that was refused keeps what it was for, so the row says it in plain words.
          const about = refused !== undefined && use.name === 'Bash' ? clean(String((use.input as { description?: unknown })?.description ?? '')).slice(0, 200) : ''
          const row = { content: clean(toolLine(use.name, use.input, root, refused)) + failed, ...(about ? { about } : {}), ...(parent ? { parent } : {}) }
          if (commands.has(id)) ended(id, { ...row, detail: printed })
          else t.say({ role: 'tool', ...row, ...(printed ? { detail: printed } : {}) })
        }
      }
      return WORKING
    }

    const off = server.register(token, {
      prompt: (body) => {
        if (body.session_id !== sessionId) return 'unknown session'
        hooked = true
        return null
      },
      pre,
    })
    let end: Awaited<ReturnType<typeof launch>>
    try {
      // Images ride on one stream-json line; Claude Code keeps them in its own session for later turns. Older programs get the words and are told.
      const n = t.images?.length ?? 0
      const json = n > 0 && imagesSupported(info.version)
      const args = claudeArgs({ model, settingsPath, sessionId, resume: resumed, effort: t.effort, version: info.version, addDirs: [...where.folders, ...(where.readRoots ?? [])], attribution: attributed(), prePrompt: o.prePrompt?.(), json, ...mcpArgs(t, settingsPath) })
      const input = json ? userLine(t.prompt, t.images!) : n ? `${t.prompt}\n\n[${n} attached image${n === 1 ? '' : 's'} not passed to this model]` : t.prompt
      end = await launch(bin, args, claudeEnv(o.env, searchPath(), token), input, onLine, t.signal, o.timeoutMs ?? RUN_TIMEOUT_MS, root, o.capMs ?? RUN_CAP_MS, () => running.size > 0 || [...commands.keys()].some((id) => (deadline.get(id) ?? 0) > Date.now()), () => flows.size > 0)
    } finally {
      over.abort()
      off()
      for (const id of [...writes.keys()]) settle(id)
      // Stopped or failed: no command or subagent is left showing as running.
      // A run that ended well did not fail the commands of its subagents (a workflow's): they end with it.
      const well = (result as Event | null)?.subtype === 'success' && (result as Event | null)?.is_error !== true
      for (const [id, row] of commands) ended(id, well ? { detail: 'Ended with the run; no result was reported.' } : { content: `${row.content} Failed`, detail: 'Stopped before it finished.' })
      for (const id of running) t.say({ role: 'tool', content: '', parent: id, done: 'error', detail: 'Stopped before it answered.' })
      // A session Claude never answered in may or may not exist on disk; a fresh id is safe either way.
      if (!t.session.started) t.session.id = randomUUID()
    }

    const r = result as Event | null
    // What the run spent counts even when it failed or was stopped. No result (killed) means nothing is known: nothing is recorded.
    const spent = runUsage(r, t.session, resumed)
    for (const u of spent) if (info.account) o.usage?.record({ provider: 'claude-local', account: info.account, model: u.model, tokens: u.tokens })
    if (spent.length) {
      const rest = (f: keyof Tokens) => Math.max(0, spent.reduce((n, u) => n + u.tokens[f], 0) - live[f])
      t.onUsage?.({ input: rest('input'), output: rest('output'), cacheRead: rest('cacheRead'), cacheWrite: rest('cacheWrite') })
    }
    if (end.failure === REOPEN && !closing && !t.signal.aborted) {
      done.retry ??= true
      return null
    }
    // The round that resumes the session with the new folder can start without its hooks (the log shows it right after
    // "Allowed folder"). It is stopped before any of its calls is allowed, so one more start is safe, whatever ran before the folder (ADR-160).
    if (done.retry && !hooked && end.failure === noHooks() && !closing && !t.signal.aborted) {
      done.retry = false
      return null
    }
    const why = closing ? 'closed' : t.signal.aborted ? 'stopped' : limited ? 'limit' : end.why
    const said = clean(String(r?.result ?? '')).slice(0, 2000)
    // Silence after a good answer (waiting for background work) ends the turn; it is not a failure. Cutting a running command short is.
    let problem: string | null = r?.subtype === 'success' && r.is_error !== true && (end.why === 'timeout-idle' || end.why === 'timeout-cap') && !end.cut ? null : end.failure
    if (problem === null && !r) problem = `Claude Code ended without an answer (exit ${end.code})`
    // A blocked prompt is reported as a success with no turns.
    else if (problem === null && r && (r.num_turns === 0 || r.is_error === true || r.subtype !== 'success')) problem = `Claude Code failed: ${said || String(r.subtype)}`
    if (problem === null) {
      if (said !== '' && said !== lastText.slice(0, 2000)) t.say({ role: 'assistant', content: said })
      // Ending the process ends what it left in the background: said, so a promise to report back is not waited for.
      if (end.lingered) t.say({ role: 'assistant', content: 'Flisk Code stopped waiting for a follow-up and ended Claude, with anything still running in the background. Send a message to check on it.' })
      return lastText || said
    }
    if (why) t.stopped?.(why)
    const stopped = t.signal.aborted
    // Nothing ran: fail the turn. The message goes to Claude again with the next one.
    if (!closing && !stopped && !unapproved && !done.ran) {
      if (!resumed) Object.assign(t.session, { id: randomUUID(), started: false })
      throw new AgentError(`${problem}.`)
    }
    const note = `${closing ? INTERRUPTED : stopped ? (typeof t.signal.reason === 'string' ? t.signal.reason : 'Stopped by you.') : `Claude stopped: ${problem}.`}${done.acted ? ' Anything already changed stays; Undo restores edited files, not what commands did.' : ''}`
    t.halt?.()
    t.say({ role: 'assistant', content: note })
    return note
  }

  async function run(model: string, t: ClaudeTurn): Promise<string> {
    if (process.platform === 'win32') throw new AgentError('Claude (this computer) runs on macOS and Linux only.')
    if (!definition.models.includes(model)) throw new AgentError(`Choose one of: ${definition.models.join(', ')}.`)
    checkRoot(t.root ?? o.root)
    const bin = locate()
    if (!bin) throw new AgentError(`Claude Code is not installed on this computer. Install it, run ${definition.signIn}, then try again.`)
    const stopped = () => {
      t.notSent?.()
      t.say({ role: 'assistant', content: 'Stopped by you.' })
      return 'Stopped by you.'
    }
    const settingsDir = join(o.dataDir, 'claude-agent')
    mkdirSync(settingsDir, { recursive: true, mode: 0o700 })
    const info = await checkProgram(bin, settingsDir, t.signal, () => t.stopped?.('not-started')).catch((e) => {
      if (t.signal.aborted) return null
      throw e
    })
    if (!info) return stopped()
    if (info.account) o.usage?.setActive(info.account)
    const until = limitedUntil.get(info.account?.id ?? '') ?? 0
    if (until > now()) {
      t.stopped?.('limit')
      throw new AgentError(`Your Claude limit is used up. It resets at ${at(until)}. Nothing was started. Your message is kept and goes with the next one you send.`)
    }
    hooks ??= startHookServer()
    const settingsPath = join(settingsDir, `${randomUUID()}.json`)
    writeFileSync(settingsPath, JSON.stringify(hookSettings(hooks.port, attributed())), { mode: 0o600 })
    try {
      const mcp = ownMcp(t)
      const servers: Record<string, unknown> = { ...t.mcp }
      if (mcp) {
        try {
          servers[mcp] = mcpEntry(JSON.parse(readFileSync(join(String(o.env.HOME), '.claude.json'), 'utf8')), safeReal(o.root), mcp)
        } catch (e) {
          throw new AgentError(`${(e as Error).message}.`)
        }
      }
      if (mcpFor(t).length) writeFileSync(`${settingsPath}.mcp`, JSON.stringify({ mcpServers: servers }), { mode: 0o600 })
      // A folder that was moved or swapped for a link since it was allowed has to be allowed again.
      t.folders.splice(0, Infinity, ...t.folders.filter((d) => safeReal(d) === d && existsSync(d)))
      await preflight(bin, hooks, settingsPath, model, t, info.version)
      if (t.signal.aborted) return stopped()
      // Every further round needs another folder allowed by the person. What ran counts for the whole turn.
      const done = { ran: false, acted: false }
      for (let turn = t; ; turn = { ...t, images: undefined, prompt: reopened(t.folders) }) {
        const answer = await work(bin, hooks, settingsPath, model, turn, info, done)
        if (answer !== null) return answer
      }
    } catch (e) {
      // Closed before anything ran: say it was closed, not that it failed.
      if (!closing) throw e
      t.notSent?.()
      t.say({ role: 'assistant', content: INTERRUPTED })
      return INTERRUPTED
    } finally {
      rmSync(settingsPath, { force: true })
      rmSync(`${settingsPath}.mcp`, { force: true })
    }
  }

  return {
    models: definition.models,
    installed: () => locate() !== null,
    run,
    /**
     * Refreshes the plan limits without a turn: `claude -p /usage` is a local command (no model call, no tokens). Only
     * its text is read; nothing is sent to anything but claude itself. False when it is not installed or not readable.
     */
    async refreshLimits(): Promise<boolean> {
      const bin = process.platform === 'win32' ? null : locate()
      if (!bin || !o.usage) return false
      const dir = join(o.dataDir, 'claude-agent')
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      const ctl = new AbortController()
      const info = await checkProgram(bin, dir, ctl.signal).catch(() => null)
      if (!info?.account) return false
      o.usage.setActive(info.account)
      const lines: string[] = []
      await launch(bin, ['-p', '/usage', '--no-session-persistence'], claudeEnv(o.env, searchPath()), '', (l) => (lines.push(l), null), ctl.signal, PREFLIGHT_TIMEOUT_MS, dir)
      const l = parseUsage(lines.join('\n'), Date.now(), o.usage.previous(info.account.id))
      if (l) o.usage.limit(info.account.id, l)
      return l !== null
    },
    /**
     * One plain rewrite for Prettify: no tools, no session, run in an empty folder, the text on stdin. Rejects when claude
     * is missing or answers nothing, so the composer can say so.
     */
    async enhance(text: string, system: string): Promise<string> {
      const bin = process.platform === 'win32' ? null : locate()
      if (!bin) throw Object.assign(new Error('Claude Code is not installed on this computer.'), { code: 'enhance-unavailable' })
      const dir = join(o.dataDir, 'claude-agent')
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      const lines: string[] = []
      await launch(bin, ['-p', '--tools', '', '--system-prompt', system, '--model', 'haiku', '--no-session-persistence'], claudeEnv(o.env, searchPath()), text, (l) => (lines.push(l), null), new AbortController().signal, PREFLIGHT_TIMEOUT_MS, dir)
      const out = lines.join('\n').trim()
      if (out === '') throw Object.assign(new Error('Claude Code gave no answer. Try again.'), { code: 'enhance-unavailable' })
      return out
    },
    /** Stops every claude process this server started, then the hook listener. */
    async shutdown(): Promise<void> {
      closing = true
      for (const child of children) kill(child)
      for (let i = 0; children.size > 0 && i < 60; i++) await Bun.sleep(50)
      killAllNow()
      process.off('exit', killAllNow)
      hooks?.stop()
      hooks = null
    },
  }
}

export type ClaudeAgent = ReturnType<typeof createClaudeAgent>
