// Babysit PRs (ADR-156): the hook that polls and proposes watches, and the rows that show them. Calls go through api.js.
import { useCallback, useEffect, useRef, useState } from 'react'
import { Badge } from '@astryxdesign/core/Badge'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { Text } from '@astryxdesign/core/Text'
import { call } from '../web/api.js'
import { DEMO } from './agent'
import { afterCreate, startMode } from './default-mode'
import { openUrls, planText, stateLabel, unwatched } from './watches'

const fetchImpl = (url, init = {}) => fetch(url, { ...init, credentials: 'same-origin' })
const REFRESH_MS = 5000
const AUTOPILOT_REFUSED = 'Autopilot was not turned on.'
const send = (url, method, body) => call(fetchImpl, url, { method, ...(body ? { body: JSON.stringify(body) } : {}) })
export const DAYS = [{ value: '1', label: '1 day' }, { value: '3', label: '3 days' }, { value: '7', label: '7 days' }]

const savedDays = (): string => {
  try {
    const saved = localStorage.getItem('fl-babysit-days')
    return saved === '1' || saved === '3' ? saved : '7'
  } catch {
    return '7'
  }
}

// All watches, kept fresh while there is something to see: a watch, a task set to Babysit, or the Schedules page.
// `chosen` holds the tasks whose mode is Babysit ('' is the task not made yet); each gets its open PRs proposed (ADR-156 point 1).
export function useBabysit(agent: any, scheduled = false) {
  const [watches, setWatches] = useState<any[]>([])
  const [chosen, setChosen] = useState<Record<string, boolean>>({})
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [days, setDaysState] = useState(savedDays)
  const tried = useRef(new Set<string>())
  const last = useRef('')
  const load = useCallback(async () => {
    if (DEMO) return
    const r = await send('/api/babysit', 'GET').catch(() => null)
    const next = r?.ok ? (r.body?.watches ?? []) : null
    if (next === null || JSON.stringify(next) === last.current) return
    last.current = JSON.stringify(next)
    setWatches(next)
  }, [])
  const id: string = agent.activeId ?? ''
  const mine = watches.filter((w) => w.task === id)
  const live = watches.length > 0 || scheduled || Object.values(chosen).some(Boolean)
  const liveRef = useRef(live)
  liveRef.current = live
  useEffect(() => {
    load()
    const timer = setInterval(() => {
      if (liveRef.current && !document.hidden) load()
    }, REFRESH_MS)
    return () => clearInterval(timer)
  }, [load])
  useEffect(() => { if (scheduled) load() }, [scheduled])
  const setNote = (text: string, task = id) => setNotes((n) => ({ ...n, [task]: text }))
  const forget = (task: string) => setChosen((c) => ({ ...c, [task]: false }))
  // The task made from the composer takes over the choice made before it existed.
  useEffect(() => {
    if (!agent.made) return
    setChosen((c) => afterCreate(c, agent.made, agent.defaultMode))
  }, [agent.made])
  // A new task starts on the saved default: Babysit PRs is picked there when that is the default.
  useEffect(() => {
    if (startMode(agent.defaultMode, true).babysit) setChosen((c) => ({ ...c, '': true }))
  }, [agent.defaultMode])
  // Autopilot was refused on the approvals page: the choice goes with it.
  useEffect(() => { if (agent.notice === AUTOPILOT_REFUSED) forget(id) }, [agent.notice])
  const open = openUrls(agent.rawTasks.find((t: any) => String(t.id) === id)?.pullRequests)
  const on = id !== '' && chosen[id] === true && agent.mode === 'autopilot'
  const missing = on ? unwatched(open, mine) : []
  // A key per PR. A removed watch is not proposed again, a failed ask can be tried again.
  const wanted = missing.filter((u) => !tried.current.has(`${id}|${u}`))
  useEffect(() => {
    if (wanted.length === 0) return
    const keys = wanted.map((u) => `${id}|${u}`)
    keys.forEach((k) => tried.current.add(k))
    send('/api/babysit', 'POST', { task: id, days: Number(days), urls: wanted }).then((r) => {
      if (r?.ok) {
        setNote('')
        load()
      } else {
        keys.forEach((k) => tried.current.delete(k))
        setNote(r?.body?.error ?? 'Could not propose the pull requests.')
      }
    })
  }, [wanted.join(), days])
  const act = async (promise: Promise<any>) => {
    const r = await promise
    setNote(r?.ok ? '' : r?.body?.error ?? 'That did not work. Try again.')
    load()
  }
  const noOpen = on && open.length === 0 && mine.length === 0
  return {
    watches,
    mine,
    days,
    note: notes[id] || (noOpen ? 'This task has no open pull requests yet. One it opens later will be proposed here.' : ''),
    chosen: chosen[id] === true,
    choose: (yes: boolean) => {
      for (const k of [...tried.current]) if (k.startsWith(`${id}|`)) tried.current.delete(k)
      setChosen((c) => ({ ...c, [id]: yes }))
    },
    setDays: (v: string) => {
      setDaysState(v)
      try {
        localStorage.setItem('fl-babysit-days', v)
      } catch {
        /* not remembered */
      }
      mine.filter((w) => w.state === 'planned').forEach((w) => act(send(`/api/babysit/${encodeURIComponent(w.id)}`, 'POST', { days: Number(v) })))
    },
    start: (w: any) => act(send(`/api/babysit/${encodeURIComponent(w.id)}`, 'POST', { start: true })),
    retry: (w: any) => act(send(`/api/babysit/${encodeURIComponent(w.id)}`, 'POST', { retry: true })),
    remove: (w: any) => act(send(`/api/babysit/${encodeURIComponent(w.id)}`, 'DELETE')),
  }
}

// One row per watch. The planned schedule is shown before Start; nothing starts on its own.
export function BabysitRows({ babysit, watches, titleOf, onOpen }: { babysit: any; watches: any[]; titleOf?: (id: string) => string; onOpen?: (id: string) => void }) {
  return (
    <VStack gap={2} hAlign="stretch">
      {watches.map((w) => {
        const row = <HStack gap={2} vAlign="center" hAlign="between" wrap="wrap">
          <VStack gap={0}>
            <HStack gap={2} vAlign="center">
              <Text type="label" weight="semibold">#{w.number} {w.title ?? ''}</Text>
              <span className="fl-state"><Badge label={stateLabel(w.state)} /></span>
            </HStack>
            <Text type="supporting" color="secondary">{[w.why && w.why[0].toUpperCase() + w.why.slice(1), w.state === 'planned' && planText(w.plan, w.until)].filter(Boolean).join(' · ')}</Text>
          </VStack>
          <HStack gap={2} vAlign="center" style={{ marginLeft: 'auto' }}>
            {onOpen && titleOf && <Button label={titleOf(w.task)} size="sm" variant="ghost" onClick={() => onOpen(w.task)} />}
            <Text type="supporting"><a href={w.url} target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'underline' }}>Open on GitHub</a></Text>
            {w.state === 'needs-you' && <Button label="Retry" size="sm" variant="secondary" onClick={() => babysit.retry(w)} />}
            {w.state === 'planned' && <Button label="Start" size="sm" variant="primary" onClick={() => babysit.start(w)} />}
            <Button label="Remove" size="sm" variant="ghost" onClick={() => babysit.remove(w)} />
          </HStack>
        </HStack>
        // On the Scheduled page a watch is a card, like a routine there.
        return onOpen ? <Card key={w.id} padding={3}>{row}</Card> : <div key={w.id}>{row}</div>
      })}
    </VStack>
  )
}

// The panel above the composer: this task's watches, or why there are none.
export function BabysitPanel({ babysit }: { babysit: any }) {
  if (babysit.mine.length === 0 && !babysit.note) return null
  return (
    <VStack gap={2} hAlign="stretch" className="fl-babysit">
      <Text as="h2" type="supporting" color="secondary" className="fl-h">Babysit PRs</Text>
      <BabysitRows babysit={babysit} watches={babysit.mine} />
      {babysit.note && <Text type="supporting" color="secondary">{babysit.note}</Text>}
    </VStack>
  )
}
