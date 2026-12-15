// @ts-nocheck
// The "Background tasks" tab: every command and subagent of this thread, running first, then finished, newest first.
// A row opens in place to its command and output. Stop ends a whole run, never one part of it, so a row has no stop
// of its own; nothing is shown that the server did not send (parallelRuns in model.js).
import { useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { Collapsible } from '@astryxdesign/core/Collapsible'
import { EmptyState } from '@astryxdesign/core/EmptyState'
import { Heading } from '@astryxdesign/core/Heading'
import { Icon } from '@astryxdesign/core/Icon'
import { Item } from '@astryxdesign/core/Item'
import { Spinner } from '@astryxdesign/core/Spinner'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { StatusDot } from '@astryxdesign/core/StatusDot'
import { Text } from '@astryxdesign/core/Text'
import { Timer } from '@astryxdesign/core/Timer'
import { RectangleStackIcon } from '@heroicons/react/24/outline'
import { duration, truncate } from '../web/model.js'
import { openApprovals } from './agent'
import { Pane } from './PanelBar'
import { Mark, Terminal, Took } from './Steps'

const quiet = (text) => <Text type="supporting" color="secondary">{text}</Text>
const SAY = { running: 'running', done: 'done', failed: 'failed', 'no-result': 'no result' }
const STATE = { running: 'Running', failed: 'Failed', 'no-result': 'No result' }
const PAGE = 25

// One row is one button. Its name is read once: the live timer is only drawn, not announced each second.
function Row({ task, open, onToggle, children }) {
  const running = task.status === 'running'
  const say = [task.label, SAY[task.status], !running && task.ms !== undefined && duration(task.ms)].filter(Boolean).join(', ')
  return (
    <li className="fl-bgitem">
      <button type="button" className="fl-bgrow" aria-expanded={open} aria-label={say} onClick={onToggle}>
        <Mark state={task.status} />
        <span className="fl-line-text">{task.label}</span>
        {task.status === 'failed' && <span className="fl-neg">Failed</span>}
        {running ? <span className="fl-took">{task.startedAt ? <Timer startTime={task.startedAt} /> : null}</span> : <Took state={task.status} ms={task.ms} />}
      </button>
      {open && <div className="fl-nest">{children}</div>}
    </li>
  )
}

export function ParallelView({ agent, onOpen, onReveal }) {
  const { running, finished, failed } = agent.parallel
  const [opened, setOpened] = useState(new Set())
  const [shown, setShown] = useState(PAGE)
  const id = (t) => `${agent.activeId}:${t.key}`
  const toggle = (t) => setOpened((s) => { const n = new Set(s); n.delete(id(t)) || n.add(id(t)); return n })
  const onStop = !agent.lost && agent.active?.canStop ? agent.stop : undefined
  const waiting = !agent.lost && agent.approvals.some((a) => !a.expired)
  const elsewhere = agent.otherRunning.length > 0
  const row = (t) => (
    <Row key={t.key} task={t} open={opened.has(id(t))} onToggle={() => toggle(t)}>
      {t.kind === 'agent' ? (
        <VStack gap={1} hAlign="stretch">
          {quiet(t.result ? truncate(t.result, 600) : t.status === 'running' ? 'No result yet.' : 'No result.')}
          <HStack><Button label="Open agent" variant="ghost" size="sm" onClick={() => onOpen('agent', t.key)} /></HStack>
        </VStack>
      ) : (
        <Terminal command={t.command} about={t.about} output={t.out} folder={agent.status.project} state={STATE[t.status] ?? 'Done'}>
          <Button label="Show in thread" variant="ghost" size="sm" onClick={() => onReveal(t.key)} />
        </Terminal>
      )}
    </Row>
  )
  return (
    <Pane>
      <HStack gap={2} vAlign="center" hAlign="between">
        <Heading level={3} accessibilityLevel={2}>Background tasks</Heading>
        {onStop && running.length > 0 && <Button label="Stop run" variant="secondary" size="sm" onClick={onStop} />}
      </HStack>
      {waiting && (
        <HStack gap={2} vAlign="center" wrap="wrap">
          <StatusDot variant="warning" label="Waiting" />
          <Text type="supporting">Waiting for your approval{openApprovals ? '' : ' (the “approvals:” line printed in your terminal)'}</Text>
          {openApprovals && <Button label="Open approvals" variant="ghost" size="sm" onClick={openApprovals} />}
        </HStack>
      )}
      {!running.length && !finished.length && <EmptyState isCompact icon={<Icon icon={RectangleStackIcon} size="md" />} title="Nothing running" description="Commands and agents of this task show here while they work, and after." />}
      {(running.length > 0 || finished.length > 0) && (
        <section className="fl-bgsec" aria-label={`Running ${running.length}`}>
          <Text type="label" weight="semibold">Running {running.length}</Text>
          {running.length ? <ul className="fl-chain">{running.map(row)}</ul> : quiet('Nothing running')}
        </section>
      )}
      {finished.length > 0 && (
        <Collapsible key={agent.activeId} className="fl-step" defaultIsOpen={false} trigger={<span className="fl-line"><b>Finished {finished.length}{failed ? ` · ${failed} failed` : ''}</b></span>}>
          <ul className="fl-chain">{finished.slice(0, shown).map(row)}</ul>
          {finished.length > shown && <Button label={`Show older (${finished.length - shown})`} variant="ghost" size="sm" onClick={() => setShown(shown + 50)} />}
        </Collapsible>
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
    </Pane>
  )
}
