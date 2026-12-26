// @ts-nocheck
// Skills (ADR-129), in the model picker's layout, as a part of the message box. The message box is the search: the
// /word at the caret filters the list, anywhere in a long message and any number of times. Picking replaces only that
// word, and nothing runs until sent.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Item } from '@astryxdesign/core/Item'
import { Spinner } from '@astryxdesign/core/Spinner'
import { Text } from '@astryxdesign/core/Text'
import { BoltIcon, CpuChipIcon, Squares2X2Icon } from '@heroicons/react/24/outline'
import { DEMO } from './agent'
import { skillKey } from './factory-steps'

const DEMO_SKILLS = ['commit', 'code-review', 'pr-fast-lane', 'pr-reviewer', 'pr-opener', 'flisk-build', 'flisk-doctor', 'flisk-release'].map((name) => ({ name, description: 'A skill from your own folder.' }))

// A family is the first word of a name that at least three skills share.
function familiesOf(skills) {
  const count = new Map()
  for (const s of skills) count.set(s.name.split('-')[0], (count.get(s.name.split('-')[0]) ?? 0) + 1)
  const of = (s) => (count.get(s.name.split('-')[0]) >= 3 ? s.name.split('-')[0] : 'other')
  const list = [...new Set(skills.map(of))].sort((a, b) => (a === 'other') - (b === 'other') || a.localeCompare(b))
  return { of, list }
}

const Mark = ({ children }) => <span className="fl-mark" aria-hidden="true">{children}</span>
// The mouse must not take the focus from the message box.
const stay = (e) => e.preventDefault()

// The /word that ends at the caret, if the caret is in this message box.
function wordAtCaret(host) {
  const sel = window.getSelection()
  const node = sel?.anchorNode
  if (!sel?.isCollapsed || node?.nodeType !== 3 || !host?.querySelector('[contenteditable]')?.contains(node)) return null
  const hit = /(^|\s)\/([\w:-]*)$/.exec(node.textContent.slice(0, sel.anchorOffset))
  return hit && { node, start: sel.anchorOffset - hit[2].length - 1, end: sel.anchorOffset, query: hit[2].toLowerCase() }
}
const keyOf = (w) => w && `${w.start}:${w.query}`

// Composer commands share the / list with skills, and come first. `/model nexus` is handled when the message is sent.
const COMMANDS = [{ name: 'model', command: true, description: 'Switch the provider or model, or run /model nexus' }]

// `toggle` is a ref the Skills button calls: it closes the list however it was opened, a typed / included.
export function SkillMenu({ value, forced, setForced, toggle, onCommand, children }) {
  const [skills, setSkills] = useState(DEMO ? DEMO_SKILLS : null)
  const [rail, setRail] = useState('all')
  const [at, setAt] = useState(0)
  const [word, setWord] = useState(null)
  const [closed, setClosed] = useState(null)
  const [failed, setFailed] = useState(false)
  const host = useRef(null)
  const caret = useRef(null)
  const active = useRef(null)
  const query = word?.query ?? ''
  const wanted = forced || Boolean(word && keyOf(word) !== closed)

  useEffect(() => {
    const read = () => {
      setWord(wordAtCaret(host.current))
      const sel = window.getSelection()
      if (sel?.rangeCount && host.current?.querySelector('[contenteditable]')?.contains(sel.anchorNode)) caret.current = sel.getRangeAt(0).cloneRange()
    }
    // Escape holds only while its /word is there. Ordinary typing ends a list opened by the button, so Enter sends.
    const typed = () => {
      read()
      if (wordAtCaret(host.current)) return
      setClosed(null)
      setForced(false)
    }
    document.addEventListener('selectionchange', read)
    host.current?.addEventListener('input', typed)
    const box = host.current
    return () => { document.removeEventListener('selectionchange', read); box?.removeEventListener('input', typed) }
  }, [])
  // A sent or cleared box starts over: the next / opens the list again.
  useEffect(() => {
    if (value.trim()) return
    setClosed(null)
    setWord(null)
  }, [value])
  useEffect(() => {
    if (!wanted) return void setRail('all')
    if (DEMO) return
    setFailed(false)
    fetch('/api/skills', { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((b) => setSkills(b.skills ?? []))
      .catch(() => { setSkills([]); setFailed(true) })
  }, [wanted])
  const { of, list } = useMemo(() => familiesOf(skills ?? []), [skills])
  // A typed search looks through every family, names first, then descriptions.
  const shown = useMemo(() => {
    const all = [...(skills ?? [])].sort((a, b) => list.indexOf(of(a)) - list.indexOf(of(b)))
    if (!query) return rail === 'all' ? all : all.filter((s) => of(s) === rail)
    const rank = (s) => (s.name.toLowerCase() === query ? 0 : s.name.toLowerCase().startsWith(query) ? 1 : s.name.toLowerCase().includes(query) ? 2 : s.description.toLowerCase().includes(query) ? 3 : 4)
    return all.filter((s) => rank(s) < 4).sort((a, b) => rank(a) - rank(b))
  }, [skills, list, of, rail, query])
  // "/mod", "/model" and the like list the command first, so the skills list does not open on its own for them.
  const commands = useMemo(() => (query && 'model'.startsWith(query) ? COMMANDS : []), [query])
  const items = useMemo(() => [...commands, ...shown], [commands, shown])
  // A /word that matches nothing is just text: the panel goes away and Enter sends.
  const isOpen = forced || (wanted && (items.length > 0 || failed))
  useEffect(() => { setAt(0) }, [query, rail, isOpen])
  // Braces: scrollIntoView returns a promise in new browsers, and React would call it as a cleanup.
  useEffect(() => { active.current?.scrollIntoView({ block: 'nearest' }) }, [at])

  const close = () => { setForced(false); setClosed(keyOf(wordAtCaret(host.current) ?? word)) }
  toggle.current = () => (isOpen ? close() : setForced(true))
  // A press anywhere else closes it. Its own button and the message box are inside the host.
  useEffect(() => {
    if (!isOpen) return
    const away = (e) => { if (!host.current?.contains(e.target)) close() }
    document.addEventListener('pointerdown', away)
    return () => document.removeEventListener('pointerdown', away)
  })
  // The caret goes on the /word, so the browser's own insertText keeps the rest of the message and undo.
  const selectWord = () => {
    const box = host.current.querySelector('[contenteditable]')
    const now = wordAtCaret(host.current)
    box.focus()
    const sel = window.getSelection()
    if (now) sel.setBaseAndExtent(now.node, now.start, now.node, now.end)
    else if (caret.current && box.contains(caret.current.startContainer)) { sel.removeAllRanges(); sel.addRange(caret.current) }
    else { sel.selectAllChildren(box); sel.collapseToEnd() }
    return { sel, now }
  }
  // Opened by a button: the arrow keys and Enter work in the message box, so the caret goes there.
  useEffect(() => { if (forced && !wordAtCaret(host.current)) selectWord() }, [forced])
  const pick = (name) => {
    setForced(false)
    const { sel, now } = selectWord()
    const before = !now && /\S$/.test(sel.anchorNode?.textContent.slice(0, sel.anchorOffset) ?? '') ? ' ' : ''
    document.execCommand('insertText', false, `${before}/${name} `)
  }
  // A command is not inserted: the /word is removed and the composer runs it.
  const run = (name) => {
    setForced(false)
    selectWord()
    document.execCommand('insertText', false, '')
    onCommand?.(name)
  }
  const choose = (item) => (item.unavailable ? undefined : item.command ? run(item.name) : pick(item.name))
  const keys = (e) => {
    // Keys that finish an input-method composition belong to the input method.
    if (!isOpen || e.nativeEvent.isComposing || e.keyCode === 229) return
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (step) setAt((i) => (i + step + items.length) % (items.length || 1))
    else if (e.key === 'Escape') close()
    else {
      const does = skillKey(e, items[at], word)
      // Tab with nothing typed for the list leaves it, like Tab anywhere else.
      if (does === 'leave') close()
      if (does !== 'choose') return
      choose(items[at])
    }
    e.preventDefault()
    e.stopPropagation()
  }
  const railButton = (id, name, icon) => (
    <button key={id} type="button" aria-pressed={rail === id} title={name} onMouseDown={stay} onClick={() => setRail(id)}><Mark>{icon}</Mark><span className="fl-mp-rail-name">{name}</span></button>
  )

  return (
    <div className="fl-skills-host" ref={host} onKeyDownCapture={keys}>
      {isOpen && (
        <div className={`fl-mp-split fl-skills${skills === null && !failed ? ' is-loading' : ''}`}>
          <div className="fl-mp-rail" role="group" aria-label="Skill families">
            {railButton('all', 'All', <Squares2X2Icon width="16" height="16" />)}
            {list.map((f) => railButton(f, f, <BoltIcon width="16" height="16" />))}
          </div>
          <div className="fl-skills-list" role="listbox" aria-label="Skills">
            {items.map((s, i) => (
              <div key={s.command ? `command:${s.name}` : s.name} ref={i === at ? active : undefined} role="option" aria-disabled={Boolean(s.unavailable)} tabIndex={-1} aria-selected={i === at} onMouseDown={stay} onMouseMove={() => setAt(i)} onClick={() => choose(s)}>
                <Item density="compact" startContent={<Mark>{s.command ? <CpuChipIcon width="16" height="16" /> : <BoltIcon width="16" height="16" />}</Mark>} label={`/${s.name}`} description={<span className="fl-skill-desc">{s.unavailable ? `Cannot be used: ${s.unavailable}` : s.description}</span>} endContent={!s.command && s.source ? <Text type="supporting" color="secondary" className="fl-skill-source">{s.source}</Text> : undefined} />
              </div>
            ))}
            {!items.length && <p className="fl-mp-meta" role={failed ? 'alert' : undefined}>{failed ? 'Could not load your skills. Close this list and open it again.' : skills === null ? <><Spinner size="sm" aria-hidden /> Loading skills…</> : query ? 'No command or skill matches.' : 'No skills or commands in the project’s .claude or in ~/.claude.'}</p>}
          </div>
        </div>
      )}
      {children}
    </div>
  )
}
