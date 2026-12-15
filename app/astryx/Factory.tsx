// @ts-nocheck
// Factory (ADR-158) lives in the composer and the task's plan list: Co-Factory and Auto-Factory are two more modes,
// the message is the goal, and the run's items are the steps. This only draws what /api/factory says; the grant and
// every merge click happen on the approvals page.
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { Text } from '@astryxdesign/core/Text'
import { describeError } from '../web/dom.js'
import { DEMO, openApprovals } from './agent'
import { cannotTake, modeOf, pendingAll, pendingOf, routeOf, runOfTask, stepsOf, stoppedNote, waitsOn } from './factory-steps'
import { Checklist } from './Steps'

export { waitsOn, stoppedNote }

async function call(path, body) {
  const res = await fetch(path, body ? { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : { credentials: 'same-origin' })
  const got = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(got.error ?? `request failed (${res.status})`)
  return got
}

export function useFactory(taskId, select) {
  const [runs, setRuns] = useState([])
  const [chosen, choose] = useState(null)
  const [started, setStarted] = useState(null)
  const [error, setError] = useState('')
  // Why a run could not start. Not cleared by the next successful poll, only by the next send.
  const [refusal, setRefusal] = useState('')
  const load = useCallback(async () => {
    if (DEMO) return
    try { setRuns((await call('/api/factory')).runs); setError('') } catch (err) { setError(describeError(err)) }
  }, [])
  useEffect(() => {
    load()
    const timer = setInterval(load, 5_000)
    return () => clearInterval(timer)
  }, [load])
  const act = useCallback(async (id, what, extra) => {
    try { await call(`/api/factory/${id}`, { do: what, ...extra }); await load(); return true } catch (err) { setError(describeError(err)); return false }
  }, [load])
  const at = useRef(taskId)
  at.current = taskId
  // The planner's task is made on the app's next pass; the new run's thread opens as soon as it exists.
  const mine = runs.find((r) => r.id === started)
  const planTask = mine?.planTask
  // A run that halted before its planner could start has no thread to say why in: say it here and end it.
  // One the person stopped (the stop file) is theirs; one Factory ended itself (a problem only they can fix) is said.
  const failed = !mine || planTask || ['proposed', 'planning'].includes(mine.state) || mine.stopped ? '' : mine.why
  // The thread opens only for a person still where they sent the goal: a late retry must not pull them away.
  const from = useRef()
  useEffect(() => {
    if (!planTask && !failed) return
    setStarted(null)
    if (planTask) return from.current === at.current ? select(planTask) : undefined
    const say = () => setRefusal(`Factory could not start "${mine.goal}". ${failed}`)
    return mine.state === 'stopped' ? say() : void act(mine.id, 'stop').then(say)
  }, [planTask, failed, select])
  // A failed read is retried by the app, so it is shown and the run is left to go on.
  const pending = pendingOf(runs)
  const last = pending?.journal?.at(-1)
  // Only a failure that waiting can mend is retried; anything else ends the run and is said above.
  const retrying = last?.what === 'error' ? `Factory could not reach GitHub to write the plan, and will try again in a few minutes (${last.why}). Press Stop to end it.` : ''
  const run = runOfTask(runs, taskId)
  // The mode stays picked, and the goal stays in view, while the run is only being planned in the task it was sent from.
  const here = started && pending?.id === started && from.current === taskId ? pending : undefined
  // A picked mode is about the task it was picked in.
  useEffect(() => choose(null), [taskId])
  // A goal another program proposed (factory_propose) waits here until the person has it planned.
  const proposed = runs.find((r) => r.state === 'proposed' && r.id !== started)
  const planProposed = async () => {
    setRefusal('')
    if (await act(proposed.id, 'plan')) { choose(null); from.current = taskId; setStarted(proposed.id) }
  }
  /** True when Factory took the message. */
  const take = async (text, images = []) => {
    const route = routeOf(chosen, run, here)
    if (route === 'answer') return act(run.id, 'answer', { text, ...(images.length ? { images } : {}) })
    if (route === 'chat') return null
    setRefusal('')
    try {
      // Not `chosen`: a goal sent while a run is only being planned has no pick of its own, and the server refuses a mode that is not co or auto.
      const made = await call('/api/factory', { goal: text, mode: modeOf(chosen, run, here), ...(images.length ? { images } : {}) })
      await call(`/api/factory/${made.id}`, { do: 'plan' })
      choose(null)
      from.current = taskId
      setStarted(made.id)
      await load()
      return true
    } catch (err) { setError(describeError(err)); return false }
  }
  const cannot = (message) => {
    const why = cannotTake(routeOf(chosen, run, here), message)
    setRefusal(why)
    return why
  }
  // Stop Factory ends every run still being planned, so none is left behind one press at a time.
  const stopPending = async () => {
    const all = pendingAll(runs)
    for (const r of all) await act(r.id, 'stop')
    setRefusal(`Stopped ${all.length > 1 ? `${all.length} runs` : 'the run'} being planned${all.length === 1 ? ` for "${all[0].goal.slice(0, 80)}"` : ''}. Send a goal again when you are ready.`)
  }
  return { run, mode: modeOf(chosen, run, here), route: routeOf(chosen, run, here), chosen, choose, take, cannot, act, proposed, planProposed, pending, stopPending, error: refusal || error || retrying }
}

export function FactoryProgress({ factory, busy }) {
  const { run, act } = factory
  const to = (what, extra) => () => act(run.id, what, extra)
  const hits = run.ratchets.filter((x) => x.hits.length > 0)
  return (
    <VStack gap={1} hAlign="stretch">
      <Text type="supporting" color="secondary">{run.mode === 'auto' ? 'Auto-Factory' : 'Co-Factory'} · {run.state} · {run.items.filter((i) => i.state === 'done').length} of {run.items.length} merged</Text>
      {run.items.length ? <Checklist items={stepsOf(run)} busy={busy && run.state === 'running'} /> : <Text color="secondary">{run.state === 'planning' ? 'Writing the plan.' : 'No plan yet.'}</Text>}
      {run.state === 'asking' && run.questions.map((q) => <Text key={q}>{q}</Text>)}
      {waitsOn(run) && <Text type="supporting">{waitsOn(run)}</Text>}
      {stoppedNote(run) && <Text type="supporting" color="secondary">{stoppedNote(run)}</Text>}
      {run.why && run.state !== 'paused' && <Text type="supporting" color={run.state === 'done' ? 'secondary' : 'error'}>{run.why}</Text>}
      {hits.map((x) => (
        <HStack key={x.rule} gap={1} vAlign="center" wrap="wrap">
          <Text type="supporting">Check: {x.rule}</Text>
          <Button label="Its finding was real" size="sm" variant="ghost" onClick={to('label', { rule: x.rule, real: true })} />
          <Button label="False alarm" size="sm" variant="ghost" onClick={to('label', { rule: x.rule, real: false })} />
        </HStack>
      ))}
      {factory.error && <Text type="supporting" color="error">{factory.error}</Text>}
      <HStack gap={1} wrap="wrap">
        {(run.state === 'approval' || run.items.some((i) => i.card)) && openApprovals && <Button label="Open approvals" variant="primary" size="sm" onClick={openApprovals} />}
        {run.state === 'running' && <Button label="Pause" variant="secondary" size="sm" onClick={to('pause')} />}
        {run.state === 'paused' && <Button label="Resume" variant="secondary" size="sm" onClick={to('resume')} />}
        {!run.stopped && run.state !== 'done' && <Button label="Stop" variant="destructive" size="sm" onClick={to('stop')} />}
      </HStack>
    </VStack>
  )
}
