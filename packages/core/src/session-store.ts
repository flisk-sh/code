// Session restore on launch (backlog item 9). Tasks come from tasks.ts; each task's transcript lives at
// <appDataDir>/transcripts/<taskId>.json and is written atomically (journal.ts). A corrupt or invalid
// transcript is renamed aside to <name>.corrupt-<ts> and skipped: restore never throws on file content.
// This module does not touch pin state (tasks-meta.ts), so it stays file-disjoint from that work.
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { IMAGE_TYPES } from './claude-code'
import { setAside, writeAtomic } from './journal'
import type { Message } from './session'
import { openTaskStore, type Task } from './tasks'

export type RestoredSession = { task: Task; messages: Message[] }
export type RestoreResult = { sessions: RestoredSession[]; quarantined: string[] }

const ID_RE = /^[0-9a-f]{16}$/
const ROLES: ReadonlySet<string> = new Set(['user', 'assistant', 'tool'])
const transcriptDir = (appDataDir: string) => join(appDataDir, 'transcripts')

// The id is checked against the strict pattern before any path is built, so traversal cannot reach the disk.
function transcriptFile(appDataDir: string, taskId: string): string {
  if (!ID_RE.test(taskId)) throw new Error('invalid task id')
  return join(transcriptDir(appDataDir), `${taskId}.json`)
}

// Only well-formed image references survive; bytes are never in a thread. The type is served back as-is, so it must be an image type.
const picsOf = (v: unknown[]) => v.flatMap((p) => {
  const o = (typeof p === 'object' && p !== null ? p : {}) as Record<string, unknown>
  return typeof o.id === 'string' && /^[a-f0-9]{32}$/.test(o.id) && typeof o.name === 'string' && typeof o.mediaType === 'string' && IMAGE_TYPES.has(o.mediaType) ? [{ id: o.id, name: o.name.slice(0, 120), mediaType: o.mediaType }] : []
}).slice(0, 4)

// Returns a clean copy of the messages, or null when v does not match the Message type.
export function checkMessages(v: unknown): Message[] | null {
  if (!Array.isArray(v)) return null
  const out: Message[] = []
  for (const item of v) {
    if (typeof item !== 'object' || item === null) return null
    const { role, content, detail, call, spawn, parent, done, at, endedAt, batch, pinned, notice, waited, pics } = item as Record<string, unknown>
    if (typeof role !== 'string' || !ROLES.has(role) || typeof content !== 'string') return null
    out.push({ role: role as Message['role'], content, ...(typeof detail === 'string' ? { detail } : {}), ...(notice === true ? { notice } : {}), ...(typeof waited === 'number' ? { waited } : {}), ...(typeof call === 'string' ? { call } : {}), ...(typeof spawn === 'string' ? { spawn } : {}), ...(typeof parent === 'string' ? { parent } : {}), ...(done === 'ok' || done === 'error' ? { done } : {}), ...(typeof at === 'number' ? { at } : {}), ...(typeof endedAt === 'number' ? { endedAt } : {}), ...(typeof batch === 'string' ? { batch } : {}), ...(pinned === true ? { pinned } : {}), ...(Array.isArray(pics) && pics.length ? { pics: picsOf(pics) } : {}) })
  }
  return out
}

// Writes the transcript atomically. Throws on a malformed message list, so nothing invalid is persisted.
export function saveTranscript(appDataDir: string, taskId: string, messages: Message[]): void {
  const file = transcriptFile(appDataDir, taskId)
  const clean = checkMessages(messages)
  if (clean === null) throw new Error('transcript messages do not match the Message shape')
  mkdirSync(transcriptDir(appDataDir), { recursive: true, mode: 0o700 })
  writeAtomic(file, JSON.stringify(clean, null, 2))
}

type ReadOutcome = Message[] | 'missing' | 'bad'

function readTranscript(file: string): ReadOutcome {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'
    return 'bad'
  }
  try {
    return checkMessages(JSON.parse(text)) ?? 'bad'
  } catch {
    return 'bad'
  }
}

// Restores every task in the store with its transcript. A missing transcript gives an empty list.
export function restoreSessions(appDataDir: string): RestoreResult {
  const tasks = openTaskStore(appDataDir).list()
  const sessions: RestoredSession[] = []
  const quarantined: string[] = []
  for (const task of tasks) {
    const file = transcriptFile(appDataDir, task.id)
    const outcome = readTranscript(file)
    if (outcome === 'missing') {
      sessions.push({ task, messages: [] })
    } else if (outcome === 'bad') {
      const moved = setAside(file)
      if (moved !== null) quarantined.push(moved)
      sessions.push({ task, messages: [] })
    } else {
      sessions.push({ task, messages: outcome })
    }
  }
  return { sessions, quarantined }
}
