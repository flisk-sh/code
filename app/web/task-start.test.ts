import { describe, expect, test } from 'bun:test'
import { createPrettify } from './prettify.js'
import { mergeDraft, startNewTask } from './task-start.js'

const deps = (over = {}) => {
  const log: string[] = []
  return {
    log,
    deps: {
      create: async (goal: string) => ({ id: 7, goal }),
      select: (id: number) => log.push(`select ${id}`),
      deliver: async () => {},
      onNotice: (msg: string) => log.push(`notice ${msg}`),
      onRunning: (on: boolean) => log.push(`running ${on}`),
      onDone: () => log.push('done'),
      onFailed: (goal: string, id: number) => log.push(`failed ${goal} ${id}`),
      ...over,
    },
  }
}

describe('startNewTask', () => {
  test('returns true once the task exists, so the composer may clear', async () => {
    const { deps: d, log } = deps()
    expect(await startNewTask('fix it', d)).toBe(true)
    expect(log).toContain('select 7')
  })

  test('returns false and shows the error when the task is not created, so the typed text is kept', async () => {
    const { deps: d, log } = deps({
      create: async () => {
        throw new Error('HTTP 403')
      },
    })
    expect(await startNewTask('fix it', d)).toBe(false)
    expect(log.some((l) => l.startsWith('notice'))).toBe(true)
    expect(log).not.toContain('select 7')
    expect(log).not.toContain('failed fix it 7')
  })

  test('an empty goal creates nothing and returns false', async () => {
    const { deps: d, log } = deps()
    expect(await startNewTask('   ', d)).toBe(false)
    expect(log).toEqual([])
  })

  test('a failed first turn (429, offline) hands the text back so the composer can restore it', async () => {
    const { deps: d, log } = deps({
      deliver: async () => {
        throw new Error('boom')
      },
    })
    expect(await startNewTask('fix it', d)).toBe(true)
    await new Promise((r) => setTimeout(r, 0))
    expect(log.some((l) => l.startsWith('notice'))).toBe(true)
    expect(log).toContain('done')
    expect(log).toContain('failed fix it 7')
  })
})

describe('mergeDraft', () => {
  test('restores into an empty composer', () => expect(mergeDraft('', 'fix it')).toBe('fix it'))
  test('keeps what was typed meanwhile and puts the lost text before it', () => expect(mergeDraft('and also x', 'fix it')).toBe('fix it\nand also x'))
  test('a short text inside another word is still restored', () => expect(mergeDraft('book', 'ok')).toBe('ok\nbook'))
  test('does not duplicate text that is already there', () => {
    expect(mergeDraft('fix it', 'fix it')).toBe('fix it')
    expect(mergeDraft(undefined, 'fix it')).toBe('fix it')
  })
})

const make = (enhance: (t: string) => Promise<string>, value = 'fix login') => {
  const box = { value }
  const log: string[] = []
  const p = createPrettify({ box, enhance, onStatus: (s: string) => log.push(s), onBusy: () => {}, onUndoChange: (on: boolean) => log.push(`undo ${on}`) })
  return { box, log, p }
}

describe('createPrettify', () => {
  test('replaces the text and undo puts the typed text back', async () => {
    const { box, p } = make(async () => 'Fix the login bug.')
    expect(await p.run()).toBe(true)
    expect(box.value).toBe('Fix the login bug.')
    expect(p.undo()).toBe(true)
    expect(box.value).toBe('fix login')
    expect(p.canUndo()).toBe(false)
  })
  test('does nothing on an empty composer', async () => {
    const { p, log } = make(async () => 'x', '  ')
    expect(await p.run()).toBe(false)
    expect(log).toContain('Type a prompt first.')
  })
  test('keeps the text when the call fails', async () => {
    const { box, p } = make(async () => {
      throw new Error('offline')
    })
    expect(await p.run()).toBe(false)
    expect(box.value).toBe('fix login')
    expect(p.canUndo()).toBe(false)
  })
  test('does not overwrite text typed while it was working', async () => {
    const { box, p } = make(async () => 'better')
    const done = p.run()
    box.value = 'fix login now'
    expect(await done).toBe(false)
    expect(box.value).toBe('fix login now')
  })
  test('forget ends the undo and the line that offers it', async () => {
    const { p, log } = make(async () => 'Fix the login bug.')
    await p.run()
    p.forget()
    expect(p.canUndo()).toBe(false)
    expect(p.undo()).toBe(false)
    expect(log.at(-1)).toBe('')
  })
  test('undo hands focus back to the composer, since the Undo button hides itself', async () => {
    const { box, p } = make(async () => 'Fix the login bug.')
    let focused = 0
    Object.assign(box, { focus: () => { focused++ } })
    await p.run()
    p.undo()
    expect(focused).toBe(1)
  })
})
