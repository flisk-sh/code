import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { chat, MAX_TOKENS_CAP, type Msg } from '../../packages/core/src/provider'
import type { ChatFn } from '../../packages/core/src/loop'
import { withTextTools } from '../../packages/core/src/text-tools'
import { loadKey, redact, saveKey } from '../../packages/core/src/keystore'
import { createGoal, start as startGoal } from '../../packages/core/src/goal'
import { guard, type GuardOpts } from './guard'
import { cookieExchange, startApprovals } from './approval'
import { createAgentRuntime } from './agent-runtime'
import { AgentError, createClaudeAgent } from './claude-agent'
import claudeLocal from '../connectors/claude-local.json'
import { createAgentRoutes } from './routes-agent'
import { listSkills, loadRemote, REMOTE_SOURCE, wantsRemote } from './skills'
import { startTerminal } from './terminal'
import { serveFile, staticFor } from './static'
import { handleChanges, handleGit } from './routes-git'
import { AGENT_NOTE, CLAUDE_MODELS, defaultSettings, listCatalog, listModels, loadSettings, presetOf, PRESETS, saveSettings, validateSettings, type Settings } from './provider-settings'

export interface Deps {
  keyPath?: string
  skillsDir?: string | string[]
  dataDir?: string
  baseUrl?: string
  model?: string
  fetch?: typeof fetch
  /** AI logins the person turned on at launch (--ai-login). "claude" adds Claude (this computer). Off by default. */
  aiLogins?: readonly string[]
  /** --mcp <name>: one of the person's own MCP servers, handed to Claude (this computer) in Co-pilot mode (ADR-128). */
  mcp?: string
  /** Overrides for tests: the program to run, where PATH and HOME come from, and the run time limit. */
  claude?: { bin?: string; env?: Record<string, string | undefined>; timeoutMs?: number }
  approvalTtlMs?: number
  /** Project folder the agent may read and write. Defaults to the working directory. */
  projectRoot?: string
  /** Port for the approval origin; 0 picks a free one. */
  approvalPort?: number
  approvalPollMs?: number
  /** The person's own shell on its own origin (ADR-127). Off by default. */
  terminal?: boolean
  /** Keep threads across restarts (ADR-131). The launcher turns it on. */
  keepThreads?: boolean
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

export function start(port = 0, deps: Deps = {}) {
  const dataDir = deps.dataDir ?? join(homedir(), '.flisk-code')
  const keyPath = deps.keyPath ?? join(dataDir, 'key')
  const settingsPath = join(dataDir, 'provider.json')
  // Saved settings (from the app's dialog) win over the launcher defaults and flags.
  // Saved settings win over the launcher defaults and flags for the flisk provider; OpenCode is set only in the dialog.
  let settings: Settings = loadSettings(settingsPath, defaultSettings({ baseUrl: deps.baseUrl, model: deps.model }))
  const activeProvider = () => {
    const preset = presetOf(settings.active) ?? PRESETS[0]
    return { id: preset.id, label: preset.label, keyPath: keyPathFor(preset.keyFile), ...settings.providers[preset.id] }
  }
  // Each provider's key sits in its own 0600 file next to the flisk key (the flisk key keeps its original name).
  const keyPathFor = (keyFile: string) => (keyFile === 'key' ? keyPath : join(dirname(keyPath), keyFile))
  const claudeOn = deps.aiLogins?.includes('claude') === true
  const offered = PRESETS.filter((p) => !p.agent || claudeOn)
  const token = randomBytes(24).toString('hex')
  // Browser sessions (ADR-121 D3). `cookies` is created once the port is known, below; requests arrive only after start() returns.
  const opts: GuardOpts = { port, token, session: (r) => cookies.verify(r) }

  // The approval origin is the only minter of approvals (ADR-105). Its secret leaves this process only in the
  // approvals link (URL fragment): printed by the launcher to the terminal only; no main-origin route serves it.
  const approvalSecret = randomBytes(24).toString('hex')
  const approval = startApprovals({ port: deps.approvalPort ?? 0, secret: approvalSecret, ttlMs: deps.approvalTtlMs })
  const approvalsLink = `${approval.url}/#${approvalSecret}`
  const chatFn: ChatFn = withTextTools(({ messages, tools }) => {
    const p = activeProvider()
    const key = loadKey(p.keyPath)
    if (!key) return Promise.reject(Object.assign(new Error('no key'), { code: 'no-key' }))
    if (!p.model) return Promise.reject(new Error('choose a model'))
    return chat({ baseUrl: p.baseUrl, key, model: p.model, messages, tools, fetch: deps.fetch, maxTokens: MAX_TOKENS_CAP, timeoutMs: 180_000 })
  })
  // Claude (this computer) is not a chat backend: the person's own claude runs the whole turn (ADR-125).
  const claude = claudeOn
    ? createClaudeAgent({
        definition: claudeLocal,
        mcp: deps.mcp,
        root: deps.projectRoot ?? process.cwd(),
        dataDir,
        env: deps.claude?.env ?? process.env,
        bin: deps.claude?.bin,
        timeoutMs: deps.claude?.timeoutMs,
        knownKeys: () => savedKeys(),
      })
    : null
  // The project's own skills first, then the person's; ADR-129 only reads SKILL.md text from either.
  const skillsDir = deps.skillsDir ?? [join(deps.projectRoot ?? process.cwd(), '.claude', 'skills'), join(homedir(), '.claude', 'skills')]
  // Every provider's key file, so no saved key is written out or shown.
  const keyPaths = [...new Set([keyPath, ...PRESETS.filter((p) => !p.agent).map((p) => keyPathFor(p.keyFile))])]
  const savedKeys = (): string[] => keyPaths.flatMap((path) => {
    try { return loadKey(path) || [] } catch { return [] }
  })
  const runtime = createAgentRuntime({
    keyPath,
    moreKeyPaths: keyPaths.slice(1),
    chat: chatFn,
    root: deps.projectRoot ?? process.cwd(),
    dataDir,
    approvals: approval,
    skillsDir,
    keepThreads: deps.keepThreads,
    approvalTtlMs: deps.approvalTtlMs,
    pollMs: deps.approvalPollMs,
    external: () => {
      if (settings.active !== 'claude-local') return null
      const model = settings.providers['claude-local'].model
      // No silent fallback to another provider (ADR-120): a saved choice that is turned off says so.
      if (!claude) return () => Promise.reject(new AgentError('Claude (this computer) is turned off. Start Flisk Code with --ai-login claude, or choose another model.'))
      return (turn) => claude.run(model, turn)
    },
  })
  const agent = createAgentRoutes({
    openSession: runtime.openSession,
    restore: runtime.restore,
    fork: runtime.fork,
    goal: { createGoal, start: startGoal },
    undo: runtime.undo,
    approvals: { status: approval.status },
    autopilot: { state: approval.autopilot, request: approval.requestAutopilot },
    journalDir: dataDir,
    knownKeys: () => savedKeys(),
    projectRoot: deps.projectRoot ?? process.cwd(),
    runTurn: runtime.runTurn,
    log: (line) => console.error(savedKeys().reduce((out, k) => redact(out, k), line)),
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
      const denied = guard(req, opts)
      if (denied) return denied
      // A turn waits for approval cards and a long run: Bun would close the quiet request after seconds.
      if (req.method === 'POST' && pathname.endsWith('/messages')) {
        srv.timeout(req, 0)
        // A remote skill has to be in memory before the message is appended (ADR-129).
        const sent = await req.clone().json().catch(() => null) as { content?: unknown } | null
        if (typeof sent?.content === 'string' && wantsRemote(sent.content, skillsDir)) await loadRemote(deps.fetch)
      }
      const routed = await agent(req)
      if (routed) return routed
      try {
        if (pathname === '/api/skills' && req.method === 'GET') {
          const own = listSkills(skillsDir).map((s) => ({ ...s, source: 'local' }))
          const names = new Set(own.map((s) => s.name))
          const far = (await loadRemote(deps.fetch)).filter((s) => !names.has(s.name))
          return json({ skills: [...own, ...far.map((s) => ({ name: s.name, description: s.description, source: REMOTE_SOURCE }))] })
        }
        if (pathname === '/api/status' && req.method === 'GET') {
          const a = activeProvider()
          const providers = offered.map((preset) => ({
            id: preset.id,
            label: preset.label,
            baseUrl: settings.providers[preset.id].baseUrl,
            model: settings.providers[preset.id].model,
            // For Claude (this computer) this means the program was found. Its login is its own business.
            hasKey: preset.agent ? claude!.installed() : (() => { try { return loadKey(keyPathFor(preset.keyFile)) !== null } catch { return false } })(),
            ...(preset.agent ? { agent: true, note: AGENT_NOTE, models: CLAUDE_MODELS } : {}),
          }))
          return json({ hasKey: presetOf(a.id)?.agent ? true : loadKey(a.keyPath) !== null, active: a.id, model: a.model, baseUrl: a.baseUrl, providers, project: basename(deps.projectRoot ?? process.cwd()), ...(terminal ? { terminal: terminal.url } : {}) })
        }
        if (pathname === '/api/key' && req.method === 'PUT') {
          const body = (await jsonObject(req)) as { key?: unknown; provider?: unknown } | null
          if (!body) return json({ error: 'body must be a JSON object' }, 400)
          const preset = presetOf(body.provider ?? settings.active)
          if (!preset) return json({ error: 'unknown provider' }, 400)
          if (preset.agent) return json({ error: 'this provider uses your own Claude Code sign-in; there is no key to enter here' }, 400)
          try {
            saveKey(keyPathFor(preset.keyFile), String(body.key ?? '').trim()) // saveKey checks the key format
          } catch {
            return json({ error: 'invalid key' }, 400)
          }
          return json({ ok: true }) // never echo the key
        }
        if (pathname === '/api/settings' && req.method === 'PUT') {
          const body = (await jsonObject(req)) as { active?: unknown; providers?: Record<string, { baseUrl?: unknown; model?: unknown }> } | null
          if (!body) return json({ error: 'body must be a JSON object' }, 400)
          const named = [body.active, ...Object.keys(body.providers ?? {})]
          if (!claudeOn && named.includes('claude-local')) return json({ error: 'unknown provider' }, 400)
          const checked = validateSettings(body, settings)
          if (!checked.ok) return json({ error: checked.error }, 400)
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
          if (!preset || !offered.includes(preset)) return json({ error: 'unknown provider' }, 400)
          if (preset.agent) return json({ models: CLAUDE_MODELS })
          const key = loadKey(keyPathFor(preset.keyFile))
          if (!key) return json({ error: 'no key' }, 400)
          try {
            return json({ models: await listModels(settings.providers[preset.id].baseUrl, key, deps.fetch) })
          } catch (e) {
            return json({ error: redact((e as Error).message, key) }, 502)
          }
        }
        if (pathname === '/api/chat' && req.method === 'POST') {
          const a = activeProvider()
          if (presetOf(a.id)?.agent) return json({ error: 'plain chat for this provider runs through the agent only' }, 400)
          const key = loadKey(a.keyPath)
          if (!key) return json({ error: 'no key' }, 400)
          const body = (await jsonObject(req)) as { messages?: Msg[]; maxTokens?: number } | null
          if (!body) return json({ error: 'body must be a JSON object' }, 400)
          if (!Array.isArray(body.messages) || body.messages.length === 0) return json({ error: 'messages required' }, 400)
          if (!a.model) return json({ error: 'choose a model' }, 400)
          const r = await chat({ baseUrl: a.baseUrl, key, model: a.model, messages: body.messages, maxTokens: body.maxTokens, fetch: deps.fetch })
          return json({ text: redact(r.text, key), model: r.model }) // text only: no tools run in M0
        }
        if (pathname === '/api/git') return handleGit(req, opts, { repo: deps.projectRoot ?? process.cwd() })
        if (pathname === '/api/changes') return handleChanges(req, opts, { repo: deps.projectRoot ?? process.cwd(), knownKeys: savedKeys })
        if (pathname === '/') return serveFile('astryx.html', pageHeaders)
        return json({ error: 'not found' }, 404)
      } catch (e) {
        let msg = (e as Error).message
        try { msg = redact(msg, loadKey(keyPath)) } catch { msg = 'error' }
        return json({ error: msg }, 400)
      }
    },
  })
  opts.port = server.port as number
  const cookies = cookieExchange(opts.port)
  return {
    server,
    token,
    url: `http://127.0.0.1:${server.port}`,
    /** session.launchToken goes in the URL fragment only; POST /session with {token} exchanges it once for the cookie. */
    session: cookies,
    approval: { server: approval.server, url: approval.url, secret: approvalSecret, link: approvalsLink },
    /** The link goes to the launcher's terminal only, like the approvals link. */
    terminal,
    /** Stops any claude process and shell this server started. */
    shutdown: async () => { terminal?.server.stop(true); await claude?.shutdown() },
  }
}

if (import.meta.main) {
  const s = start(7777)
  // The launch token travels only in the URL fragment (never the query string). It is one-time: exchanged at POST /session.
  console.log(`flisk-code on ${s.url}/astryx.html#${s.session.launchToken}  (one-time launch link)`)
  console.log(`approvals: ${s.approval.link}  (open to approve or deny agent actions)`)
}
