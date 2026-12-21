// The adapter for the unmodified Claude Code program as an outside coding agent (ADR-125). The connector file defines
// the login (models, protocol, minimum version). Everything that decides what runs is here, not in that file: the
// command line, the environment, the tool list, and the verdict on each tool call. No process or network is touched.
import { commandLine } from './task-git'
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { NO_PROMPT } from './command'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isInside, isSecretPath, realpathOfExisting, resolveInProject } from './paths'
import type { Effort } from './policy'
import { readOnlyCommand } from './read-only-command'

export const PROTOCOL = 'claude-stream-json'

export interface AgentDefinition {
  models: readonly string[]
  minVersion: string
  signIn: string
}

/** Reads the connector file. Throws on anything this adapter does not understand, so a bad copy never runs. */
export function readDefinition(raw: unknown): AgentDefinition {
  const d = (raw ?? {}) as {
    service?: unknown
    login?: { models?: { id?: unknown }[] }
    agent?: { protocol?: unknown; minVersion?: unknown; signIn?: unknown }
    capabilities?: { id?: unknown; uses?: unknown }[]
  }
  const models = (d.login?.models ?? []).map((m) => String(m.id ?? ''))
  const bad = (what: string): never => {
    throw new Error(`claude-local connector: ${what}`)
  }
  if (d.service !== 'claude-local') bad('wrong service')
  // A model id goes on the command line, so it must never look like a flag.
  if (models.length === 0 || !models.every((m) => /^[a-z0-9][\w.-]{0,60}$/i.test(m))) bad('bad model list')
  if (d.agent?.protocol !== PROTOCOL) bad('unknown agent protocol')
  const minVersion = String(d.agent?.minVersion ?? '')
  if (!/^\d+\.\d+\.\d+$/.test(minVersion)) bad('bad minimum version')
  if (!d.capabilities?.some((c) => c.id === 'code' && c.uses === 'agent')) bad('no code capability')
  return { models, minVersion, signIn: String(d.agent?.signIn ?? 'claude auth login') }
}

export function versionAtLeast(found: string, min: string): boolean {
  const parts = /(\d{1,9})\.(\d{1,9})\.(\d{1,9})/.exec(found)
  if (!parts) return false
  const want = min.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    const have = Number(parts[i + 1])
    if (have !== want[i]) return have > want[i]
  }
  return true
}

export const AGENT_TOOLS: readonly string[] = ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash', 'Agent', 'TodoWrite', 'Workflow', 'Monitor', 'TaskStop', 'WebFetch', 'WebSearch', 'StructuredOutput']

/** What `system/init` calls the permission mode: Manual arrives as "default". */
export const INIT_MODE = 'default'

// An allow-list: nothing else is inherited, so an ANTHROPIC_* key or an outer Claude session's settings never reach it.
const KEEP_ENV = ['HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'LC_ALL', 'TERM']

export function claudeEnv(source: Record<string, string | undefined>, path: string, hookToken?: string): Record<string, string> {
  const env: Record<string, string> = {
    PATH: path,
    CLAUDE_CODE_DISABLE_ATTACHMENTS: '1',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    DISABLE_AUTOUPDATER: '1',
    // The plan the thread shows comes from TodoWrite. Without these two, Claude Code does not offer it.
    CLAUDE_CODE_ENABLE_TASKS: '0',
    CLAUDE_CODE_ENABLE_TODO_TOOLS: '1',
  }
  for (const name of KEEP_ENV) if (source[name] !== undefined) env[name] = source[name] as string
  Object.assign(env, NO_PROMPT) // Claude's own Bash must not wait on a git or gh prompt either
  if (hookToken !== undefined) env.FLISK_HOOK_TOKEN = hookToken
  return env
}

// A second layer under the hook, mirroring isSecretPath: a Grep over a folder cannot be filtered by the hook.
const SECRET_FILES = [
  '.env', '.env.*', '*.pem', '*.key', '*.p12', '*.pfx', '*.jks', '*.keystore', 'id_rsa*', 'id_dsa*', 'id_ecdsa*', 'id_ed25519*',
  '.pypirc', '.htpasswd', '.my.cnf', '.dockercfg', '.s3cfg', '.netrc', '.npmrc', '.git-credentials', '.pgpass', '.claude.json',
  '.docker/config.json', '.claude/.credentials.json',
]
const SECRET_DIRS = ['.env', '.env.*', '.ssh', '.aws', '.gnupg', '.kube', '.azure', '.flisk-ai-bridge', '.config/gh', '.config/gcloud', 'Library/Keychains', '.git']
export const DENY_RULES: readonly string[] = [...SECRET_FILES.map((f) => `Read(**/${f})`), ...SECRET_DIRS.map((d) => `Read(**/${d}/**)`)]

export interface ArgsInput {
  model: string
  settingsPath: string
  sessionId: string
  resume: boolean
  /** File naming the one MCP server the person asked for at launch (ADR-128). */
  mcpConfig?: string
  effort?: Effort
  /** The version of the program being run. */
  version?: string
  /** Folders outside the project that the person allowed for this task (ADR-135). */
  addDirs?: readonly string[]
  /** Say Flisk Code wrote it (default true). */
  attribution?: boolean
  /** The prompt on stdin is one stream-json user line (see `userLine`), so it can carry images (ADR-141). */
  json?: boolean
  /** The person's pre-prompt from Settings (ADR-152). Empty or unset adds nothing. */
  prePrompt?: string
}

/** The first Claude Code that was run with an image block on stdin; older ones get the words only. */
export const IMAGES_FROM = '2.1.332'
export const imagesSupported = (version: string | undefined): boolean => !!version && versionAtLeast(version, IMAGES_FROM)

/** The image types a message may carry (the message route, the saved thread and Claude Code's stdin agree on them). */
export const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

/** One stream-json user message: the words, then each image as a base64 block. Same caps as the message route (4, png/jpeg/webp/gif). */
export function userLine(text: string, images: readonly { mediaType: string; base64: string }[]): string {
  const blocks = images.filter((i) => IMAGE_TYPES.has(i.mediaType)).slice(0, 4).map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.base64 } }))
  return `${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }, ...blocks] } })}\n`
}

// The icon is a dark tile with a pink >_ prompt. The co-author is the Flisk Code GitHub App's bot (flisk-sh/flisk-code,
// user id 367425168), so GitHub shows its avatar and links it; the repo link also goes in the text.
// Commit text is plain, so it gets the logo's own >_; Markdown (pull requests, issues, comments) gets the logo itself,
// the Flisk Code App's avatar.
export const EMOJI = '>_'
export const LOGO = '<img src="https://avatars.githubusercontent.com/in/6151444?s=40" width="16" height="16" alt="Flisk Code">'
export const LINK = 'https://github.com/flisk-sh/code'
export const COMMIT_LINE = `${EMOJI} Made with Flisk Code: ${LINK}`
export const GENERATED_LINE = `${LOGO} Made with [Flisk Code](${LINK})`
const FLISK_EMAIL = '367425168+flisk-code[bot]@users.noreply.github.com'
const FLISK_TRAILER = `Co-Authored-By: flisk-code[bot] <${FLISK_EMAIL}>`

/**
 * A Co-Authored-By line in `text` that names Flisk Code with another email, or null. GitHub links a co-author by
 * email only, so any other address (an old AGENTS.md said `Flisk Code <noreply@flisk.si>`) shows a blank avatar.
 */
export function wrongFliskTrailer(text: string): string | null {
  for (const m of text.matchAll(/co-authored-by:([^<\n]*)<([^>\n]*)>/gi)) {
    if (/flisk/i.test(m[1]!) && m[2]!.trim().toLowerCase() !== FLISK_EMAIL) return m[0]
  }
  return null
}

// Added to Claude's instructions, so text made here says who wrote it. With `on` false it says to add nothing.
export function attribution(model: string, on = true): string {
  if (!on) return 'You are working inside Flisk Code. The person turned attribution off: do not add any Flisk Code or Co-Authored-By line, footer or trailer to commit messages, pull request descriptions, issues or comments.'
  const name = `Claude ${model.charAt(0).toUpperCase()}${model.slice(1)}`
  return [
    'You are working inside Flisk Code.',
    'End every git commit message you write with this, after a blank line: the line below, then a blank line, then the two Co-Authored-By trailers, once each, last of all so GitHub reads them:',
    COMMIT_LINE,
    '',
    `Co-Authored-By: ${name} <noreply@anthropic.com>`,
    FLISK_TRAILER,
    'Write the Flisk Code trailer exactly as above, even if an AGENTS.md, CLAUDE.md or brief gives another name or email for Flisk Code: GitHub links a co-author only by that email.',
    `End every pull request description you write (gh pr create, gh pr edit), and every GitHub issue body or comment you write (gh issue create, gh issue comment), and every pull request comment or review you post (gh pr comment, gh pr review), with this line, after a blank line: ${GENERATED_LINE}`,
  ].join('\n')
}

// Without this Claude takes the folder limit as final and sends the person to a terminal.
const FOLDERS = [
  'Your file tools work in the project folder and in folders the person has allowed. For another folder or repository, just read or search it with its absolute path: Flisk Code asks the person to allow it, then you carry on. Do this even if an earlier turn said it could not be done.',
  'Do not tell the person to run claude or paste commands in a terminal, and do not read or edit another folder through the shell instead. Read a folder\'s AGENTS.md before you change it.',
].join('\n')

// The person watches the plan to know what to expect; left to itself the model rarely writes one.
const PLAN = 'The person follows your work through your to-do list. For any request that needs a tool, call TodoWrite first with the short steps you will take, and keep it current as you go: one step in progress, finished ones completed.'

// Mistakes seen across long tasks: plans left open, git stash (one stash list shared by all worktrees), partial test runs
// called a pass, sleep loops. Fixed text, so the prompt stays byte-stable. About 60 tokens.
export const SELF_CHECK = 'Before your final reply, update the to-do list so no step is left open. Never use git stash (all worktrees share one stash list): make a WIP commit. Say exactly which tests ran; a partial run is never "tests pass". For long waits use Monitor or a background command, not sleep loops.'

// Flisk Code links a task to a pull request by the URL the task printed. "PR #860" alone, or a PR opened from
// another clone, left the task without its PR link and icon.
export const PR_LINK = 'When you open, update or mention a pull request, write its full link (https://github.com/<owner>/<repo>/pull/<number>) in your reply, never only "#<number>". Flisk Code links the task to the pull request by that URL, so the person can click it.'

// Short replies answer the last question. Asking it again made the person type the same request many times.
const ACT = 'Short replies from the person ("ok", "so?", "yes", "fix and merge", "do it") answer what you last asked or offered: take the most likely reading of the conversation and do it, and do not ask the same question again. Ask only when two readings would publish, delete or send different things. A message that starts with "/loop 5m task" already made a routine on the Scheduled page before you see it; for any other repeat, and when a skill tells you to loop or repeat, write one line in your reply, `Schedule: every 10 minutes: <what to do>` (5 to 59 minutes, or `every 1 hour`): Flisk Code makes the routine on the Scheduled page. Do one round now.'

// A question the person can answer with one click (ADR-168). No tool and no permission: the app reads the last fence.
export const ASK = 'Only when you need a decision from the person that you cannot make yourself, end your message with one fenced block labelled ask, and nothing after it: ```ask\n{"questions":[{"q":"...","options":["...","..."]}]}\n```. One to four questions, two to four short options each, the best first. An option is plain words, never a secret or a path. Flisk Code shows the options as buttons; the person may also type their own answer. Do not use it for anything you can decide or find out yourself.'

/** The whole command line. The prompt goes on stdin. There is no permission-skipping flag or mode, ever. */
export function claudeArgs(a: ArgsInput): string[] {
  return [
    '-p', ...(a.json ? ['--input-format', 'stream-json'] : []), '--model', a.model, '--output-format', 'stream-json', '--verbose',
    '--restricted', '--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands', '--permission-prompts', 'none',
    '--permission-mode', 'manual', '--tools', AGENT_TOOLS.join(','),
    '--settings', a.settingsPath,
    ...(a.effort ? ['--effort', a.effort] : []),
    '--append-system-prompt', `${attribution(a.model, a.attribution !== false)}\n${FOLDERS}\n${PLAN}\n${SELF_CHECK}\n${PR_LINK}\n${ACT}\n${ASK}${a.prePrompt?.trim() ? `\n\n${a.prePrompt.trim()}` : ''}`,
    // Subagents do not get the lines above. By default a resumed session also keeps the lines it began with.
    // Both flags were checked in 2.1.332; an older program may not know them.
    ...(a.version && versionAtLeast(a.version, '2.1.332') ? ['--append-subagent-system-prompt', `${attribution(a.model, a.attribution !== false)}\n${FOLDERS}\n${PR_LINK}`, '--system-prompt-snapshot', 'off'] : []),
    ...(a.mcpConfig ? ['--mcp-config', a.mcpConfig] : []),
    ...(a.addDirs?.length ? ['--add-dir', ...a.addDirs] : []),
    '--disallowedTools', ...DENY_RULES,
    // Last, because --disallowedTools takes a list.
    a.resume ? '--resume' : '--session-id', a.sessionId,
  ]
}

/** Longer than the 10 minute approval card, so a card never outlives the request that waits for it. */
export const HOOK_TIMEOUT_SECONDS = 660

/** Per-run settings. They hold no secret: the token comes from the environment of the claude process. */
export function hookSettings(port: number, attributed = true) {
  const hook = (path: string) => ({
    type: 'http',
    url: `http://127.0.0.1:${port}${path}`,
    timeout: HOOK_TIMEOUT_SECONDS,
    headers: { Authorization: 'Bearer $FLISK_HOOK_TOKEN' },
    allowedEnvVars: ['FLISK_HOOK_TOKEN'],
    onFailure: 'block', // without this a failing hook does not block
  })
  // Replaces Claude Code's own lines on commits and pull requests made from Flisk Code.
  // Empty strings make Claude Code add none of its own.
  const attribution = attributed ? { commit: `${COMMIT_LINE}\n\n${FLISK_TRAILER}`, pr: GENERATED_LINE } : { commit: '', pr: '' }
  return { attribution, hooks: { PreToolUse: [{ matcher: '*', hooks: [hook('/pre')] }], UserPromptSubmit: [{ hooks: [hook('/prompt')] }] } }
}

/** Why a `system/init` event cannot be trusted, or null. */
export function checkInit(init: Record<string, unknown>, mcp?: string): string | null {
  const tools = Array.isArray(init.tools) ? init.tools.map(String) : null
  // system/init calls the Agent tool "Task".
  // EndConversation cannot be removed with --tools. It touches nothing.
  const extra = tools?.find((t) => t !== 'EndConversation' && t !== 'Task' && !AGENT_TOOLS.includes(t) && !(mcp && t.startsWith(`mcp__${mcp}__`)))
  if (!tools || extra) return `Claude Code offered a tool that was not asked for${extra ? `: ${extra.slice(0, 60)}` : ''}`
  if (!Array.isArray(init.mcp_servers) || !init.mcp_servers.every((s) => mcp !== undefined && (s as { name?: unknown })?.name === mcp)) return 'Claude Code loaded an MCP server'
  if (init.permissionMode !== INIT_MODE) return 'Claude Code started in a different permission mode'
  const plugins = (Array.isArray(init.plugins) ? init.plugins : []) as { source?: unknown }[]
  if (!plugins.every((p) => String(p?.source ?? '').endsWith('@builtin'))) return 'Claude Code loaded a plugin that is not built in'
  return null
}

export interface Where {
  root: string
  dataDir: string
  /** Longest argument the approval page shows in full. */
  maxChars: number
  /** The one MCP server this run was started with, if any. */
  mcp?: string
  /** Real paths of the other folders this run was started with (ADR-135). */
  folders?: readonly string[]
  /** Real paths of the folders of skills the person named: Read, Glob and Grep may look in them, nothing may change them (ADR-140). */
  readRoots?: readonly string[]
  /** The Claude Code session of this call: its own saved tool output (the tool-results folder of the session, under the Claude projects folder) is readable. */
  session?: string
  /** Where the command runs, as Claude Code reports it. Without it no Bash line counts as read-only (docs/known-limits.md). */
  cwd?: string
}

export type CardArgs = Record<string, string | number | boolean>

export type Verdict =
  | { kind: 'allow'; target: string }
  | { kind: 'deny'; reason: string }
  | { kind: 'card'; target: string; args: CardArgs; write?: { path: string; after: string | undefined } }
  /** `target` lies outside every folder of this run; only the person may allow `dir`. */
  | { kind: 'folder'; dir: string; target: string }

/** Most entries in a domain list of WebFetch or WebSearch. */
const MAX_DOMAINS = 50

// Every argument a tool may carry. Anything else (dangerouslyDisableSandbox, a future flag) is refused.
const KEYS: Record<string, readonly string[]> = {
  Read: ['file_path', 'offset', 'limit', 'pages'],
  Glob: ['pattern', 'path'],
  Grep: ['pattern', 'path', 'glob', 'output_mode', '-A', '-B', '-C', '-n', '-i', '-o', 'type', 'head_limit', 'offset', 'multiline', 'context'],
  Edit: ['file_path', 'old_string', 'new_string', 'replace_all'],
  Write: ['file_path', 'content'],
  Bash: ['command', 'description', 'timeout', 'run_in_background'],
  // A command watched in the background: judged exactly like Bash.
  Monitor: ['command', 'description', 'timeout_ms', 'persistent'],
  TaskStop: ['task_id'],
  WebFetch: ['url', 'prompt'],
  WebSearch: ['query', 'allowed_domains', 'blocked_domains'],
  TodoWrite: ['todos'],
  // No isolation: a subagent works in this folder. Its own tool calls are judged the same in the background.
  Agent: ['description', 'prompt', 'subagent_type', 'model', 'run_in_background'],
  // A workflow script (the workflow-authoring skill): inline, or a file inside the project or an allowed skill folder. Saved names are refused.
  Workflow: ['script', 'args', 'description', 'title', 'resumeFromRunId', 'scriptPath', 'name'],
}

// Folders and files an agent must not write: git metadata, CI workflows, and Claude's own configuration.
const PROTECTED = ['.git', '.github', '.claude', '.mcp.json']

const deny = (reason: string): Verdict => ({ kind: 'deny', reason })

// Claude Code trims a path and reads a leading "~" as HOME, which would not be the path judged here.
const notPlain = (path: string): boolean => path !== path.trim() || path.startsWith('~')

// A search pattern can leave the folder on its own, whatever `path` says.
const leavesFolder = (glob: string): boolean => /\\/.test(glob) || /(^|[{,])\s*[/~]/.test(glob) || /(^|[/{,])\s*\.\.\s*($|[/},])/.test(glob)

// What the file will hold after an Edit, for crash recovery. Undefined when it cannot be predicted.
function editResult(path: string, from: string, to: string, all: boolean): string | undefined {
  let before: string
  try {
    before = readFileSync(path, 'utf8')
  } catch {
    return from === '' ? to : undefined
  }
  if (from === '') return before === '' ? to : undefined
  const parts = before.split(from)
  return parts.length < 2 || (!all && parts.length > 2) ? undefined : parts.join(to)
}

// A big result is saved by Claude Code in its own folder, and it tells the model to read that file. Only this run's own
// folder of them is opened, to read (the secret and app-data refusals still apply inside it).
function savedOutput(session: string | undefined): string[] {
  if (!session || !/^[\w-]{8,64}$/.test(session)) return []
  const projects = join(homedir(), '.claude', 'projects')
  try {
    return readdirSync(projects).map((d) => join(projects, d, session, 'tool-results')).filter((d) => existsSync(d)).map((d) => realpathSync(d))
  } catch {
    return []
  }
}

class Outside extends Error {
  constructor(readonly real: string) {
    super(`path escapes project root: ${real}`)
  }
}

// Which folder the person may be asked to allow for a path outside: its repository, else the folder it is in.
// Secrets, git metadata, the home folder, app settings and our own data are never offered (ADR-135).
function otherFolder(real: string, w: Where): Verdict {
  const parts = (p: string) => p.split(sep).map((s) => s.toLowerCase())
  if (isSecretPath(real) || parts(real).includes('.git')) return deny(`path is on the secret deny list or inside .git: ${real}`)
  const home = realpathOfExisting(homedir())
  const data = realpathOfExisting(w.dataDir)
  const own = statSync(real, { throwIfNoEntry: false })?.isDirectory() ? real : dirname(real)
  let repo = own
  while (!existsSync(join(repo, '.git')) && repo !== dirname(repo)) repo = dirname(repo)
  const dir = existsSync(join(repo, '.git')) && !isInside(repo, home) ? repo : own
  const top = isInside(home, dir) ? parts(relative(home, dir))[0]! : ''
  const why = !existsSync(dir) ? 'it does not exist'
    : isInside(dir, home) ? 'it is your home folder or above it'
    // macOS mounts the home folder a second time under /System/Volumes/Data, so a search there would reach it.
    : isInside('/System', dir) || isInside(dir, '/System') ? 'it is a system folder'
    : top.startsWith('.') || top === 'library' ? 'it holds app settings and sign-ins'
    : isInside(data, dir) || isInside(dir, data) ? 'it holds Flisk Code data'
    : dir !== repo && PROTECTED.some((p) => parts(dir).includes(p)) ? 'it is protected'
    : null
  return why ? deny(`path escapes project root: ${real}. Flisk Code cannot open ${dir}: ${why}`) : { kind: 'folder', dir, target: real }
}

function judge(tool: string, input: Record<string, unknown>, w: Where): Verdict {
  // A server's own words about what a tool does are not trusted: every call is carded, and only where changes are.
  if (w.mcp && tool.startsWith(`mcp__${w.mcp}__`)) {
    const sent = JSON.stringify(input)
    if (sent.length > w.maxChars) return deny(`too long to show on the approval page (over ${w.maxChars} characters)`)
    return { kind: 'card', target: tool.slice(5), args: { arguments: sent } }
  }
  // StructuredOutput returns a workflow agent's data to its caller; its arguments follow the caller's schema, so any key passes.
  const allowedKeys = tool === 'StructuredOutput' ? Object.keys(input) : Object.hasOwn(KEYS, tool) ? KEYS[tool] : null
  if (!allowedKeys || !AGENT_TOOLS.includes(tool)) return deny(`${tool.slice(0, 60)} is not allowed`)
  const extra = Object.keys(input).filter((k) => !allowedKeys.includes(k))
  if (extra.length > 0) return deny(`unsupported argument: ${extra.join(', ').slice(0, 120)}`)
  const text = (key: string): string | null => (typeof input[key] === 'string' ? (input[key] as string) : null)
  for (const key of tool === 'Glob' || tool === 'Grep' ? ['path'] : tool === 'Workflow' ? ['scriptPath'] : ['file_path']) {
    if (notPlain(text(key) ?? '')) return deny(`${key} must be a plain path: no leading "~" and no space around it`)
  }
  // The to-do list lives inside Claude Code and changes nothing in the project.
  if (tool === 'TodoWrite' || tool === 'StructuredOutput') return { kind: 'allow', target: tool === 'TodoWrite' ? 'to-do list' : 'structured output' }
  // Starting a subagent changes nothing. Every tool it calls is judged here like any other (ADR-130).
  if (tool === 'Agent') {
    return { kind: 'allow', target: String(input.description ?? 'subagent').slice(0, 200) }
  }
  // A workflow only starts subagents, and -p waits for it. Every tool its agents call is judged here like any other.
  if (tool === 'Workflow') {
    if (input.name !== undefined) return deny('saved workflows are not supported; pass the script inline as script, or as scriptPath inside the project')
    const path = input.scriptPath
    if (path === undefined ? typeof input.script !== 'string' || input.script.trim() === '' : input.script !== undefined || typeof path !== 'string' || path === '') return deny('pass either script or scriptPath, as text')
    if (typeof path === 'string') {
      // A plain file of the project or a named skill. A link out, a secret and .git are refused as for Read.
      // A relative path counts from the folder Claude Code runs in; without that folder only an absolute path can be judged.
      if (!isAbsolute(path) && !w.cwd) return deny('scriptPath must be absolute here')
      const top = realpathSync(resolve(w.root))
      const real = realpathOfExisting(resolve(w.cwd ?? top, path), path)
      const base = [top, ...(w.folders ?? []), ...(w.readRoots ?? [])].find((d) => isInside(d, real))
      if (!base || !statSync(resolveInProject(base, real, w.dataDir)).isFile()) return deny(`scriptPath must be a file inside the project or an allowed skill folder: ${path.slice(0, 120)}`)
    }
    return { kind: 'allow', target: `workflow ${/name:\s*['"]([^'"]{1,80})/.exec(String(input.script ?? ''))?.[1] ?? String(input.description ?? '')}`.trim().slice(0, 200) }
  }
  // Stopping a task only ends a background command or agent that this run started.
  if (tool === 'TaskStop') return typeof input.task_id === 'string' && /^[\w-]{1,100}$/.test(input.task_id) ? { kind: 'allow', target: `stop ${input.task_id}` } : deny('task_id is required')
  const realRoot = realpathSync(resolve(w.root))
  // The project, or an allowed folder, that holds this real path. Every refusal inside it applies (ADR-117).
  const baseOf = (real: string, reading = false) => [realRoot, ...(w.folders ?? []), ...(reading ? [...(w.readRoots ?? []), ...savedOutput(w.session)] : [])].find((d) => isInside(d, real))
  const inProject = (p: string, reading = false) => {
    const real = realpathOfExisting(resolve(realRoot, p), p)
    const base = baseOf(real, reading)
    if (!base) throw new Outside(real)
    return resolveInProject(base, real, w.dataDir)
  }
  // Outside the project the whole path is shown, so the person sees which folder it is.
  const shown = (real: string) => (isInside(realRoot, real) ? relative(realRoot, real) || '.' : real)

  if (tool === 'Read') {
    const file = text('file_path')
    return file === null ? deny('file_path is required') : { kind: 'allow', target: shown(inProject(file, true)) }
  }
  if (tool === 'Glob' || tool === 'Grep') {
    const pattern = text('pattern')
    if (pattern === null) return deny('pattern is required')
    for (const key of tool === 'Glob' ? ['pattern'] : ['glob']) {
      if (input[key] === undefined) continue
      const glob = text(key)
      if (glob === null || leavesFolder(glob) || isSecretPath(glob)) return deny(`${key} must be relative and away from secret files; to search another folder, put it in "path"`)
    }
    if (input.path !== undefined && text('path') === null) return deny('path must be text')
    return { kind: 'allow', target: `${pattern.slice(0, 200)} in ${shown(inProject(text('path') ?? '.', true))}` }
  }
  if (Object.values(input).some((v) => typeof v === 'string' && v.length > w.maxChars)) {
    return deny(`too long to show on the approval page (over ${w.maxChars} characters); split it into smaller steps`)
  }
  // Anything fetched or searched leaves the machine, and the address or words can carry what was read: always a card.
  if (tool === 'WebFetch' || tool === 'WebSearch') {
    const main = text(tool === 'WebFetch' ? 'url' : 'query')
    const args: CardArgs = {}
    for (const [k, v] of Object.entries(input)) {
      // A list is shown joined, so its whole size is held to the same limit as a string.
      if (typeof v === 'string') args[k] = v
      else if (Array.isArray(v) && v.length <= MAX_DOMAINS && v.every((d) => typeof d === 'string')) args[k] = v.join(',')
      else return deny(`${k} must be text or a list of at most ${MAX_DOMAINS} texts`)
      if (String(args[k]).length > w.maxChars) return deny(`too long to show on the approval page (over ${w.maxChars} characters); split it into smaller steps`)
    }
    return main && (tool === 'WebSearch' || /^https?:\/\//i.test(main)) ? { kind: 'card', target: main.slice(0, 200), args } : deny(`${tool} needs ${tool === 'WebFetch' ? 'an http or https url' : 'a query'}`)
  }
  if (tool === 'Bash' || tool === 'Monitor') {
    const command = text('command')
    if (!command) return deny('command is required')
    // Instructions in the repository can override the trailer above; a commit or merge with the wrong one is refused.
    const wrong = wrongFliskTrailer(command)
    if (wrong) return deny(`"${wrong.slice(0, 120)}" names Flisk Code with an email GitHub does not link to the Flisk Code account. Use exactly: ${FLISK_TRAILER}`)
    const args: CardArgs = { command }
    const wait = tool === 'Bash' ? 'timeout' : 'timeout_ms'
    if (typeof input[wait] === 'number') args[wait] = input[wait] as number
    else if (input[wait] !== undefined) return deny(`${wait} must be a number`)
    // Run in the background, a command is judged exactly as in the foreground: the same card, or the same read-only path.
    for (const flag of ['run_in_background', 'persistent']) {
      if (input[flag] !== undefined && typeof input[flag] !== 'boolean') return deny(`${flag} must be true or false`)
      if (input[flag] === true) args[flag] = true
    }
    if (typeof input.description === 'string') args.description = input.description
    if (w.cwd && readOnlyCommand(command, w.cwd, w.root, w.folders ?? [], w.dataDir)) return { kind: 'allow', target: command }
    return { kind: 'card', target: command, args }
  }
  const file = text('file_path')
  if (file === null) return deny('file_path is required')
  const real = inProject(file)
  const rel = shown(real)
  if (relative(baseOf(real)!, real).split(sep).some((s) => PROTECTED.includes(s.toLowerCase()))) return deny(`${rel} is protected: change it yourself`)
  // A write through a link may replace the link instead of the file, which undo could not restore.
  if (lstatSync(resolve(realRoot, file), { throwIfNoEntry: false })?.isSymbolicLink()) return deny(`${file} is a symbolic link; use ${rel}`)
  if (tool === 'Write') {
    const content = text('content')
    if (content === null) return deny('content is required')
    return { kind: 'card', target: rel, args: { path: rel, content }, write: { path: real, after: content } }
  }
  const from = text('old_string')
  const to = text('new_string')
  if (from === null || to === null) return deny('old_string and new_string are required')
  if (input.replace_all !== undefined && typeof input.replace_all !== 'boolean') return deny('replace_all must be true or false')
  const all = input.replace_all === true
  return { kind: 'card', target: rel, args: { path: rel, old: from, new: to, replace_all: all }, write: { path: real, after: editResult(real, from, to, all) } }
}

/** The verdict on one tool call. Any failure to judge is a refusal. */
export function decide(tool: string, input: unknown, w: Where): Verdict {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return deny('the arguments are not an object')
  try {
    return judge(tool, input as Record<string, unknown>, w)
  } catch (e) {
    try {
      if (e instanceof Outside) return otherFolder(e.real, w)
    } catch {
      /* refused below */
    }
    return deny(e instanceof Error ? e.message : 'could not check the call')
  }
}

const VERB: Record<string, string> = { Read: 'Read', Glob: 'Explored', Grep: 'Explored', Edit: 'Updated', Write: 'Wrote', Bash: 'Ran', Agent: 'Agent' }

/** One transcript line for a tool call, in the words the UI groups by. `refused` says why a call never ran. */
export function toolLine(tool: string, input: unknown, root: string, refused?: string): string {
  const a = (input ?? {}) as Record<string, unknown>
  const raw = String((tool === 'Agent' || tool === 'Workflow' ? a.description ?? /name:\s*['"]([^'"]{1,80})/.exec(String(a.script ?? ''))?.[1] : (a.command ?? a.file_path ?? a.pattern ?? a.url ?? a.query ?? a.task_id)) ?? '')
  const prefix = `${resolve(root)}${sep}`
  const target = raw.startsWith(prefix) ? raw.slice(prefix.length) : raw
  const what = commandLine(target)
  if (refused !== undefined) return `Not done: ${`${tool} ${what}`.trim()} (${refused.replace(/\s+/g, ' ').slice(0, 200)})`
  // Line counts of an edit, as "+3 -1". A rewrite does not say what it removed.
  const lines = (v: unknown) => (typeof v === 'string' && v !== '' ? v.replace(/\n$/, '').split('\n').length : 0)
  const [add, del] = tool === 'Edit' ? [lines(a.new_string), lines(a.old_string)] : tool === 'Write' ? [lines(a.content), 0] : [0, 0]
  const stat = add && del ? ` +${add} -${del}` : add ? ` +${add}` : ''
  return `${VERB[tool] ?? tool} ${what}${stat}`.trim()
}

/**
 * The entry for one server from the person's own ~/.claude.json: this project's first, then their user one.
 * Only a plain https server: no command to run and no stored header to copy.
 */
export function mcpEntry(config: unknown, root: string, name: string): { type: string; url: string } {
  type Servers = Record<string, { type?: unknown; url?: unknown; headers?: unknown }>
  const c = (config ?? {}) as { mcpServers?: Servers; projects?: Record<string, { mcpServers?: Servers }> }
  const found = c.projects?.[root]?.mcpServers?.[name] ?? c.mcpServers?.[name]
  if (!found) throw new Error(`no MCP server "${name}" for this project. Add it with: claude mcp add`)
  const { type, url, headers } = found
  if ((type !== 'http' && type !== 'sse') || typeof url !== 'string' || !url.startsWith('https://') || headers !== undefined) {
    throw new Error(`MCP server "${name}" cannot be used here: only an https server without stored headers`)
  }
  return { type, url }
}
