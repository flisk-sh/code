// @ts-nocheck
// Plan limits where people work: a ring in the composer footer and a banner above the composer. The numbers are only
// what Claude Code reported (rate_limit_event, or its local `/usage` command), as of the time shown; never estimated.
import { useCallback, useEffect, useState } from 'react'
import { Icon } from '@astryxdesign/core/Icon'
import { XMarkIcon } from '@heroicons/react/24/outline'
import { Button } from '@astryxdesign/core/Button'
import { Popover } from '@astryxdesign/core/Popover'
import { ProgressBar } from '@astryxdesign/core/ProgressBar'
import { VStack } from '@astryxdesign/core/Stack'
import { Text } from '@astryxdesign/core/Text'
import { getUsage } from '../web/api.js'
import { bannerShows, resetsLong } from '../web/model.js'
import { DEMO } from './agent'

const fetchImpl = (url, init = {}) => fetch(url, { ...init, credentials: 'same-origin' })
export const USAGE_URL = 'https://claude.ai/settings/usage'
const WINDOWS = [['fiveHour', '5-hour limit', '5-hour'], ['sevenDay', 'Weekly · all models', 'weekly']]
const DISMISS_KEY = 'fl-limit-dismissed'

const clock = (t) => t.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
const sameDay = (a, b) => a.toDateString() === b.toDateString()
/** "Resets at 10:30 PM" today, "Resets Sat 1:00 PM" later. Local time. */
export const resetsRow = (sec, now = Date.now()) => {
  const t = new Date(sec * 1000)
  return sameDay(t, new Date(now)) ? `Resets at ${clock(t)}` : `Resets ${t.toLocaleDateString([], { weekday: 'short' })} ${clock(t)}`
}
export const ago = (ms, now = Date.now()) => {
  const m = Math.floor((now - ms) / 60_000)
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : `${Math.floor(m / 1440)} d ago`
}
export const levelOf = (u) => (u >= 1 ? 'full' : u >= 0.8 ? 'near' : u >= 0.6 ? 'mid' : 'ok')

/**
 * The active login's windows that have not reset yet. A snapshot older than its window's reset is dropped, not shown.
 * With no known active login, a single account's limits are still unambiguous.
 */
export function currentLimits(report, now = Date.now()) {
  const ids = Object.keys(report?.limits ?? {})
  const id = report?.active?.id ?? (ids.length === 1 ? ids[0] : null)
  const l = id ? report.limits[id] : null
  if (!l) return null
  const rows = WINDOWS.flatMap(([key, label, short]) => (l[key] && l[key].resetsAt * 1000 > now ? [{ key, label, short, ...l[key] }] : []))
  return rows.length ? { rows, seenAt: l.seenAt, account: report.active, worst: rows.reduce((a, r) => (r.utilization > a.utilization ? r : a), rows[0]) } : null
}

// The report is read often (cheap, local); the real `/usage` refresh runs once at start and when the popover opens.
export function useLimits() {
  const [report, setReport] = useState(null)
  const [, tick] = useState(0)
  const read = useCallback(() => getUsage(fetchImpl, 'today').then((r) => setReport((old) => ({ ...r, canRefresh: old?.canRefresh })), () => {}), [])
  const refresh = useCallback(() => fetchImpl('/api/usage/refresh', { method: 'POST' }).then((r) => (r.ok ? r.json() : null)).then((r) => r && setReport(r), () => {}), [])
  useEffect(() => {
    if (DEMO) return setReport({ active: { id: 'a', label: 'me@example.com', plan: 'max' }, limits: { a: { fiveHour: { utilization: 0.86, resetsAt: Date.now() / 1000 + 5400 }, sevenDay: { utilization: 0.81, resetsAt: Date.now() / 1000 + 3 * 86400 }, seenAt: Date.now() - 240_000 } } })
    refresh()
    const timer = setInterval(() => { read(); tick((n) => n + 1) }, 30_000)
    return () => clearInterval(timer)
  }, [read, refresh])
  return { current: currentLimits(report), canRefresh: report?.canRefresh === true, refresh: DEMO ? () => {} : refresh, reload: read }
}

function Ring({ u }) {
  const r = 7
  const c = 2 * Math.PI * r
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <circle cx="9" cy="9" r={r} className="fl-lim-track" />
      <circle cx="9" cy="9" r={r} className="fl-lim-arc" strokeDasharray={`${Math.min(u, 1) * c} ${c}`} transform="rotate(-90 9 9)" />
    </svg>
  )
}

export function LimitRing({ limits, onSeeAll }) {
  const [open, setOpen] = useState(false)
  const cur = limits.current
  if (!cur) return null
  const w = cur.worst
  const pct = (u) => Math.round(u * 100)
  return (
    <Popover placement="above" alignment="end" width={300} label="Plan usage limits" isOpen={open} onOpenChange={(o) => { setOpen(o); if (o) limits.refresh() }} content={
      <VStack gap={3} hAlign="stretch" className="fl-lim-pop">
        <VStack gap={0.5}>
          <Text weight="semibold">Plan usage limits{cur.account?.plan ? ` · ${cur.account.plan}` : ''}</Text>
          {cur.account?.label && <Text type="supporting" color="secondary">{cur.account.label}</Text>}
        </VStack>
        {cur.rows.map((x) => (
          <VStack gap={1} hAlign="stretch" key={x.key}>
            <div className="fl-lim-row"><Text>{x.label}</Text><Text color="secondary">{pct(x.utilization)}%</Text></div>
            <ProgressBar label={x.label} isLabelHidden value={Math.min(pct(x.utilization), 100)} max={100} variant={{ full: 'error', near: 'warning' }[levelOf(x.utilization)] ?? 'neutral'} />
            <Text type="supporting" color="secondary">{resetsRow(x.resetsAt)}</Text>
          </VStack>
        ))}
        <Text type="supporting" color="secondary">As of {ago(cur.seenAt)}. {limits.canRefresh ? 'Read when this opens and after each turn.' : 'Updates after each turn.'}</Text>
        <Button label="See all" variant="ghost" size="sm" onClick={() => { setOpen(false); onSeeAll() }} />
      </VStack>
    }>
      {(trigger) => <Button label={`Plan usage limits: ${pct(w.utilization)}% of the ${w.short} limit used`} variant="ghost" size="sm" isIconOnly className={`fl-lim-btn is-${levelOf(w.utilization)}`} icon={<Ring u={w.utilization} />} {...trigger} />}
    </Popover>
  )
}

const dismissed = () => { try { return JSON.parse(localStorage.getItem(DISMISS_KEY) ?? '{}') } catch { return {} } }

// One line above the composer: at 100%, or from 80% while no turn works (the ring already tints and holds the numbers
// while one does). Closing it is remembered per window and level until that window resets.
export function LimitsBanner({ limits, busy }) {
  const [gone, setGone] = useState(dismissed)
  const cur = limits.current
  if (!cur) return null
  const mark = (x) => `${x.resetsAt}:${levelOf(x.utilization)}`
  const show = cur.rows.filter((x) => bannerShows(x.utilization, busy) && gone[x.key] !== mark(x)).sort((a, b) => b.utilization - a.utilization)[0]
  if (!show) return null
  return (
    <div className="fl-lim-banner" role="status">
      <span>{show.utilization >= 1 ? `Usage limit reached · ${show.short}` : `Approaching ${show.short} usage limit`} · {resetsLong(show.resetsAt)}</span>
      <Button label="Dismiss" variant="ghost" size="sm" isIconOnly icon={<Icon icon={XMarkIcon} size="sm" />} onClick={() => {
        const next = { ...dismissed(), [show.key]: mark(show) }
        try { localStorage.setItem(DISMISS_KEY, JSON.stringify(next)) } catch { /* private mode: closed for now only */ }
        setGone(next)
      }} />
    </div>
  )
}
