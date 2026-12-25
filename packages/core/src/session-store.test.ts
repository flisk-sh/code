import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { checkMessages, restoreSessions, saveTranscript } from './session-store'
import { openTaskStore } from './tasks'
import { bootRestore, bootSummary } from './session-boot'

const setup = () => {
  const root = mkdtempSync(join(tmpdir(), 'session-store-'))
  const app = join(root, 'app')
  return { root, app, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

const transcriptPath = (app: string, id: string) => join(app, 'transcripts', `${id}.json`)

const msgs = [
  { role: 'user' as const, content: 'hello' },
  { role: 'assistant' as const, content: 'hi there' },
  { role: 'tool' as const, content: 'ok' },
]

test('restores tasks with their saved transcripts', () => {
  const { app, cleanup } = setup()
  try {
    const store = openTaskStore(app)
    const a = store.create('First task')
    const b = store.create('Second task')
    saveTranscript(app, a.id, msgs)

    const { sessions, quarantined } = restoreSessions(app)
    expect(quarantined).toEqual([])
    expect(sessions.map((s) => s.task.id).sort()).toEqual([a.id, b.id].sort())
    expect(sessions.find((s) => s.task.id === a.id)?.messages).toEqual(msgs)
    expect(sessions.find((s) => s.task.id === b.id)?.messages).toEqual([])
  } finally {
    cleanup()
  }
})

test('no tasks and no transcripts dir restores nothing without throwing', () => {
  const { app, cleanup } = setup()
  try {
    expect(restoreSessions(app)).toEqual({ sessions: [], quarantined: [] })
  } finally {
    cleanup()
  }
})

test('a task with a missing transcript restores with an empty list and no quarantine', () => {
  const { app, cleanup } = setup()
  try {
    const t = openTaskStore(app).create('No transcript yet')
    const result = restoreSessions(app)
    expect(result.sessions).toEqual([{ task: t, messages: [] }])
    expect(result.quarantined).toEqual([])
  } finally {
    cleanup()
  }
})

test('corrupt JSON transcript is renamed aside and skipped', () => {
  const { app, cleanup } = setup()
  try {
    const t = openTaskStore(app).create('Corrupt')
    mkdirSync(join(app, 'transcripts'), { recursive: true })
    writeFileSync(transcriptPath(app, t.id), '{"not json')

    const { sessions, quarantined } = restoreSessions(app)
    expect(sessions).toEqual([{ task: t, messages: [] }])
    expect(quarantined.length).toBe(1)
    expect(quarantined[0]).toStartWith(`${transcriptPath(app, t.id)}.corrupt-`)
    expect(existsSync(transcriptPath(app, t.id))).toBe(false)
    expect(readFileSync(quarantined[0]!, 'utf8')).toBe('{"not json')
  } finally {
    cleanup()
  }
})

test('transcript with a bad role or extra shape is quarantined', () => {
  const { app, cleanup } = setup()
  try {
    const t = openTaskStore(app).create('Bad shape')
    mkdirSync(join(app, 'transcripts'), { recursive: true })
    writeFileSync(transcriptPath(app, t.id), JSON.stringify([{ role: 'system', content: 'x' }]))
    const { sessions, quarantined } = restoreSessions(app)
    expect(sessions[0]?.messages).toEqual([])
    expect(quarantined.length).toBe(1)
  } finally {
    cleanup()
  }
})

test('non-array transcript and non-string content are quarantined', () => {
  const { app, cleanup } = setup()
  try {
    const store = openTaskStore(app)
    const a = store.create('Object root')
    const b = store.create('Number content')
    mkdirSync(join(app, 'transcripts'), { recursive: true })
    writeFileSync(transcriptPath(app, a.id), JSON.stringify({ messages: [] }))
    writeFileSync(transcriptPath(app, b.id), JSON.stringify([{ role: 'user', content: 42 }]))
    const { sessions, quarantined } = restoreSessions(app)
    expect(quarantined.length).toBe(2)
    expect(sessions.every((s) => s.messages.length === 0)).toBe(true)
  } finally {
    cleanup()
  }
})

test('repeated corruption never overwrites an earlier quarantined file', () => {
  const { app, cleanup } = setup()
  try {
    const t = openTaskStore(app).create('Twice corrupt')
    mkdirSync(join(app, 'transcripts'), { recursive: true })
    writeFileSync(transcriptPath(app, t.id), 'bad one')
    const first = restoreSessions(app).quarantined
    writeFileSync(transcriptPath(app, t.id), 'bad two')
    const second = restoreSessions(app).quarantined
    expect(first.length).toBe(1)
    expect(second.length).toBe(1)
    expect(second[0]).not.toBe(first[0])
    expect(readFileSync(first[0]!, 'utf8')).toBe('bad one')
    expect(readFileSync(second[0]!, 'utf8')).toBe('bad two')
  } finally {
    cleanup()
  }
})

test('saveTranscript rejects a malformed message list and writes nothing', () => {
  const { app, cleanup } = setup()
  try {
    const t = openTaskStore(app).create('Reject')
    expect(() => saveTranscript(app, t.id, [{ role: 'robot', content: 'x' } as never])).toThrow()
    expect(existsSync(transcriptPath(app, t.id))).toBe(false)
  } finally {
    cleanup()
  }
})

test('saveTranscript overwrites atomically and leaves no tmp files behind', () => {
  const { app, cleanup } = setup()
  try {
    const t = openTaskStore(app).create('Overwrite')
    saveTranscript(app, t.id, msgs)
    saveTranscript(app, t.id, [msgs[0]!])
    const { sessions } = restoreSessions(app)
    expect(sessions[0]?.messages).toEqual([msgs[0]!])
    const names = readdirSync(join(app, 'transcripts'))
    expect(names).toEqual([`${t.id}.json`])
  } finally {
    cleanup()
  }
})

test('path traversal ids are refused before any path is built', () => {
  const { root, app, cleanup } = setup()
  try {
    mkdirSync(app, { recursive: true })
    for (const bad of ['../evil', '../../evil', 'ABCDEF0123456789', '0123456789abcdef/../x', '', 'g'.repeat(16)]) {
      expect(() => saveTranscript(app, bad, msgs)).toThrow()
    }
    expect(existsSync(join(root, 'evil.json'))).toBe(false)
    expect(existsSync(join(dirname(app), 'evil.json'))).toBe(false)
    expect(existsSync(join(app, 'transcripts'))).toBe(false)
  } finally {
    cleanup()
  }
})

test('checkMessages keeps only role and content and rejects non-arrays', () => {
  expect(checkMessages([{ role: 'user', content: 'a', extra: 1 }])).toEqual([{ role: 'user', content: 'a' }])
  expect(checkMessages({ role: 'user', content: 'a' })).toBeNull()
  expect(checkMessages([null])).toBeNull()
  expect(checkMessages([])).toEqual([])
})

test('checkMessages keeps when a row started and ended and the batch of a subagent', () => {
  const rows = [
    { role: 'tool' as const, content: 'Ran bun test', call: 'c1', at: 1, endedAt: 2 },
    { role: 'tool' as const, content: 'Agent look', spawn: 's1', batch: 'msg_1', at: 3 },
  ]
  expect(checkMessages(rows)).toEqual(rows)
  expect(checkMessages([{ role: 'tool', content: 'x', endedAt: 'soon', batch: 4 }])).toEqual([{ role: 'tool', content: 'x' }])
})

test('restore reads a transcript for each task independently of listing order', () => {
  const { app, cleanup } = setup()
  try {
    const store = openTaskStore(app)
    const ids = [store.create('one').id, store.create('two').id, store.create('three').id]
    for (const id of ids) saveTranscript(app, id, [{ role: 'user', content: `for ${id}` }])
    const { sessions } = restoreSessions(app)
    for (const s of sessions) expect(s.messages).toEqual([{ role: 'user', content: `for ${s.task.id}` }])
    expect(sessions.length).toBe(3)
  } finally {
    cleanup()
  }
})

describe('session boot', () => {
const setup = () => {
  const root = mkdtempSync(join(tmpdir(), 'session-boot-'))
  const app = join(root, 'app')
  return { root, app, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

const msgs = [
  { role: 'user' as const, content: 'hello' },
  { role: 'assistant' as const, content: 'hi there' },
]

test('a missing app data dir restores nothing and does not fail', () => {
  const { app, cleanup } = setup()
  try {
    const r = bootRestore(app)
    expect(r.failed).toBe(false)
    expect(r.sessions).toEqual([])
    expect(r.quarantinedCount).toBe(0)
  } finally {
    cleanup()
  }
})

test('valid tasks and transcripts are restored', () => {
  const { app, cleanup } = setup()
  try {
    const store = openTaskStore(app)
    const a = store.create('First task')
    store.create('Second task')
    saveTranscript(app, a.id, msgs)

    const r = bootRestore(app)
    expect(r.failed).toBe(false)
    expect(r.quarantinedCount).toBe(0)
    expect(r.sessions).toHaveLength(2)
    expect(r.sessions.find((s) => s.task.id === a.id)?.messages).toEqual(msgs)
  } finally {
    cleanup()
  }
})

test('a corrupt transcript is quarantined, not thrown, and its task still restores', () => {
  const { app, cleanup } = setup()
  try {
    const t = openTaskStore(app).create('Has a bad transcript')
    const dir = join(app, 'transcripts')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${t.id}.json`), '{not json')

    const r = bootRestore(app)
    expect(r.failed).toBe(false)
    expect(r.quarantinedCount).toBe(1)
    expect(r.sessions).toEqual([{ task: t, messages: [] }])
    expect(existsSync(join(dir, `${t.id}.json`))).toBe(false)
    expect(readdirSync(dir).some((n) => n.includes('.corrupt-'))).toBe(true)
  } finally {
    cleanup()
  }
})

test('a corrupt task file is skipped and the other tasks still restore', () => {
  const { app, cleanup } = setup()
  try {
    const store = openTaskStore(app)
    const good = store.create('Good task')
    const badId = '0123456789abcdef'
    writeFileSync(join(app, 'tasks', `${badId}.json`), 'garbage')

    const r = bootRestore(app)
    expect(r.failed).toBe(false)
    expect(r.sessions.map((s) => s.task.id)).toEqual([good.id])
  } finally {
    cleanup()
  }
})

test('an app data dir that cannot be created reports failed instead of throwing', () => {
  const { app, cleanup } = setup()
  try {
    writeFileSync(app, 'a regular file, not a directory')
    const r = bootRestore(join(app, 'nested'))
    expect(r.failed).toBe(true)
    expect(r.sessions).toEqual([])
  } finally {
    cleanup()
  }
})

test('bootSummary shows counts only, never goals or message text', () => {
  const { app, cleanup } = setup()
  try {
    const store = openTaskStore(app)
    store.create('SECRET GOAL TEXT')
    mkdirSync(join(app, 'threads'))
    for (const id of ['a', 'b']) writeFileSync(join(app, 'threads', `${id}.json`), '{}')
    const summary = bootSummary(bootRestore(app))
    expect(summary).toStartWith('found 2 saved task(s), restored 1 terminal session(s)')
    expect(summary).toContain('quarantined 0 corrupt file(s)')
    expect(summary).not.toContain('SECRET GOAL TEXT')
  } finally {
    cleanup()
  }
})

test('bootSummary reports a failed restore in one line', () => {
  expect(bootSummary({ sessions: [], quarantinedCount: 0, failed: true })).toContain('skipped')
})
})

test('checkMessages keeps a saved picture only with a well-formed id and an image type', () => {
  const id = 'a'.repeat(32)
  const rows = [{ role: 'user', content: 'x', pics: [{ id, name: 'a.png', mediaType: 'image/png' }, { id, name: 'b', mediaType: 'text/html' }, { id: '../x', name: 'c', mediaType: 'image/png' }] }]
  expect(checkMessages(rows)![0]!.pics).toEqual([{ id, name: 'a.png', mediaType: 'image/png' }])
})
