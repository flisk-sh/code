// @ts-nocheck
// Babysit PRs (ADR-156): the hook that polls and proposes watches, and the rows that show them. Calls go through api.js.
import { useCallback, useEffect, useRef, useState } from 'react'
import { Badge } from '@astryxdesign/core/Badge'
import { Button } from '@astryxdesign/core/Button'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { Text } from '@astryxdesign/core/Text'
import { call } from '../web/api.js'
import { DEMO } from './agent'
import { openUrls, planText, stateLabel, unwatched } from './watches'

const fetchImpl = (url, init = {}) => fetch(url, { ...init, credentials: 'same-origin' })
const REFRESH_MS = 5000
const send = (url, method, body) => call(fetchImpl, url, { method, ...(body ? { body: JSON.stringify(body) } : {}) })
export const DAYS = [{ value: '1', label: '1 day' }, { value: '3', label: '3 days' }, { value: '7', label: '7 days' }]

// All watches, kept fresh. `chosen` holds the tasks whose mode is Babysit; each gets its open PRs proposed (ADR-156 point 1).
export function useBabysit(agent) {
  const [watches, setWatches] = useState([])
  const [chosen, setChosen] = useState({})
  const [note, setNote] = useState('')
  const [days, setDaysState] = useState(() => { try { return ['1', '3', '7'].includes(localStorage.getItem('fl-babysit-days')) ? localStorage.getItem('fl-babysit-days') : '7' } catch { return '7' } })
  const tried = useRef(new Set())
  const load = useCallback(async () => {
    if (DEMO) return
    const r = await send('/api/babysit', 'GET').catch(() => null)
    if (r?.ok) setWatches(r.body?.watches ?? [])
  }, [])
  useEffect(() => {
    load()
    const timer = setInterval(load, REFRESH_MS)
    return () => clearInterval(timer)
  }, [load])
  const id = agent.activeId
  const mine = watches.filter((w) => w.task === id)
  const open = openUrls(agent.rawTasks.find((t) => String(t.id) === String(id))?.pullRequests)
  const on = Boolean(id) && chosen[id] === true && agent.mode === 'autopilot'
  const missing = unwatched(open, mine)
  // A key per PR, or '' for the first ask of a task that has none yet. A removed watch is not proposed again.
  const wanted = on ? (open.length ? missing : ['']).map((u) => `${id}|${u}`).filter((k) => !tried.current.has(k)) : []
  useEffect(() => {
    if (wanted.length === 0) return
    wanted.forEach((k) => tried.current.add(k))
    send('/api/babysit', 'POST', { task: id, days: Number(days) }).then((r) => (r?.ok ? (setNote(''), load()) : setNote(r?.body?.error ?? 'Could not propose the pull requests.')))
  }, [wanted.join(), days])
  const act = async (promise) => {
    const r = await promise
    setNote(r?.ok ? '' : r?.body?.error ?? 'That did not work. Try again.')
    load()
  }
  return {
    watches,
    mine,
    on,
    days,
    note: note || (on && open.length === 0 && mine.length === 0 ? 'This task has no open pull requests yet. One it opens later will be proposed here.' : ''),
    chosen: Boolean(id) && chosen[id] === true,
    choose: (yes) => {
      for (const k of [...tried.current]) if (k.startsWith(`${id}|`)) tried.current.delete(k)
      setChosen((c) => ({ ...c, [id]: yes }))
    },
    setDays: (v) => {
      setDaysState(v)
      try { localStorage.setItem('fl-babysit-days', v) } catch { /* not remembered */ }
      mine.filter((w) => w.state === 'planned').forEach((w) => act(send(`/api/babysit/${encodeURIComponent(w.id)}`, 'POST', { days: Number(v) })))
    },
    start: (w) => act(send(`/api/babysit/${encodeURIComponent(w.id)}`, 'POST', { start: true })),
    remove: (w) => act(send(`/api/babysit/${encodeURIComponent(w.id)}`, 'DELETE')),
  }
}

// One row per watch. The planned schedule is shown before Start; nothing starts on its own.
export function BabysitRows({ babysit, watches, titleOf, onOpen }) {
  return (
    <VStack gap={2} hAlign="stretch">
      {watches.map((w) => (
        <HStack key={w.id} gap={2} vAlign="center" hAlign="between" wrap="wrap">
          <VStack gap={0}>
            <HStack gap={2} vAlign="center">
              <Text type="label" weight="semibold">#{w.number} {w.title ?? ''}</Text>
              <Badge label={stateLabel(w.state)} />
            </HStack>
            <Text type="supporting" color="secondary">{[w.why, w.state === 'planned' && planText(w.plan, w.until)].filter(Boolean).join(' · ')}</Text>
          </VStack>
          <HStack gap={2}>
            {onOpen && <Button label={titleOf(w.task)} size="sm" variant="ghost" onClick={() => onOpen(w.task)} />}
            {w.state === 'planned' && <Button label="Start" size="sm" variant="primary" onClick={() => babysit.start(w)} />}
            <Button label="Remove" size="sm" variant="ghost" onClick={() => babysit.remove(w)} />
          </HStack>
        </HStack>
      ))}
    </VStack>
  )
}

// The panel above the composer: this task's watches, or why there are none.
export function BabysitPanel({ babysit }) {
  if (babysit.mine.length === 0 && !babysit.note) return null
  return (
    <VStack gap={2} hAlign="stretch" className="fl-babysit">
      <Text as="h2" type="supporting" color="secondary" className="fl-h">Babysit PRs</Text>
      <BabysitRows babysit={babysit} watches={babysit.mine} />
      {babysit.note && <Text type="supporting" color="secondary">{babysit.note}</Text>}
    </VStack>
  )
}
