import { randomBytes } from 'node:crypto'
import { guestChat } from './guest'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { appendDecision, setAsideIn } from '../../packages/core/src/journal'
import { journalBytes } from '../../packages/core/src/undo'
import { apiUrl, chat, explainInference, InferenceError, MAX_TOKENS_CAP, type Msg } from '../../packages/core/src/provider'
import { chatResponses } from '../../packages/core/src/responses'
import { FLISK_TOKEN_BUDGET, tokenBudgetFor, type ChatFn } from '../../packages/core/src/loop'
import { withTextTools } from '../../packages/core/src/text-tools'
import { createFileLog } from './filelog'
import { createChatgptLogin } from './chatgpt-login'
import { createFliskLogin, FLISK_AI_URL } from './flisk-login'
import { createOpencodeLogin } from './opencode-login'
import { createOpenrouterLogin } from './openrouter-login'
import { loadKey, redact, saveKey } from '../../packages/core/src/keystore'
import { redact as redactAll } from '../../packages/core/src/redact'
import { createGoal, start as startGoal } from '../../packages/core/src/goal'
import { guard, type GuardOpts } from './guard'
import { cookieExchange, startApprovals } from './approval'
import { createAgentRuntime } from './agent-runtime'
import { AgentError, createClaudeAgent } from './claude-agent'
import claudeLocal from '../connectors/claude-local.json'
import { createAgentRoutes } from './routes-agent'
import { cleanEnhanced, ENHANCER_SYSTEM, enhancePrompt } from './enhance'
import { createPullRequests, type PullRequest } from './pull-requests'
import { createRoutines, everyText, parseLoop } from './routines'
import { createBabysit, ghView } from './babysit'
import { createCabinet } from './cabinet'
import { createFactory } from './factory/engine'
import { LIMITS } from './factory/gates'
import { exec, factoryTasks, notify } from './factory/host'
import { createUsage, keyAccount } from './usage'
import { HIDDEN_REMOTE, listSkills, loadRemote, REMOTE_SOURCE, wantsRemote } from './skills'
import { startTerminal } from './terminal'
import { agentApi } from './agent-api'
import { serveFile, staticFor } from './static'
import { handleChanges, handleGit } from './routes-git'
import { createAppUpdate, createSelfUpdate, shouldUpdate } from './self-update'
import { createWorktree, isGitRepo, openFolder } from './worktrees'
import { AGENT_NOTE, CLAUDE_MODELS, contextOf, defaultSettings, listCatalog, listModels, loadSettings, prePromptOf, presetOf, PRESETS, saveSettings, tokenCeilings, validateSettings, type Settings } from './provider-settings'

type SentTurn = { id?: string; error?: string; code?: string; detail?: { kind?: string; reason?: string }; ended?: 'ok' | 'halted'; /** The step whose approval card expired unanswered. */ asked?: string; cancelled?: boolean; lastStop?: string }

/** How a turn that Babysit or a routine started really ended. `retry`: nothing was wrong with the work, so ask again later. */
export function turnEnd(sent: { ok: boolean; body: SentTurn }): { error?: string; retry?: boolean; asked?: string } {
  const { body } = sent
  if (!sent.ok) return { error: body.error ?? 'The message was not sent.', retry: body.code === 'busy' || body.code === 'no-key' || body.detail?.kind === 'rate-limit' || body.detail?.reason === 'quota' || body.detail?.kind === 'not-started' }
  const asked = body.asked ? { asked: body.asked } : {}
  if (body.ended !== 'halted') return asked
  if (body.cancelled) return { error: 'You stopped the turn.' }
  if (body.lastStop === 'max_steps') return { ...asked, error: 'The turn paused at its step limit before it was done. Open the task and send "continue" to go on.' }
  return { ...asked, error: `The turn stopped before it was done${body.lastStop ? ` (${body.lastStop})` : ''}.`, retry: body.lastStop === 'limit' }
}

export interface Deps {
  keyPath?: string
  skillsDir?: string | string[]
  dataDir?: string
  baseUrl?: string
  model?: string
  fetch?: typeof fetch
  /** AI logins turned on at launch (--ai-login). Without it, Claude (this computer) is off until the person turns it on. */
  aiLogins?: readonly string[]
  /** --mcp <name>: one of the person's own MCP servers, handed to Claude (this computer) in Co-pilot mode (ADR-128). */
  mcp?: string
  /** Overrides for tests: the program to run, where PATH and HOME come from, and the run time limit. */
  claude?: { bin?: string; env?: Record<string, string | undefined>; timeoutMs?: number; capMs?: number; marginMs?: number; followUpMs?: number; now?: () => number; managedSettings?: string; preflightMs?: number }
  approvalTtlMs?: number
  /** Overrides for tests: the gh program that finds pull requests. */
  gh?: string
  /** Overrides for tests: runs the programs of the self-update. */
  exec?: typeof exec
  /** Project folder the agent may read and write. Defaults to the working directory. */
  projectRoot?: string
  /** Port for the approval origin; 0 picks a free one. */
  approvalPort?: number
  approvalPollMs?: number
  /** Overrides for tests: how often the OpenCode sign-in asks whether the person said yes. */
  signInPollMs?: number
  /** The person's own shell on its own origin (ADR-127). Off by default. */
  terminal?: boolean
  /** Keep threads across restarts (ADR-131). The launcher turns it on. */
  keepThreads?: boolean
  /** Gets the lines that ask for a restart after an update. Default: printed, for the Mac app to read. */
  announce?: (line: string) => void
  /** A key file for one outside program to drive tasks, in Co-pilot only (ADR-153). Off by default. */
  agentApi?: boolean
}

const HEADERS = {
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'self'; script-src 'self'; img-src 'none'; connect-src 'self'; form-action 'none'; base-uri 'none'",
  'cache-control': 'no-store',
}
const json = (v: unknown, status = 200) => Response.json(v, { status, headers: HEADERS })

/** Parsed JSON body if it is an object (not null, an array or a scalar), else null. */
async function jsonObject(req: Request): Promise<Record<string, unknown> | null> {
  const body: unknown = await req.json()
  return body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null
}

const PICK_AGAIN = 'Your provider settings could not be read, so Flisk Code does not know which provider you chose. Pick a model, then send your message again.'

export function start(port = 0, deps: Deps = {}) {
  const dataDir = deps.dataDir ?? join(homedir(), '.flisk-code')
  const keyPath = deps.keyPath ?? join(dataDir, 'key')
  const settingsPath = join(dataDir, 'provider.json')
  // Saved settings (from the app's dialog) win over the launcher defaults and flags.
  // Saved settings win over the launcher defaults and flags for the flisk provider; OpenCode is set only in the dialog.
  let settings: Settings = loadSettings(settingsPath, defaultSettings({ baseUrl: deps.baseUrl, model: deps.model }))
  const activeProvider = () => {
    const preset = presetOf(settings.active) ?? PRESETS[0]
    return { id: preset.id, label: preset.label, plan: preset.plan, keyFile: preset.keyFile, keyPath: keyPathFor(preset.keyFile), ...settings.providers[preset.id] }
  }
  // Each provider's key sits in its own 0600 file next to the flisk key (the flisk key keeps its original name).
  const keyPathFor = (keyFile: string) => (keyFile === 'key' ? keyPath : join(dirname(keyPath), keyFile))
  // Claude (this computer) is off until --ai-login claude, or until the person turns it on and confirms on the
  // approval origin. That choice is remembered in the data folder, which the file tools refuse (ADR-125).
  const byFlag = deps.aiLogins?.includes('claude') === true
  const loginPath = join(dataDir, 'ai-login')
  const remembered = (() => { try { return readFileSync(loginPath, 'utf8').trim() === 'claude' } catch { return false } })()
  const remember = () => {
    try {
      mkdirSync(dataDir, { recursive: true, mode: 0o700 })
      writeFileSync(loginPath, 'claude\n', { mode: 0o600 })
    } catch {
      console.error('could not save the Claude choice; it lasts until Flisk Code is restarted')
    }
  }
  // Autopilot is remembered the same way, so a restart or crash keeps what the person confirmed (ADR-163).
  const autopilotPath = join(dataDir, 'autopilot')
  const autopilotKept = (() => { try { return readFileSync(autopilotPath, 'utf8').trim() === 'on' } catch { return false } })()
  // Only what an earlier launch left on is announced: a confirmation of this launch is no news.
  let announceAutopilot = autopilotKept
  const rememberAutopilot = () => {
    announceAutopilot = false
    try {
      mkdirSync(dataDir, { recursive: true, mode: 0o700 })
      writeFileSync(autopilotPath, 'on\n', { mode: 0o600 })
    } catch {
      console.error('could not save the Autopilot choice; it lasts until Flisk Code is restarted')
    }
  }
  // The sign-in that fills the flisk key file (ADR-170). Its sign-out token sits in its own 0600 file.
  const loginToken = join(dataDir, 'flisk-login')
  const fliskLogin = createFliskLogin({ keyPath, tokenPath: loginToken, fetch: deps.fetch })
  // The person's ChatGPT plan (ADR-182). After the sign-in it is the active provider, on the first model OpenAI lists.
  const chatgptRefresh = join(dataDir, 'chatgpt-refresh')
  const chatgpt = createChatgptLogin({ keyPath: keyPathFor('chatgpt-key'), refreshPath: chatgptRefresh, accountPath: join(dataDir, 'chatgpt-account'), fetch: deps.fetch, log: (line) => filelog.write(line), models: (key) => listModels(settings.providers.chatgpt.baseUrl, key, deps.fetch), onSignedIn: (known) => {
    // Another account may not have the model that was picked before.
    const saved = settings.providers.chatgpt.model
    const model = known.length && !known.includes(saved) ? known[0] : saved
    if (!model) return
    const next = validateSettings({ active: 'chatgpt', providers: { chatgpt: { model } } }, settings)
    if (next.ok) { saveSettings(settingsPath, next.value); settings = next.value }
  } })
  // Continue with OpenCode and with OpenRouter (ADR-190). After the sign-in that provider is the active one.
  const use = (id: 'opencode-go' | 'openrouter', known: string[] = []) => {
    const saved = settings.providers[id].model
    const model = known.length && !known.includes(saved) ? known[0] : saved
    // What the sign-in gave goes to the service's own address, not to one typed in earlier.
    const next = validateSettings({ active: model ? id : undefined, providers: { [id]: { model, baseUrl: presetOf(id)!.baseUrl } } }, settings)
    if (next.ok) { saveSettings(settingsPath, next.value); settings = next.value }
  }
  const opencodeRefresh = join(dataDir, 'opencode-refresh')
  const opencode = createOpencodeLogin({ keyPath: keyPathFor('opencode-key'), refreshPath: opencodeRefresh, accountPath: join(dataDir, 'opencode-account'), fetch: deps.fetch, pollMs: deps.signInPollMs, models: (key) => listModels(presetOf('opencode-go')!.baseUrl, key, deps.fetch), onSignedIn: (known) => use('opencode-go', known) })
  const openrouter = createOpenrouterLogin({ keyPath: keyPathFor('openrouter-key'), fetch: deps.fetch, onSignedIn: () => use('openrouter') })
  const signIns: Record<string, { begin: () => Promise<unknown>; cancel: () => void; state: () => object }> = { '/api/opencode-login': opencode, '/api/openrouter-login': openrouter }
  const onFlisk = () => apiUrl(settings.providers.flisk.baseUrl, '') === apiUrl(FLISK_AI_URL, '')
  // With no key saved, Flisk Inference still answers the first messages (ADR-189).
  const trial = (id: string) => { if (id !== 'flisk' || !onFlisk()) return false; try { return loadKey(keyPathFor(presetOf(id)!.keyFile)) === null } catch { return false } }
  // A provider's key, ready to send, and the usage account it counts for.
  const keyOf = async (preset: { plan?: boolean; keyFile: string }) => (preset.plan ? chatgpt.key() : preset.keyFile === 'opencode-key' ? opencodeKey() : loadKey(keyPathFor(preset.keyFile)))
  // The signed-in OpenCode token is only ever sent to OpenCode. A pasted key goes where the person says.
  const opencodeKey = async () => {
    if (opencode.signedIn() && URL.parse(settings.providers['opencode-go'].baseUrl)?.origin !== 'https://opencode.ai') {
      throw Object.assign(new InferenceError('auth', 'sign-in is for opencode.ai only'), { hint: 'Your OpenCode sign-in works only with opencode.ai. In Settings, set the OpenCode Go base URL back to it, or paste a key for the other address.' })
    }
    return opencode.key()
  }
  const accountOf = (preset: { id?: string; plan?: boolean; label: string }, key: string) => (preset.plan ? chatgpt.usageAccount() : preset.id === 'opencode-go' && opencode.signedIn() ? opencode.usageAccount() : keyAccount(key, preset.label))
  const token = randomBytes(24).toString('hex')
  // Browser sessions (ADR-121 D3). `cookies` is created once the port is known, below; requests arrive only after start() returns.
  const opts: GuardOpts = { port, token, session: (r) => cookies.verify(r) }

  // The approval origin is the only minter of approvals (ADR-105). Its secret leaves this process only in the
  // approvals link (URL fragment): printed by the launcher to the terminal only; no main-origin route serves it.
  const approvalSecret = randomBytes(24).toString('hex')
  const approval = startApprovals({ port: deps.approvalPort ?? 0, secret: approvalSecret, ttlMs: deps.approvalTtlMs, aiLogin: remembered, onAiLogin: remember, autopilot: autopilotKept, onAutopilot: rememberAutopilot, onDecision: (d) => {
    const p = d.payload as { tool?: string; task?: string; args?: unknown; autopilot?: true; aiLogin?: string }
    // The hash names the whole payload; the detail says in short what it was, with saved keys taken out.
    const detail = p.args === undefined ? undefined : redactAll(JSON.stringify(p.args), savedKeys()).slice(0, 500)
    appendDecision(dataDir, 'approval', { approvalId: d.approvalId, payloadSha256: d.payloadSha256, decision: d.decision, tool: p.tool ?? (p.autopilot ? 'turn on Autopilot' : p.aiLogin ? 'turn on Claude (this computer)' : 'unknown'), ...(p.task ? { task: p.task } : {}), ...(d.tokens ? { tokens: d.tokens } : {}), ...(d.always ? { always: true } : {}), ...(detail === undefined ? {} : { detail }) })
    cabinet.decided(d.approvalId, d.decision)
  } })
  // The person's MCP servers from mcps.flisk.si (ADR-188). Only a card on the approval origin turns one on.
  const cabinet = createCabinet({ path: join(dataDir, 'cabinet.json'), fetch: deps.fetch, approvals: approval })
  const claudeOn = () => byFlag || approval.aiLogin.state() === 'on'
  const offered = (p: (typeof PRESETS)[number]) => (p.plan ? settings.chatgptPlan === true : !p.agent || claudeOn())
  const approvalsLink = `${approval.url}/#${approvalSecret}`
  // Token usage per provider, account and model (ADR-145). Every call of a keyed provider is counted here.
  const filelog = createFileLog(dataDir, (line) => savedKeys().reduce((out, k) => redact(out, k), line))
  const usage = createUsage(dataDir)
  const counted = <T extends { model: string; usage?: { input: number; output: number; cached?: number } }>(p: { id: string; label: string; model: string; plan?: boolean }, key: string, r: T): T => {
    const u = r.usage
    usage.record({ provider: p.id, account: accountOf(p, key), model: r.model || p.model, tokens: u ? { input: u.input, output: u.output, cacheRead: u.cached ?? 0, cacheWrite: 0 } : null })
    return r
  }
  // The provider and model a task starts with; it keeps them when the active provider is switched later.
  const pinNow = () => ({ provider: settings.active, model: settings.providers[settings.active].model })
  const chatFor = (pin?: { provider: string; model: string }): ChatFn => withTextTools(async ({ messages, tools, signal, session, onWait }) => {
    const preset = pin ? presetOf(pin.provider) : null
    const p = preset && pin ? { id: preset.id, label: preset.label, plan: preset.plan, keyFile: preset.keyFile, ...settings.providers[preset.id], model: pin.model || settings.providers[preset.id].model } : activeProvider()
    const key = await keyOf(p)
    if (!key && p.plan) throw new InferenceError('auth', 'not signed in', undefined, 'signin')
    if (!key && trial(p.id)) return guestChat({ baseUrl: p.baseUrl, messages, fetch: deps.fetch, signal })
    if (!key) throw Object.assign(new Error('no key'), { code: 'no-key' })
    if (!p.model) throw new InferenceError('client', 'no model chosen', undefined, 'no-model')
    return counted(p, key, await (p.plan ? chatResponses : chat)({ baseUrl: p.baseUrl, key, model: p.model, messages, tools, fetch: deps.fetch, maxTokens: MAX_TOKENS_CAP, timeoutMs: 180_000, signal, session, onWait }))
  })
  const chatFn = chatFor()
  const asked = new Set<string>() // providers whose model list was read for its context windows
  // Claude (this computer) is not a chat backend: the person's own claude runs the whole turn (ADR-125).
  let started: ReturnType<typeof createClaudeAgent> | undefined
  let lastRefresh = 0
  let canRefresh = false
  const claude = () => (started ??= createClaudeAgent({
    definition: claudeLocal,
    mcp: deps.mcp,
    root: deps.projectRoot ?? process.cwd(),
    dataDir,
    env: deps.claude?.env ?? process.env,
    bin: deps.claude?.bin,
    timeoutMs: deps.claude?.timeoutMs,
    capMs: deps.claude?.capMs,
    marginMs: deps.claude?.marginMs, followUpMs: deps.claude?.followUpMs,
    now: deps.claude?.now,
    managedSettings: deps.claude?.managedSettings,
    preflightMs: deps.claude?.preflightMs,
    knownKeys: () => savedKeys(),
    usage,
    attribution: () => settings.attribution,
    prePrompt: () => prePromptOf(settings),
  }))
  // The project's own skills first, then the person's; ADR-129 only reads SKILL.md text from either.
  const skillsDir = deps.skillsDir ?? [join(deps.projectRoot ?? process.cwd(), '.claude', 'skills'), join(homedir(), '.claude', 'skills')]
  // Every provider's key file, so no saved key is written out or shown.
  const keyPaths = [...new Set([keyPath, loginToken, chatgptRefresh, opencodeRefresh, ...PRESETS.filter((p) => !p.agent).map((p) => keyPathFor(p.keyFile))])]
  const savedKeys = (): string[] => [...keyPaths, ...cabinet.secretFiles()].flatMap((path) => {
    try { return loadKey(path) || [] } catch { return [] }
  })
  const runtime = createAgentRuntime({
    keyPath,
    get moreKeyPaths() { return [...keyPaths.slice(1), ...cabinet.secretFiles()] },
    chat: chatFn,
    root: deps.projectRoot ?? process.cwd(),
    gh: deps.gh,
    dataDir,
    approvals: approval,
    cabinet,
    skillsDir,
    keepThreads: deps.keepThreads,
    approvalTtlMs: deps.approvalTtlMs,
    pollMs: deps.approvalPollMs,
    unattended: (task, call) => factory.allows(task, call),
    pinNow,
    chatFor,
    prePrompt: () => prePromptOf(settings),
    ceilings: () => tokenCeilings(settings),
    allowEnv: () => settings.allowEnv ?? [],
    tokenBudget: (pin) => {
      const id = pin?.provider ?? settings.active
      const p = settings.providers[id]
      const most = settings.historyTokens || Infinity
      if (id === 'flisk' || !p) return tokenBudgetFor(undefined, Math.min(most, FLISK_TOKEN_BUDGET))
      const context = contextOf(p.baseUrl, pin?.model || p.model)
      const preset = presetOf(id)
      if (!context && preset && !preset.agent && !asked.has(p.baseUrl)) {
        // Read once in the background: this turn uses the default, the next one what the list says.
        asked.add(p.baseUrl)
        void keyOf(preset).then((key) => (key ? listModels(p.baseUrl, key, deps.fetch) : Promise.reject(new Error('no key')))).catch(() => asked.delete(p.baseUrl)) // asked again by the next turn
      }
      return tokenBudgetFor(context, Number.isFinite(most) ? most : 0)
    },
    blocked: (pin) => {
      if (settings.unconfirmed) return PICK_AGAIN
      // A key file others can read is refused by the store; its message says how to fix it.
      const preset = presetOf(pin?.provider ?? settings.active)
      try { if (preset && !preset.agent) loadKey(keyPathFor(preset.keyFile)) } catch (e) { return (e as Error).message }
    },
    external: (pin) => {
      if ((pin?.provider ?? settings.active) !== 'claude-local') return null
      const model = pin?.model || settings.providers['claude-local'].model
      // No silent fallback to another provider (ADR-120): a saved choice that is turned off says so.
      if (!claudeOn()) return () => Promise.reject(new AgentError('Claude (this computer) is turned off. Turn it on in the model picker, or choose another model.'))
      return (turn) => claude().run(model, turn)
    },
  })
  const tell = deps.keepThreads ? (text: string) => { if (settings.notify !== false) notify(text) } : undefined
  const agent = createAgentRoutes({
    schedule: (text) => { const l = parseLoop(`/loop ${text}`, Date.now()); if (l && !('refused' in l)) routines.ensure(l.prompt, l.schedule) },
    // /loop <interval> <task> makes a routine on the Scheduled page; the model is told, and does the task once.
    loop: (content) => {
      const looped = parseLoop(content, Date.now())
      if (!looped || 'refused' in looped) return looped
      const made = routines.ensure(looped.prompt, looped.schedule, true)
      const every = everyText(looped.schedule)
      const about = !made ? 'but Flisk Code could not make the routine (the Scheduled page is full or cannot be saved). Say so in one line, then do the task once.'
        : `${made.created ? `Flisk Code made a routine "${made.name}" that starts a new task ${every}, while the app is open.` : `the routine "${made.name}" for it already exists, so no second one was made; it now runs ${every}.`} It is on the Scheduled page. ${looped.raised ? 'Routines cannot run more often than every 5 minutes, so tell them it is every 5 minutes instead of what they asked. ' : ''}Do the task once now, then say in one line that it repeats from Scheduled and that they can pause or delete it there.`
      return { note: `The person typed "${content.trim()}", ${about}\n\nTask: ${looped.prompt}`, undo: () => made?.undo?.() }
    },
    openSession: runtime.openSession,
    restore: runtime.restore,
    fork: runtime.fork,
    goal: { createGoal, start: startGoal },
    undo: runtime.undo,
    approvals: { status: approval.status },
    autopilot: { state: approval.autopilot, request: approval.requestAutopilot, withdraw: () => { rmSync(autopilotPath, { force: true }); announceAutopilot = false; approval.withdrawAutopilot() } },
    decision: (type, payload) => appendDecision(dataDir, type, payload),
    journalDir: dataDir,
    knownKeys: () => savedKeys(),
    projectRoot: deps.projectRoot ?? process.cwd(),
    runTurn: runtime.runTurn,
    newWorktree: isGitRepo(deps.projectRoot ?? process.cwd()) ? (title) => createWorktree(deps.projectRoot ?? process.cwd(), dataDir, title) : undefined,
    openFolder,
    pullRequests: createPullRequests({ repo: deps.projectRoot ?? process.cwd(), gh: deps.gh }).for,
    // Claude on this computer answers through its own program: no tools, no session.
    enhance: async (text) => (settings.unconfirmed ? Promise.reject(new AgentError(PICK_AGAIN)) : settings.active === 'claude-local' ? cleanEnhanced(await claude().enhance(text, ENHANCER_SYSTEM)) : enhancePrompt(chatFn, text)),
    notify: tell && { tell },
    log: (line) => {
      const clean = savedKeys().reduce((out, k) => redact(out, k), line)
      console.error(clean)
      filelog.write(clean)
    },
  })

  // A routine starts a normal task through the same routes the page uses, always in Co-pilot (ADR-144).
  const ask = async (method: string, path: string, body: unknown) => {
    const res = (await agent(new Request(`http://127.0.0.1${path}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })))!
    return { ok: res.ok, body: (await res.json().catch(() => ({}))) as SentTurn }
  }
  // Babysit PRs (ADR-156) checks on the routines timer, under its process lock, and starts its fix turns through the same routes.
  const taskOf = async (id: string) => ((await ask('GET', '/api/tasks')).body as { tasks?: { id: string; canStop?: boolean; pullRequests?: PullRequest[] }[] }).tasks?.find((t) => t.id === id)
  const babysit = createBabysit({
    dataDir,
    projectRoot: deps.projectRoot ?? process.cwd(),
    prsOf: async (task) => {
      const t = await taskOf(task)
      return t ? t.pullRequests ?? [] : null
    },
    view: (url) => ghView(url, deps.gh, deps.projectRoot ?? process.cwd()),
    asked: async (task) => ((await ask('GET', `/api/tasks/${task}`, undefined)).body as SentTurn).asked,
    fix: async (w, message) => {
      if ((await taskOf(w.task))?.canStop) return { retry: true }
      // The task's own mode decides: Autopilot if the owner chose it in this launch, else every change waits for a card.
      // The turn can run for a long time; its end is the watch's next check, not a wait here.
      return { done: ask('POST', `/api/tasks/${w.task}/messages`, { content: message }).then(turnEnd) }
    },
  })
  // Factory (ADR-158) runs on the same timer. Its turns are read with turnEnd, like every turn the server starts.
  const factory = createFactory({
    dataDir,
    projectRoot: deps.projectRoot ?? process.cwd(),
    exec,
    approve: approval,
    notify: tell,
    env: process.env,
    autoStart: () => settings.factoryAutoStart !== false,
    tokenCap: () => settings.factoryTokens,
    defaultMode: () => (settings.factoryMode === 'co' ? 'co' : 'auto'),
    tasks: factoryTasks(ask, async (task, content, images) => {
      if ((await taskOf(task))?.canStop) return { retry: true, error: 'the task is busy' }
      return ask('POST', `/api/tasks/${task}/messages`, images?.length ? { content, images } : { content }).then(turnEnd)
    }),
  })
  // Self-update: with nothing working, rebuild from a newer main and ask the Mac app (which reads this line) to relaunch.
  const selfRoot = join(import.meta.dir, '..', '..')
  // Factory answers its own routes: ask() reaches only the task routes.
  const runs = async () => ((await (await factory.handle(new Request('http://127.0.0.1/api/factory')))!.json()) as { runs: { state: string }[] }).runs
  const working = async () => (((await ask('GET', '/api/tasks', undefined)).body as { tasks?: { canStop?: boolean }[] }).tasks ?? []).some((t) => t.canStop)
  const update = { exec: deps.exec ?? exec, fetch: deps.fetch, enabled: () => settings.autoUpdate !== false, announce: deps.announce ?? ((line: string) => console.log(line)) }
  const selfUpdate = createSelfUpdate({ ...update, repo: selfRoot, runs, working })
  // The finished Mac app says where it is and which version it has. A checkout does not: it rebuilds from main instead.
  const [bundle, version] = [process.env.FLISK_APP_BUNDLE, process.env.FLISK_APP_VERSION]
  const appUpdate = bundle && version && deps.keepThreads
    ? createAppUpdate({ ...update, bundle, current: version, folder: join(dataDir, 'update'), idle: async () => shouldUpdate({ enabled: true, newer: true, runs: await runs(), working: await working() }) })
    : null
  let updateTicks = 0
  const routines = createRoutines({
    dataDir,
    timer: deps.keepThreads === true,
    onTick: () => { void babysit.tick(); void factory.tick(); void appUpdate?.tick().catch(() => {}); if (deps.keepThreads && updateTicks++ % 10 === 0) void selfUpdate.tick().catch(() => {}) },
    projectRoot: deps.projectRoot ?? process.cwd(),
    waiting: async () => new Set((((await ask('GET', '/api/tasks', undefined)).body as { tasks?: { id: string; waiting?: boolean }[] }).tasks ?? []).filter((t) => t.waiting).map((t) => t.id)),
    fire: async (r) => {
      const made = await ask('POST', '/api/tasks', { goal: { text: r.prompt, budget: { unit: 'steps', ceiling: 50 } }, mode: 'ask' })
      if (!made.ok || !made.body.id) return { error: made.body.error ?? 'The task could not be created.' }
      const id = made.body.id
      await ask('POST', `/api/tasks/${id}`, { title: `${r.name} (scheduled)`.slice(0, 200) })
      // The turn can run for a long time and wait for approvals; its end is not this routine's business.
      const done = ask('POST', `/api/tasks/${id}/messages`, { content: r.prompt }).then(turnEnd).then((end) => {
        if (!end.error) return {}
        const m = `scheduled routine ${r.id}: its task did not run: ${end.error}`
        console.error(m)
        filelog.write(m)
        return { error: end.error }
      })
      return { task: id, done }
    },
  })

  const terminal = deps.terminal
    ? startTerminal({ secret: randomBytes(24).toString('hex'), cwd: deps.projectRoot ?? process.cwd(), chatPort: () => opts.port })
    : null
  // The chat page may frame the terminal origin and nothing else new.
  const pageHeaders = terminal ? { ...HEADERS, 'content-security-policy': `${HEADERS['content-security-policy']}; frame-src ${terminal.url}` } : HEADERS

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port,
    async fetch(req, srv) {
      const { pathname } = new URL(req.url)
      const pub = await staticFor(req, pathname, opts.port, pageHeaders)
      if (pub) return pub
      // One-time launch token -> HttpOnly SameSite=Strict cookie. Host and Origin are checked inside exchange().
      if (pathname === '/session' && req.method === 'POST') return cookies.exchange(req)
      const driven = api?.check(req, pathname) ?? null
      if (driven instanceof Response) return driven
      const denied = driven ? null : guard(req, opts)
      if (denied) return denied
      if (driven && req.method === 'POST') req = await api!.copilot(req)
      // While a Factory run works with a task, only the app writes to it (ADR-158).
      const to = req.method === 'POST' ? /^\/api\/tasks\/([\w-]+)\/messages$/.exec(pathname)?.[1] : undefined
      const gone = req.method === 'POST' ? factory.ended(/^\/api\/tasks\/([\w-]+)\/(?:messages|mode)$/.exec(pathname)?.[1] ?? '') : null
      if (gone) return json({ error: gone }, 409)
      if (to && factory.holds(to, !!driven)) return json({ error: factory.refusal(to, !!driven) ?? 'This task belongs to a running Factory run. Pause or stop the run first.' }, 409)
      // A turn waits for approval cards and a long run: Bun would close the quiet request after seconds.
      if (req.method === 'POST' && pathname.endsWith('/messages')) {
        srv.timeout(req, 0)
        // A remote skill has to be in memory before the message is appended (ADR-129).
        const sent = await req.clone().json().catch(() => null) as { content?: unknown } | null
        if (typeof sent?.content === 'string' && wantsRemote(sent.content, skillsDir)) await loadRemote(deps.fetch)
      }
      const routed = await agent(req)
      if (routed) return routed
      const scheduled = (await routines.handle(req)) ?? (await babysit.handle(req)) ?? (await factory.handle(req))
      if (scheduled) return scheduled
      if (pathname === '/api/usage/refresh' && req.method === 'POST') {
        // Only when the person turned Claude (this computer) on; at most one a minute: each starts claude twice, none a turn.
        // `canRefresh` is false when claude is off, missing, or its text was not readable: then only a turn updates the numbers.
        if (claudeOn() && Date.now() - lastRefresh > 60_000) { lastRefresh = Date.now(); canRefresh = await claude().refreshLimits().catch(() => false) }
        return json({ ...usage.report('today'), canRefresh: claudeOn() && canRefresh })
      }
      const used = await usage.handle(req, () => PRESETS.filter((x) => !x.agent).flatMap((x) => { try { const k = loadKey(keyPathFor(x.keyFile)); return k ? [accountOf(x, k).id] : [] } catch { return [] } }))
      // The page also shows what the undo history takes on disk (ADR-178).
      if (used?.ok && pathname === '/api/usage' && req.method === 'GET') return json({ ...((await used.json()) as object), undoBytes: journalBytes(dataDir) })
      if (used) return used
      try {
        if (pathname === '/api/skills' && req.method === 'GET') {
          const own = listSkills(skillsDir).map((s) => ({ ...s, source: 'local' }))
          const names = new Set(own.map((s) => s.name))
          const far = (await loadRemote(deps.fetch)).filter((s) => !names.has(s.name) && !HIDDEN_REMOTE.has(s.name))
          return json({ skills: [...own, ...far.map((s) => ({ name: s.name, description: s.description, source: REMOTE_SOURCE }))] })
        }
        if (pathname === '/api/status' && req.method === 'GET') {
          const a = activeProvider()
          const providers = PRESETS.filter((p) => !p.plan || offered(p)).map((preset) => ({
            id: preset.id,
            label: preset.label,
            baseUrl: settings.providers[preset.id].baseUrl,
            model: settings.providers[preset.id].model,
            // For Claude (this computer) this means the program was found. Its login is its own business.
            hasKey: preset.agent ? claude().installed() : (() => { try { return loadKey(keyPathFor(preset.keyFile)) !== null } catch { return false } })(),
            ...(preset.id === 'flisk' && onFlisk() ? { signIn: true, signedIn: fliskLogin.signedIn() } : {}),
            ...(preset.plan ? { plan: true } : {}),
            ...(preset.id === 'opencode-go' ? { signIn: true, signedIn: opencode.signedIn() } : {}),
            ...(preset.id === 'openrouter' ? { signIn: true, signedIn: (() => { try { return loadKey(keyPathFor(preset.keyFile)) !== null } catch { return false } })() } : {}),
            ...(preset.agent ? { agent: true, note: AGENT_NOTE, models: CLAUDE_MODELS, ...(claudeOn() ? { canTurnOff: !byFlag } : { off: true, pending: approval.aiLogin.state() === 'pending' }) } : {}),
          }))
          let keyProblem = ''
          const damaged = setAsideIn(dataDir)
          // A key that is refused is there: the page says what is wrong instead of asking for a new one.
          const hasKey = (() => { try { return presetOf(a.id)?.agent ? true : loadKey(a.keyPath) !== null } catch (e) { keyProblem = (e as Error).message; return true } })()
          return json({ hasKey: hasKey || trial(a.id), ...(trial(a.id) ? { trial: true } : {}), ...(keyProblem ? { keyProblem } : {}), ...(settings.unconfirmed ? { unconfirmed: PICK_AGAIN } : {}), ...(damaged.length ? { setAside: damaged } : {}), active: a.id, model: a.model, baseUrl: a.baseUrl, providers, ...(settings.historyTokens ? { historyTokens: settings.historyTokens } : {}), ...(settings.allowEnv?.length ? { allowEnv: settings.allowEnv } : {}), attribution: settings.attribution, defaultMode: settings.defaultMode ?? 'ask', ...(approval.autopilot() === 'on' ? { autopilot: { since: statSync(autopilotPath, { throwIfNoEntry: false })?.mtimeMs, ...(announceAutopilot ? { kept: true } : {}) } } : {}), ...(settings.factoryAutoStart === false ? { factoryAutoStart: false } : {}), ...(settings.factoryMode === 'co' ? { factoryMode: 'co' } : {}), ...(settings.autoUpdate === false ? { autoUpdate: false } : {}), ...(process.platform === 'darwin' ? { notify: settings.notify !== false } : {}), canUpdate: Boolean(appUpdate) || existsSync(join(selfRoot, '.git')), tokenWarn: tokenCeilings(settings).warn, tokenStop: tokenCeilings(settings).stop, factoryTokens: settings.factoryTokens || LIMITS.tokens, prePrompt: prePromptOf(settings), prePromptIsDefault: settings.prePrompt === null, project: basename(deps.projectRoot ?? process.cwd()), gitRepo: isGitRepo(deps.projectRoot ?? process.cwd()), ...(terminal ? { terminal: terminal.url } : {}) })
        }
        // The main page may ask for it; only the approval origin turns it on. Turning it off needs no card.
        if (pathname === '/api/ai-login' && req.method === 'POST') return json({ state: byFlag ? 'on' : approval.aiLogin.request() })
        if (pathname === '/api/ai-login' && req.method === 'DELETE') {
          rmSync(loginPath, { force: true })
          approval.aiLogin.off()
          return json({ state: byFlag ? 'on' : 'off' })
        }
        if (pathname === '/api/cabinet') {
          srv.timeout(req, 0) // a server may take its time to list its tools
          return (await cabinet.handle(req))!
        }
        if (pathname === '/api/flisk-login') {
          if (req.method === 'GET') return json(fliskLogin.state())
          if (req.method === 'DELETE') { fliskLogin.cancel(); return json(fliskLogin.state()) }
          // The key is made for inference.flisk.si, so it is never fetched for another address.
          if (!onFlisk()) return json({ error: `sign-in works only with ${FLISK_AI_URL}` }, 400)
          if (req.method === 'POST') return json(await fliskLogin.begin())
        }
        const signer = Object.hasOwn(signIns, pathname) ? signIns[pathname] : undefined
        if (signer) {
          if (req.method === 'GET') return json(signer.state())
          if (req.method === 'DELETE') { signer.cancel(); return json(signer.state()) }
          if (req.method === 'POST') return json(await signer.begin())
        }
        if (pathname === '/api/chatgpt-login') {
          if (req.method === 'GET') return json({ ...chatgpt.state(), active: settings.active === 'chatgpt' })
          if (req.method === 'DELETE') { chatgpt.cancel(); return json(chatgpt.state()) }
          if (!settings.chatgptPlan) return json({ error: 'Continue with ChatGPT is turned off' }, 400)
          if (req.method === 'POST') return json(await chatgpt.begin())
        }
        if (pathname === '/api/key' && req.method === 'PUT') {
          const body = (await jsonObject(req)) as { key?: unknown; provider?: unknown } | null
          if (!body) return json({ error: 'body must be a JSON object' }, 400)
          const preset = presetOf(body.provider ?? settings.active)
          if (!preset) return json({ error: 'unknown provider' }, 400)
          if (preset.agent) return json({ error: 'this provider uses your own Claude Code sign-in; there is no key to enter here' }, 400)
          if (preset.plan) return json({ error: 'ChatGPT plan uses a sign-in; there is no key to enter here' }, 400)
          const file = keyPathFor(preset.keyFile)
          const old = (() => { try { return loadKey(file) } catch { return null } })()
          // Copied with its header or quotes.
          const fresh = String(body.key ?? '').trim().replace(/^(?:authorization:\s*)?bearer\s+/i, '').replace(/^(['"])(.*)\1$/, '$2')
          try {
            saveKey(file, fresh) // saveKey checks the key format
          } catch {
            return json({ error: 'invalid key' }, 400)
          }
          // A pasted key replaces the one from the sign-in, which nothing uses any more.
          if (preset.id === 'flisk') void fliskLogin.signOut()
          if (preset.id === 'opencode-go') void opencode.signOut(false)
          // A rotated key is a new fingerprint, so a new usage account, unless the person says it is the same one.
          const same = body.sameAccount === true && !!old && old !== fresh && usage.alias(keyAccount(fresh, preset.label).id, keyAccount(old, preset.label).id)
          return json({ ok: true, ...(same ? { sameAccount: true } : {}) }) // never echo the key
        }
        if (pathname === '/api/key' && req.method === 'DELETE') {
          const preset = presetOf(new URL(req.url).searchParams.get('provider'))
          if (!preset || preset.agent) return json({ error: 'unknown provider' }, 400)
          srv.timeout(req, 0) // signing out waits for the other side; Bun would close a quiet request after 10 seconds
          if (preset.plan) return json({ ok: true, ...((await chatgpt.signOut()) ? {} : { stillConnected: true }) })
          const gone = preset.id === 'opencode-go' ? await opencode.signOut() : true
          rmSync(keyPathFor(preset.keyFile), { force: true })
          return json({ ok: true, ...(!gone || (preset.id === 'flisk' && !(await fliskLogin.signOut())) ? { stillConnected: true } : {}) })
        }
        if (pathname === '/api/app-update' && req.method === 'GET') return json({ update: appUpdate?.view() ?? null })
        if (pathname === '/api/app-update' && req.method === 'POST') {
          const { action } = ((await jsonObject(req)) ?? {}) as { action?: unknown }
          if (!appUpdate) return json({ error: 'this copy of Flisk Code is not the installed Mac app' }, 409)
          if (action !== 'check' && action !== 'install') return json({ error: 'action must be check or install' }, 400)
          return json({ update: action === 'check' ? await appUpdate.check() : appUpdate.install() })
        }
        if (pathname === '/api/settings' && req.method === 'PUT') {
          const body = (await jsonObject(req)) as { active?: unknown; attribution?: unknown; prePrompt?: unknown; defaultMode?: unknown; factoryAutoStart?: unknown; factoryMode?: unknown; autoUpdate?: unknown; notify?: unknown; tokenWarn?: unknown; tokenStop?: unknown; factoryTokens?: unknown; historyTokens?: unknown; allowEnv?: unknown; providers?: Record<string, { baseUrl?: unknown; model?: unknown }> } | null
          if (!body) return json({ error: 'body must be a JSON object' }, 400)
          const named = [body.active, ...Object.keys(body.providers ?? {})]
          if (!claudeOn() && named.includes('claude-local')) return json({ error: 'unknown provider' }, 400)
          const checked = validateSettings(body, settings)
          if (!checked.ok) { console.error('[settings] rejected:', checked.error, 'body=', body); return json({ error: checked.error }, 400) }
          saveSettings(settingsPath, checked.value)
          settings = checked.value
          return json({ ok: true })
        }
        if (pathname === '/api/catalog' && req.method === 'GET') {
          try {
            return json({ models: await listCatalog(settings.providers.flisk.baseUrl, deps.fetch) })
          } catch (e) {
            return json({ error: (e as Error).message }, 502)
          }
        }
        if (pathname === '/api/models' && req.method === 'GET') {
          const preset = presetOf(new URL(req.url).searchParams.get('provider') ?? settings.active)
          if (!preset || !offered(preset)) return json({ error: 'unknown provider' }, 400)
          if (preset.agent) return json({ models: CLAUDE_MODELS })
          const key = await keyOf(preset)
          if (!key) return json({ error: 'no key' }, 400)
          try {
            return json({ models: await listModels(settings.providers[preset.id].baseUrl, key, deps.fetch) })
          } catch (e) {
            console.error('[models] failed for', preset.id, e)
            return json({ error: redact((e as Error).message, key), status: (e as { status?: number }).status }, 502)
          }
        }
        if (pathname === '/api/chat' && req.method === 'POST') {
          const a = activeProvider()
          if (settings.unconfirmed) return json({ error: PICK_AGAIN }, 409)
          if (presetOf(a.id)?.agent) return json({ error: 'plain chat for this provider runs through the agent only' }, 400)
          const key = await keyOf(a)
          if (!key && !trial(a.id)) return json({ error: 'no key' }, 400)
          const body = (await jsonObject(req)) as { messages?: Msg[]; maxTokens?: number } | null
          if (!body) return json({ error: 'body must be a JSON object' }, 400)
          if (!Array.isArray(body.messages) || body.messages.length === 0) return json({ error: 'messages required' }, 400)
          if (!a.model) return json({ error: 'choose a model' }, 400)
          if (!key) return json(await guestChat({ baseUrl: a.baseUrl, messages: body.messages, fetch: deps.fetch }).then((r) => ({ text: r.text, model: r.model })))
          const r = counted(a, key, await (a.plan ? chatResponses : chat)({ baseUrl: a.baseUrl, key, model: a.model, messages: body.messages, maxTokens: body.maxTokens, fetch: deps.fetch }))
          return json({ text: redact(r.text, key), model: r.model }) // text only: no tools run in M0
        }
        // ?task=<id>: the task's own worktree, else the project (ADR-146).
        const repo = runtime.rootOf(new URL(req.url).searchParams.get('task') ?? '') ?? deps.projectRoot ?? process.cwd()
        if (pathname === '/api/git') return handleGit(req, opts, { repo })
        if (pathname === '/api/changes') return handleChanges(req, opts, { repo, knownKeys: savedKeys })
        if (pathname === '/') return serveFile('astryx.html', pageHeaders)
        return json({ error: 'not found' }, 404)
      } catch (e) {
        return json({ error: savedKeys().reduce((out, k) => redact(out, k), e instanceof InferenceError ? explainInference(e) : (e as Error).message) }, 400)
      }
    },
  })
  opts.port = server.port as number
  const cookies = cookieExchange(opts.port)
  const api = deps.agentApi ? agentApi(dataDir, opts.port, { project: realpathSync(deps.projectRoot ?? process.cwd()) }) : null
  return {
    server,
    token,
    url: `http://127.0.0.1:${server.port}`,
    /** session.launchToken goes in the URL fragment only; POST /session with {token} exchanges it once for the cookie. */
    session: cookies,
    approval: { server: approval.server, url: approval.url, secret: approvalSecret, link: approvalsLink },
    /** The link goes to the launcher's terminal only, like the approvals link. */
    terminal,
    /** Where the agent key is, when --agent-api is on. */
    agentApi: api?.file ?? null,
    /** Stops any claude process and shell this server started. */
    shutdown: async () => { fliskLogin.cancel(); chatgpt.cancel(); opencode.cancel(); openrouter.cancel(); cabinet.close(); api?.close(); routines.stop(); usage.flush(); terminal?.server.stop(true); await started?.shutdown() },
  }
}

if (import.meta.main) {
  const s = start(7777)
  // The launch token travels only in the URL fragment (never the query string). It is one-time: exchanged at POST /session.
  console.log(`flisk-code on ${s.url}/astryx.html#${s.session.launchToken}  (one-time launch link)`)
  console.log(`approvals: ${s.approval.link}  (open to approve or deny agent actions)`)
}
