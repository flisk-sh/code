import { describe, expect, test } from 'bun:test'
import { ACTIONS, buildKeymap, canonicalCombo, combosFor, DEFAULT_BINDINGS, eventCombo, findConflicts, KEYMAP, parseCombo, resolve, ShortcutError } from './shortcuts.js'
import { composing, escAction, shortcutKey, overlayOpen, wireZoom, FOCUS_TARGETS, focusById, handleKey, wireKeyboard } from './keyboard-wire.js'

const ev = (key: string, extra: Record<string, boolean> = {}) => ({
  key,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  ...extra,
})

describe('default keymap', () => {
  test('covers every action in ACTIONS', () => {
    const bound = new Set(KEYMAP.map((b) => b.action))
    for (const a of ACTIONS) expect(bound.has(a)).toBe(true)
  })

  test('has no conflicts', () => {
    expect(findConflicts(DEFAULT_BINDINGS)).toEqual([])
    expect(findConflicts(KEYMAP)).toEqual([])
  })

  test('is frozen', () => {
    expect(Object.isFrozen(KEYMAP)).toBe(true)
    expect(Object.isFrozen(KEYMAP[0])).toBe(true)
  })
})

describe('resolve', () => {
  test('maps each default combo to its action (Ctrl and Cmd both work for mod)', () => {
    expect(resolve(ev('Enter', { ctrlKey: true }))).toBe('send')
    expect(resolve(ev('Enter', { metaKey: true }))).toBe('send')
    expect(resolve(ev('Escape'))).toBe('cancel')
    expect(resolve(ev('M', { metaKey: true, shiftKey: true }))).toBe('toggleMode')
    expect(resolve(ev('T', { ctrlKey: true, shiftKey: true }))).toBe('focusTranscript')
    expect(resolve(ev('i', { ctrlKey: true, shiftKey: true }))).toBe('focusComposer')
    expect(resolve(ev('S', { metaKey: true, shiftKey: true }))).toBe('focusSidebar')
    expect(resolve(ev('g', { ctrlKey: true, shiftKey: true }))).toBe('focusGitPanel')
  })

  test('shift must match exactly', () => {
    expect(resolve(ev('Enter', { ctrlKey: true, shiftKey: true }))).toBeNull()
    expect(resolve(ev('m', { ctrlKey: true }))).toBeNull()
  })

  test('plain Enter and a bare letter do not match', () => {
    expect(resolve(ev('Enter'))).toBeNull()
    expect(resolve(ev('t'))).toBeNull()
  })

  test('escape with a modifier does not cancel', () => {
    expect(resolve(ev('Escape', { ctrlKey: true }))).toBeNull()
  })

  test('returns null for events without a key or with a non-object event', () => {
    expect(resolve({ ctrlKey: true } as never)).toBeNull()
    expect(resolve({ key: '', ctrlKey: true } as never)).toBeNull()
    expect(resolve(null as never)).toBeNull()
    expect(resolve(undefined as never)).toBeNull()
  })

  test('missing modifier fields count as false', () => {
    expect(resolve({ key: 'Escape' } as never)).toBe('cancel')
  })

  test('uses a custom keymap when given one', () => {
    const km = buildKeymap([{ combo: 'f1', action: 'focusSidebar' }])
    expect(resolve(ev('F1'), km)).toBe('focusSidebar')
    expect(resolve(ev('Escape'), km)).toBeNull()
  })

  test('does not mutate the event', () => {
    const e = ev('Enter', { ctrlKey: true })
    resolve(e)
    expect(e).toEqual(ev('Enter', { ctrlKey: true }))
  })
})

describe('eventCombo', () => {
  test('lowercases the key and reads modifiers', () => {
    expect(eventCombo(ev('K', { metaKey: true, shiftKey: true }))).toEqual({ mod: true, shift: true, key: 'k' })
  })

  test('null for a missing key', () => {
    expect(eventCombo({} as never)).toBeNull()
  })
})

describe('parseCombo and canonicalCombo', () => {
  test('parses modifiers and key', () => {
    expect(parseCombo('mod+shift+T')).toEqual({ mod: true, shift: true, key: 't' })
    expect(parseCombo('escape')).toEqual({ mod: false, shift: false, key: 'escape' })
  })

  test('canonical form ignores case and modifier order', () => {
    expect(canonicalCombo('Shift+Mod+T')).toBe('mod+shift+t')
    expect(canonicalCombo('mod+shift+t')).toBe('mod+shift+t')
  })

  test('rejects bad combos with BAD_COMBO', () => {
    for (const bad of ['', '   ', 'mod+', 'ctrl+k', 'alt+k', 'mod+mod+k', 'shift+shift+k', null, 3]) {
      try {
        parseCombo(bad as never)
        throw new Error(`expected a throw for ${String(bad)}`)
      } catch (e) {
        expect(e).toBeInstanceOf(ShortcutError)
        expect((e as ShortcutError).code).toBe('BAD_COMBO')
      }
    }
  })
})

describe('conflict detection', () => {
  test('flags two actions sharing a combo, even when written differently', () => {
    const conflicts = findConflicts([
      { combo: 'mod+shift+t', action: 'focusTranscript' },
      { combo: 'Shift+Mod+T', action: 'focusSidebar' },
    ])
    expect(conflicts).toEqual([{ combo: 'mod+shift+t', actions: ['focusTranscript', 'focusSidebar'] }])
  })

  test('buildKeymap throws CONFLICT when two actions share a combo', () => {
    try {
      buildKeymap([
        { combo: 'mod+enter', action: 'send' },
        { combo: 'mod+enter', action: 'cancel' },
      ])
      throw new Error('expected a throw')
    } catch (e) {
      expect((e as ShortcutError).code).toBe('CONFLICT')
      expect((e as Error).message).toContain('send')
      expect((e as Error).message).toContain('cancel')
    }
  })

  test('buildKeymap rejects an unknown action', () => {
    try {
      buildKeymap([{ combo: 'escape', action: 'explode' }])
      throw new Error('expected a throw')
    } catch (e) {
      expect((e as ShortcutError).code).toBe('BAD_ACTION')
    }
  })

  test('buildKeymap rejects a bad combo', () => {
    expect(() => buildKeymap([{ combo: 'ctrl+x', action: 'send' }])).toThrow(ShortcutError)
  })

  test('buildKeymap returns canonical, frozen entries', () => {
    const km = buildKeymap([{ combo: 'Mod+Enter', action: 'send' }])
    expect(km).toEqual([{ combo: 'mod+enter', action: 'send' }])
    expect(Object.isFrozen(km)).toBe(true)
  })
})

describe('combosFor', () => {
  test('lists combos bound to an action', () => {
    expect(combosFor('send')).toEqual(['mod+enter'])
    expect(combosFor('cancel')).toEqual(['escape'])
    expect(combosFor('nothing')).toEqual([])
  })
})

describe('keyboard wire', () => {
type Node = {
  tagName: string
  value: string
  focused: number
  submits: number
  blurred: number
  focus: () => void
  blur: () => void
  requestSubmit: () => void
  getAttribute: (n: string) => string | null
  setAttribute: (n: string, v: string) => void
}

// Fake document: a map of id -> node, a keydown listener list and an activeElement slot. No DOM.
function fakeDoc(ids: Record<string, string> = {}) {
  const nodes = new Map<string, Node>()
  const attrs = new Map<string, Map<string, string>>()
  const listeners: Array<(e: unknown) => void> = []
  const make = (tag: string, id: string): Node => {
    const a = new Map<string, string>()
    attrs.set(id, a)
    const node: Node = {
      tagName: tag,
      value: '',
      focused: 0,
      submits: 0,
      blurred: 0,
      focus() {
        node.focused++
        doc.activeElement = node
      },
      blur() {
        node.blurred++
        if (doc.activeElement === node) doc.activeElement = null
      },
      requestSubmit() {
        node.submits++
      },
      getAttribute: (n: string) => (a.has(n) ? (a.get(n) as string) : null),
      setAttribute: (n: string, v: string) => {
        a.set(n, String(v))
      },
    }
    return node
  }
  for (const [id, tag] of Object.entries(ids)) nodes.set(id, make(tag, id))
  const doc = {
    activeElement: null as Node | null,
    getElementById: (id: string) => nodes.get(id) ?? null,
    addEventListener: (type: string, fn: (e: unknown) => void) => {
      if (type === 'keydown') listeners.push(fn)
    },
    removeEventListener: (type: string, fn: (e: unknown) => void) => {
      if (type !== 'keydown') return
      const i = listeners.indexOf(fn)
      if (i >= 0) listeners.splice(i, 1)
    },
    dispatch(event: unknown) {
      for (const fn of [...listeners]) fn(event)
    },
    listenerCount: () => listeners.length,
    node: (id: string) => nodes.get(id) as Node,
    attr: (id: string, name: string) => attrs.get(id)?.get(name) ?? null,
  }
  return doc
}

const FULL_IDS: Record<string, string> = {
  composer: 'FORM',
  'composer-text': 'TEXTAREA',
  mode: 'SELECT',
  transcript: 'DIV',
  'new-task-text': 'INPUT',
  'git-panel': 'DIV',
}

function fakeEvent(key: string, extra: Record<string, boolean> = {}) {
  return {
    key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    isComposing: false,
    defaultPrevented: false,
    prevented: 0,
    preventDefault() {
      this.defaultPrevented = true
      this.prevented++
    },
    ...extra,
  }
}

describe('handleKey default behaviour', () => {
  test('mod+enter submits the composer form', () => {
    const doc = fakeDoc(FULL_IDS)
    const e = fakeEvent('Enter', { ctrlKey: true })
    expect(handleKey(e, doc)).toBe('send')
    expect(doc.node('composer').submits).toBe(1)
    expect(e.defaultPrevented).toBe(true)
  })

  test('meta+enter also sends', () => {
    const doc = fakeDoc(FULL_IDS)
    expect(handleKey(fakeEvent('Enter', { metaKey: true }), doc)).toBe('send')
    expect(doc.node('composer').submits).toBe(1)
  })

  test('mod+shift+m toggles the mode select and leaves the new value in place', () => {
    const doc = fakeDoc(FULL_IDS)
    doc.node('mode').value = 'ask'
    expect(handleKey(fakeEvent('M', { metaKey: true, shiftKey: true }), doc)).toBe('toggleMode')
    expect(doc.node('mode').value).toBe('autopilot')
    handleKey(fakeEvent('m', { ctrlKey: true, shiftKey: true }), doc)
    expect(doc.node('mode').value).toBe('ask')
  })

  test('escape blurs the focused element', () => {
    const doc = fakeDoc(FULL_IDS)
    doc.node('composer-text').focus()
    expect(handleKey(fakeEvent('Escape'), doc)).toBe('cancel')
    expect(doc.node('composer-text').blurred).toBe(1)
    expect(doc.activeElement).toBeNull()
  })

  test('escape with nothing focused is not handled and is not prevented', () => {
    const doc = fakeDoc(FULL_IDS)
    const e = fakeEvent('Escape')
    expect(handleKey(e, doc)).toBeNull()
    expect(e.defaultPrevented).toBe(false)
  })

  test('each panel-focus combo focuses its target element', () => {
    const doc = fakeDoc(FULL_IDS)
    expect(handleKey(fakeEvent('T', { ctrlKey: true, shiftKey: true }), doc)).toBe('focusTranscript')
    expect(doc.activeElement?.tagName).toBe('DIV')
    expect(handleKey(fakeEvent('i', { ctrlKey: true, shiftKey: true }), doc)).toBe('focusComposer')
    expect(doc.node('composer-text').focused).toBe(1)
    expect(handleKey(fakeEvent('S', { metaKey: true, shiftKey: true }), doc)).toBe('focusSidebar')
    expect(doc.node('new-task-text').focused).toBe(1)
    expect(handleKey(fakeEvent('g', { ctrlKey: true, shiftKey: true }), doc)).toBe('focusGitPanel')
    expect(doc.node('git-panel').focused).toBe(1)
  })

  test('a focus target missing from the document is not handled', () => {
    const doc = fakeDoc({ composer: 'FORM' })
    const e = fakeEvent('T', { ctrlKey: true, shiftKey: true })
    expect(handleKey(e, doc)).toBeNull()
    expect(e.defaultPrevented).toBe(false)
  })

  test('a missing composer means send is not handled', () => {
    const doc = fakeDoc({})
    expect(handleKey(fakeEvent('Enter', { ctrlKey: true }), doc)).toBeNull()
  })
})

describe('handleKey rules', () => {
  test('unbound keys return null and are not prevented', () => {
    const doc = fakeDoc(FULL_IDS)
    const e = fakeEvent('a')
    expect(handleKey(e, doc)).toBeNull()
    expect(e.defaultPrevented).toBe(false)
  })

  test('ignores an event that is already defaultPrevented', () => {
    const doc = fakeDoc(FULL_IDS)
    const e = fakeEvent('Enter', { ctrlKey: true })
    e.defaultPrevented = true
    expect(handleKey(e, doc)).toBeNull()
    expect(doc.node('composer').submits).toBe(0)
  })

  test('ignores events during IME composition', () => {
    const doc = fakeDoc(FULL_IDS)
    const e = fakeEvent('Enter', { ctrlKey: true, isComposing: true })
    expect(handleKey(e, doc)).toBeNull()
    expect(doc.node('composer').submits).toBe(0)
  })

  test('handles null and missing events without throwing', () => {
    const doc = fakeDoc(FULL_IDS)
    expect(handleKey(null, doc)).toBeNull()
    expect(handleKey(undefined, doc)).toBeNull()
  })

  test('a handler override replaces the default and still prevents the event', () => {
    const doc = fakeDoc(FULL_IDS)
    let calls = 0
    const e = fakeEvent('Enter', { ctrlKey: true })
    expect(handleKey(e, doc, { send: () => calls++ })).toBe('send')
    expect(calls).toBe(1)
    expect(doc.node('composer').submits).toBe(0)
    expect(e.defaultPrevented).toBe(true)
  })

  test('a handler override for an action that otherwise would not run still counts as handled', () => {
    const doc = fakeDoc({})
    let calls = 0
    expect(handleKey(fakeEvent('Escape'), doc, { cancel: () => calls++ })).toBe('cancel')
    expect(calls).toBe(1)
  })
})

describe('focusById', () => {
  test('gives a non-form container tabindex -1 so it can take focus', () => {
    const doc = fakeDoc({ transcript: 'DIV' })
    expect(focusById(doc, 'transcript')).toBe(true)
    expect(doc.attr('transcript', 'tabindex')).toBe('-1')
    expect(doc.node('transcript').focused).toBe(1)
  })

  test('leaves form controls without a tabindex change', () => {
    const doc = fakeDoc({ 'composer-text': 'TEXTAREA' })
    focusById(doc, 'composer-text')
    expect(doc.attr('composer-text', 'tabindex')).toBeNull()
  })

  test('keeps an existing tabindex', () => {
    const doc = fakeDoc({ transcript: 'DIV' })
    doc.node('transcript').setAttribute('tabindex', '0')
    focusById(doc, 'transcript')
    expect(doc.attr('transcript', 'tabindex')).toBe('0')
  })

  test('returns false for an unknown id or a null document', () => {
    expect(focusById(fakeDoc({}), 'nope')).toBe(false)
    expect(focusById(null, 'nope')).toBe(false)
  })
})

describe('FOCUS_TARGETS', () => {
  test('points only at ids that index.html defines', () => {
    const indexIds = new Set(['transcript', 'composer-text', 'new-task-text', 'git-panel'])
    for (const id of Object.values(FOCUS_TARGETS)) expect(indexIds.has(id)).toBe(true)
    expect(Object.isFrozen(FOCUS_TARGETS)).toBe(true)
  })
})

describe('wireKeyboard', () => {
  test('listens for keydown and runs shortcuts from the event stream', () => {
    const doc = fakeDoc(FULL_IDS)
    wireKeyboard(doc as never)
    expect(doc.listenerCount()).toBe(1)
    doc.dispatch(fakeEvent('Enter', { ctrlKey: true }))
    expect(doc.node('composer').submits).toBe(1)
  })

  test('returns an unsubscribe function that stops further handling', () => {
    const doc = fakeDoc(FULL_IDS)
    const off = wireKeyboard(doc as never)
    off()
    expect(doc.listenerCount()).toBe(0)
    doc.dispatch(fakeEvent('Enter', { ctrlKey: true }))
    expect(doc.node('composer').submits).toBe(0)
  })

  test('passes overrides through to handleKey', () => {
    const doc = fakeDoc(FULL_IDS)
    let sent = 0
    wireKeyboard(doc as never, { send: () => sent++ })
    doc.dispatch(fakeEvent('Enter', { ctrlKey: true }))
    expect(sent).toBe(1)
    expect(doc.node('composer').submits).toBe(0)
  })
})
})

describe('zoom shortcuts', () => {
  test('resolve maps Cmd+=, Cmd++, Cmd+- and Cmd+0', () => {
    expect(resolve(ev('=', { metaKey: true }))).toBe('zoomIn')
    expect(resolve(ev('+', { metaKey: true, shiftKey: true }))).toBe('zoomIn')
    expect(resolve(ev('+', { ctrlKey: true }))).toBe('zoomIn')
    expect(resolve(ev('-', { metaKey: true }))).toBe('zoomOut')
    expect(resolve(ev('0', { metaKey: true }))).toBe('zoomReset')
  })

  test('parseCombo reads a trailing plus as the plus key', () => {
    expect(parseCombo('mod++')).toEqual({ mod: true, shift: false, key: '+' })
    expect(parseCombo('mod+shift++')).toEqual({ mod: true, shift: true, key: '+' })
  })

  test('handleKey zooms, clamps and persists', () => {
    const store: Record<string, string> = {}
    const doc: any = {
      documentElement: { style: { zoom: '' } },
      defaultView: { localStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v } } },
    }
    const press = (e: any) => handleKey({ ...e, preventDefault() {} }, doc)
    expect(press(ev('=', { metaKey: true }))).toBe('zoomIn')
    expect(doc.documentElement.style.zoom).toBe('1.1')
    expect(store['flisk.zoom']).toBe('1.1')
    press(ev('-', { metaKey: true }))
    press(ev('-', { metaKey: true }))
    expect(doc.documentElement.style.zoom).toBe('0.9')
    for (let i = 0; i < 30; i++) press(ev('=', { metaKey: true }))
    expect(doc.documentElement.style.zoom).toBe('2')
    press(ev('0', { metaKey: true }))
    expect(doc.documentElement.style.zoom).toBe('1')
    expect(store['flisk.zoom']).toBe('1')
  })
})

describe('escAction', () => {
  const on = { canStop: true, changed: false, menuOpen: false }
  const esc = (target: object = {}) => ({ key: 'Escape', target })
  test('stops a running task, asks first when files changed, ignores fields and menus', () => {
    expect(escAction(esc(), on)).toBe('stop')
    expect(escAction(esc(), { ...on, changed: true })).toBe('confirm')
    expect(escAction(esc({ tagName: 'TEXTAREA' }), on)).toBeNull()
    expect(escAction(esc({ isContentEditable: true }), on)).toBeNull()
    expect(escAction(esc(), { ...on, menuOpen: true })).toBeNull()
    expect(escAction(esc(), { ...on, canStop: false })).toBeNull()
  })
})

describe('keys from other alphabets and input methods', () => {
  test('a letter of another alphabet counts as the Latin one on its key; Latin layouts keep theirs', () => {
    expect(shortcutKey({ key: 'т', code: 'KeyN' })).toBe('n')
    expect(shortcutKey({ key: 'В', code: 'KeyD' })).toBe('d')
    expect(shortcutKey({ key: 'N', code: 'KeyN' })).toBe('n')
    expect(shortcutKey({ key: 'n', code: 'KeyL' })).toBe('n') // Dvorak
    expect(shortcutKey({ key: 'Escape', code: 'Escape' })).toBe('escape')
    expect(shortcutKey({ key: 'х', code: 'BracketLeft' })).toBe('х')
  })
  test('an Enter that picks a word is not a submit, also as Safari sends it', () => {
    expect(composing({ nativeEvent: { isComposing: true } })).toBe(true)
    expect(composing({ nativeEvent: { isComposing: false }, keyCode: 229 })).toBe(true)
    expect(composing({ nativeEvent: { isComposing: false }, keyCode: 13 })).toBe(false)
  })
})

describe('overlayOpen', () => {
  const box = (width: number, height: number) => ({ getBoundingClientRect: () => ({ width, height }) })
  test('ignores closed menus that stay in the page with no size, so Esc can still stop a task', () => {
    expect(overlayOpen({ querySelectorAll: () => [box(0, 0), box(0, 0)] })).toBe(false)
    expect(overlayOpen({ querySelectorAll: () => [] })).toBe(false)
    expect(overlayOpen({ querySelectorAll: () => [box(0, 0), box(180, 120)] })).toBe(true)
  })
})

describe('wireZoom', () => {
  const fakeDoc = () => {
    let listener: ((e: any) => void) | undefined
    const store = new Map<string, string>()
    const doc: any = {
      documentElement: { style: {} as Record<string, string> },
      defaultView: { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } },
      addEventListener: (_: string, fn: any) => { listener = fn },
      removeEventListener: () => { listener = undefined },
    }
    return { doc, press: (e: any) => listener?.(e), store }
  }
  const key = (k: string, extra = {}) => ({ key: k, metaKey: true, preventDefault() { (this as any).defaultPrevented = true }, defaultPrevented: false, ...extra }) as any
  test('zooms with Cmd+= and Cmd+-, resets with Cmd+0, and leaves Esc and other keys alone', () => {
    const { doc, press, store } = fakeDoc()
    wireZoom(doc)
    const up = key('=')
    press(up)
    expect(doc.documentElement.style.zoom).toBe('1.1')
    expect(up.defaultPrevented).toBe(true)
    expect(store.get('flisk.zoom')).toBe('1.1')
    press(key('-'))
    press(key('-'))
    expect(doc.documentElement.style.zoom).toBe('0.9')
    press(key('0'))
    expect(doc.documentElement.style.zoom).toBe('1')
    const esc = key('Escape', { metaKey: false })
    press(esc)
    expect(esc.defaultPrevented).toBe(false)
    const enter = key('Enter')
    press(enter)
    expect(enter.defaultPrevented).toBe(false)
  })
  test('restores the saved zoom at startup', () => {
    const { doc, store } = fakeDoc()
    store.set('flisk.zoom', '1.3')
    wireZoom(doc)
    expect(doc.documentElement.style.zoom).toBe('1.3')
  })
})
