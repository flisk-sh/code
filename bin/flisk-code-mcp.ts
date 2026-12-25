#!/usr/bin/env bun
// An MCP server (stdio) that drives a running Flisk Code the way a person types into it (ADR-153): create a task,
// send it a message, read what happened, stop it. It cannot approve anything: approvals live on another server.
// Start Flisk Code with --agent-api (Mac: defaults write sh.flisk.code agentApi -bool true), then add this
// with: claude mcp add flisk-code -- bun /path/to/flisk-code/bin/flisk-code-mcp.ts
import { runningApis, type ApiKey } from '../app/server/agent-api'
import { shortTokens, totalOf } from '../app/server/task-usage'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { readableTitle } from '../app/web/model.js'

const DATA = join(homedir(), '.flisk-code')
const FILE = process.env.FLISK_AGENT_API ?? join(DATA, 'agent-api.json')
type Args = Record<string, unknown>

/** Of several running apps, the one whose project holds the folder this program was started in. Guessing would drive the wrong project. */
export function pick(running: readonly ApiKey[], cwd: string): ApiKey | undefined {
  if (running.length < 2) return running[0]
  const here = running.filter((k) => k.project && (cwd === k.project || cwd.startsWith(`${k.project}/`))).sort((a, b) => a.project!.length - b.project!.length).at(-1)
  if (here) return here
  throw new Error(`Several Flisk Code windows are open (${running.map((k) => k.project).join(', ')}) and this program was started in ${cwd}, which is in none of them. Start it in the folder of the project to drive, or set FLISK_AGENT_API to that window's file in ${join(DATA, 'agent-api')}.`)
}

async function call(method: string, path: string, body?: unknown): Promise<any> {
  let key = process.env.FLISK_AGENT_API ? undefined : pick(runningApis(DATA), process.cwd())
  try {
    key ??= JSON.parse(readFileSync(FILE, 'utf8')) as ApiKey
  } catch {
    throw new Error(`no key at ${FILE}: start Flisk Code with --agent-api (Mac: defaults write sh.flisk.code agentApi -bool true, then relaunch)`)
  }
  const res = await fetch(`${key.url}${path}`, { method, headers: { authorization: `Bearer ${key.token}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await res.text()
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 300)}`)
  return text ? JSON.parse(text) : {}
}

const str = (a: Args, k: string) => (typeof a[k] === 'string' && (a[k] as string).trim() ? (a[k] as string) : null)
const need = (a: Args, k: string) => str(a, k) ?? (() => { throw new Error(`${k} is required`) })()
// The message POST lasts the whole turn, so it cannot be awaited to the end. The server refuses at once (409 busy: it has
// no queue, a task takes one turn at a time) or on a bad id or no key, so a failure inside `grace` ms is thrown, never answered
// with "Sent". Only a failure after that is left to stderr: the message was taken and the turn ran.
export async function sendMessage(id: string, content: string, post: typeof call = call, grace = 1500): Promise<string> {
  const p = post('POST', `/api/tasks/${encodeURIComponent(id)}/messages`, { content })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([p, new Promise<void>((r) => { timer = setTimeout(r, grace) })])
  } catch (e: any) {
    const busy = / 409 /.test(e.message) && /busy/.test(e.message)
    throw new Error(busy ? `Not sent: task ${id} is still working and takes one message at a time. Wait for it (wait_task) or stop it (stop_task), then send again.` : `Not sent: ${e.message}`)
  } finally {
    clearTimeout(timer)
  }
  p.catch((e) => console.error(`flisk-code-mcp: ${e.message}`))
  return 'Sent. Follow it with read_task.'
}
const state = (t: any) => (t.asked && !t.failure ? `waiting for you: an approval card expired, not run: ${t.asked}` : t.waiting ? 'waiting for your approval in Flisk Code' : t.working ? 'working' : t.cancelled ? 'stopped' : t.failure ? `stopped: ${t.failure}` : t.ended === 'halted' ? 'halted' : t.outcome ? `idle, goal ${t.outcome.state}${t.outcome.note ? `: ${t.outcome.note}` : ''}` : 'idle')
// The pull requests Flisk Code linked to the task (the PR icon in its task list), so an agent can check them.
export const prs = (t: any) => (Array.isArray(t?.pullRequests) ? t.pullRequests : []).filter((p: any) => typeof p?.url === 'string').map((p: any) => `${p.url}${p.state ? ` (${p.state})` : ''}`).join(' ')
export const line = (t: any) => `${t.id}  ${state(t)}  ${String(t.title || readableTitle(t.goal?.text)).replace(/\s+/g, ' ')}${prs(t) ? `  PR ${prs(t)}` : ''}`

// What the task spent, per turn, and the warning when it is past its ceiling (ADR-166).
export function usageLines(t: any): string {
  const turns: any[] = Array.isArray(t?.turns) ? t.turns : []
  const rows = turns.slice(-5).map((u) => `  turn: ${u.steps} steps, ${shortTokens(totalOf(u))} tokens (input ${shortTokens(u.input)}, output ${shortTokens(u.output)}, cache read ${shortTokens(u.cacheRead)}, cache write ${shortTokens(u.cacheWrite)})`)
  return [...(rows.length ? [`usage: ${shortTokens(totalOf(t.usage))} tokens in all`, ...rows] : []), ...(t?.tokenWarning ? [`WARNING: ${t.tokenWarning}`] : [])].join('\n')
}

// One task's summary, or undefined for an unknown id.
const find = async (id: string) => { try { return await call('GET', `/api/tasks/${encodeURIComponent(id)}`) } catch (e: any) { if (/ 404 /.test(e.message)) return undefined; throw e } }
// Changes with every message, state flip, stop and end, so a flip between two polls is still seen.
const version = (t: any) => JSON.stringify([t.working, t.waiting, t.messages, t.updatedAt, t.ended, t.cancelled, t.lastStop, t.failure, t.asked])

// Babysit PRs (ADR-156): one line per watch, times in the computer's local time.
const hm = (ms: number) => new Date(ms).toTimeString().slice(0, 5)
// A planned watch has no next check yet and a fixing one waits for its turn: neither has ended.
function when(w: any): string {
  if (w.state === 'planned') return `not started${Array.isArray(w.plan) && w.plan.length ? `, first check ${hm(w.plan[0])}` : ''}`
  if (w.state === 'fixing') return 'fixing now'
  return typeof w.next === 'number' ? `next ${hm(w.next)}` : 'ended'
}
export const watchLine = (w: any) => `#${w.number} ${String(w.state).replace('-', ' ')}  ${w.url}  task ${w.task}  ${when(w)}${w.why ? `  — ${w.why}` : ''}`
/** The watches for an id, or for a url: the live ones (one per task, newest first), else the newest ended one. */
export function pickWatch(watches: any[], by: { id?: string | null; url?: string | null }): any[] {
  if (by.id) return watches.filter((w) => w.id === by.id)
  const same = watches.filter((w) => w.url === by.url).sort((a, b) => b.addedAt - a.addedAt)
  const live = same.filter((w) => w.state !== 'done')
  return live.length ? live : same.slice(0, 1)
}
/** The body of POST /api/babysit from the tool's arguments; a wrong type is refused, not dropped. */
export function babysitBody(a: Args): Record<string, unknown> {
  const body: Record<string, unknown> = { task: need(a, 'task') }
  if (a.days !== undefined) {
    if (a.days !== 1 && a.days !== 3 && a.days !== 7) throw new Error('days must be 1, 3 or 7')
    body.days = a.days
  }
  if (a.urls !== undefined) {
    if (!Array.isArray(a.urls) || !a.urls.length || a.urls.some((u) => typeof u !== 'string')) throw new Error('urls must be a non-empty list of pull request links')
    body.urls = a.urls
  }
  return body
}
export const watchDetail = (w: any) => `${watchLine(w)}\nplanned ${(Array.isArray(w.plan) ? w.plan : []).map(hm).join(', ') || 'none'}`

export const runLines = (r: any) => [`${r.id}  ${r.mode}  ${r.state}  ${r.goal}${r.why ? `  — ${r.why}` : ''}`, ...(r.predicates ?? []).map((p: any) => `  done when (${r.results?.[p.id] ?? 'not checked'}): ${p.argv.join(' ')}`), ...(r.items ?? []).map((i: any) => `  ${i.state}  ${i.title}${i.url ? `  ${i.url}` : ''}`)].join('\n')

/** About 15,000 tokens: what one read_task answer may hold. */
export const READ_CHARS = 60_000
/**
 * The messages one read_task answer shows: the newest that fit, or from `since` on when the caller gave one. The last line
 * says which `since` reads the rest. One message is always shown, however long.
 */
export function readRows(m: { from: number; total: number; messages: any[] }, o: { since?: number; limit?: number; full?: boolean } = {}): string {
  // A tool row's printed output (`detail`, such as the URL gh pr create prints) is shown too, shortened unless full.
  const row = (x: any, i: number) => `[${m.from + i}] ${x.role}: ${o.full ? String(x.content ?? '') : String(x.content ?? '').slice(0, 2000)}${typeof x.detail === 'string' && x.detail.trim() ? `\n    ${(o.full ? x.detail.trim() : x.detail.trim().slice(-400)).replace(/\n/g, '\n    ')}` : ''}`
  const n = m.messages.length
  const forward = o.since !== undefined
  const rows: string[] = []
  for (let size = 0; rows.length < Math.min(n, o.limit ?? n);) {
    const i = forward ? rows.length : n - 1 - rows.length
    const text = row(m.messages[i], i)
    if (rows.length && size + text.length > READ_CHARS) break
    size += text.length
    rows.push(text)
  }
  if (!forward) rows.reverse()
  const start = forward ? m.from : m.from + n - rows.length
  const end = start + rows.length
  const more = [...(start > m.from ? [`Earlier messages ${m.from}..${start - 1} are not shown: read them with since: ${m.from}.`] : []), ...(end < m.from + n ? [`${m.from + n - end} more messages: go on with since: ${end}.`] : [])]
  return [`messages ${start}..${end} of ${m.total}`, '', ...rows, ...(more.length ? ['', ...more] : [])].join('\n')
}

/** The body of POST /api/tasks from the tool's arguments. As in the page, a task gets a worktree of its own by default (ADR-179). */
export function newTask(a: Args): Record<string, unknown> {
  if (a.workIn !== undefined && a.workIn !== 'worktree' && a.workIn !== 'folder') throw new Error('workIn must be worktree or folder')
  return { goal: { text: need(a, 'prompt'), budget: { unit: 'steps', ceiling: 20 } }, workIn: a.workIn ?? 'worktree' }
}
export const whereItWorks = (t: any) => (t.worktree ? `It works in ${t.worktree.path} on branch ${t.worktree.branch}.` : `It works in the person's own project folder${t.dir ? ` ${t.dir}` : ''}${t.worktreeError ? `, because no worktree was made: ${t.worktreeError}` : ''}.`)

const TOOLS = [
  { name: 'create_task', description: 'Create a task in Flisk Code and send it the prompt. It runs in Co-pilot: every change waits for the person to approve it there. It works in a git worktree and branch of its own unless workIn is "folder", which is the person\'s own checkout. Returns the task id and the folder; use read_task to follow it.', inputSchema: { type: 'object', properties: { prompt: { type: 'string' }, workIn: { type: 'string', enum: ['worktree', 'folder'] } }, required: ['prompt'] }, run: async (a: Args) => {
    const t = await call('POST', '/api/tasks', newTask(a))
    // The task exists now, so its id is named also when the message was refused: send_message can try again.
    await sendMessage(t.id, need(a, 'prompt')).catch((e: Error) => { throw new Error(`Created task ${t.id}, but it has not started. ${e.message}`) })
    return `Created task ${t.id} and sent the prompt. ${whereItWorks(t)} Follow it with read_task.`
  } },
  { name: 'send_message', description: 'Send a follow-up message to a Flisk Code task, as the person would type it.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, text: { type: 'string' } }, required: ['id', 'text'] }, run: (a: Args) => sendMessage(need(a, 'id'), need(a, 'text')) },
  { name: 'read_task', description: 'Read a Flisk Code task: its state and its newest messages, or those from index `since` on. One answer holds at most about 60,000 characters, or `limit` messages, and says which `since` reads the rest. Each message is cut to 2000 characters; full: true shows them whole, with their whole printed output.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, since: { type: 'number' }, limit: { type: 'number' }, full: { type: 'boolean' } }, required: ['id'] }, run: async (a: Args) => {
    const id = need(a, 'id')
    const since = typeof a.since === 'number' ? Math.max(0, Math.floor(a.since)) : undefined
    if (a.limit !== undefined && !(Number.isInteger(a.limit) && (a.limit as number) > 0)) throw new Error('limit must be a whole number of messages, 1 or more')
    const [t, m] = await Promise.all([find(id), call('GET', `/api/tasks/${encodeURIComponent(id)}/messages?since=${since ?? 0}`)])
    const used = usageLines(t)
    return `${t ? line(t) : id}${used ? `\n${used}` : ''}\n${readRows(m, { since, limit: a.limit as number | undefined, full: a.full === true })}`
  } },
  { name: 'task_status', description: 'The task summary as JSON: working, waiting (an approval card waits in Flisk Code, where only the person can answer it), ended, cancelled, pullRequests, dir (the folder it works in), branch, worktree (path, name, branch, base), and lastStop and worktreeError when Flisk Code reports one.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, run: async (a: Args) => {
    const t = await find(need(a, 'id'))
    if (!t) throw new Error(`no task ${a.id}`)
    return JSON.stringify({ ...t, branch: t.worktree?.branch }, null, 1)
  } },
  { name: 'wait_task', description: 'Wait until a task changes (a new message, or it starts or stops working or waiting for an approval), or timeoutSec (at most 600, default 120) passes. Returns at once when the task waits for the person or is not working. Checks every second. Then read it with task_status.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, timeoutSec: { type: 'number' } }, required: ['id'] }, run: async (a: Args) => {
    const id = need(a, 'id')
    const first = await find(id)
    if (!first) throw new Error(`no task ${id}`)
    // Nothing more happens by itself: the person has to answer, or somebody has to send a message.
    if (first.waiting) return `the person is needed: ${line(first)}`
    if (!first.working && !first.canStop) return `not working: ${line(first)}`
    const end = Date.now() + 1000 * Math.min(600, Math.max(0, typeof a.timeoutSec === 'number' ? a.timeoutSec : 120))
    let t = first
    while (Date.now() < end) {
      await new Promise((r) => setTimeout(r, Math.min(1000, end - Date.now())))
      if ((t = (await find(id)) ?? t) && version(t) !== version(first)) return `changed: ${line(t)}`
    }
    return `timed out, still ${line(t)}`
  } },
  { name: 'list_tasks', description: 'List the Flisk Code tasks, newest last, with their state, and the active model.', inputSchema: { type: 'object', properties: {} }, run: async () => {
    const [{ tasks }, s] = await Promise.all([call('GET', '/api/tasks'), call('GET', '/api/status')])
    return `project ${s.project}, model ${s.model}\n${(tasks as any[]).map(line).join('\n') || 'no tasks'}`
  } },
  { name: 'stop_task', description: 'Stop the running turn of a Flisk Code task.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, run: async (a: Args) => JSON.stringify(await call('POST', `/api/tasks/${need(a, 'id')}/stop`, {})) },
  { name: 'factory_propose', description: 'Propose a Factory run: a goal Flisk Code works towards for days, planning, opening and merging pull requests behind its checks. It only proposes: the person presses Plan and approves it in Flisk Code.', inputSchema: { type: 'object', properties: { goal: { type: 'string' }, mode: { type: 'string', enum: ['auto', 'co'] } }, required: ['goal'] }, run: async (a: Args) => {
    const r = await call('POST', '/api/factory', { goal: need(a, 'goal'), ...(a.mode === undefined ? {} : { mode: a.mode }) })
    return `Proposed run ${r.id}. Nothing has started: the person finds the goal above the message box in Flisk Code and presses Plan it or Dismiss there.`
  } },
  { name: 'factory_status', description: 'The Factory runs of this project: goal, state, what blocks it, predicates and items.', inputSchema: { type: 'object', properties: {} }, run: async () => (((await call('GET', '/api/factory')).runs ?? []) as any[]).map(runLines).join('\n\n') || 'no runs' },
  { name: 'babysit_add', description: 'Propose watching the open pull requests of a Flisk Code task (or the given urls) for 1, 3 or 7 days. It only plans: the person presses Start on each in Flisk Code.', inputSchema: { type: 'object', properties: { task: { type: 'string' }, urls: { type: 'array', items: { type: 'string' } }, days: { type: 'number', enum: [1, 3, 7] } }, required: ['task'] }, run: async (a: Args) => {
    const { watches = [] } = await call('POST', '/api/babysit', babysitBody(a))
    if (!watches.length) return `Task ${need(a, 'task')} has no open pull requests to propose.`
    const planned = (watches as any[]).some((w) => w.state === 'planned')
    return `${(watches as any[]).map(watchDetail).join('\n')}${planned ? '\nThe planned ones have not started: the person presses Start on each in Flisk Code (Babysit list).' : ''}`
  } },
  { name: 'babysit_list', description: 'List the Babysit PRs watches in Flisk Code, one line each.', inputSchema: { type: 'object', properties: {} }, run: async () => (((await call('GET', '/api/babysit')).watches ?? []) as any[]).map(watchLine).join('\n') || 'no watches' },
  { name: 'babysit_status', description: 'Show one watch (by id or pull request url): its state, planned check times and why.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, url: { type: 'string' } } }, run: async (a: Args) => {
    const id = str(a, 'id'), url = str(a, 'url')
    if (!id && !url) throw new Error('id or url is required')
    const found = pickWatch((await call('GET', '/api/babysit')).watches ?? [], { id, url })
    return found.length ? found.map(watchDetail).join('\n') : `no watch for ${id ?? url}`
  } },
]

const out = (v: unknown) => process.stdout.write(`${JSON.stringify(v)}\n`)
if (import.meta.main) createInterface({ input: process.stdin }).on('line', async (raw) => {
  let msg: any
  try { msg = JSON.parse(raw) } catch { return }
  const reply = (result: unknown) => msg.id !== undefined && out({ jsonrpc: '2.0', id: msg.id, result })
  if (msg.method === 'initialize') return reply({ protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'flisk-code', version: '1.0.0' } })
  if (msg.method === 'ping') return reply({})
  if (msg.method === 'tools/list') return reply({ tools: TOOLS.map(({ run, ...t }) => t) })
  if (msg.method === 'tools/call') {
    const tool = TOOLS.find((t) => t.name === msg.params?.name)
    try {
      if (!tool) throw new Error(`unknown tool ${msg.params?.name}`)
      return reply({ content: [{ type: 'text', text: await tool.run(msg.params?.arguments ?? {}) }] })
    } catch (e) {
      return reply({ content: [{ type: 'text', text: (e as Error).message }], isError: true })
    }
  }
  if (msg.id !== undefined) out({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `unknown method ${msg.method}` } })
})
