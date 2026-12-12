#!/usr/bin/env bun
// An MCP server (stdio) that drives a running Flisk Code the way a person types into it (ADR-153): create a task,
// send it a message, read what happened, stop it. It cannot approve anything: approvals live on another server.
// Start Flisk Code with --agent-api (Mac: defaults write sh.flisk.code agentApi -bool true), then add this
// with: claude mcp add flisk-code -- bun /path/to/flisk-code/bin/flisk-code-mcp.ts
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const FILE = process.env.FLISK_AGENT_API ?? join(homedir(), '.flisk-code', 'agent-api.json')
type Args = Record<string, unknown>

async function call(method: string, path: string, body?: unknown): Promise<any> {
  let key: { url: string; token: string }
  try {
    key = JSON.parse(readFileSync(FILE, 'utf8'))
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
// The message POST lasts the whole turn: it is sent and left to run; read_task shows what happens.
const send = (id: string, content: string) => void call('POST', `/api/tasks/${id}/messages`, { content }).catch((e) => console.error(`flisk-code-mcp: ${e.message}`))
const state = (t: any) => (t.waiting ? 'waiting for your approval in Flisk Code' : t.working ? 'working' : t.cancelled ? 'stopped' : 'idle')
// The pull requests Flisk Code linked to the task (the PR icon in its task list), so an agent can check them.
export const prs = (t: any) => (Array.isArray(t?.pullRequests) ? t.pullRequests : []).filter((p: any) => typeof p?.url === 'string').map((p: any) => `${p.url}${p.state ? ` (${p.state})` : ''}`).join(' ')
export const line = (t: any) => `${t.id}  ${state(t)}  ${String(t.title ?? t.goal?.text ?? '').replace(/\s+/g, ' ').slice(0, 80)}${prs(t) ? `  PR ${prs(t)}` : ''}`

// Babysit PRs (ADR-156): one line per watch, times in the computer's local time.
const hm = (ms: number) => new Date(ms).toTimeString().slice(0, 5)
export const watchLine = (w: any) => `#${w.number} ${String(w.state).replace('-', ' ')}  ${w.url}  task ${w.task}  ${typeof w.next === 'number' ? `next ${hm(w.next)}` : 'ended'}${w.why ? `  — ${w.why}` : ''}`
export const watchDetail = (w: any) => `${watchLine(w)}\nplanned ${(Array.isArray(w.plan) ? w.plan : []).map(hm).join(', ') || 'none'}`

const TOOLS = [
  { name: 'create_task', description: 'Create a task in Flisk Code and send it the prompt. It runs in Co-pilot: every change waits for the person to approve it there. Returns the task id at once; use read_task to follow it.', inputSchema: { type: 'object', properties: { prompt: { type: 'string' } }, required: ['prompt'] }, run: async (a: Args) => {
    const t = await call('POST', '/api/tasks', { goal: { text: need(a, 'prompt'), budget: { unit: 'steps', ceiling: 20 } } })
    send(t.id, need(a, 'prompt'))
    return `Created task ${t.id} and sent the prompt. Follow it with read_task.`
  } },
  { name: 'send_message', description: 'Send a follow-up message to a Flisk Code task, as the person would type it.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, text: { type: 'string' } }, required: ['id', 'text'] }, run: async (a: Args) => (send(need(a, 'id'), need(a, 'text')), 'Sent. Follow it with read_task.') },
  { name: 'read_task', description: 'Read a Flisk Code task: its state and its messages from index `since` on (default 0).', inputSchema: { type: 'object', properties: { id: { type: 'string' }, since: { type: 'number' } }, required: ['id'] }, run: async (a: Args) => {
    const id = need(a, 'id')
    const since = typeof a.since === 'number' ? Math.max(0, Math.floor(a.since)) : 0
    const [{ tasks }, m] = await Promise.all([call('GET', '/api/tasks'), call('GET', `/api/tasks/${id}/messages?since=${since}`)])
    const t = (tasks as any[]).find((x) => x.id === id)
    // A tool row's printed output (`detail`, such as the URL gh pr create prints) is shown too, shortened.
    const rows = (m.messages as any[]).map((x, i) => `[${m.from + i}] ${x.role}: ${String(x.content ?? '').slice(0, 2000)}${typeof x.detail === 'string' && x.detail.trim() ? `\n    ${x.detail.trim().slice(-400).replace(/\n/g, '\n    ')}` : ''}`)
    return `${t ? line(t) : id}\nmessages ${m.from}..${m.total}\n\n${rows.join('\n')}`
  } },
  { name: 'list_tasks', description: 'List the Flisk Code tasks, newest last, with their state, and the active model.', inputSchema: { type: 'object', properties: {} }, run: async () => {
    const [{ tasks }, s] = await Promise.all([call('GET', '/api/tasks'), call('GET', '/api/status')])
    return `project ${s.project}, model ${s.model}\n${(tasks as any[]).map(line).join('\n') || 'no tasks'}`
  } },
  { name: 'stop_task', description: 'Stop the running turn of a Flisk Code task.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, run: async (a: Args) => JSON.stringify(await call('POST', `/api/tasks/${need(a, 'id')}/stop`, {})) },
  { name: 'babysit_add', description: 'Propose watching the open pull requests of a Flisk Code task (or the given urls) for 1, 3 or 7 days. It only plans: the person presses Start on each in Flisk Code.', inputSchema: { type: 'object', properties: { task: { type: 'string' }, urls: { type: 'array', items: { type: 'string' } }, days: { type: 'number', enum: [1, 3, 7] } }, required: ['task'] }, run: async (a: Args) => {
    const { watches } = await call('POST', '/api/babysit', { task: need(a, 'task'), ...(Array.isArray(a.urls) ? { urls: a.urls } : {}), ...(typeof a.days === 'number' ? { days: a.days } : {}) })
    if (!watches?.length) return `Task ${need(a, 'task')} has no open pull requests.`
    return `${(watches as any[]).map(watchDetail).join('\n')}\nPlanned, not started: the person presses Start on each in Flisk Code (Babysit list).`
  } },
  { name: 'babysit_list', description: 'List the Babysit PRs watches in Flisk Code, one line each.', inputSchema: { type: 'object', properties: {} }, run: async () => ((await call('GET', '/api/babysit')).watches as any[]).map(watchLine).join('\n') || 'no watches' },
  { name: 'babysit_status', description: 'Show one watch (by id or pull request url): its state, planned check times and why.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, url: { type: 'string' } } }, run: async (a: Args) => {
    const id = str(a, 'id'), url = str(a, 'url')
    if (!id && !url) throw new Error('id or url is required')
    const w = ((await call('GET', '/api/babysit')).watches as any[]).find((x) => (id ? x.id === id : x.url === url))
    return w ? watchDetail(w) : `no watch for ${id ?? url}`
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
