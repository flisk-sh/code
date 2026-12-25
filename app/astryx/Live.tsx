// @ts-nocheck
// How a working task is going: the header line of its turn, and when the Background tasks tab offers itself.
import { useEffect, useRef, useState } from 'react'
import { Spinner } from '@astryxdesign/core/Spinner'
import { attention, duration, KEEP_COMMAND_MS, liveLine, liveWork, marks, waitText, workText } from '../web/model.js'
import { Marks } from './Steps'

function useNow() {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  return now
}

// A value that changes at most once in `ms`: the newest one waits its turn. So a line is read before it is replaced.
function useHold(value, ms) {
  const [shown, setShown] = useState(value)
  const at = useRef(Date.now())
  useEffect(() => {
    if (value === shown) return
    const t = setTimeout(() => { at.current = Date.now(); setShown(value) }, Math.max(0, at.current + ms - Date.now()))
    return () => clearTimeout(t)
  }, [value, shown, ms])
  return shown
}

// The line under a working turn, in the model's own words (command description, "Reading a.js", the first clause of
// what it just said, else "Thinking"), with the marks of what needs the person and the time since the question. The
// phrase is drawn, not read, here: WorkSay reads it. `parts` are the turn's calls and subagents.
export function WorkLine({ rows, parts, alive, lost }) {
  const now = useNow()
  const { text } = liveLine(rows, now)
  const shown = useHold(text, 1500)
  const { running, activeAt } = liveWork(rows)
  const since = rows.findLast((r) => r.role === 'user')?.at
  const quiet = !running.length && activeAt && now - activeAt > 60_000 ? now - activeAt : 0
  return (
    <span className="fl-line">
      <Spinner size="sm" label="In progress" isLabelHidden />
      <span className="fl-label" title={shown} aria-hidden="true">{shown.slice(0, 120)}</span>
      <Marks list={marks(attention(parts, { alive, lost, quiet }), true)} />
      {since && <span className="fl-time" aria-hidden="true">{duration(now - since)}</span>}
    </span>
  )
}

// What a screen reader hears of the live phrase, outside the header button: the phrase at most every 5 seconds, and the
// last one after the rest if it changed meanwhile (a value held for 5s, then let through). Polite, always.
export function WorkSay({ rows, busy, ask, card }) {
  const now = useNow()
  const { text } = liveLine(rows, now)
  const work = workText({ busy, ask, card, text })
  const spoken = useHold(useHold(text, 1500), 5000)
  return <span className="fl-sr" role="status" aria-live="polite" aria-atomic="true">{busy ? (work.say === text ? spoken : work.say).slice(0, 120) : ''}</span>
}

// A wait for the provider, in the thread: one sentence whose seconds count down.
export function WaitLine({ row }) {
  return waitText(row, useNow())
}

// The Background tasks tab appears when a run starts agents, or a command has run for a while, without taking the
// person away from what they read. Once for each turn, so a tab they closed stays closed until the next one.
export function useOfferParallel(agent, add) {
  const offered = useRef(new Set())
  const { running, fanout } = agent.parallel
  const turn = `${agent.activeId}:${agent.rows.findLast((r) => r.role === 'user')?.key}`
  const since = Math.min(...running.filter((c) => c.kind === 'command').map((c) => c.startedAt ?? Infinity))
  const agents = fanout
  useEffect(() => {
    if (offered.current.has(turn) || (!agents && since === Infinity)) return
    const offer = () => {
      offered.current.add(turn)
      add('parallel')
    }
    const t = setTimeout(offer, agents ? 0 : Math.max(0, since + KEEP_COMMAND_MS - Date.now()))
    return () => clearTimeout(t)
  }, [turn, agents, since])
}
