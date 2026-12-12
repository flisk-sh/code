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

// One task's summary, or undefined for an unknown id.
const find = async (id: string) => { try { return await call('GET', `/api/tasks/${encodeURIComponent(id)}`) } catch (e: any) { if (/ 404 /.test(e.message)) return undefined; throw e } }
// Changes with every message, state flip, stop and end, so a flip between two polls is still seen.
const version = (t: any) => JSON.stringify([t.working, t.waiting, t.messages, t.updatedAt, t.ended, t.cancelled, t.lastStop])

const TOOLS = [
  { name: 'create_task', description: 'Create a task in Flisk Code and send it the prompt. It runs in Co-pilot: every change waits for the person to approve it there. Returns the task id at once; use read_task to follow it.', inputSchema: { type: 'object', properties: { prompt: { type: 'string' } }, required: ['prompt'] }, run: async (a: Args) => {
    const t = await call('POST', '/api/tasks', { goal: { text: need(a, 'prompt'), budget: { unit: 'steps', ceiling: 20 } } })
    send(t.id, need(a, 'prompt'))
    return `Created task ${t.id} and sent the prompt. Follow it with read_task.`
  } },
  { name: 'send_message', description: 'Send a follow-up message to a Flisk Code task, as the person would type it.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, text: { type: 'string' } }, required: ['id', 'text'] }, run: async (a: Args) => (send(need(a, 'id'), need(a, 'text')), 'Sent. Follow it with read_task.') },
  { name: 'read_task', description: 'Read a Flisk Code task: its state and its messages from index `since` on (default 0). Each message is cut to 2000 characters; full: true shows them whole, with their whole printed output.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, since: { type: 'number' }, full: { type: 'boolean' } }, required: ['id'] }, run: async (a: Args) => {
    const id = need(a, 'id')
    const since = typeof a.since === 'number' ? Math.max(0, Math.floor(a.since)) : 0
    const [t, m] = await Promise.all([find(id), call('GET', `/api/tasks/${id}/messages?since=${since}`)])
    // A tool row's printed output (`detail`, such as the URL gh pr create prints) is shown too, shortened unless full.
    const rows = (m.messages as any[]).map((x, i) => `[${m.from + i}] ${x.role}: ${a.full ? String(x.content ?? '') : String(x.content ?? '').slice(0, 2000)}${typeof x.detail === 'string' && x.detail.trim() ? `\n    ${(a.full ? x.detail.trim() : x.detail.trim().slice(-400)).replace(/\n/g, '\n    ')}` : ''}`)
    return `${t ? line(t) : id}\nmessages ${m.from}..${m.total}\n\n${rows.join('\n')}`
  } },
  { name: 'task_status', description: 'The task summary as JSON: working, waiting (an approval card waits in Flisk Code, where only the person can answer it), ended, cancelled, pullRequests, dir (the folder it works in), branch, worktree (path, name, branch, base), and lastStop and worktreeError when Flisk Code reports one.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, run: async (a: Args) => {
    const t = await find(need(a, 'id'))
    if (!t) throw new Error(`no task ${a.id}`)
    return JSON.stringify({ ...t, branch: t.worktree?.branch }, null, 1)
  } },
  { name: 'wait_task', description: 'Wait until a task changes (a new message, or it starts or stops working or waiting for an approval), or timeoutSec (at most 600, default 120) passes. Checks every second. Then read it with task_status.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, timeoutSec: { type: 'number' } }, required: ['id'] }, run: async (a: Args) => {
    const id = need(a, 'id')
    const first = await find(id)
    if (!first) throw new Error(`no task ${id}`)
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
