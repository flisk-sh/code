// The composer's microphone: a person talks, and the words are typed into the message box. It never sends.
// The listening is done by app/web/voice-mic.js, the shared Flisk mic (copied from flisk-sh/gel), in a frame of Flisk Inference.
// @ts-nocheck
import { useEffect, useRef } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { Icon } from '@astryxdesign/core/Icon'
import { MicrophoneIcon } from '@heroicons/react/24/outline'

export function VoiceMic({ value, setValue }) {
  const button = useRef(null)
  const held = useRef(value)
  held.current = value
  const set = useRef(setValue)
  set.current = setValue
  // The composer keeps its words in React, so the shared mic gets an object that reads and writes them.
  useEffect(() => window.voiceMic?.(button.current, {
    get value() { return held.current },
    set value(words) { held.current = words; set.current(words) },
    addEventListener() {},
    dispatchEvent() {},
    focus() { button.current.closest('.astryx-chat-composer')?.querySelector('[contenteditable=true]')?.focus() },
    getBoundingClientRect: () => (button.current.closest('.astryx-chat-composer') ?? button.current).getBoundingClientRect(),
  }), [])
  return <span className="fl-mic-wrap"><Button ref={button} label="Talk" variant="ghost" size="sm" isIconOnly className="fl-mic" icon={<Icon icon={MicrophoneIcon} size="sm" />} /></span>
}
