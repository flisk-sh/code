// @ts-nocheck
// The thread's work, at three levels (ZCode's shape on Astryx Collapsible): one muted line such as "Read 2 files,
// ran a command", then "Wrote 3 files", then each call with the command and what it printed.
import { Fragment, useRef, useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { CodeBlock } from '@astryxdesign/core/CodeBlock'
import { Collapsible } from '@astryxdesign/core/Collapsible'
import { Icon } from '@astryxdesign/core/Icon'
import { Spinner } from '@astryxdesign/core/Spinner'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { StatusDot } from '@astryxdesign/core/StatusDot'
import { Text } from '@astryxdesign/core/Text'
import { Timer } from '@astryxdesign/core/Timer'
import { useClipboard } from '@astryxdesign/core/hooks'
import { CheckIcon, ChevronRightIcon, ClipboardDocumentIcon, ClockIcon, CommandLineIcon, MinusIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { agentState, attention, duration, endedOf, commandFailure, groupLine, marks, waitingLine, pasteable, planNow, plural, stepGroups, toolCalls } from '../web/model.js'

const SHORT = 8
const link = (label, onClick, key) => <Button key={key} label={label} variant="ghost" size="sm" onClick={onClick} />
// Small icon + label button: the command's own actions (Copy, Show in terminal tab, Paste into terminal).
const s20Action = (label, icon, onClick) => <Button key={label} label={label} variant="ghost" size="sm" className="s20-command-btn" icon={<Icon icon={icon} size="sm" />} onClick={onClick}>{label}</Button>
const Line = ({ verb, text, call }) => (
  <span className="fl-line">
    <b>{verb}</b>
    <span className="fl-line-text">{text}</span>
    {call?.additions > 0 && <span className="fl-pos">+{call.additions}</span>}
    {call?.deletions > 0 && <span className="fl-neg">-{call.deletions}</span>}
    {call?.status === 'error' && <span className="fl-neg">{call.name === 'Not done' ? '' : 'Failed'}</span>}
  </span>
)

// One look for the state of a subagent or command, here and in the Background tasks panel.
export const DOT = { running: 'accent', done: 'success', failed: 'error', 'no-result': 'neutral' }
const MARKS = { waiting: [ClockIcon, 'secondary', 'Waiting for approval'], done: [CheckIcon, 'success', 'Done'], failed: [XMarkIcon, 'error', 'Failed'], 'no-result': [MinusIcon, 'secondary', 'No result'], 'timed-out': [MinusIcon, 'warning', 'Timed out'], interrupted: [MinusIcon, 'warning', 'Interrupted'] }
// Every state icon sits in one 16px slot, centred, so the spinner (drawn smaller) lines up with the tick and the circle.
export function Mark({ state }) {
  if (state === 'running') return <span className="fl-slot"><Spinner size="sm" label="Running" isLabelHidden /></span>
  if (state === 'todo') return <span className="fl-slot"><svg className="fl-hollow" viewBox="0 0 16 16" role="img" aria-label="Not started"><circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeDasharray="2 2" /></svg></span>
  const [icon, color, label] = MARKS[state]
  return <span className="fl-slot"><Icon icon={icon} size="sm" color={color} label={label} /></span>
}

// How long it took, or that it still runs. A time the server never sent is not made up.
export const Took = ({ state, startedAt, ms }) => (
  <span className="fl-took fl-time">
    {state === 'running' ? (startedAt ? <Timer startTime={startedAt} /> : null) : state === 'no-result' ? 'No result' : ms === undefined ? '' : duration(ms)}
  </span>
)

// The time is this command's own, from when it was allowed to run. Claude Code sends no output until it ends.
const RunningLine = ({ call }) => (
  <span className="fl-line">
    <Spinner size="sm" label="Running" isLabelHidden />
    <b>Running</b>
    <span className="fl-line-text">{call.about ?? call.target}</span>
    {call.startedAt ? <span className="fl-took"><Timer startTime={call.startedAt} /></span> : null}
  </span>
)

// One terminal block for the thread and the Terminal panel: folder and state above "$ command" and what it printed.
const S20Part = ({ label, text }) => {
  const [all, setAll] = useState(false)
  const lines = text.split('\n')
  return (
    <VStack gap={1} hAlign="stretch">
      <Text type="supporting" color="secondary">{label}</Text>
      <CodeBlock className="fl-term" code={all ? text : lines.slice(0, SHORT).join('\n')} hasCopyButton isWrapped maxHeight={all ? 352 : 160} size="sm" width="100%" />
      {lines.length > SHORT && link(all ? 'Show less' : `Show all ${lines.length} lines`, () => setAll(!all))}
    </VStack>
  )
}

// A command that failed: what it was for, why it stopped, what it printed apart, the command itself folded away.
const S20FailedBlock = ({ command, about, failure, children }) => {
  const [shown, setShown] = useState(false)
  return (
    <VStack gap={1} hAlign="stretch" className="fl-termblock s20-failed-block">
      <Text type="supporting"><b>{about ?? 'A command'}</b> did not finish.</Text>
      <Text type="supporting" color="error">Exit code {failure.code}: {failure.cause}.</Text>
      {failure.stdout && <S20Part label="Output" text={failure.stdout} />}
      {failure.stderr && <S20Part label="Errors" text={failure.stderr} />}
      {!failure.stdout && !failure.stderr && <Text type="supporting" color="secondary">It printed nothing.</Text>}
      {shown && <CodeBlock className="fl-term" code={`$ ${command}`} hasCopyButton isWrapped maxHeight={160} size="sm" width="100%" />}
      <HStack gap={1} className="fl-term-actions">
        {link(shown ? 'Hide command' : 'Show command', () => setShown(!shown))}
        {children}
      </HStack>
    </VStack>
  )
}

export function Terminal({ command, output, state, folder, about, children }) {
  const [all, setAll] = useState(false)
  const failure = state === 'Failed' ? commandFailure(output) : null
  if (failure) return <S20FailedBlock command={command} about={about} failure={failure}>{children}</S20FailedBlock>
  const lines = output ? output.split('\n') : []
  const exit = /(?:^|\n)(exit \d+|timed out)$/.exec(output ?? '')?.[1]
  const body = lines.length ? (all ? lines : lines.slice(-SHORT)).join('\n') : state === 'Running' ? 'No result yet. Output appears when it ends.' : 'No output.'
  return (
    <VStack gap={1} hAlign="stretch" className="fl-termblock">
      <CodeBlock className="fl-term" title={[folder, exit ?? state].filter(Boolean).join(' · ')} code={`$ ${command}\n${body}`} hasCopyButton isWrapped maxHeight={352} size="sm" width="100%" />
      <HStack gap={1} className="fl-term-actions">
        {lines.length > SHORT && link(all ? 'Show less' : `Show all ${lines.length} lines`, () => setAll(!all))}
        {children}
      </HStack>
    </VStack>
  )
}

const Plain = ({ text }) => <CodeBlock code={text} hasCopyButton isWrapped maxHeight={352} size="sm" width="100%" />

// What one call opens to. A changed file offers the task's diff of it, loaded only when asked.
// One call can change several files: each gets its own changes and its own way to Files.
function Box({ call, live, folder, onOpen, onPaste, diffOf }) {
  const [diff, setDiff] = useState(false)
  const { copy, isCopied } = useClipboard({ announce: 'Copied' })
  if (call.name === 'Ran') {
    return (
      <Terminal command={call.target} about={call.about} output={call.data} folder={folder} state={call.running ? (live ? 'Running' : 'No result') : endedOf(call.data) === 'timed-out' ? 'Timed out' : endedOf(call.data) === 'interrupted' ? 'Interrupted' : call.status === 'error' ? 'Failed' : 'Done'}>
        {s20Action(isCopied ? 'Copied' : 'Copy', isCopied ? CheckIcon : ClipboardDocumentIcon, () => copy(call.target))}
        {onPaste && s20Action('Show in terminal tab', CommandLineIcon, () => onOpen('terminal', call.key))}
        {onPaste && pasteable(call.target) && s20Action('Paste into terminal', CommandLineIcon, () => onPaste(call.target))}
      </Terminal>
    )
  }
  const paths = call.name === 'Wrote' || call.name === 'Updated' ? call.target.split(', ') : []
  const views = paths.flatMap((path) => {
    const view = diffOf?.(path)
    return view ? [{ path, view }] : []
  })
  return (
    <VStack gap={1} hAlign="stretch" className="fl-termblock">
      <Plain text={call.data ? `${call.target}\n${call.data}` : call.target} />
      <HStack gap={1} className="fl-term-actions">
        {views.length > 0 && link(diff ? 'Hide changes' : 'Show changes', () => setDiff(!diff))}
        {paths.map((path) => link(paths.length > 1 ? `Open ${path.split('/').pop()} in Files` : 'Open in Files', () => onOpen('files', path), path))}
      </HStack>
      {diff && views.map(({ path, view }) => (
        <Fragment key={path}>
          <Text type="supporting" color="secondary">Everything this task changed in {path}.</Text>
          {view}
        </Fragment>
      ))}
    </VStack>
  )
}

// `live` is true only in the turn that is working now: an old command without a result is not running.
// The key holds the status, so a command that fails while its row is on screen opens.
const Call = ({ call, ...on }) => (
  <div data-call={call.key}>
    <Collapsible key={call.status} className="fl-step" defaultIsOpen={call.status === 'error' && call.name === 'Ran'} trigger={on.live && call.running ? <RunningLine call={call} /> : <Line verb={call.name === 'Not done' ? 'Not run' : call.name} text={call.target} call={call} />}>
      <Box call={call} {...on} />
    </Collapsible>
  </div>
)

// One call stays one row; neighbours of a kind fold under one row with a count. A group holding a failure is open.
export const Calls = ({ calls, ...on }) =>
  stepGroups(calls).map((g) =>
    g.calls.length === 1 ? (
      <Call key={g.key} call={g.calls[0]} {...on} />
    ) : (
      <Collapsible key={`${g.key}-${g.failed}`} className="fl-step" defaultIsOpen={g.failed} trigger={<Line verb={g.verb} text={g.summary} call={g.failed ? { status: 'error' } : undefined} />}>
        <div className="fl-nest">{g.calls.map((c) => <Call key={c.key} call={c} {...on} />)}</div>
      </Collapsible>
    ),
  )

// The marks of a turn or a group of actions: what needs the person, in words, never behind a click.
export const Marks = ({ list }) => list.map((m) => <span key={m.text} className={`fl-flag fl-${m.tone}`}>{m.text}</span>)

// One action: a mark, what it is for in plain words (the model's own description of a command, else "Ran <start of
// it>"), what failed or timed out, and its own time on the right. It opens to the raw command and what it printed, the
// plan step it ran under, and its own controls. `busy` says this turn works now, so a call with no result is running.
const stateOf = (call, busy) => (call.running ? (busy ? 'running' : 'no-result') : (call.name === 'Ran' && endedOf(call.data)) || (call.status === 'error' ? 'failed' : 'done'))
const wordsOf = (call) => (call.name === 'Ran' ? call.about ?? `Ran ${call.target.replace(/\s+/g, ' ').slice(0, 48)}` : call.name === 'Not done' && call.about ? `Not run: ${call.about}` : `${call.name === 'Not done' ? 'Not run' : call.name} ${call.target}`)
const END = { failed: ['fl-bad', 'Failed'], 'timed-out': ['fl-ask', 'Timed out'], interrupted: ['fl-ask', 'Interrupted'] }
function Action({ call, busy, step, plan, ...on }) {
  const state = stateOf(call, busy)
  const failedRun = call.status === 'error' && call.name === 'Ran'
  const [tone, end] = (call.name !== 'Not done' && END[state]) || []
  // The output is built when the row is first opened, not for every closed row: 500 actions stay 500 light rows.
  const [built, build] = useState(failedRun)
  return (
    <li data-call={call.key} className="fl-act-item">
      <Collapsible key={call.status} className="fl-step fl-act" defaultIsOpen={failedRun} onOpenChange={(open) => open && build(true)} trigger={
        <span className="fl-line">
          <Mark state={state} />
          <span className="fl-label">{wordsOf(call)}</span>
          {call.additions > 0 && <span className="fl-pos">+{call.additions}</span>}
          {call.deletions > 0 && <span className="fl-neg">-{call.deletions}</span>}
          {end && <span className={`fl-flag ${tone}`}>{end}</span>}
          <Took state={state} startedAt={call.startedAt} ms={call.ms} />
        </span>
      }>
        <div className="fl-detail">
          {step >= 0 && plan?.[step] && <p className="fl-hint">Plan step {step + 1} of {plan.length}: {plan[step].label}</p>}
          {built && <Box call={call} live={busy} {...on} />}
        </div>
      </Collapsible>
    </li>
  )
}

// What a turn did between two things the model said, under ONE line such as "Edited a.js, stopped task +1" with a
// count and a chevron. It opens to one row per action (and per batch of subagents), each opening to its own detail.
// Failed, refused, timed-out and waiting actions put a mark on the line, so they show without opening. One action
// is its own row, with no line above it. `parts` are calls (toolCalls) and `{ agents }` batches, in the order they began.
export function Steps({ parts, busy, alive, stepOf, plan, ask, card = null, run, ...on }) {
  const item = (p) => (p.agents ? <li key={p.key} className="fl-act-item"><Agents agents={p.agents} alive={alive} run={run} {...on} /></li> : <Action key={p.key} call={p} busy={busy} step={stepOf?.(p.key) ?? -1} plan={plan} {...on} />)
  const flat = parts.flatMap((p) => p.agents ?? [p])
  const rows = <ol className="fl-chain" aria-label="Actions, in the order they ran">{parts.map(item)}</ol>
  if (parts.length === 1) return rows
  const running = busy && flat.some((p) => p.running || p.status === 'running')
  return (
    <Collapsible className="fl-step fl-group" defaultIsOpen={false} trigger={
      <span className="fl-line">
        {ask && card ? <Mark state="waiting" /> : running && <Mark state="running" />}
        <span className="fl-label">{ask && card ? waitingLine(card) : groupLine(flat, 2, running)}</span>
        <Marks list={marks(attention(flat, { ask, alive }))} />
      </span>
    }>
      {rows}
    </Collapsible>
  )
}

// Opens every folded row around a message or a call, then scrolls to it ("Show in thread" and the pinned list). A
// subagent's own steps are not drawn in the thread: its square in the agents card stands for them.
export function reveal(key) {
  const find = (by) => document.querySelector(`.fl-main [${by}="${key}"]:not(.fl-preview *)`)
  const el = find('data-call') ?? find('data-steps~')
  for (let up = el?.parentElement; up; up = up.parentElement) {
    const trigger = up.querySelector(':scope > [aria-expanded="false"]')
    if (trigger && !trigger.contains(el)) trigger.click()
  }
  setTimeout(() => el?.scrollIntoView({ block: 'center' }), 50)
}

export const agentCalls = (a) => toolCalls(a.steps)

// Subagents started side by side: one row with their names, how many, how long, and a square for each, which opens
// the Background tasks tab on this turn's run (`run`). What failed or was refused inside them stays listed under it.
// `alive` says the thread still works on this turn: without it, an agent with no result is not running.
export function Agents({ agents, alive, run, ...on }) {
  const rows = agents.map((a) => ({ a, calls: agentCalls(a), state: agentState(a, alive) }))
  const [running, failed, silent] = ['running', 'failed', 'no-result'].map((s) => rows.filter((r) => r.state === s).length)
  // A time is given only when every start, and for a finished row every end, is known.
  const began = agents.every((a) => a.startedAt) ? Math.min(...agents.map((a) => a.startedAt)) : 0
  const took = !began ? null : running ? <Timer startTime={began} /> : agents.every((a) => a.endedAt) ? duration(Math.max(...agents.map((a) => a.endedAt)) - began) : null
  const broken = rows.flatMap(({ calls }) => calls.filter((c) => c.status === 'error'))
  const title = agents.map((a) => a.title).join(', ')
  return (
    <>
      <button type="button" className="fl-agents fl-line" aria-label={`${title}: open in Background tasks`} onClick={() => on.onOpen('parallel', run)}>
        <Mark state={running ? 'running' : failed ? 'failed' : 'done'} />
        <span className="fl-label">{title}</span>
        <span className="fl-more">{[plural(agents.length, 'agent'), failed && `${failed} failed`, silent && `${silent} without a result`].filter(Boolean).join(' · ')}</span>
        <span className="fl-dots fl-squares">
          {rows.map(({ a, calls, state }) => (
            <span key={a.key} data-call={a.key} data-steps={calls.map((c) => c.key).join(' ')}>
              <StatusDot variant={DOT[state]} isPulsing={state === 'running'} label={`${a.title}: ${state.replace('-', ' ')}`} />
            </span>
          ))}
        </span>
        {took && <span className="fl-time">{took}</span>}
        <Icon icon={ChevronRightIcon} size="sm" color="secondary" />
      </button>
      {broken.length > 0 && <ol className="fl-chain">{broken.map((c) => <Action key={c.key} call={c} busy={alive} step={-1} {...on} />)}</ol>}
    </>
  )
}

// The plan, from Claude's to-do list. While the task works, the step Claude says it is on spins, else the first
// unfinished one. An idle task shows none running.
export function Checklist({ items, busy, counts }) {
  const current = planNow(items, busy)
  return (
    <ul className="fl-todo">
      {items.map((i, n) => (
        // The step the agent says it is on stays marked after the turn ends (it may be asking you something), without a spinner.
        <li key={i.id} className={i.done ? 'is-done' : n === current || (current < 0 && i.active) ? 'is-now' : ''}>
          <Mark state={i.done ? 'done' : n === current ? 'running' : 'todo'} />
          <span>{i.label}</span>
          {counts?.[n] > 0 && <span className="fl-time">{plural(counts[n], 'action')}</span>}
        </li>
      ))}
    </ul>
  )
}

// Which plan step each action ran under, when this window saw it happen: the step marked in progress as the action
// first appeared. Actions already there when the thread opened are not linked: nothing is guessed. Counts per step too.
export function usePlanLinks(id, items, busy, rows) {
  const seen = useRef({ id: '', map: new Map() })
  if (seen.current.id !== id) seen.current = { id, map: new Map(), fresh: true }
  const { map } = seen.current
  const now = planNow(items, busy)
  for (const r of rows) {
    for (const it of r.items ?? []) {
      if (!it.call && !/^(Wrote|Updated|Read|Ran)\b/.test(it.text)) continue
      if (!map.has(it.key)) map.set(it.key, seen.current.fresh ? -1 : now)
    }
  }
  if (seen.current.fresh && rows.length) seen.current.fresh = false
  const counts = []
  for (const n of map.values()) if (n >= 0) counts[n] = (counts[n] ?? 0) + 1
  return { stepOf: (key) => map.get(key) ?? -1, counts }
}
