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
import { startMode } from './default-mode'
import { answerMessage, askCardOf, asksCard, canPause, cannotTake, cardOf, dependentsOf, heldNote, isChat, modeName, modeOf, needsYou, pendingAll, pendingOf, queueRows, queuesGoal, questionsOf, routeOf, runOfTask, stepsOf, stoppedNote, TEXT_LIMIT, tokensUsed, waitsOn, waitsOnCard } from './factory-steps'
import { Checklist } from './Steps'

export { waitsOn, waitsOnCard, stoppedNote }

async function call(path, body) {
  const res = await fetch(path, body ? { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : { credentials: 'same-origin' })
  const got = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(got.error ?? `request failed (${res.status})`)
  return got
}

export function useFactory(taskId, select, defaultMode) {
  const [runs, setRuns] = useState([])
  // A new task starts on the saved default (Co-Factory or Auto-Factory); a task that exists shows its own run.
  const fromDefault = startMode(defaultMode, true).factory
  const [chosen, choose] = useState(fromDefault)
  const [started, setStarted] = useState(null)
  const [error, setError] = useState('')
  // Why a run could not start. Not cleared by the next successful poll, only by the next send.
  const [refusal, setRefusal] = useState('')
  const [notice, setNotice] = useState('')
  // The option picked per question while a run asks several (index -> option text); cleared when the questions change.
  const [picks, setPicks] = useState({})
  const at = useRef(taskId)
  at.current = taskId
  const liveRef = useRef(false)
  liveRef.current = started !== null || runs.some((r) => !['done', 'stopped'].includes(r.state))
  const load = useCallback(async () => {
    if (DEMO) return
    // The list holds the latest ended runs; the open task's own run comes however old it is.
    const task = at.current
    try { setRuns((await call(`/api/factory${task == null ? '' : `?task=${encodeURIComponent(task)}`}`)).runs); setError('') } catch (err) { setError(describeError(err)) }
  }, [])
  useEffect(() => {
    load()
    // Nothing runs: a look every half minute is enough. Nobody looks: none.
    let n = 0
    const timer = setInterval(() => { if (!document.hidden && (liveRef.current || ++n % 6 === 0)) load() }, 5_000)
    return () => clearInterval(timer)
  }, [load, taskId])
  const act = useCallback(async (id, what, extra) => {
    try { await call(`/api/factory/${id}`, { do: what, ...extra }); await load(); return true } catch (err) { setError(describeError(err)); return false }
  }, [load])
  // The person typed to a live run that takes no message: the note follows the run, so it never outlives what it says.
  const [typedTo, setTypedTo] = useState(null)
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
  const asked = JSON.stringify([run?.id, run?.state === 'asking' ? questionsOf(run) : []])
  useEffect(() => setPicks({}), [asked])
  // The mode stays picked, and the goal stays in view, while the run is only being planned in the task it was sent from.
  const here = started && pending?.id === started && from.current === taskId ? pending : undefined
  // A picked mode is about the task it was picked in.
  useEffect(() => choose(taskId == null ? fromDefault : null), [taskId, fromDefault])
  // What was said about a message belongs to the page it was typed on.
  useEffect(() => { setRefusal(''); setNotice('') }, [taskId])
  // A goal another program proposed (factory_propose) waits here until the person has it planned.
  const proposed = runs.find((r) => r.state === 'proposed' && r.id !== started)
  const planProposed = async () => {
    setRefusal('')
    if (await act(proposed.id, 'plan')) { choose(null); from.current = taskId; setStarted(proposed.id) }
  }
  // A refused answer stays said (the poll does not clear it) until the next try.
  const post = async (text, images) => {
    try { await call(`/api/factory/${run.id}`, { do: 'answer', text, ...(images.length ? { images } : {}) }); await load(); return true } catch (err) { setRefusal(describeError(err)); return false }
  }
  /** One answer to the asking run: picked options and the typed text are one message. True when Factory took it. */
  const answer = async (text, images = []) => {
    const message = answerMessage(cardOf(run, picks, text), text)
    if (message.length > TEXT_LIMIT) { setRefusal(`A Factory answer is at most ${TEXT_LIMIT} characters. This one has ${message.length}.`); return false }
    setRefusal('')
    const ok = await post(message, images)
    if (ok) setPicks({})
    return ok
  }
  /** True when Factory took the message. */
  const take = async (text, images = []) => {
    const route = routeOf(chosen, run, here)
    if (route === 'answer') return answer(text, images)
    if (route === 'chat' || (route === 'goal' && !images.length && isChat(text))) return null
    setRefusal('')
    setNotice('')
    try {
      // Not `chosen`: a goal sent while a run is only being planned has no pick of its own, and the server refuses a mode that is not co or auto.
      // A run that works keeps the goal in the queue; one that only waits for the person gives way to it.
      const mode = queuesGoal(route, chosen) ? chosen : modeOf(chosen, run, here)
      const made = await call('/api/factory', { goal: text, mode, queue: true, ...(images.length ? { images } : {}) })
      if (made.queued) {
        setNotice(`Queued: Factory starts it when the current run ends (${modeName(mode)}).`)
        await load()
        return true
      }
      await call(`/api/factory/${made.id}`, { do: 'plan' })
      choose(null)
      from.current = taskId
      setStarted(made.id)
      await load()
      return true
    } catch (err) { setRefusal(describeError(err)); return false }
  }
  const held = routeOf(chosen, run, here) === 'held'
  const cannot = (message) => {
    if (queuesGoal(routeOf(chosen, run, here), chosen) && message.length <= TEXT_LIMIT) { setRefusal(''); return '' }
    const why = cannotTake(routeOf(chosen, run, here), message, run, !!openApprovals)
    setRefusal(held ? '' : why)
    setTypedTo(held ? taskId : null)
    // The one thing such a message can mean is "go on": take the person to where they can say so.
    if (held && asksCard(run)) openApprovals?.()
    return why
  }
  // Stop Factory ends every run still being planned, so none is left behind one press at a time.
  const stopPending = async () => {
    const all = pendingAll(runs)
    for (const r of all) await act(r.id, 'stop')
    setRefusal(`Stopped ${all.length > 1 ? `${all.length} runs` : 'the run'} being planned${all.length === 1 ? ` for "${all[0].goal.slice(0, 80)}"` : ''}. Send a goal again when you are ready.`)
  }
  // The card shows for the open task's asking run, whatever mode is picked: the answer is what Factory waits for.
  const card = cardOf(run, picks)
  const pick = (i, option) => setPicks((p) => ({ ...p, [i]: p[i] === option ? undefined : option }))
  /** One click on an option of a single question answers it. */
  const answerWith = async (text) => { setRefusal(''); return post(text, []) }
  const note = held && typedTo === taskId ? heldNote(run, !!openApprovals) : ''
  const needs = runs.filter(needsYou).map((r) => String(r.planTask))
  return { needs, notice, note, card, picks, pick, answer, answerWith, run, mode: modeOf(chosen, run, here), route: routeOf(chosen, run, here), chosen, choose, take, cannot, act, proposed, planProposed, pending, stopPending, error: refusal || error || retrying }
}

/** The question card of a chat task (ADR-168): the open task's latest assistant message ends with an ask block, nothing
 * was said after it, no turn runs, and Factory does not own the task. Same shape as useFactory's card, so one component
 * draws both. Sending goes the normal way (agent.send), so queueing, files and limits are the ordinary ones. */
export function useAsk(agent, owned) {
  const [picks, setPicks] = useState({})
  const [error, setError] = useState('')
  const hidden = owned || agent.demo || agent.lost || agent.active?.state === 'running' || !!agent.willQueue
  const card = askCardOf(agent.rows, { hidden }, picks)
  const shown = JSON.stringify(card ? [agent.activeId, card.items.map((x) => [x.q, x.options])] : null)
  useEffect(() => { setPicks({}); setError('') }, [shown])
  const at = useRef(agent.activeId)
  at.current = agent.activeId
  // agent.send settles when the whole turn has ended, so it is not waited for: the box is emptied now, not over what the
  // person types meanwhile, and another task's card stays usable. A refused message comes back to the box (agent.retry).
  const send = async (text) => {
    const from = agent.activeId
    setError('')
    void agent.send(text, [], { words: text, names: [] }).then((ok) => { if (!ok && at.current === from) setError('The answer could not be sent. Try again, or type it below.') })
    return true
  }
  return {
    card,
    picks,
    error,
    pick: (i, option) => setPicks((p) => ({ ...p, [i]: p[i] === option ? undefined : option })),
    recard: (typed) => askCardOf(agent.rows, { hidden }, picks, typed),
    answerWith: send,
    answer: (typed) => send(answerMessage(askCardOf(agent.rows, { hidden }, picks, typed), typed)),
  }
}

// The question card, above the composer: each question with its options as buttons, and a line that moves to the box.
// One question: a click on an option answers at once. Several: a click picks (a second click unpicks), and "Answer
// Factory" (a chat task: "Send answer") sends one message, "Q: ... A: ..." per picked question, with what is typed in the
// box. `factory` is useFactory's result or useAsk's: both have the card, the picks and the three actions.
export function QuestionCard({ factory, value, onType, onSent }) {
  const [sending, setSending] = useState(null)
  if (!factory.card) return null
  const card = factory.recard ? factory.recard(value) : cardOf(factory.run, factory.picks, value)
  const go = async (send) => { setSending(true); try { await send() } finally { setSending(null) } }
  const click = (i, option) => (card.clickSends ? go(() => factory.answerWith(option)) : factory.pick(i, option))
  return (
    <section role="group" aria-label={card.name} className="fl-question">
      <VStack gap={1} hAlign="stretch">
        <Text weight="semibold">{card.name}</Text>
        {card.items.map((x, i) => (
          <VStack key={i} gap={1} hAlign="stretch">
            <Text>{x.q}</Text>
            {x.options.length > 0 && (
              <HStack gap={1} wrap="wrap" role="group" aria-label={`Answers to: ${x.q}`}>
                {x.options.map((o) => (
                  <Button key={o} label={o} size="sm" variant={x.picked === o ? 'primary' : 'secondary'} aria-pressed={card.clickSends ? undefined : x.picked === o} isDisabled={!!sending} onClick={() => click(i, o)} />
                ))}
              </HStack>
            )}
          </VStack>
        ))}
        <HStack gap={1} vAlign="center" wrap="wrap">
          <Button label="or type your own answer below" size="sm" variant="ghost" onClick={onType} />
          {factory.run && !factory.run.stopped && <Button label="Stop" size="sm" variant="destructive" onClick={() => factory.act(factory.run.id, 'stop')} />}
          {!card.clickSends && <Button label={card.sendLabel} size="sm" variant="primary" isDisabled={!card.ready || !!sending} onClick={() => go(() => factory.answer(value).then((ok) => ok && onSent()))} />}
        </HStack>
        {factory.error && <Text type="supporting" color="error" role="alert">{factory.error}</Text>}
      </VStack>
    </section>
  )
}

export function FactoryProgress({ factory, busy }) {
  const { run, act } = factory
  const to = (what, extra) => () => act(run.id, what, extra)
  const mine = run.stopped || !['running', 'paused'].includes(run.state) ? [] : run.items.filter((i) => i.state === 'person' && !i.mergedAt)
  const also = (i) => dependentsOf(run, i.id).map((d) => d.title).join(', ')
  // A run the person stopped takes no label any more: the server refuses it.
  const hits = run.stopped ? [] : run.ratchets.filter((x) => x.hits.length > 0)
  return (
    <VStack gap={1} hAlign="stretch">
      <Text type="supporting" color="secondary">{run.mode === 'auto' ? 'Auto-Factory' : 'Co-Factory'} · {run.state} · {run.items.filter((i) => i.state === 'done' && !i.dropped).length} of {run.items.length} merged{tokensUsed(run) && ` · ${tokensUsed(run)}`}</Text>
      {run.items.length ? <Checklist items={stepsOf(run)} busy={busy && run.state === 'running'} /> : <Text color="secondary">{run.state === 'planning' ? 'Writing the plan.' : 'No plan yet.'}</Text>}
      {run.state === 'asking' && run.questions.map((q) => <Text key={q}>{q}</Text>)}
      {mine.map((i) => (
        <VStack key={i.id} gap={1} hAlign="stretch">
          <Text type="supporting">{i.title}: do it again on a new pull request, or drop it{also(i) && `, which also drops ${also(i)}`}.</Text>
          <HStack gap={1} wrap="wrap">
            <Button label="Do it again" size="sm" variant="secondary" onClick={to('redo', { item: i.id })} />
            <Button label="Drop" size="sm" variant="secondary" onClick={to('drop', { item: i.id })} />
          </HStack>
        </VStack>
      ))}
      {waitsOn(run, !!openApprovals) && <Text type="supporting">{waitsOn(run, !!openApprovals)}</Text>}
      {stoppedNote(run) && <Text type="supporting" color="secondary">{stoppedNote(run)}</Text>}
      {run.why && run.state !== 'paused' && !waitsOn(run, !!openApprovals).includes(run.why.replace(/\.$/, '')) && <Text type="supporting" color={run.state === 'done' ? 'secondary' : 'error'}>{run.why}</Text>}
      {run.kept?.length > 0 && <Text type="supporting" color="secondary">Kept because nothing else has their work: {run.kept.join(', ')}</Text>}
      {hits.map((x) => (
        <HStack key={x.rule} gap={1} vAlign="center" wrap="wrap">
          <Text type="supporting">Check: {x.rule}</Text>
          <Button label="Its finding was real" size="sm" variant="ghost" onClick={to('label', { rule: x.rule, real: true })} />
          <Button label="False alarm" size="sm" variant="ghost" onClick={to('label', { rule: x.rule, real: false })} />
        </HStack>
      ))}
      {queueRows(run).map((q) => (
        <HStack key={q.id} gap={1} vAlign="center" wrap="wrap">
          <Text type="supporting">Queued: {q.label}</Text>
          <Button label="Remove" size="sm" variant="ghost" onClick={to('unqueue', { id: q.id })} />
        </HStack>
      ))}
      {factory.notice && <Text type="supporting" color="secondary">{factory.notice}</Text>}
      {factory.error && <Text type="supporting" color="error">{factory.error}</Text>}
      <HStack gap={1} wrap="wrap">
        {asksCard(run) && !run.stopped && run.state !== 'done' && openApprovals && <Button label="Open approvals" variant="primary" size="sm" onClick={openApprovals} />}
        {run.state === 'asking' && !run.stopped && !run.questions.length && <Button label="Try again" variant="primary" size="sm" onClick={to('answer', { text: 'Try again.' })} />}
        {canPause(run) && <Button label="Pause" variant="secondary" size="sm" onClick={to('pause')} />}
        {run.why?.startsWith('Retrying: ') && <Button label="Retry now" variant="secondary" size="sm" onClick={to('retry')} />}
        {run.state === 'paused' && <Button label="Resume" variant="secondary" size="sm" onClick={to('resume')} />}
        {!run.stopped && run.state !== 'done' && <Button label="Stop" variant="destructive" size="sm" onClick={to('stop')} />}
      </HStack>
    </VStack>
  )
}

/** A goal another program proposed, in full, with the two answers to it. Nothing runs until Plan is pressed. */
export function ProposedGoal({ factory }) {
  const { proposed, planProposed, act } = factory
  if (!proposed) return null
  return (
    <section role="group" aria-label="Proposed Factory goal" className="fl-question">
      <VStack gap={1} hAlign="stretch">
        <Text weight="semibold">Another program proposes a goal for {proposed.mode === 'co' ? 'Co-Factory' : 'Auto-Factory'}</Text>
        <Text>{proposed.goal}</Text>
        <HStack gap={1} wrap="wrap">
          <Button label="Plan it" size="sm" variant="primary" onClick={planProposed} />
          <Button label="Dismiss" size="sm" variant="secondary" onClick={() => act(proposed.id, 'stop')} />
        </HStack>
      </VStack>
    </section>
  )
}
