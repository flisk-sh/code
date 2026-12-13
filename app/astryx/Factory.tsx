// @ts-nocheck
// The Factory screen (ADR-158): goals, their checks and plan, what waits for the person, Stop. It only draws what
// /api/factory says; the grant and every merge click happen on the approvals page.
import { useCallback, useEffect, useState } from 'react'
import { Badge } from '@astryxdesign/core/Badge'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { Selector } from '@astryxdesign/core/Selector'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { Text, Heading } from '@astryxdesign/core/Text'
import { TextArea } from '@astryxdesign/core/TextArea'
import { describeError } from '../web/dom.js'
import { DEMO, openApprovals } from './agent'

async function call(path, body) {
  const res = await fetch(path, body ? { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : { credentials: 'same-origin' })
  const got = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(got.error ?? `request failed (${res.status})`)
  return got
}

const MODES = [{ value: 'co', label: 'Co-Factory: asks at each merge' }, { value: 'auto', label: 'Auto-Factory: asks once' }]
const LINE = (label, text, color = 'secondary') => <Text type="supporting" color={color}>{label ? `${label}: ` : ''}{text}</Text>

function RunCard({ r, act }) {
  const [answer, setAnswer] = useState('')
  const to = (what, extra) => () => act(() => call(`/api/factory/${r.id}`, { do: what, ...extra }))
  const waiting = r.state === 'approval' || r.items.some((i) => i.card)
  const s = r.scorecard
  return (
    <Card padding={3}>
      <VStack gap={2} hAlign="stretch">
        <HStack gap={2} vAlign="center" hAlign="between" wrap="wrap">
          <Text type="label" weight="semibold">{r.goal}</Text>
          <HStack gap={2}>
            {r.state === 'proposed' && <Button label="Plan" variant="primary" size="sm" onClick={to('plan')} />}
            {waiting && openApprovals && <Button label="Open approvals" variant="primary" size="sm" onClick={openApprovals} />}
            {r.state === 'running' && <Button label="Pause" variant="secondary" size="sm" onClick={to('pause')} />}
            {r.state === 'paused' && <Button label="Resume" variant="secondary" size="sm" onClick={to('resume')} />}
            {!r.stopped && r.state !== 'done' && <Button label="Stop" variant="destructive" size="sm" onClick={to('stop')} />}
          </HStack>
        </HStack>
        <HStack gap={2} vAlign="center" wrap="wrap">
          <Badge label={r.state} />
          {LINE('', `${r.mode === 'auto' ? 'Auto-Factory' : 'Co-Factory'} · ${r.repo || 'repository not read yet'} · ${r.tokensUsed.toLocaleString()} tokens`)}
        </HStack>
        {r.why && LINE(r.state === 'done' ? 'Result' : 'Blocked on', r.why, r.state === 'done' ? 'secondary' : 'error')}
        {waiting && !openApprovals && LINE('', 'Approve on the approvals page (the "approvals:" link in your terminal).')}
        {r.state === 'asking' && (
          <VStack gap={2} hAlign="stretch">
            {r.questions.map((q) => <Text key={q}>{q}</Text>)}
            <TextArea label="Your answer" rows={3} value={answer} onChange={setAnswer} />
            <HStack hAlign="end"><Button label="Answer and plan again" size="sm" isDisabled={!answer.trim()} onClick={to('answer', { text: answer })} /></HStack>
          </VStack>
        )}
        {r.predicates.map((p) => <div key={p.id}>{LINE(`done when (${r.results[p.id] ?? 'not checked'})`, p.argv.join(' '))}</div>)}
        {r.items.map((i) => (
          <HStack key={i.id} gap={2} vAlign="center" wrap="wrap">
            <Badge label={i.state} />
            <Text type="supporting">{i.title}</Text>
            {i.url && <a href={i.url} target="_blank" rel="noreferrer">#{i.pr}</a>}
            {i.why && LINE('', `${i.why}${i.attempts ? ` (${i.attempts} failed)` : ''}`)}
          </HStack>
        ))}
        {r.ratchets.map((x) => (
          <HStack key={x.rule} gap={2} vAlign="center" wrap="wrap">
            {LINE(`check (${x.level})`, `${x.rule} · ${x.runs} runs, ${x.real} real, ${x.false} false`)}
            {x.hits.length > 0 && <Button label="Its finding was real" size="sm" variant="ghost" onClick={to('label', { rule: x.rule, real: true })} />}
            {x.hits.length > 0 && <Button label="False alarm" size="sm" variant="ghost" onClick={to('label', { rule: x.rule, real: false })} />}
          </HStack>
        ))}
        {r.issues.length > 0 && <details><summary>Issues picked by rules</summary>{r.issues.map((i) => <div key={i}>{LINE('', i)}</div>)}</details>}
        {s.merged > 0 && LINE('Scorecard', `${s.merged} merged, ${s.withoutYou} without your click, ${s.leadP50} min median from push to merge (p90 ${s.leadP90}), ${s.followUpFixes} follow-up fixes, ${s.checksAdded} checks added, ${s.falseAlarms} false alarms`)}
        <details>
          <summary>Journal</summary>
          {r.journal.map((j, n) => <div key={n}>{LINE(new Date(j.at).toLocaleTimeString(), [j.item, j.what, j.why].filter(Boolean).join(' · ').slice(0, 300))}</div>)}
        </details>
      </VStack>
    </Card>
  )
}

export function FactoryPage() {
  const [runs, setRuns] = useState([])
  const [goal, setGoal] = useState('')
  const [mode, setMode] = useState('co')
  const [error, setError] = useState('')
  const load = useCallback(async () => {
    if (DEMO) return
    try { setRuns((await call('/api/factory')).runs); setError('') } catch (err) { setError(describeError(err)) }
  }, [])
  useEffect(() => {
    load()
    const timer = setInterval(load, 5_000)
    return () => clearInterval(timer)
  }, [load])
  const act = async (change) => {
    try { await change(); await load() } catch (err) { setError(describeError(err)) }
  }
  return (
    <div className="fl-scheduled" style={{ height: '100%', overflow: 'auto', padding: 24 }}>
      <VStack gap={3} hAlign="stretch">
        <Heading level={2}>Factory</Heading>
        <Text color="secondary">Give it a goal. It plans, asks you once, then opens and merges pull requests that pass its checks. It works only while Flisk Code is open.</Text>
        <TextArea label="Goal" rows={2} value={goal} onChange={setGoal} placeholder="Make the engine work on Windows" />
        <HStack gap={2} vAlign="end" hAlign="between" wrap="wrap">
          <Selector label="Mode" value={mode} onChange={setMode} options={MODES} width={280} />
          <Button label="Add goal" variant="primary" isDisabled={!goal.trim()} onClick={() => act(async () => { await call('/api/factory', { goal, mode }); setGoal('') })} />
        </HStack>
        {error && <Text color="error">{error}</Text>}
        {runs.map((r) => <RunCard key={r.id} r={r} act={act} />)}
      </VStack>
    </div>
  )
}
