// @ts-nocheck
// Token usage (ADR-145): per provider, per account, per model, for today / this week / all. Numbers are what each
// provider reported. A call with no usage is shown as "not reported", never estimated. Plan limits appear only when
// Claude Code itself reported them, with the time it did.
import { useCallback, useEffect, useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { useImperativeAlertDialog } from '@astryxdesign/core/AlertDialog'
import { Banner } from '@astryxdesign/core/Banner'
import { Card } from '@astryxdesign/core/Card'
import { EmptyState } from '@astryxdesign/core/EmptyState'
import { Icon } from '@astryxdesign/core/Icon'
import { ProgressBar } from '@astryxdesign/core/ProgressBar'
import { Selector } from '@astryxdesign/core/Selector'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { Text, Heading } from '@astryxdesign/core/Text'
import { ChartBarIcon } from '@heroicons/react/24/outline'
import { getUsage } from '../web/api.js'
import { describeError } from '../web/dom.js'
import { DEMO } from './agent'
import { SetAside } from './SetAside'

const REFRESH_MS = 10_000
const fetchImpl = (url, init = {}) => fetch(url, { ...init, credentials: 'same-origin' })
const RANGES = [{ value: 'today', label: 'Today' }, { value: 'week', label: 'This week' }, { value: 'all', label: 'All time' }]
const PROVIDERS = { flisk: 'Flisk', nexus: 'Nexus', 'opencode-go': 'OpenCode Go', openrouter: 'OpenRouter', chatgpt: 'ChatGPT plan', 'claude-local': 'Claude (this computer)' }
const EMPTY = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, turns: 0, unreported: 0 }
const DEMO_REPORT = {
  rows: [
    { provider: 'claude-local', accountId: 'a', accountLabel: 'me@example.com', plan: 'max', model: 'claude-sonnet-5-5', input: 182400, output: 21300, cacheRead: 910000, cacheWrite: 40200, turns: 14, unreported: 0 },
    { provider: 'claude-local', accountId: 'b', accountLabel: 'work@example.com', plan: 'pro', model: 'claude-haiku-5-5', input: 9100, output: 800, cacheRead: 0, cacheWrite: 0, turns: 3, unreported: 0 },
    { provider: 'flisk', accountId: 'key-1', accountLabel: 'Flisk key ...ab12', model: 'flisk-wolf-chat', input: 52000, output: 6100, cacheRead: 0, cacheWrite: 0, turns: 9, unreported: 2 },
  ],
  totals: { ...EMPTY, input: 243500, output: 28200, cacheRead: 910000, cacheWrite: 40200, turns: 26, unreported: 2 },
  limits: { a: { fiveHour: { utilization: 0.42, resetsAt: Date.now() / 1000 + 7200 }, sevenDay: { utilization: 0.18, resetsAt: Date.now() / 1000 + 4 * 86400 }, seenAt: Date.now() } },
}

export const fmtTokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n))

// The report for one range, kept fresh while the page is open. A failure to load is shown, never thrown.
export function useUsage(range) {
  const [state, setState] = useState({ report: null, error: '' })
  const load = useCallback(async () => {
    if (DEMO) return setState({ report: DEMO_REPORT, error: '' })
    try {
      setState({ report: await getUsage(fetchImpl, range), error: '' })
    } catch (err) {
      // Keep the last report only if it is for this period; a stale one under a new label would mislead.
      setState((s) => ({ report: s.report?.range === range ? s.report : null, error: describeError(err) }))
    }
  }, [range])
  useEffect(() => {
    load()
    const timer = setInterval(load, REFRESH_MS)
    return () => clearInterval(timer)
  }, [load])
  return { ...state, reload: load }
}

const when = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
// A row whose every call reported nothing shows "not reported", not a misleading 0.
const cells = (r) => (r.turns > 0 && r.unreported === r.turns ? ['not reported', 'not reported', 'not reported', String(r.turns)] : [fmtTokens(r.input), fmtTokens(r.output), `${fmtTokens(r.cacheRead)} / ${fmtTokens(r.cacheWrite)}`, String(r.turns)])

function Limit({ name, w }) {
  const pct = Math.round(w.utilization * 100)
  const bar = Math.min(pct, 100)
  return (
    <VStack gap={1} hAlign="stretch">
      <HStack hAlign="between"><Text>{name}</Text><Text color="secondary">{pct}% used, resets {new Date(w.resetsAt * 1000).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}</Text></HStack>
      <ProgressBar label={name} isLabelHidden value={bar} max={100} />
    </VStack>
  )
}

function Account({ acct, limit, onRemoved }) {
  // Not window.confirm or alert: the Mac app's web view shows neither.
  const confirm = useImperativeAlertDialog()
  const [failed, setFailed] = useState('')
  const remove = async () => {
    confirm.hide()
    const r = await fetchImpl(`/api/usage/account?id=${encodeURIComponent(acct.id)}`, { method: 'DELETE' }).catch(() => null)
    setFailed(r?.ok ? '' : (await r?.json().catch(() => null))?.error ?? 'Could not remove it.')
    onRemoved()
  }
  const sum = acct.rows.reduce((s, r) => ({ ...s, input: s.input + r.input, output: s.output + r.output }), { input: 0, output: 0 })
  // An account whose every call reported nothing shows that, not a misleading "0 in / 0 out".
  const none = acct.rows.length > 0 && acct.rows.every((r) => r.turns > 0 && r.unreported === r.turns)
  return (
    <Card padding={4}>
      <VStack gap={3} hAlign="stretch">
        <HStack hAlign="between" vAlign="center">
          <VStack gap={0.5}>
            <Text weight="semibold">{acct.label}{acct.plan ? ` (${acct.plan})` : ''}</Text>
            <Text type="supporting" color="secondary">{PROVIDERS[acct.provider] ?? acct.provider}</Text>
          </VStack>
          <HStack gap={2} vAlign="center">
            <Text color="secondary">{none ? 'not reported' : acct.rows.length === 0 ? 'nothing used from Flisk Code in this period' : `${fmtTokens(sum.input)} in / ${fmtTokens(sum.output)} out`}</Text>
            {acct.id.startsWith('key-') && !DEMO && <Button label="Remove" variant="ghost" onClick={() => confirm.show({ title: `Remove ${acct.label} and its usage history?`, description: 'This cannot be undone.', actionLabel: 'Remove', onAction: remove })} />}
          </HStack>
        </HStack>
        {failed && <Banner status="error" title={failed} />}
        {confirm.element}
        {acct.rows.length > 0 && <table className="fl-usage-table">
          <thead><tr><th>Model</th><th>Input</th><th>Output</th><th>Cache read / write</th><th>Requests</th></tr></thead>
          <tbody>
            {acct.rows.map((r) => (
              <tr key={r.model}>
                <td title={r.model}>{r.model}</td>
                {cells(r).map((c, i) => <td key={i}>{c}</td>)}
              </tr>
            ))}
            {acct.rows.some((r) => r.unreported > 0) && <tr><td colSpan={5}><Text type="supporting" color="secondary">{acct.rows.reduce((n, r) => n + r.unreported, 0)} request(s) did not report tokens (not reported, not estimated).</Text></td></tr>}
          </tbody>
        </table>}
        {limit && (
          <VStack gap={2} hAlign="stretch">
            {limit.fiveHour && <Limit name="5-hour limit" w={limit.fiveHour} />}
            {limit.sevenDay && <Limit name="Weekly limit" w={limit.sevenDay} />}
            <Text type="supporting" color="secondary">As reported by Claude Code at {when(limit.seenAt)}.</Text>
          </VStack>
        )}
      </VStack>
    </Card>
  )
}

// The numbers on top, the same on every Flisk site (flisk-sh/.github ADR-0022). Code counts no cost, so none is shown.
function Totals({ t }) {
  const none = t.turns > 0 && t.unreported === t.turns
  const tiles = [['Requests', String(t.turns), ''], ['Tokens', t.unreported === t.turns ? 'Tokens not reported' : fmtTokens(t.input + t.output), none ? '' : `${fmtTokens(t.input)} in / ${fmtTokens(t.output)} out`]]
  return (
    <HStack gap={3} wrap="wrap">
      {tiles.map(([name, value, about]) => (
        <Card key={name} padding={4} style={{ flex: '1 1 160px' }}>
          <VStack gap={1}>
            <Text color="secondary">{name}</Text>
            <Heading level={2}>{value}</Heading>
            {about && <Text type="supporting" color="secondary">{about}</Text>}
          </VStack>
        </Card>
      ))}
    </HStack>
  )
}

export function UsagePage({ status, inDialog = false }) {
  const [range, setRange] = useState('today')
  const { report: loaded, error, reload } = useUsage(range)
  const report = loaded && (DEMO || loaded.range === range) ? loaded : null
  // Provider, then account: one login or key is one card. The same email on two providers would not merge.
  const accounts = []
  for (const r of report?.rows ?? []) {
    const key = `${r.provider}|${r.accountId}`
    let a = accounts.find((x) => x.key === key)
    if (!a) accounts.push((a = { key, provider: r.provider, label: r.accountLabel, plan: r.plan, id: r.accountId, rows: [] }))
    a.rows.push(r)
  }
  // A login with plan limits but no tokens in this period still gets its card, so the limits are never hidden.
  for (const [id, n] of Object.entries(report?.names ?? {})) if (!accounts.some((x) => x.id === id)) accounts.push({ key: `${n.provider}|${id}`, provider: n.provider, label: n.label, plan: n.plan, id, rows: [] })
  accounts.sort((x, y) => x.provider.localeCompare(y.provider) || x.label.localeCompare(y.label))
  const t = report?.totals
  return (
    <VStack gap={4} hAlign="stretch" className="fl-usage" style={inDialog ? undefined : { height: '100%', overflow: 'auto', padding: 24 }}>
      <HStack gap={3} vAlign="center" hAlign="between">
        <VStack gap={1}>
          {!inDialog && <Heading level={1} type="display-2">Usage</Heading>}
          <Text color="secondary">Tokens as each provider reported them, per account and model. Nothing here is estimated.</Text>
        </VStack>
        <Selector label="Period" value={range} onChange={setRange} options={RANGES} width={160} />
      </HStack>
      <SetAside status={status} only="usage.json" />
      {report?.newer && <Banner status="warning" title="This history is from a newer Flisk Code" description="It is left as it is, and nothing is added to it. Update Flisk Code to see and continue it." />}
      {error && <Banner status="error" title="Could not load usage" description={error} />}
      {t && t.turns > 0 && <Totals t={t} />}
      {!report && !error && <Text color="secondary">Loading usage...</Text>}
      {report && accounts.length === 0 && !error && <EmptyState icon={<Icon icon={ChartBarIcon} size="md" />} title="No usage in this period" description="Tokens are counted as tasks run." />}
      {accounts.map((a) => <Account key={a.key} acct={a} limit={report.limits?.[a.id]} onRemoved={reload} />)}
      {report?.undoBytes >= 1e6 && <Text type="supporting" color="secondary">Undo history takes {fmtTokens(report.undoBytes)}B on this computer. Archived tasks lose theirs after 14 days, or sooner when all of it is over 1 GB.</Text>}
    </VStack>
  )
}
