// @ts-nocheck
// The "Parallel execution" tab: the subagents and long commands of this thread, and what else is running. Stop ends a
// whole run, never one part of it, and nothing is shown that the server did not send (parallelRuns in model.js).
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { CodeBlock } from '@astryxdesign/core/CodeBlock'
import { Collapsible } from '@astryxdesign/core/Collapsible'
import { EmptyState } from '@astryxdesign/core/EmptyState'
import { Icon } from '@astryxdesign/core/Icon'
import { Item } from '@astryxdesign/core/Item'
import { Spinner } from '@astryxdesign/core/Spinner'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { StatusDot } from '@astryxdesign/core/StatusDot'
import { Text } from '@astryxdesign/core/Text'
import { Timer } from '@astryxdesign/core/Timer'
import { RectangleStackIcon } from '@heroicons/react/24/outline'
import { plural } from '../web/model.js'
import { openApprovals } from './agent'
import { Pane } from './PanelBar'
import { DOT, Mark, Took } from './Steps'

const quiet = (text) => <Text type="supporting" color="secondary">{text}</Text>
const stopButton = (onClick) => <Button label="Stop run" variant="secondary" size="sm" onClick={onClick} />

function Group({ group, open, onOpen }) {
  return (
    <Collapsible className="fl-step" defaultIsOpen={open || group.agents.some((a) => a.status === 'failed')} trigger={
      <span className="fl-line">
        <b>{group.label} · {group.done}/{group.total}</b>
        <span className="fl-dots fl-squares">{group.agents.map((a) => <StatusDot key={a.key} variant={DOT[a.status]} isPulsing={a.status === 'running'} label={`${a.title}: ${a.status.replace('-', ' ')}`} />)}</span>
      </span>
    }>
      {group.agents.map((a) => (
        <Item key={a.key} density="compact" startContent={<Mark state={a.status} />} label={a.title} labelLines={2} description={a.status === 'running' && a.latest ? a.latest : undefined} descriptionLines={1} endContent={quiet(<Took state={a.status} startedAt={a.startedAt} ms={a.ms} />)} onClick={() => onOpen('agent', a.key)} />
      ))}
    </Collapsible>
  )
}

const tally = ({ count, groups }) => {
  const total = groups.reduce((n, g) => n + g.total, 0)
  const silent = total - count.running - count.done - count.failed
  return [count.running ? `${plural(count.running, 'agent')} running` : plural(total, 'agent'), count.done && `${count.done} done`, count.failed && `${count.failed} failed`, silent && `${silent} without a result`].filter(Boolean).join(' · ')
}

function RunCard({ run, title, upNext, waiting, onStop, onOpen }) {
  return (
    <Card variant="muted" padding={3} width="100%" className="fl-run">
      <VStack gap={2} hAlign="stretch">
        <HStack gap={2} vAlign="center" hAlign="between">
          <Text type="label" weight="semibold" maxLines={1}>{title}</Text>
          {run.startedAt ? <span className="fl-took"><Timer startTime={run.startedAt} /></span> : null}
        </HStack>
        {run.ask && <Text type="supporting" color="secondary" maxLines={2}>{run.ask}</Text>}
        <Text type="supporting">{tally(run)}</Text>
        {waiting}
        <VStack gap={0} hAlign="stretch">{run.groups.map((g) => <Group key={g.key} group={g} open onOpen={onOpen} />)}</VStack>
        {upNext && quiet(`Up next: ${upNext}`)}
        {onStop && <HStack>{stopButton(onStop)}</HStack>}
      </VStack>
    </Card>
  )
}

function CommandCard({ command, onOpen, onStop }) {
  return (
    <Card variant="muted" padding={3} width="100%" className="fl-run">
      <VStack gap={2} hAlign="stretch">
        <HStack gap={2} vAlign="center" hAlign="between">
          <Text type="label" weight="semibold">Command</Text>
          {quiet(<Took state={command.status} startedAt={command.startedAt} ms={command.ms} />)}
        </HStack>
        <CodeBlock code={command.command} isWrapped maxHeight={96} size="sm" width="100%" hasCopyButton={false} />
        {quiet('Output appears when it ends.')}
        <HStack gap={1}>
          <Button label="Open in Terminal" variant="ghost" size="sm" onClick={() => onOpen('terminal', command.key)} />
          {onStop && stopButton(onStop)}
        </HStack>
      </VStack>
    </Card>
  )
}

// `shown` is the run the thread's agents card asked for: it is open, with its groups.
function Finished({ cards, failed, shown, onOpen }) {
  return (
    <Collapsible className="fl-step" defaultIsOpen={cards.some((c) => c.type === 'run' && c.key === shown)} trigger={<span className="fl-line"><b>Finished {cards.length}{failed ? ` · ${failed} failed` : ''}</b></span>}>
      <div className="fl-nest">
        {cards.map((card) => {
          if (card.type === 'command') {
            return <Item key={`command:${card.key}`} className="fl-donecmd" density="compact" startContent={<Mark state={card.status} />} label={card.command} labelLines={1} endContent={quiet(<Took state={card.status} ms={card.ms} />)} onClick={() => onOpen('terminal', card.key)} />
          }
          const state = card.count.failed ? 'failed' : card.groups.every((g) => g.done === g.total) ? 'done' : 'no-result'
          return (
            <Collapsible key={`run:${card.key}`} className="fl-step" defaultIsOpen={card.key === shown} trigger={<span className="fl-line"><Mark state={state} /><span className="fl-line-text">{card.ask || tally(card)}</span><Took state={state} ms={card.ms} /></span>}>
              <div className="fl-nest">
                {quiet(tally(card))}
                {card.groups.map((g) => <Group key={g.key} group={g} open={card.key === shown} onOpen={onOpen} />)}
              </div>
            </Collapsible>
          )
        })}
      </div>
    </Collapsible>
  )
}

export function ParallelView({ agent, picked, onOpen }) {
  const { current, commands, finished, failed } = agent.parallel
  const asked = picked?.task === agent.activeId ? picked : undefined
  const onStop = !agent.lost && agent.active?.canStop ? agent.stop : undefined
  const waiting = !agent.lost && agent.approvals.some((a) => !a.expired) && (
    <HStack gap={2} vAlign="center" wrap="wrap">
      <StatusDot variant="warning" label="Waiting" />
      <Text type="supporting">Waiting for your approval{openApprovals ? '' : ' (link in your terminal)'}</Text>
      {openApprovals && <Button label="Open approvals" variant="ghost" size="sm" onClick={openApprovals} />}
    </HStack>
  )
  // Every provider can fan out now: Claude on this computer, or a model asked to run several agents at once.
  // A list with no step marked is an earlier turn's: what comes next in it is not known to be next.
  const todos = agent.goal?.checklist ?? []
  const upNext = todos.some((i) => i.active) ? todos.find((i) => !i.done && !i.active)?.label : undefined
  const elsewhere = agent.otherRunning.length > 0
  return (
    <Pane>
      {current && <RunCard run={current} title={agent.active?.title || 'Untitled task'} upNext={upNext} waiting={waiting} onStop={onStop} onOpen={onOpen} />}
      {!current && waiting}
      {commands.map((c) => <CommandCard key={c.key} command={c} onOpen={onOpen} onStop={current ? undefined : onStop} />)}
      {!current && !commands.length && (
        <EmptyState isCompact icon={<Icon icon={RectangleStackIcon} size="md" />} title={elsewhere ? 'Nothing is running in parallel in this thread' : 'Nothing is running in parallel'} description="Agents that work side by side, and long commands, show here. Ask for several looks at once — “run 5 agents on this” — and they appear while they work." />
      )}
      {elsewhere && (
        <VStack gap={1} hAlign="stretch">
          {quiet('Other running threads')}
          {agent.otherRunning.map((t) => (
            <Item
              key={t.id}
              density="compact"
              startContent={t.waiting ? <StatusDot variant="warning" label="Waiting for you" /> : <Spinner size="sm" label="Running" isLabelHidden />}
              label={t.title}
              labelLines={1}
              endContent={
                <HStack gap={1}>
                  <Button label="Open" variant="ghost" size="sm" onClick={() => agent.select(t.id)} />
                  {t.canStop && <Button label="Stop" variant="ghost" size="sm" onClick={() => agent.stopThread(t.id)} />}
                </HStack>
              }
            />
          ))}
        </VStack>
      )}
      {finished.length > 0 && <Finished key={`${agent.activeId}:${asked?.at ?? 0}`} cards={finished} failed={failed} shown={asked?.key} onOpen={onOpen} />}
    </Pane>
  )
}
