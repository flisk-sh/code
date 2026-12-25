// @ts-nocheck
// The quiet row under a message (Copy, Fork, Pin, Read aloud, then when it was said), and the thread's pinned list.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu'
import { Icon } from '@astryxdesign/core/Icon'
import { IconButton } from '@astryxdesign/core/IconButton'
import { HStack } from '@astryxdesign/core/Stack'
import { useClipboard } from '@astryxdesign/core/hooks'
import { CheckIcon, ClipboardDocumentIcon, SpeakerWaveIcon, StopCircleIcon } from '@heroicons/react/24/outline'
import { ago, duration, plainText, truncate } from '../web/model.js'

const line = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' }

export const BranchGlyph = (props) => (
  <svg {...line} {...props}>
    <circle cx="6.5" cy="18" r="2" /><circle cx="17.5" cy="6" r="2" /><path d="M6.5 4v12M17.5 8c0 5-11 3-11 8" />
  </svg>
)

export const PrGlyph = (props) => (
  <svg {...line} {...props}>
    <circle cx="6.5" cy="6" r="2" /><circle cx="6.5" cy="18" r="2" /><circle cx="17.5" cy="18" r="2" /><path d="M6.5 8v8M17.5 16V9a3 3 0 0 0-3-3H11M13 3.5 10.5 6 13 8.5" />
  </svg>
)

// Heroicons has no push pin. Filled once pinned.
const pin = <path d="M8.5 4h7l-1 6.5 3 2.5v2h-11v-2l3-2.5zM12 15v5.5" />
export const PinGlyph = (props) => <svg {...line} {...props}>{pin}</svg>
const PinnedGlyph = (props) => <svg {...line} {...props} fill="currentColor">{pin}</svg>

// The browser's own voice. Where there is none, no Read aloud button is drawn.
const speech = window.speechSynthesis && window.SpeechSynthesisUtterance ? window.speechSynthesis : null

export function useReadAloud(thread) {
  const [reading, setReading] = useState('')
  // The utterances now queued. Held here, so none is collected before its end event.
  const queued = useRef([])
  // Opening another thread, or leaving the page, ends the reading.
  useEffect(() => () => { queued.current = []; speech?.cancel(); setReading('') }, [thread])
  const toggle = speech && ((key, markdown) => {
    queued.current = []
    speech.cancel()
    const list = reading === key ? [] : plainText(markdown).split(/\n+/).filter((p) => p.trim()).map((p) => new SpeechSynthesisUtterance(p))
    queued.current = list
    setReading(list.length ? key : '')
    const done = () => queued.current === list && setReading('')
    for (const u of list) {
      u.onerror = done
      if (u === list.at(-1)) u.onend = done
      speech.speak(u)
    }
  })
  return { reading, toggle }
}

// "2 minutes ago" moves on by itself. A time that was never written down is not shown.
const twiceAMinute = (changed) => {
  const timer = setInterval(changed, 30_000)
  return () => clearInterval(timer)
}

// The server's line that a turn was cut short. It is not part of what the assistant said.
export const s20MessageNote = (row) => row.role === 'assistant' && /^Interrupted: /.test(row.text ?? '')

export function Actions({ text, at, ms, waited, pinned, onFork, onPin, onRead, reading }) {
  const { copy, isCopied } = useClipboard({ announce: 'Copied' })
  const button = (label, icon, onClick, props) => <IconButton label={label} tooltip={label} variant="ghost" size="sm" icon={<Icon icon={icon} size="sm" />} onClick={onClick} {...props} />
  const when = useSyncExternalStore(twiceAMinute, () => ago(at))
  return (
    <HStack gap={0.5} vAlign="center" role="group" aria-label="Message actions" className={pinned || reading ? 'fl-actions is-held' : 'fl-actions'}>
      {button(isCopied ? 'Copied' : 'Copy', isCopied ? CheckIcon : ClipboardDocumentIcon, () => copy(text))}
      {onFork && button('Fork from here', BranchGlyph, onFork)}
      {onPin && button(pinned ? 'Unpin' : 'Pin', pinned ? PinnedGlyph : PinGlyph, onPin, { 'aria-pressed': pinned === true })}
      {onRead && button(reading ? 'Stop reading' : 'Read aloud', reading ? StopCircleIcon : SpeakerWaveIcon, onRead)}
      {when && <span className="fl-when" title={`${new Date(at).toLocaleString()}${ms ? ` · worked ${duration(ms)}` : ''}${waited ? ` · waited ${duration(waited)} for you` : ''}`}>{when}</span>}
    </HStack>
  )
}

// In the task header while anything is pinned: each entry brings its message into view.
export function Pinned({ rows, onShow }) {
  const pins = rows.filter((r) => r.pinned)
  if (!pins.length) return null
  return (
    <DropdownMenu
      menuMaxHeight={360}
      hasChevron={false}
      button={{ label: 'Pinned messages', variant: 'ghost', size: 'sm', icon: <Icon icon={PinnedGlyph} size="sm" />, children: String(pins.length) }}
      items={pins.map((r) => ({ id: r.key, label: truncate(`${r.role === 'user' ? 'You: ' : ''}${plainText(r.text).replace(/\s+/g, ' ')}`, 60), onClick: () => onShow(r.key) }))}
    />
  )
}
