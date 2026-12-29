// A stand-in for the `claude` program, for tests only: no network beyond the loopback hooks, no login, no model.
// It speaks the parts Flisk Code relies on, shaped like recorded 2.1.332 output: --version, auth status, the hook
// requests named in --settings, and stream-json events. FAKE_CLAUDE_DIR holds fake.json (behaviour) and calls.jsonl.
// The prompt on stdin is the script: JSON {"steps":[{"text"} | {"tool","input","skipHook"?,"parent"?,"batch"?,"open"?} | {"hang":true} | {"sleep":ms}]}. config.limit {text,resetsAt?,then?} makes the run end as the account limit does.
// "batch" is the id of the reply that made the call. "open": true leaves the call without a result, still running.
// Like 2.1.332 under --restricted, file tools work only in the working folder and --add-dir folders, whatever a hook
// says. When Flisk Code says it is reopening the session, the rest of the script waits for the resumed run.
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { execFileSync, spawn } from 'node:child_process'
import { dirname, join, sep } from 'node:path'

const dir = process.env.FAKE_CLAUDE_DIR
const configFile = join(dir, 'fake.json')
const config = existsSync(configFile) ? JSON.parse(readFileSync(configFile, 'utf8')) : {}
const args = process.argv.slice(2)
const flag = (name) => {
  const i = args.indexOf(name)
  return i === -1 ? undefined : args[i + 1]
}
const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`)

if (args[0] === '--version') {
  if (config.slowVersion) await Bun.sleep(config.slowVersion)
  console.log(`${config.version ?? '2.1.332'} (Claude Code)`)
  process.exit(0)
}
if (args[0] === 'auth') {
  console.log(JSON.stringify({ loggedIn: config.loggedIn ?? true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: config.email ?? 'a@example.test', orgId: 'org-1', subscriptionType: 'max' }))
  process.exit(0)
}

const stdin = await new Response(Bun.stdin.stream()).text()
// --input-format stream-json: one user line; the text block is the prompt and the image blocks are only counted.
const json = flag('--input-format') === 'stream-json'
const content = json ? JSON.parse(stdin).message.content : []
const prompt = json ? content.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : stdin
const images = content.filter((b) => b.type === 'image').map((b) => ({ type: b.source.media_type, data: b.source.data }))
const settings = JSON.parse(readFileSync(flag('--settings'), 'utf8'))
const session = flag('--session-id') ?? flag('--resume')
const mode = flag('--permission-mode') === 'manual' ? 'default' : flag('--permission-mode')
appendFileSync(join(dir, 'calls.jsonl'), `${JSON.stringify({ args, env: Object.keys(process.env).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), prompt, cwd: process.cwd(), ...(json ? { json, images } : {}), pid: process.pid })}\n`)

// Returns null when the hook failed: with onFailure "block" the call is then refused.
async function hook(event, body) {
  const h = settings.hooks[event][0].hooks[0]
  try {
    const res = await fetch(h.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: h.headers.Authorization.replace('$FLISK_HOOK_TOKEN', process.env.FLISK_HOOK_TOKEN) },
      body: JSON.stringify({ hook_event_name: event, session_id: session, permission_mode: mode, cwd: process.cwd(), ...body }),
    })
    return res.ok ? await res.json() : null
  } catch {
    return null
  }
}

// noHooksOnCall: n leaves the hooks out of the n-th program start (1-based, the preflight counts) and no other.
const nth = readFileSync(join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').length
// The servers of --mcp-config, listed and called as Claude Code does.
const servers = flag('--mcp-config') ? JSON.parse(readFileSync(flag('--mcp-config'), 'utf8')).mcpServers : {}
const rpc = async (s, method, params = {}) => (await (await fetch(s.url, { method: 'POST', headers: s.headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json()).result
const mcpTools = (await Promise.all(Object.entries(servers).map(async ([name, s]) => (await rpc(s, 'tools/list')).tools.map((t) => `mcp__${name}__${t.name}`)))).flat()
const init = () => emit({
  type: 'system', subtype: 'init', cwd: process.cwd(), session_id: session, tools: [...flag('--tools').split(','), ...mcpTools], mcp_servers: Object.keys(servers).map((name) => ({ name, status: 'connected' })),
  permissionMode: mode, apiKeySource: 'none', plugins: [{ name: 'x', path: 'builtin', source: 'x@builtin' }], ...config.init,
})
// endsOnStart: the first n starts after --version and auth end without printing anything.
if (nth <= (config.endsOnStart ?? 0)) process.exit(1)
if (config.silentOnStart) await new Promise(() => setInterval(() => undefined, 1000))
// orphanNotice: recorded 2.1.332. A resumed session whose background commands were ended with it first reports them,
// as a turn of its own with no model call, before the prompt hook of the new prompt runs.
// {inits, turns} breaks that order on purpose.
if (config.orphanNotice && args.includes('--resume')) {
  emit({ type: 'system', subtype: 'task_notification', session_id: session, status: 'stopped', summary: "Background shell command didn't finish before the previous session ended" })
  for (let i = 0; i < (config.orphanNotice.inits ?? 1); i++) init()
  emit({ type: 'result', subtype: 'success', is_error: false, num_turns: config.orphanNotice.turns ?? 0, result: '' })
  await Bun.sleep(200)
}
const submitted = config.noHooks || config.noHooksOnCall === nth ? {} : await hook('UserPromptSubmit', { prompt })
// earlyCall: the start without its prompt hook asks for this call before it prints anything; early.json holds the answer.
if (config.earlyCall && config.noHooksOnCall === nth) writeFileSync(join(dir, 'early.json'), JSON.stringify(await hook('PreToolUse', { ...config.earlyCall, tool_use_id: 'toolu_early' })))
init()
if (submitted === null || submitted.decision === 'block') {
  emit({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, result: 'UserPromptSubmit operation blocked by hook' })
  process.exit(0)
}

const addDirs = []
for (let i = args.indexOf('--add-dir') + 1; i > 0 && args[i] && !args[i].startsWith('--'); i++) addDirs.push(args[i])
const real = (p) => (existsSync(p) || dirname(p) === p ? realpathSync(p) : join(real(dirname(p)), p.slice(dirname(p).length + 1)))
const outside = (tool, input) => {
  const path = ['Read', 'Edit', 'Write'].includes(tool) ? input.file_path : ['Glob', 'Grep'].includes(tool) ? input.path : undefined
  return typeof path === 'string' && path.startsWith('/') && ![process.cwd(), ...addDirs].some((d) => `${real(path)}${sep}`.startsWith(`${real(d)}${sep}`))
}
const resumeFile = join(dir, `rest-${session}.json`)
if (config.failResume && !prompt.includes('{')) {
  emit({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 1, result: 'overloaded', modelUsage: { 'claude-haiku-5-5': { inputTokens: 7, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } } })
  process.exit(1)
}

const run = (tool, input) => {
  if (tool === 'Write') {
    mkdirSync(dirname(input.file_path), { recursive: true })
    writeFileSync(input.file_path, input.content)
  }
  if (tool === 'Edit') writeFileSync(input.file_path, readFileSync(input.file_path, 'utf8').replace(input.old_string, input.new_string))
  if (tool === 'Read') return readFileSync(input.file_path, 'utf8')
  if (tool === 'Bash') return execFileSync('/bin/sh', ['-c', input.command], { encoding: 'utf8' })
  return 'ok'
}

let n = 0
let last = 'done'
let replies = 0
let flow
const script = prompt.includes('{') ? JSON.parse(prompt.slice(Math.max(prompt.lastIndexOf('{"steps"'), prompt.indexOf('{')))).steps : JSON.parse(readFileSync(resumeFile, 'utf8'))
for (const [at, step] of script.entries()) {
  if (step.linger || step.after || step.child || step.helper || step.notify || step.late) continue
  if (step.hang) await new Promise(() => setInterval(() => undefined, 1000))
  if (step.sleep) {
    await Bun.sleep(step.sleep)
    continue
  }
  if (step.text) {
    last = step.text
    // "usage": what this reply's request used, as a real assistant event says it, under the reply's own id.
    const used = step.usage ? { id: `msg_${process.pid}_${++replies}`, usage: step.usage } : {}
    emit({ type: 'assistant', message: { ...used, content: [{ type: 'text', text: step.text }] } })
    continue
  }
  await tool(step, at)
}
// "silent": the call gets no result, as a workflow's subagent may not report one; "late": a step of a workflow's subagent, made after the answer; "parent": "workflow" is the call of the Workflow tool.
async function tool(step, at) {
  const id = `toolu_${process.pid}_${++n}`
  if (step.tool === 'Workflow') flow = id
  const from = step.parent ? { parent_tool_use_id: step.parent === 'workflow' ? flow : step.parent } : {}
  emit({ type: 'assistant', ...from, message: { ...(step.batch ? { id: step.batch } : {}), content: [{ type: 'tool_use', id, name: step.tool, input: step.input }] } })
  let allowed = step.skipHook === true
  let reason = 'blocked'
  if (!allowed) {
    const reply = await hook('PreToolUse', { tool_name: step.tool, tool_input: step.input, tool_use_id: id })
    allowed = reply?.hookSpecificOutput?.permissionDecision === 'allow'
    reason = reply?.hookSpecificOutput?.permissionDecisionReason ?? reason
  }
  if (step.open || step.silent) return
  const reopening = reason.includes('is reopening this session')
  if (reopening) writeFileSync(resumeFile, JSON.stringify(script.slice(at)))
  let failed = false
  let content = `PreToolUse:${step.tool} hook error: ${reason}`
  if (allowed && outside(step.tool, step.input)) {
    allowed = false
    content = `outside ${process.cwd()}; --restricted confines the file tools to the working directory.`
  } else if (allowed) {
    try {
      const [, server, name] = step.tool.match(/^mcp__(.+?)__(.+)$/) ?? []
      content = server ? (await rpc(servers[server], 'tools/call', { name, arguments: step.input })).content[0].text : run(step.tool, step.input)
    } catch (e) {
      failed = true
      content = `Exit code ${e.status}\n${e.stderr ?? e.message}`
    }
  }
  appendFileSync(join(dir, 'results.jsonl'), `${JSON.stringify({ tool: step.tool, allowed, content })}\n`)
  emit({ type: 'user', ...from, message: { content: [{ type: 'tool_result', tool_use_id: id, content, ...(allowed && !failed ? {} : { is_error: true }) }] } })
  // Waiting for the model's next reply, where Flisk Code ends this run.
  if (reopening) await new Promise(() => setInterval(() => undefined, 1000))
}
const modelUsage = { 'claude-sonnet-5-5': { inputTokens: 100, outputTokens: 20, cacheReadInputTokens: 5, cacheCreationInputTokens: 3 }, 'claude-haiku-5-5': { inputTokens: 10, outputTokens: 2, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } }
if (config.limit) {
  if (config.limit.resetsAt) emit({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: config.limit.resetsAt } })
  if (config.limit.then) emit({ type: 'assistant', message: { content: [{ type: 'text', text: 'working on it' }] } })
  emit({ type: 'result', subtype: 'success', is_error: true, num_turns: 1, result: config.limit.text })
  await Bun.sleep(50)
  process.exit(1)
}
emit({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.25, resetsAt: Math.floor(Date.now() / 1000) + 3600, status: 'allowed' }, seven_day: { utilization: 50, resetsAt: 1 } } } })
// config.cumulative: a resumed session's modelUsage adds up every run, as 2.1.332 reports it; `usage` is this run's own.
const runs = config.cumulative ? readFileSync(join(dir, 'calls.jsonl'), 'utf8').split('\n').filter((l) => l.includes(session) && l.includes('steps')).length : 1
const own = modelUsage['claude-sonnet-5-5']
const total = config.cumulative ? { 'claude-sonnet-5-5': Object.fromEntries(Object.entries(own).map(([k, v]) => [k, v * runs])) } : modelUsage
const usage = config.cumulative ? { input_tokens: own.inputTokens, output_tokens: own.outputTokens, cache_read_input_tokens: own.cacheReadInputTokens, cache_creation_input_tokens: own.cacheCreationInputTokens } : undefined
emit({ type: 'result', subtype: 'success', is_error: false, num_turns: n + 1, result: last, modelUsage: total, ...(usage ? { usage } : {}) })
// "linger" and "after": a background command keeps the program alive after its answer, as Claude Code can; "after" is what it says later.
for (const step of script.filter((s) => s.after)) {
  await Bun.sleep(4000)
  emit({ type: 'assistant', message: { content: [{ type: 'text', text: step.after }] } })
  emit({ type: 'result', subtype: 'success', is_error: false, num_turns: n + 1, result: step.after, modelUsage })
}
for (const step of script.filter((s) => s.late)) await tool(step, -1)
// "notify": a workflow started earlier reports back after this many ms of silence, then the program answers and ends.
for (const step of script.filter((s) => s.notify)) {
  await Bun.sleep(step.notify)
  emit({ type: 'system', subtype: 'task_notification', session_id: session, status: 'completed', summary: 'Workflow finished' })
  emit({ type: 'assistant', message: { content: [{ type: 'text', text: 'The workflow finished.' }] } })
  emit({ type: 'result', subtype: 'success', is_error: false, num_turns: n + 1, result: 'The workflow finished.', modelUsage })
}
// Seconds a process keeps running while the program lingers. "child": a command of its own, in its own process group, as
// Claude Code starts Bash and Monitor. "helper": a server in the program's group, as it starts MCP servers.
for (const step of script.filter((s) => s.child || s.helper)) spawn('/bin/sleep', [String(step.child ?? step.helper)], { stdio: 'ignore', detached: !!step.child })
if (script.some((s) => s.linger || s.after)) await new Promise(() => setInterval(() => undefined, 1000))
