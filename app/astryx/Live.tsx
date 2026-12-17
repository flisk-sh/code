// @ts-nocheck
// How a working task is going: the header line of its turn, and when the Background tasks tab offers itself.
import { useEffect, useRef, useState } from 'react'
import { Spinner } from '@astryxdesign/core/Spinner'
import { attention, duration, KEEP_COMMAND_MS, liveLine, liveWork, marks, workText } from '../web/model.js'
import { Mark, Marks } from './Steps'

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

// The header of a turn, closed or open. While it works: the model's own words for what it does now (what the command
// is for, "Reading a.js", the first clause of what it just said, else "Thinking"), the marks of what needs the person,
// and the time since the question. Its accessible name stays "Working, expand" / "Worked for 3m 50s, expand": the
// phrase is drawn, not read, here, because a live region inside a button is not announced. WorkSay reads it, outside.
// Once it ends: "Worked for 3m 50s" with the same marks. `parts` are the turn's calls and subagents.
export function WorkLine({ rows, parts, ask, card, alive, lost, busy, ms }) {
  const now = useNow()
  const { text } = liveLine(rows, now)
  const work = workText({ busy, ask, card, text })
  const shown = useHold(text, 1500)
  const label = work.label === text ? shown : work.label
  const { running, activeAt } = liveWork(rows)
  const since = rows.findLast((r) => r.role === 'user')?.at
  const quiet = busy && !ask && !running.length && activeAt && now - activeAt > 60_000 ? now - activeAt : 0
  const list = marks(attention(parts, { ask, alive, lost, quiet }), true)
  const worked = ms ? `Worked for ${duration(ms)}` : 'Worked'
  return (
    <span className="fl-line">
      <span aria-hidden="true">{busy ? <Spinner size="sm" label="In progress" isLabelHidden /> : <Mark state="done" />}</span>
      <span className="fl-sr">{busy ? (work.say === text ? 'Working, expand' : `${work.say}, expand`) : `${worked}, expand`}</span>
      <span className="fl-label" title={busy ? work.label : undefined} aria-hidden="true">{busy ? label.slice(0, 120) : worked}</span>
      <Marks list={list} />
      {busy && since && <span className="fl-time" aria-hidden="true">{duration(now - since)}</span>}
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
