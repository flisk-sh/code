// @ts-nocheck
// The agent UI built from real @astryxdesign/core components: AppShell + SideNav (shell-side-nav template),
// ChatLayout/ChatMessage/ChatComposer (ai-chat and ai-chat-landing templates) and a resizable preview panel.
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { AppShell } from '@astryxdesign/core/AppShell'
import { Avatar } from '@astryxdesign/core/Avatar'
import { Badge } from '@astryxdesign/core/Badge'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { Token } from '@astryxdesign/core/Token'
import { ChatComposer, ChatComposerDrawer, ChatComposerInput, ChatLayout, ChatMessage, ChatMessageBubble, ChatMessageList, ChatSendButton, ChatSystemMessage, useChatLayoutContext } from '@astryxdesign/core/Chat'
import { ClickableCard } from '@astryxdesign/core/ClickableCard'
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog'
import { Divider } from '@astryxdesign/core/Divider'
import { ContextMenu } from '@astryxdesign/core/ContextMenu'
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu'
import { Icon } from '@astryxdesign/core/Icon'
import { Layout, LayoutContent } from '@astryxdesign/core/Layout'
import { Markdown } from '@astryxdesign/core/Markdown'
import { MoreMenu } from '@astryxdesign/core/MoreMenu'
import { NavIcon } from '@astryxdesign/core/NavIcon'
import { ProgressBar } from '@astryxdesign/core/ProgressBar'
import { Popover } from '@astryxdesign/core/Popover'
import { Tooltip } from '@astryxdesign/core/Tooltip'
import { TreeList } from '@astryxdesign/core/TreeList'
import { Item } from '@astryxdesign/core/Item'
import { Kbd } from '@astryxdesign/core/Kbd'
import { MetadataList, MetadataListItem } from '@astryxdesign/core/MetadataList'
import { CodeBlock } from '@astryxdesign/core/CodeBlock'
import { EmptyState } from '@astryxdesign/core/EmptyState'
import { TextInput } from '@astryxdesign/core/TextInput'
import { ResizeHandle, useResizable } from '@astryxdesign/core/Resizable'
import { Section } from '@astryxdesign/core/Section'
import { SideNav, SideNavHeading, SideNavItem, SideNavSection } from '@astryxdesign/core/SideNav'
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack'
import { Spinner } from '@astryxdesign/core/Spinner'
import { StatusDot } from '@astryxdesign/core/StatusDot'
import { Tab, TabList } from '@astryxdesign/core/TabList'
import { Text, Heading } from '@astryxdesign/core/Text'
import { Toolbar } from '@astryxdesign/core/Toolbar'
import { useToast } from '@astryxdesign/core/Toast'
import { useClipboard, useHotkeys } from '@astryxdesign/core/hooks'
import { IconButton } from '@astryxdesign/core/IconButton'
import { useImperativeAlertDialog } from '@astryxdesign/core/AlertDialog'
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ArchiveBoxIcon,
  Bars3Icon,
  HandRaisedIcon,
  BoltIcon,
  ViewColumnsIcon,
  CommandLineIcon,
  FolderIcon,
  ListBulletIcon,
  CpuChipIcon,
  PencilIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  MicrophoneIcon,
  PaperClipIcon,
  BoltIcon,
  ArrowPathIcon,
  PuzzlePieceIcon,
  PencilIcon,
  CalendarIcon,
  ScissorsIcon,
  CheckIcon,
  ViewColumnsIcon as PanelIcon,
  Squares2X2Icon,
  ChevronLeftIcon,
  ArrowPathIcon,
  CommandLineIcon as TermIcon,
  Cog8ToothIcon,
  SparklesIcon as WandIcon,
  ViewfinderCircleIcon,
  PlusIcon as Plus2,
  AtSymbolIcon,
  BookOpenIcon,
  ClipboardDocumentIcon,
  FolderOpenIcon,
  MagnifyingGlassIcon,
  GlobeAltIcon,
  ComputerDesktopIcon,
  PlusCircleIcon,
  Cog6ToothIcon,
  DocumentTextIcon,
  FolderPlusIcon,
  PaperClipIcon,
  PlusCircleIcon,
  PlusIcon,
  MicrophoneIcon,
  ShareIcon,
  BugAntIcon,
  LinkIcon,
  SparklesIcon,
  UserCircleIcon,
  ArrowUturnLeftIcon,
  CodeBracketIcon,
  RocketLaunchIcon,
  QueueListIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline'
import { useAgent, openApprovals, DEMO } from './agent'
import { addFiles, imagesOf, withFiles, MESSAGE_LIMIT } from './attach'
import { ModelPicker } from './ModelPicker'
import { modelCommand, providerFor } from './models'
import { SkillMenu } from './SkillPicker'
import { createKeyScreen } from '../web/key-screen.js'
import { call } from '../web/api.js'
import { mergeDraft } from '../web/task-start.js'
import { agentState, matchPath, plural, ranCommands, shellLines, timed, toolCalls, turns, pickRows } from '../web/model.js'
import { agentCalls, Agents, Calls, Checklist, Mark, reveal, Steps, Terminal, Took } from './Steps'
import { useOfferParallel, Working } from './Live'
import { Actions, BranchGlyph, Pinned, useReadAloud } from './Actions'
import { ChangesView, DiffView } from './Changes'
import { Pane, PanelBar, TAB_META, usePanelTabs } from './PanelBar'
import { ParallelView } from './Parallel'
import { Selector } from '@astryxdesign/core/Selector'
import { Switch } from '@astryxdesign/core/Switch'
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import { ServerStackIcon } from '@heroicons/react/24/outline'

const DOT = { idle: 'neutral', running: 'accent', done: 'success', stopped: 'warning' }
const MODES = [
  { value: 'ask', label: 'Co-pilot', sub: 'Asks before every change and command', icon: HandRaisedIcon },
  { value: 'autopilot', label: 'Autopilot', sub: 'Runs changes and commands without asking', icon: RocketLaunchIcon },
]
const EFFORTS = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
]
const SUGGESTIONS = [
  { heading: 'Explain this codebase', prompt: 'Explain the structure of this project' },
  { heading: 'Fix a bug', prompt: 'Find and fix the bug in' },
  { heading: 'Add a feature', prompt: 'Add a feature that' },
  { heading: 'Write tests', prompt: 'Write tests for' },
]

function groupByProject(tasks, fallback) {
  const map = new Map()
  for (const t of tasks) {
    const key = t.project || fallback || 'Tasks'
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(t)
  }
  return [...map.entries()]
}

const Spacer = () => <StackItem size="fill" />

function Delta({ added, removed }) {
  return (
    <HStack gap={1.5} vAlign="center">
      <Text type="supporting" className="fl-pos">{added}</Text>
      {removed != null && <Text type="supporting" className="fl-neg">{removed}</Text>}
    </HStack>
  )
}

function TaskItem({ task, picked, menu, onPick, onRename, onMenu }) {
  return (
    <ContextMenu label={`Actions for ${task.title}`} items={menu} onOpenChange={(open) => open && onMenu(task.id)}>
    <SideNavItem
      className={picked ? 'fl-task is-picked' : 'fl-task'}
      aria-description={picked ? 'In the selection' : task.pinned ? 'Pinned' : undefined}
      onDoubleClick={() => onRename(task)}
      label={task.title}
      href="#"
      isSelected={task.active}
      icon={task.waiting ? <StatusDot variant="warning" label="Waiting for you" /> : task.working ? <Spinner size="sm" label="Running" isLabelHidden /> : task.active ? <StatusDot variant="accent" label="Selected task" /> : <StatusDot variant="neutral" label="Task" className="fl-dot-off" />}
      onClick={(e) => {
        e.preventDefault()
        onPick(task.id, { shift: e.shiftKey, toggle: e.metaKey || e.ctrlKey })
      }}
      endContent={<Text type="supporting" color={task.waiting ? 'primary' : 'secondary'}>{task.waiting ? 'Needs you' : task.pinned ? `Pinned · ${task.time}` : task.time}</Text>}
    />
    </ContextMenu>
  )
}

function Rail({ agent, onNewTask, onOpenKey, onSkills, onRename, onDelete, handleRef }) {
  const toast = useToast()
  const [archived, setArchived] = useState(false)
  const groups = groupByProject(agent.tasks.filter((t) => t.archived === archived).map((t) => ({ ...t, project: agent.rawTasks.find((r) => String(r.id) === t.id)?.project })), agent.status.project)
  // Rows picked with Shift or Cmd. The menu on one of them acts on all of them.
  const [picked, setPicked] = useState([])
  const anchor = useRef(null)
  const rows = groups.flatMap(([, items]) => items)
  const ids = rows.map((t) => t.id)
  const chosen = picked.filter((id) => ids.includes(id))
  const pick = (id, keys) => {
    const next = pickRows(ids, chosen, anchor.current ?? agent.activeId, id, keys)
    anchor.current = next.anchor
    setPicked(next.picked)
    if (!keys.shift && !keys.toggle) agent.select(id)
  }
  const menu = (task) => {
    const on = chosen.includes(task.id) ? rows.filter((t) => chosen.includes(t.id)) : [task]
    const many = on.length > 1 ? ` ${on.length} tasks` : ''
    const pin = !on.every((t) => t.pinned)
    const change = async (patch) => {
      setPicked([])
      for (const t of on) await agent.update(t.id, patch)
    }
    return [
      ...(on.length > 1 ? [] : [{ label: 'Rename', isDisabled: agent.demo, onClick: () => onRename(task) }]),
      { label: `${pin ? 'Pin' : 'Unpin'}${many}`, isDisabled: agent.demo, onClick: () => change({ pinned: pin }) },
      { label: `${archived ? 'Unarchive' : 'Archive'}${many}`, isDisabled: agent.demo, onClick: () => change({ archived: !archived }) },
      { label: `Delete${many}`, isDisabled: agent.demo, onClick: () => onDelete(on) },
    ]
  }
  // A right click outside the selection drops it.
  const onMenu = (id) => { if (!chosen.includes(id)) setPicked([]) }
  return (
    <SideNav
      handleRef={handleRef}
      collapsible
      resizable={{ defaultWidth: 203, minWidth: 170, maxWidth: 380, autoSaveId: 'flisk-rail-3' }}
      header={
        <HStack gap={1} vAlign="center" className="fl-sidehead">
          <HStack gap={2} vAlign="center" className="fl-lights">
            <StatusDot variant="error" label="Close" />
            <StatusDot variant="warning" label="Minimize" />
            <StatusDot variant="success" label="Zoom" />
          </HStack>
          <Button label="Toggle sidebar" variant="ghost" size="sm" isIconOnly icon={<Icon icon={SidebarGlyph} size="sm" />} onClick={() => handleRef?.current?.getCollapseState()?.toggle()} />
          <Button label="Back" variant="ghost" size="sm" isIconOnly isDisabled icon={<Icon icon={ArrowLeftIcon} size="sm" />} />
          <Button label="Forward" variant="ghost" size="sm" isIconOnly isDisabled icon={<Icon icon={ArrowRightIcon} size="sm" />} />
        </HStack>
      }
      footer={
        <SideNavSection title="Account" isHeaderHidden>
          <Item density="compact" startContent={<Avatar name={agent.demo ? 'Ryan Bot' : agent.status.project || 'Local project'} size="xsm" />} label={<Text type="label" weight="semibold">{agent.demo ? 'Ryan Bot' : agent.status.project || 'Local project'}</Text>} endContent={<Button label="Settings" className="fl-gear" variant="ghost" size="sm" isIconOnly icon={<Icon icon={Cog6ToothIcon} size="sm" />} onClick={onOpenKey} />} />
        </SideNavSection>
      }>
      <SideNavSection title="Menu" isHeaderHidden>
        <SideNavItem label="New Task" icon={PlusCircleIcon} href="#" endContent={<Text type="supporting" color="secondary">⌘N</Text>} onClick={(e) => { e.preventDefault(); onNewTask() }} />
        <SideNavItem label="Open Workspace" icon={FolderPlusIcon} href="#" onClick={(e) => { e.preventDefault(); toast({ body: 'Open Workspace is not available yet', uniqueID: 'ws' }) }} />
        <SideNavItem label="Skills" icon={WandIcon} href="#" onClick={(e) => { e.preventDefault(); onSkills() }} />
      </SideNavSection>
      <SideNavSection title={archived ? 'Archived' : 'Tasks'} endContent={<Button label={archived ? 'Show current tasks' : 'Show archived tasks'} variant={archived ? 'secondary' : 'ghost'} size="sm" isIconOnly icon={<Icon icon={ArchiveBoxIcon} size="sm" />} onClick={() => setArchived((v) => !v)} />}>
        {groups.length === 0 && <Text type="supporting" color="secondary">{archived ? 'No archived tasks.' : 'No tasks yet. Start one with New Task.'}</Text>}
        {groups.map(([name, items]) => (
          <SideNavItem key={name} label={name} icon={FolderIcon} collapsible={{ defaultIsCollapsed: false }}>
            <VStack gap={0.5}>
              {items.map((t) => (
                <TaskItem key={t.id} task={t} picked={chosen.includes(t.id)} menu={menu(t)} onPick={pick} onRename={onRename} onMenu={onMenu} />
              ))}
            </VStack>
          </SideNavItem>
        ))}
      </SideNavSection>
    </SideNav>
  )
}

function Landing({ onPick }) {
  return (
    <VStack gap={6} vAlign="center" hAlign="center" height="100%" style={{ padding: 24 }}>
      <VStack gap={1} hAlign="center">
        <Icon icon={SparklesIcon} size="lg" color="accent" />
        <Heading level={1} type="display-2">Where should we start?</Heading>
        <Text color="secondary">Pick a task or describe what you want to build.</Text>
      </VStack>
      <HStack gap={3} wrap="wrap" hAlign="center">
        {SUGGESTIONS.map((s) => (
          <ClickableCard key={s.heading} label={s.heading} variant="muted" padding={3} onClick={() => onPick(`${s.prompt}: `)}>
            <Text type="label" weight="semibold">{s.heading}</Text>
          </ClickableCard>
        ))}
      </HStack>
    </VStack>
  )
}

const SidebarGlyph = (props) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" {...props}>
    <rect x="4" y="4.5" width="16" height="15" rx="3" /><path d="M9.5 4.5v15M15.5 9.5 13 12l2.5 2.5" />
  </svg>
)

const BrainGlyph = (props) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...props}>
    <path d="M12 4.5v15M9.5 4.5A3 3 0 0 0 6.6 7.3 3.2 3.2 0 0 0 5 10.2a3 3 0 0 0 1 2.3 3.2 3.2 0 0 0 .8 4.3 3 3 0 0 0 5.2 1.7M14.5 4.5a3 3 0 0 1 2.9 2.8 3.2 3.2 0 0 1 1.6 2.9 3 3 0 0 1-1 2.3 3.2 3.2 0 0 1-.8 4.3 3 3 0 0 1-5.2 1.7" />
  </svg>
)

const extOf = (path) => (path.split('.').pop() || '').toLowerCase()

function FileMark({ path, isDir = false }) {
  if (isDir) return <Icon icon={FolderIcon} size="sm" color="secondary" />
  const ext = extOf(path)
  const variant = ext === 'html' ? 'orange' : ext === 'css' ? 'purple' : ext === 'js' ? 'yellow' : ext === 'ts' || ext === 'tsx' ? 'blue' : 'neutral'
  return <Badge variant={variant} label={ext === 'html' ? '5' : ext === 'css' ? '#' : ext.slice(0, 2)} />
}

// Spec item 5: the composer + menu. A row with no backend yet shows as disabled, never a dead click.
const PLUS_GROUPS = [
  [{ label: 'Attach files', icon: PaperClipIcon }],
  [{ label: 'Loop', icon: ArrowPathIcon }, { label: 'Plugin', icon: PuzzlePieceIcon }],
  [{ label: 'Save draft…', icon: PencilIcon }, { label: 'Send later…', icon: CalendarIcon }, { label: 'Insert snippet', icon: ScissorsIcon }],
]
function PlusMenu({ onAttach }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover placement="top" alignment="start" width={240} label="Add" isOpen={open} onOpenChange={setOpen} content={
      <VStack gap={0} className="fl-plus-menu">
        {PLUS_GROUPS.map((g, gi) => (
          <VStack gap={0} key={gi}>
            {gi > 0 && <Divider />}
            {g.map((it) => (
              <button key={it.label} type="button" className="fl-plus-row" disabled={it.label !== 'Attach files'} onClick={() => { setOpen(false); onAttach() }}>
                <Icon icon={it.icon} size="sm" /><span>{it.label}</span>
              </button>
            ))}
          </VStack>
        ))}
      </VStack>
    }>
      {(trigger) => <Button label="Add" variant="ghost" size="sm" isIconOnly className="fl-plus-btn" icon={<Icon icon={PlusIcon} size="sm" />} {...trigger} />}
    </Popover>
  )
}

// Co-pilot or Autopilot (ADR-126). Autopilot is drawn warm, so it is never on unnoticed.
function ModePicker({ value, onChange }) {
  const [open, setOpen] = useState(false)
  const mode = MODES.find((m) => m.value === value) ?? MODES[0]
  return (
    <Popover placement="top" alignment="start" width={300} label="Mode" isOpen={open} onOpenChange={setOpen} content={
      <VStack gap={0} className="fl-mode-menu">
        {MODES.map((m) => (
          <button key={m.value} type="button" className={`fl-mode-row fl-mode-${m.value}`} aria-pressed={m.value === mode.value} onClick={() => { setOpen(false); onChange(m.value) }}>
            <Icon icon={m.icon} size="sm" />
            <span className="fl-mode-text"><span>{m.label}</span><span className="fl-mode-sub">{m.sub}</span></span>
            {m.value === mode.value && <Icon icon={CheckIcon} size="sm" />}
          </button>
        ))}
      </VStack>
    }>
      {(trigger) => <Button label={`Mode: ${mode.label}`} variant="ghost" size="sm" className={`fl-mode-btn fl-mode-${mode.value}`} icon={<Icon icon={mode.icon} size="sm" />} {...trigger}>{mode.label}</Button>}
    </Popover>
  )
}

// Spec item 7: effort popover, Cycle shortcut, step buttons. Option+T raises, Option+Shift+T lowers.
function EffortPicker({ value, onChange }) {
  const [open, setOpen] = useState(false)
  const i = Math.max(0, EFFORTS.findIndex((e) => e.value === value))
  const step = (d) => onChange(EFFORTS[Math.min(EFFORTS.length - 1, Math.max(0, i + d))].value)
  useEffect(() => {
    const onKey = (e) => {
      if (!e.altKey || e.metaKey || e.ctrlKey || e.code !== 'KeyT') return
      e.preventDefault()
      step(e.shiftKey ? -1 : 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  return (
    <HStack gap={1} vAlign="center" className="fl-effort">
      <Popover placement="top" alignment="start" width={220} label="Effort" isOpen={open} onOpenChange={setOpen} content={
        <VStack gap={0} className="fl-effort-menu">
          <Text color="secondary" className="fl-effort-title">Effort</Text>
          {EFFORTS.map((e) => (
            <button key={e.value} type="button" className="fl-effort-row" aria-pressed={e.value === value} onClick={() => { onChange(e.value); setOpen(false) }}>
              <span>{e.label}</span>{e.value === value && <Icon icon={CheckIcon} size="sm" />}
            </button>
          ))}
          <Divider />
          <button type="button" className="fl-effort-row" onClick={() => step(1)}>
            <span>Cycle</span><Kbd keys="alt+t" />
          </button>
        </VStack>
      }>
        {(trigger) => <Button label={`Effort: ${EFFORTS[i].label}`} variant="ghost" size="sm" className="fl-effort-btn" {...trigger}>{EFFORTS[i].label}</Button>}
      </Popover>
      <Tooltip content="Lower effort (⌥ ⇧ T)"><Button label="Lower effort" variant="ghost" size="sm" isIconOnly className="fl-effort-step" isDisabled={i === 0} icon={<Icon icon={ChevronDownIcon} size="sm" />} onClick={() => step(-1)} /></Tooltip>
      <Tooltip content="Raise effort (⌥ T)"><Button label="Raise effort" variant="ghost" size="sm" isIconOnly className="fl-effort-step" isDisabled={i === EFFORTS.length - 1} icon={<Icon icon={ChevronUpIcon} size="sm" />} onClick={() => step(1)} /></Tooltip>
    </HStack>
  )
}

// A message the person sends is always brought into view, even after they scrolled up. ChatLayout follows content only
// while it holds its bottom lock and exposes no call to take it back, so this scrolls its container and reports the
// end of the scroll, which is when it locks again.
function FollowOwnMessage({ id }) {
  const ref = useChatLayoutContext()?.scrollContainerRef
  useEffect(() => {
    const el = ref?.current
    if (!el || !id) return
    el.scrollTop = el.scrollHeight
    el.dispatchEvent(new Event('scrollend'))
  }, [ref, id])
  return null
}

// Neighbouring tool groups become one call list, and subagents started by one reply one card.
function threadRows(rows) {
  const out = []
  for (const row of rows) {
    if (row.kind === 'agent') {
      if (out.at(-1)?.kind === 'agents' && out.at(-1).agents[0].batch === row.batch) out.at(-1).agents.push(row)
      else out.push({ kind: 'agents', key: row.key, agents: [row] })
    } else if (row.kind !== 'group') out.push(row)
    else {
      const calls = toolCalls(row.items, row.verb)
      if (out.at(-1)?.kind === 'tools') out.at(-1).calls.push(...calls)
      else out.push({ kind: 'tools', key: row.key, calls })
    }
  }
  return out
}

// The server only has the diff of files this task changed, so only those rows offer one.
const diffsOf = (agent) => (path) => {
  const hit = agent.changes?.files.find((f) => f.path === matchPath(agent.changes.files.map((x) => x.path), path))
  return hit && <Diff agent={agent} path={hit.path} stat={hit.stat} />
}

function Thread({ agent, onOpen, onPaste }) {
  const { reading, toggle } = useReadAloud(agent.activeId)
  if (!agent.activeId) return null
  const waiting = agent.approvals.find((a) => !a.expired)
  const busy = !agent.demo && !agent.lost && agent.active?.state === 'running'
  const all = turns(agent.rows)
  const on = { onOpen, onPaste, diffOf: diffsOf(agent), folder: agent.status.project }
  // The row under a message. Fork and Pin write to the saved thread: not in the demo, nor with the server not answering.
  // The message of a turn still running cannot be forked yet.
  const saved = !agent.demo && !agent.lost
  const actions = (row, text, { ms, running } = {}) => {
    const index = Number(row.key.slice(2))
    return (
      <Actions
        text={text}
        // The demo's times are placeholders, not times anything was said.
        at={agent.demo ? undefined : row.at}
        ms={ms}
        pinned={row.pinned}
        onFork={saved && !running ? () => agent.fork(index) : undefined}
        onPin={saved ? () => agent.pin(index, !row.pinned) : undefined}
        onRead={toggle && row.role === 'assistant' ? () => toggle(row.key, text) : undefined}
        reading={reading === row.key}
      />
    )
  }
  // `foot` is the row of actions under a reply; the person's own message always carries one, shown on hover.
  const show = (row, { live = false, alive = false, running = false, run, foot } = {}) => {
    if (row.kind === 'agents') return <Agents key={row.key} agents={row.agents} {...on} live={live} alive={alive} run={run} />
    if (row.kind === 'tools') return <div key={row.key}><Steps calls={row.calls} {...on} live={live} /></div>
    if (row.role === 'notice') return <ChatSystemMessage key={row.key}>{row.text}</ChatSystemMessage>
    if (row.role === 'user') {
      return (
        <ChatMessage key={row.key} sender="user" className="fl-asked" data-call={row.key} metadata={actions(row, row.text, { running })}>
          <ChatMessageBubble className="fl-user-bubble">{row.text}</ChatMessageBubble>
        </ChatMessage>
      )
    }
    return (
      <ChatMessage key={row.key} sender="assistant" data-call={row.key} metadata={foot ?? (row.pinned ? actions(row, row.text) : undefined)}>
        <ChatMessageBubble variant="ghost" width="100%" className="fl-assistant-text">
          <Markdown density="compact">{row.text}</Markdown>
          {onPaste && shellLines(row.text).map((line, i) => (
            <HStack key={i}><Button label={`Paste into terminal: ${line.length > 48 ? `${line.slice(0, 48)}…` : line}`} variant="secondary" size="sm" icon={<Icon icon={TermIcon} size="sm" />} onClick={() => onPaste(line)} /></HStack>
          ))}
        </ChatMessageBubble>
      </ChatMessage>
    )
  }
  return (
    <ChatMessageList>
      <FollowOwnMessage id={`${agent.activeId}:${agent.rows.findLast((r) => r.role === 'user')?.key ?? ''}`} />
      {agent.unread && <ChatSystemMessage>This thread cannot be loaded while Flisk Code is not answering.</ChatSystemMessage>}
      {all.map((turn, i) => {
        const isLast = i === all.length - 1
        // The actions go under the last reply of a turn that has ended, and cover the whole reply.
        const reply = isLast && busy ? undefined : turn.answer.at(-1)
        const text = turn.answer.map((row) => row.text).join('\n\n')
        return (
          <Fragment key={turn.key}>
            {turn.ask && show(turn.ask, { running: isLast && busy })}
            {/* A subagent keeps running while its command waits for approval. */}
            {threadRows(turn.work).map((row) => show(row, { live: isLast && busy && !waiting, alive: isLast && agent.working, run: turn.key }))}
            {turn.answer.map((row) => show(row, { foot: row === reply ? actions(row, text, { ms: turn.ms }) : undefined }))}
          </Fragment>
        )
      })}
      {agent.changes && !agent.changes.empty && (
        <ChatMessage sender="assistant">
          <Card variant="muted" padding={0} width="100%" className="fl-changes">
            <Item
              density="compact"
              label={<HStack gap={2} vAlign="center"><Text type="label" weight="semibold">{agent.changes.title}</Text><Delta added={agent.changes.stat.split(' ')[0]} removed={agent.changes.stat.split(' ')[1]} /></HStack>}
              endContent={<Button label="Undo" variant="ghost" size="sm" className="fl-undo" endContent={<Icon icon={ArrowUturnLeftIcon} size="sm" />} onClick={() => agent.onUndo()} />}
            />
            <Divider />
            {agent.changes.files.map((f) => (
              <Item key={f.path} density="compact" startContent={<FileMark path={f.path} />} label={<span title={f.path}>{f.path.startsWith('/') ? `…/${f.path.split('/').slice(-3).join('/')}` : f.path}</span>} endContent={<Delta added={`+${f.added}`} removed={`-${f.removed}`} />} onClick={() => onOpen('files', f.path)} />
            ))}
          </Card>
        </ChatMessage>
      )}
      {agent.goal?.checklist.length > 0 && (
        <Card variant="muted" padding={3} width="100%" className="fl-plan">
          <Checklist items={agent.goal.checklist} busy={busy} />
        </Card>
      )}
      {agent.undo && <ChatSystemMessage>{agent.undo.title}{agent.undo.reason ? `: ${agent.undo.reason}` : ''}</ChatSystemMessage>}
      {waiting ? (
        <VStack gap={1} hAlign="stretch">
          <ChatSystemMessage>Waiting for you: {waiting.title} Decide on the approvals page {openApprovals ? '(⇧⌘A).' : '(link in your terminal).'}</ChatSystemMessage>
          <CodeBlock code={waiting.summary} isWrapped maxHeight={160} size="sm" width="100%" />
          {openApprovals && <HStack><Button label="Open approvals" variant="secondary" size="sm" onClick={openApprovals} /></HStack>}
        </VStack>
      ) : (
        busy && <Working rows={agent.rows} />
      )}
    </ChatMessageList>
  )
}

// Messages waiting for this task (ADR-142), oldest first. Paused ones go only when the person says so.
function Queue({ agent }) {
  const { items, held } = agent.queue
  return (
    <VStack gap={1} hAlign="stretch" className="fl-queue">
      <HStack gap={2} vAlign="center" hAlign="between">
        <Text type="supporting" color="secondary">{!held ? 'Queued. Sends when this turn ends.' : agent.occupied ? 'Queue paused. Press Send next after this turn.' : 'Queue paused. Nothing sends on its own.'}</Text>
        {held && !agent.occupied && !agent.lost && <Button label="Send next" variant="secondary" size="sm" onClick={() => agent.sendQueued(agent.activeId)} />}
      </HStack>
      <VStack gap={0} hAlign="stretch" role="list" aria-label="Queued messages">
        {items.map((m, i) => (
          <div role="listitem" key={m.key}>
            <Item density="compact" label={m.words} labelLines={2} description={m.names.length ? `Attached: ${m.names.join(', ')}` : undefined} endContent={<IconButton label={`Remove queued message ${i + 1}`} variant="ghost" size="sm" icon={<Icon icon={XMarkIcon} size="sm" />} onClick={() => agent.removeQueued(agent.activeId, m.key)} />} />
          </div>
        ))}
      </VStack>
    </VStack>
  )
}

function Composer({ agent, value, setValue, onOpenSettings, skillsOpen, setSkillsOpen }) {
  const toast = useToast()
  const effort = EFFORTS.find((m) => m.value === agent.effort) ?? EFFORTS[1]
  const soon = (what) => toast({ body: `${what} is not available yet`, uniqueID: what })
  const [files, setFiles] = useState([])
  const [openModel, setOpenModel] = useState(0)
  const picker = useRef(null)
  // `/model` opens the picker; `/model nexus` (or a provider's label word, like fireworks) switches to it and its
  // first listed model. Nothing is sent: a command is not a message.
  const switchModel = async (target) => {
    if (!target) return setOpenModel((n) => n + 1)
    const failed = (body) => toast({ body, type: 'error', uniqueID: 'modelcmd' })
    try {
      const status = await call(keyFetch, '/api/status')
      if (!status?.ok) return failed('Could not switch model. Try again.')
      const body = status.body ?? {}
      const p = providerFor(body.providers ?? [], target)
      if (!p) return failed(`No provider matches “${target}”. Try flisk, nexus, opencode-go or claude-local.`)
      if (p.off) {
        setOpenModel((n) => n + 1)
        return failed(`${p.label} is off. Pick one of its models to turn it on.`)
      }
      if (!p.agent && p.id !== 'flisk' && !p.hasKey) {
        onOpenSettings?.()
        return failed(`${p.label} needs its API key first. Paste it in Settings.`)
      }
      let model = body.active === p.id ? String(body.model ?? '') : ''
      if (!model && p.agent) model = String(p.models?.[0] ?? '')
      if (!model) {
        const list = await call(keyFetch, `/api/models?provider=${encodeURIComponent(p.id)}`)
        model = list?.ok ? String(list.body?.models?.[0] ?? '') : ''
      }
      if (!model) return failed(`${p.label} listed no models. Open the picker and choose one.`)
      const saved = await call(keyFetch, '/api/settings', { method: 'PUT', body: JSON.stringify({ active: p.id, providers: { [p.id]: { baseUrl: p.baseUrl ?? '', model } } }) })
      if (!saved?.ok) return failed('Could not switch model. Try again.')
      agent.refreshStatus?.()
      toast({ body: `Model: ${p.label} · ${model}`, uniqueID: 'modelcmd' })
    } catch {
      failed('Could not switch model. Try again.')
    }
  }
  const attach = async (picked) => {
    const got = await addFiles(files, picked)
    setFiles(got.files)
    if (got.refused.length) toast({ body: got.refused.join('. '), uniqueID: 'attach' })
  }
  // A first turn that failed (429, offline) hands its text back so the person does not retype it.
  useEffect(() => {
    const lost = agent.activeId == null ? undefined : agent.retry[agent.activeId]
    if (lost === undefined) return
    setValue((v) => mergeDraft(v, lost))
    agent.clearRetry(agent.activeId)
  }, [agent.retry, agent.activeId])
  return (
    <SkillMenu value={value} forced={skillsOpen} setForced={setSkillsOpen} onCommand={(name) => name === 'model' && switchModel('')}>
    <ChatComposer
      input={<ChatComposerInput onFiles={attach} />}
      drawer={files.length || agent.queue ? (
        <ChatComposerDrawer>
          {agent.queue && <Queue agent={agent} />}
          <HStack gap={1} wrap="wrap">
            {files.map((f) => <Token key={f.name} label={f.name} icon={<Icon icon={PaperClipIcon} size="sm" />} onRemove={() => setFiles((all) => all.filter((x) => x !== f))} />)}
          </HStack>
        </ChatComposerDrawer>
      ) : undefined}
      sendButton={agent.willQueue ? <ChatSendButton label="Queue message" tooltip="Queue message" sendIcon={<Icon icon={QueueListIcon} size="sm" />} /> : undefined}
      value={value}
      onChange={setValue}
      onSubmit={async (text) => {
        if (agent.demo) return
        const command = modelCommand(text)
        if (command) return switchModel(command.target)
        const hadTask = agent.activeId != null
        const message = withFiles(text, files)
        if (message.length > MESSAGE_LIMIT) {
          // After the composer has emptied itself, or the emptying would take the text back out.
          await null
          setValue((v) => mergeDraft(v, text))
          return toast({ body: `Message and files are over ${MESSAGE_LIMIT} characters. Remove a file or shorten the text.`, uniqueID: 'attach' })
        }
        setFiles([])
        const ok = await agent.send(message, imagesOf(files), { words: text, names: files.map((f) => f.name) })
        // The composer empties itself on submit, so nothing to clear on success. A failed follow-up comes back through
        // agent.retry; a failed create (no task yet, so no retry slot) puts the text back here.
        if (!ok && !hadTask && text.trim() !== '') {
          setValue((v) => mergeDraft(v, text))
          setFiles(files)
        }
      }}
      placeholder={agent.willQueue ? (agent.queue?.held ? 'Add to the paused queue' : 'Queue the next message') : agent.activeId ? 'Ask for follow-up changes' : 'Describe a task to start'}
      status={agent.notice ? { type: 'error', message: agent.notice } : agent.confirming ? { type: 'warning', message: `To turn on Autopilot, confirm it on the approvals page ${openApprovals ? '(opened in your browser; ⇧⌘A opens it again).' : '(the “approvals:” link in your terminal).'}` } : undefined}
      sendActions={
        <>
          {(agent.demo || (!agent.lost && (agent.running || agent.active?.canStop))) && <Spinner size="sm" label="Working" isLabelHidden />}
          {!agent.lost && agent.active?.canStop && <Button label="Stop" variant="ghost" size="sm" onClick={agent.stop} />}
          <ModelPicker label={agent.modelLabel} onChanged={agent.refreshStatus} onOpenSettings={onOpenSettings} openSignal={openModel} />
          <EffortPicker value={effort.value} onChange={agent.setEffort} />
          <Tooltip content="Voice input coming soon"><span className="fl-mic-wrap"><Button label="Voice input" variant="ghost" size="sm" isIconOnly isDisabled className="fl-mic" icon={<Icon icon={MicrophoneIcon} size="sm" />} /></span></Tooltip>
        </>
      }
      footerActions={
        <>
          <input ref={picker} type="file" multiple hidden onChange={(e) => { attach([...e.target.files]); e.target.value = '' }} />
          <PlusMenu onAttach={() => picker.current.click()} />
          <Button label="Skills" variant="ghost" size="sm" isIconOnly className="fl-plus-btn" icon={<Icon icon={BoltIcon} size="sm" />} onClick={() => setSkillsOpen(!skillsOpen)} />
          <ModePicker value={agent.mode} onChange={agent.setMode} />
          {agent.confirming && openApprovals && <Button label="Open approvals" variant="ghost" size="sm" onClick={openApprovals} />}
        </>
      }
    />
    </SkillMenu>
  )
}

function treeOf(paths, onPick, selected) {
  const root = []
  for (const full of paths) {
    const parts = full.split('/')
    let level = root
    parts.forEach((name, i) => {
      const id = parts.slice(0, i + 1).join('/')
      let node = level.find((n) => n.id === id)
      if (!node) {
        const isDir = i < parts.length - 1
        node = { id, label: name, startContent: <FileMark path={isDir ? 'x.dir' : full} isDir={isDir} /> }
        if (isDir) { node.children = []; node.isExpanded = true } else { node.onClick = () => onPick(full); node.isSelected = full === selected }
        level.push(node)
      }
      level = node.children ?? level
    })
  }
  return root
}

// The task's own diff of one file. Only files this task changed have one.
function Diff({ agent, path, stat }) {
  const [got, setGot] = useState(null)
  const { copy, isCopied } = useClipboard({ announce: 'Copied' })
  const key = `${agent.activeId}:${path}`
  useEffect(() => {
    let off = false
    agent.fileDiff(path).then(
      (text) => !off && setGot({ key, text }),
      () => !off && setGot({ key, error: true }),
    )
    return () => { off = true }
  }, [key, stat, agent.rows.length])
  if (got?.key !== key) return <Spinner size="sm" label="Loading changes" />
  if (got.error) return <Text type="supporting" color="secondary">Could not load the changes.</Text>
  if (!got.text) return <Text type="supporting" color="secondary">No text changes to show.</Text>
  return (
    <VStack gap={1} hAlign="stretch">
      <DiffView diff={got.text} path={path} />
      <HStack><Button label={isCopied ? 'Copied' : 'Copy diff'} variant="ghost" size="sm" onClick={() => copy(got.text)} /></HStack>
    </VStack>
  )
}

// The pick and the filter belong to the app, so they are still there after a look at another tab.
function FilesView({ agent, pick, setPick, filter, setFilter }) {
  const picked = pick?.task === agent.activeId ? pick.path : ''
  const changed = agent.changes?.files ?? []
  const all = [...new Set([...changed.map((f) => f.path), ...(agent.git?.rows ?? []).map((r) => r.path)])].filter((p) => !p.endsWith('/'))
  const paths = all.filter((p) => p.toLowerCase().includes(filter.toLowerCase()))
  const sel = picked ? matchPath(all, picked) : all[0] || ''
  const row = (agent.git?.rows ?? []).find((r) => r.path === sel)
  const stat = changed.find((f) => f.path === sel)
  if (!all.length) return <EmptyState isCompact icon={<Icon icon={FolderIcon} size="md" />} title="No changed files" description="Files the agent changes in this project show up here." />
  return (
    <Pane>
      <TextInput label="Filter files" isLabelHidden size="sm" value={filter} onChange={setFilter} placeholder="Filter files" startIcon={MagnifyingGlassIcon} hasClear />
      <TreeList aria-label="Changed files" density="compact" items={treeOf(paths, (path) => setPick({ task: agent.activeId, path }), sel)} />
      {sel && (
        <VStack gap={2}>
          <Heading level={3} accessibilityLevel={2} maxLines={1}>{sel.split('/').pop()}</Heading>
          <Text type="supporting" color="secondary" maxLines={1}>{sel}</Text>
          <MetadataList>
            <MetadataListItem label="Status">{row?.statusLabel ?? 'Changed'}</MetadataListItem>
            {stat && <MetadataListItem label="Added">+{stat.added}</MetadataListItem>}
            {stat && <MetadataListItem label="Removed">−{stat.removed}</MetadataListItem>}
          </MetadataList>
          {stat ? <Diff agent={agent} path={sel} stat={stat.stat} /> : <Text type="supporting" color="secondary">This task did not change this file.</Text>}
        </VStack>
      )}
    </Pane>
  )
}

// `focus` is the command "Open in Terminal" was pressed on: scroll to it and mark it.
function TerminalView({ agent, focus, onReveal }) {
  const [tab, setTab] = useState('terminal')
  const marked = useRef(null)
  const key = focus?.task === agent.activeId ? focus.key : ''
  useEffect(() => { if (key) setTab('terminal') }, [focus])
  useEffect(() => { marked.current?.scrollIntoView({ block: 'nearest' }) }, [focus, tab])
  const busy = !agent.lost && agent.active?.state === 'running'
  const ran = ranCommands(agent.rows)
  const failed = ran.filter((r) => r.failed)
  const shown = tab === 'terminal' ? ran : failed
  return (
    <Pane>
      <TabList size="sm" value={tab} onChange={setTab} aria-label="Terminal sections">
        <Tab value="terminal" label="Commands" />
        <Tab value="problems" label={`Problems${failed.length ? ` (${failed.length})` : ''}`} />
      </TabList>
      {shown.map((r) => (
        <div key={r.key} ref={r.key === key ? marked : undefined} className={r.key === key ? 'fl-ran is-marked' : 'fl-ran'}>
          <Terminal command={r.cmd} output={r.out} folder={agent.status.project} state={r.running && busy ? 'Running' : r.failed ? 'Failed' : r.out ? 'Done' : 'No output'}>
            <Button label="Show in thread" variant="ghost" size="sm" onClick={() => onReveal(r.key)} />
          </Terminal>
        </div>
      ))}
      {!shown.length && !agent.status.terminal && <EmptyState isCompact icon={<Icon icon={TermIcon} size="md" />} title={tab === 'terminal' ? 'No commands yet' : 'No problems'} description="Commands the agent runs are listed here." />}
    </Pane>
  )
}

// One subagent: what it was asked, what it did, what it answered.
function AgentView({ agent, focus, onOpen, onPaste, onReveal }) {
  const at = focus?.task === agent.activeId ? agent.rows.findIndex((r) => r.kind === 'agent' && r.key === focus.key) : -1
  const back = <IconButton label="Back" variant="ghost" size="sm" icon={<Icon icon={ArrowLeftIcon} size="sm" />} onClick={() => onOpen(focus?.back ?? 'parallel')} />
  if (at < 0) return <EmptyState isCompact icon={<Icon icon={CpuChipIcon} size="md" />} title="No agent picked" description="Pick an agent in Parallel execution or in the thread." actions={<Button label="Open Parallel execution" variant="secondary" size="sm" onClick={() => onOpen('parallel')} />} />
  const sub = agent.rows[at]
  // Only the turn that is working now can still have an agent running.
  const state = agentState(sub, agent.working && at > agent.rows.findLastIndex((r) => r.role === 'user'))
  return (
    <Pane>
      <HStack gap={2} vAlign="center">{back}<Mark state={state} /><Heading level={3} accessibilityLevel={2} maxLines={2}>{sub.title}</Heading></HStack>
      <HStack gap={2} vAlign="center" hAlign="between">
        <Text type="supporting" color="secondary">{state === 'done' ? 'Done ' : state === 'failed' ? 'Failed ' : ''}<Took state={state} {...timed(sub.startedAt, sub.endedAt)} /></Text>
        <Button label="Show in thread" variant="ghost" size="sm" onClick={() => onReveal(sub.key)} />
      </HStack>
      <Text type="label" weight="semibold">Instructions</Text>
      <Text type="supporting" color="secondary">{sub.instructions ?? sub.title}</Text>
      <Text type="label" weight="semibold">Steps</Text>
      {sub.steps.length ? <div><Calls calls={agentCalls(sub)} live={state === 'running'} onOpen={onOpen} onPaste={onPaste} diffOf={diffsOf(agent)} folder={agent.status.project} /></div> : <Text type="supporting" color="secondary">No steps yet.</Text>}
      <Text type="label" weight="semibold">Result</Text>
      {sub.result ? <Markdown density="compact">{sub.result}</Markdown> : <Text type="supporting" color="secondary">{state === 'running' ? 'No result yet.' : 'No result.'}</Text>}
    </Pane>
  )
}

function BrowserView() {
  const [url, setUrl] = useState('http://localhost:3000')
  return (
    <Pane>
      <TextInput label="Address" isLabelHidden size="sm" value={url} onChange={setUrl} startIcon={GlobeAltIcon} />
      <Button label="Open in a new tab" variant="secondary" size="sm" isDisabled={!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(url)} onClick={() => window.open(url, '_blank', 'noopener')} />
      <EmptyState isCompact icon={<Icon icon={GlobeAltIcon} size="md" />} title="No preview inside this panel yet" description="Local addresses open in a new tab." />
    </Pane>
  )
}

const DEMO_CONTEXT = { used: 219700, limit: 400000, parts: [['Messages', 149300, 'accent'], ['MCP tools', 26600, 'error'], ['System tools', 13400, 'success'], ['System prompt', 10600, 'warning'], ['Skills', 9900, 'neutral'], ['Memory files', 3600, 'neutral']] }
const fmtK = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n))

function EnvironmentPopover({ agent }) {
  const project = agent.demo ? 'gomoku-ai' : agent.status.project
  const rows = [
    { icon: ComputerDesktopIcon, label: 'This computer', end: <Badge label="Local" /> },
    { icon: FolderIcon, label: project || 'No project' },
    { icon: BranchGlyph, label: agent.branch || 'No branch' },
    { icon: CpuChipIcon, label: agent.modelLabel || 'Model set by the launcher' },
    { icon: HandRaisedIcon, label: `Mode: ${agent.mode === 'autopilot' ? 'Autopilot' : 'Co-pilot'}` },
  ]
  const tokens = agent.demo ? DEMO_CONTEXT.used : agent.goal?.tokens ?? null
  return (
    <>
      <Popover placement="bottom" alignment="end" width={340} label="Environment" content={
        <VStack gap={3} className="fl-env">
          <Text type="label" weight="semibold">Environment</Text>
          <VStack gap={1}>
            {rows.map((r) => (
              <Item key={r.label} density="compact" startContent={<Icon icon={r.icon} size="sm" color="secondary" />} label={r.label} endContent={r.end} />
            ))}
          </VStack>
          <Divider />
          <Text type="label" weight="semibold">Context</Text>
          {agent.demo ? (
            <>
              <HStack><Text>{Math.round((DEMO_CONTEXT.used / DEMO_CONTEXT.limit) * 100)}% used</Text><Spacer /><Text color="secondary">{fmtK(DEMO_CONTEXT.used)} / {fmtK(DEMO_CONTEXT.limit)}</Text></HStack>
              <ProgressBar label="Context used" isLabelHidden value={DEMO_CONTEXT.used} max={DEMO_CONTEXT.limit} />
              <VStack gap={1}>
                {DEMO_CONTEXT.parts.map(([name, n, color]) => (
                  <Item key={name} density="compact" startContent={<StatusDot variant={color} label={name} />} label={name} endContent={<HStack gap={3}><Text color="secondary">{fmtK(n)}</Text><Text color="secondary">{((n / DEMO_CONTEXT.limit) * 100).toFixed(1)}%</Text></HStack>} />
                ))}
              </VStack>
            </>
          ) : (
            <Text color="secondary">{tokens ? `${fmtK(tokens)} tokens used by this goal.` : 'Context usage is not reported for this agent.'}</Text>
          )}
        </VStack>
      }>
        {(trigger) => <Button label="Environment" variant="ghost" size="sm" isIconOnly icon={<Icon icon={ListBulletIcon} size="sm" />} {...trigger} />}
      </Popover>
    </>
  )
}

// The latest reply as a document.
function DocumentView({ doc }) {
  const toast = useToast()
  const { copy } = useClipboard({ announce: 'Copied' })
  if (!doc) return <Pane><Text color="secondary">Nothing to preview yet. The latest reply shows up here.</Text></Pane>
  return (
    <Pane>
      <HStack gap={2} vAlign="start" hAlign="between" className="fl-dochead">
        <VStack gap={0}>
          <Text type="label" weight="semibold" maxLines={2}>{doc.title}</Text>
          <Text type="supporting" color="secondary">{doc.sub}</Text>
        </VStack>
        <HStack gap={1}>
          <IconButton label="Copy" variant="ghost" size="sm" icon={<Icon icon={ClipboardDocumentIcon} size="sm" />} onClick={() => copy(doc.markdown).then((ok) => toast({ body: ok ? 'Copied' : 'Could not copy', uniqueID: 'copy' }))} />
          <IconButton label="Share" variant="ghost" size="sm" isDisabled tooltip="Sharing is not available yet" icon={<Icon icon={ShareIcon} size="sm" />} />
        </HStack>
      </HStack>
      <Markdown>{doc.markdown}</Markdown>
    </Pane>
  )
}

function Preview({ agent, view, focus, sub, picked, files, changed, onOpen, onPaste, onReveal }) {
  if (view === 'details') return <Details agent={agent} onOpen={onOpen} />
  if (view === 'parallel') return <ParallelView agent={agent} picked={picked} onOpen={onOpen} />
  if (view === 'changes') return <ChangesView agent={agent} {...changed} />
  if (view === 'files') return <FilesView agent={agent} {...files} />
  if (view === 'terminal') return <TerminalView agent={agent} focus={focus} onReveal={onReveal} />
  if (view === 'agent') return <AgentView agent={agent} focus={sub} onOpen={onOpen} onPaste={onPaste} onReveal={onReveal} />
  if (view === 'browser') return <BrowserView />
  return <DocumentView doc={agent.doc} />
}

function Details({ agent, onOpen }) {
  const { git, goal, approvals } = agent
  const [open, setOpen] = useState(false)
  // What git has not committed. The Changes tab shows the whole branch.
  const loose = git && !git.error ? git.rows : []
  return (
    <VStack gap={0} className="fl-details">
      <VStack gap={1} className="fl-card">
        <Text as="h2" type="supporting" color="secondary" className="fl-h">Git tools</Text>
        <Item density="compact" startContent={<Icon icon={DocumentTextIcon} size="sm" />} label="Changes" onClick={() => setOpen((v) => !v)} endContent={loose.length ? <Text type="supporting" color="secondary">{plural(loose.length, 'file')}</Text> : undefined} />
        <Item density="compact" startContent={<Icon icon={BranchGlyph} size="sm" />} label={git?.error ? git.error : git?.branchLabel || 'no branch'} onClick={() => onOpen('changes')} />
        {open && <Text type="supporting" color="secondary">{loose.length ? 'Not committed yet' : 'Nothing uncommitted'}</Text>}
        {open && loose.map((r) => (
          <Item key={r.key} density="compact" startContent={<FileMark path={r.path} />} label={r.path} endContent={<Text type="supporting" color="secondary">{r.statusLabel}</Text>} onClick={() => onOpen('changes', r.path)} />
        ))}
        {approvals.map((a) => (
          <Item key={a.id} density="compact" label={a.title} description={`${a.summary} ${a.expired ? 'Expired' : `Expires in ${Math.ceil(a.remainingMs / 1000)}s`}. Decide on the approvals page ${openApprovals ? '(⇧⌘A)' : '(link in your terminal)'}.`} endContent={openApprovals ? <Button label="Open approvals" variant="ghost" size="sm" onClick={openApprovals} /> : undefined} />
        ))}
      </VStack>
      <Divider />
      <VStack gap={1} className="fl-card">
        <HStack><Text as="h2" type="supporting" color="secondary" className="fl-h">Goal</Text><Spacer /><Text type="supporting" color="secondary">{agent.lost && goal?.tone === 'busy' ? '' : goal?.statusLabel === 'Done' ? 'Complete' : goal?.statusLabel}</Text></HStack>
        {goal ? <Item density="compact" align="start" startContent={<Icon icon={ViewfinderCircleIcon} size="sm" />} label={goal.text} labelLines={3} description={goal.meta} /> : <Text color="secondary">No goal for this task.</Text>}
      </VStack>
      <Divider />
      <VStack gap={1} className="fl-card">
        <Text as="h2" type="supporting" color="secondary" className="fl-h">Progress</Text>
        {goal?.checklist.length ? <Checklist items={goal.checklist} busy={!agent.lost && agent.active?.state === 'running'} /> : <Text color="secondary">Nothing to show yet.</Text>}
        {goal && goal.budget.used > 0 && <Text type="supporting" color="secondary">Budget {goal.budget.used}/{goal.budget.ceiling} {goal.budget.unit}</Text>}
      </VStack>
    </VStack>
  )
}

function RenameDialog({ agent, task, onClose }) {
  const [text, setText] = useState('')
  useEffect(() => setText(task?.title ?? ''), [task?.id])
  const save = () => {
    if (text.trim() === '') return
    agent.update(task.id, { title: text.trim() })
    onClose()
  }
  return (
    <Dialog isOpen={task !== null} onOpenChange={onClose} purpose="form" width={520}>
      <DialogHeader title="Rename task" onOpenChange={onClose} hasDivider />
      <VStack gap={3} className="fl-dialog-body">
        <TextInput label="Task name" value={text} onChange={setText} onKeyDown={(e) => e.key === 'Enter' && save()} hasAutoFocus />
        <HStack gap={2} hAlign="end">
          <Button label="Cancel" variant="ghost" onClick={onClose} />
          <Button label="Rename" variant="primary" isDisabled={text.trim() === ''} onClick={save} />
        </HStack>
      </VStack>
    </Dialog>
  )
}

const keyFetch = (url, init = {}) => fetch(url, { ...init, credentials: 'same-origin' })

// Settings, built from the Astryx settings-dialog layout: a navigation rail with grouped panels, and one card per
// subject. Providers: pick the active one, then its base URL, API key and model. Profile: this local project.
const PROVIDER_ICON = ServerStackIcon

function ProviderPanel({ status, setStatus, onSaved }) {
  const providers = status?.providers ?? []
  const [tab, setTab] = useState(providers.find((p) => p.id === status?.active)?.id ?? providers[0]?.id ?? 'flisk')
  const [drafts, setDrafts] = useState({})
  const [keyValue, setKeyValue] = useState('')
  const [models, setModels] = useState({})
  const [loadingModels, setLoadingModels] = useState(false)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const current = providers.find((p) => p.id === tab) ?? providers[0]
  const draft = drafts[tab] ?? { baseUrl: current?.baseUrl ?? '', model: current?.model ?? '' }
  const setDraft = (patch) => setDrafts((d) => ({ ...d, [tab]: { ...draft, ...patch } }))

  useEffect(() => {
    setKeyValue('')
    setMessage('')
    if (!(current?.hasKey || current?.agent) || current?.off || DEMO) return
    if (models[tab]) return
    setLoadingModels(true)
    call(keyFetch, `/api/models?provider=${encodeURIComponent(tab)}`)
      .then((r) => setModels((m) => ({ ...m, [tab]: r?.ok && Array.isArray(r.body?.models) ? r.body.models : [] })))
      .catch(() => setModels((m) => ({ ...m, [tab]: [] })))
      .finally(() => setLoadingModels(false))
  }, [tab])

  const save = async () => {
    setBusy(true)
    setMessage('')
    try {
      if (keyValue.trim() !== '') {
        const r = await call(keyFetch, '/api/key', { method: 'PUT', body: JSON.stringify({ key: keyValue, provider: tab }) })
        if (!r?.ok) { setMessage('That does not look like a valid key. Check for missing or extra characters.'); return }
        setKeyValue('')
      }
      const r = await call(keyFetch, '/api/settings', { method: 'PUT', body: JSON.stringify({ active: tab, providers: { [tab]: { baseUrl: draft.baseUrl, model: draft.model } } }) })
      if (!r?.ok) { setMessage('Check the base URL: https, or http on localhost only.'); return }
      setDrafts({})
      onSaved()
    } catch {
      setMessage('Could not save. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const modelOptions = (models[tab] && models[tab].length ? models[tab] : []).concat(draft.model && !(models[tab] ?? []).includes(draft.model) ? [draft.model] : [])
  const isActive = status?.active === tab
  const turnOff = async () => {
    const r = await call(keyFetch, '/api/ai-login', { method: 'DELETE' }).catch(() => null)
    if (!r?.ok) { setMessage('Could not turn it off. Try again.'); return }
    onSaved()
  }
  return (
    <VStack gap={3}>
      <SegmentedControl value={tab} onChange={setTab} label="Provider">
        {providers.map((p) => <SegmentedControlItem key={p.id} value={p.id} label={p.label} />)}
      </SegmentedControl>
      <Card variant="muted" padding={3}>
        <VStack gap={3}>
          <HStack gap={3} vAlign="center" hAlign="between" style={{ width: '100%' }}>
            <VStack gap={0}>
              <Text type="label" weight="semibold">Use for chat</Text>
              <Text type="supporting" color="secondary">Chat runs on the active provider.</Text>
            </VStack>
            <Switch label="Use for chat" isLabelHidden isDisabled={!!current?.off} value={isActive} onChange={(on) => on && save()} />
          </HStack>
          <Divider />
          {current?.agent ? <Text color="secondary">{current.note} {current.off ? 'It is off. To turn it on, pick one of its models in the model picker under the message box. ' : ''}{current.hasKey ? 'Claude Code was found on this computer. If it is not signed in, run claude auth login in a terminal.' : 'Claude Code was not found: install it, then run claude auth login in a terminal.'}</Text> : <>
          <HStack gap={3} vAlign="center" hAlign="between" style={{ width: '100%' }}>
            <Text type="label" weight="semibold">Base URL</Text>
            <TextInput label="Base URL" isLabelHidden value={draft.baseUrl} onChange={(v) => setDraft({ baseUrl: v })} width={260} autoComplete="off" />
          </HStack>
          <Divider />
          <HStack gap={3} vAlign="center" hAlign="between" style={{ width: '100%' }}>
            <VStack gap={0}>
              <Text type="label" weight="semibold">API key</Text>
              <Text type="supporting" color="secondary">{current?.hasKey ? 'Saved. Paste a new key to replace it.' : 'Not saved yet.'}</Text>
            </VStack>
            <TextInput label="API key" isLabelHidden type="password" value={keyValue} onChange={setKeyValue} placeholder={current?.hasKey ? 'Replace key' : 'Paste key'} autoComplete="off" width={260} />
          </HStack>
          </>}
          <Divider />
          <HStack gap={3} vAlign="center" hAlign="between" style={{ width: '100%' }}>
            <Text type="label" weight="semibold">Model</Text>
            <Selector label="Model" isLabelHidden value={draft.model} onChange={(v) => setDraft({ model: v })} options={modelOptions} isLoading={loadingModels} hasSearch={modelOptions.length > 8} placeholder={current?.hasKey || current?.agent ? 'Choose a model' : 'Save a key to list models'} width={260} />
          </HStack>
        </VStack>
      </Card>
      {message && <Text color="secondary">{message}</Text>}
      <HStack gap={2} hAlign="end">
        {current?.canTurnOff && <Button label={`Turn off ${current.label}`} variant="ghost" onClick={turnOff} />}
        <Button label="Save" variant="primary" isDisabled={busy || !!current?.off} isLoading={busy} onClick={save} />
      </HStack>
    </VStack>
  )
}

function ProfilePanel({ status }) {
  return (
    <VStack gap={3}>
      <Card variant="muted" padding={3}>
        <VStack gap={3}>
          <HStack gap={3} vAlign="center" hAlign="between" style={{ width: '100%' }}>
            <Text type="label" weight="semibold">Project folder</Text>
            <Text color="secondary">{status?.project || 'Not set'}</Text>
          </HStack>
          <Divider />
          <HStack gap={3} vAlign="center" hAlign="between" style={{ width: '100%' }}>
            <Text type="label" weight="semibold">Chat provider</Text>
            <Text color="secondary">{status?.providers?.find((p) => p.id === status?.active)?.label ?? 'Not set'}</Text>
          </HStack>
        </VStack>
      </Card>
      <Text type="supporting" color="secondary">This is a local profile. Accounts and sign-in are not part of this app yet.</Text>
    </VStack>
  )
}

// The settings dialog: a navigation rail of panels and the open panel. Status is loaded when it opens.
function SettingsDialog({ isOpen, onOpenChange, onChanged }) {
  const [panel, setPanel] = useState('providers')
  const [status, setStatus] = useState(null)
  const [loadError, setLoadError] = useState(false)
  const load = () => {
    if (DEMO) return
    call(keyFetch, '/api/status')
      .then((r) => { if (r?.ok) { setStatus(r.body); setLoadError(false) } else setLoadError(true) })
      .catch(() => setLoadError(true))
  }
  useEffect(() => { if (isOpen) load() }, [isOpen])
  return (
    <Dialog isOpen={isOpen} onOpenChange={onOpenChange} purpose="form" width={860}>
      <DialogHeader title="Settings" onOpenChange={onOpenChange} hasDivider />
      <HStack gap={0} style={{ minHeight: 420 }}>
        <VStack gap={0} style={{ width: 200, flexShrink: 0, overflow: 'hidden', padding: 8, borderRight: '1px solid var(--color-border)' }}>
          <SideNav aria-label="Settings sections">
            <SideNavSection title="Account" isHeaderHidden>
              <SideNavItem label="Profile" icon={UserCircleIcon} isSelected={panel === 'profile'} href="#" onClick={(e) => { e.preventDefault(); setPanel('profile') }} />
            </SideNavSection>
            <SideNavSection title="Workspace" isHeaderHidden>
              <SideNavItem label="Providers" icon={PROVIDER_ICON} isSelected={panel === 'providers'} href="#" onClick={(e) => { e.preventDefault(); setPanel('providers') }} />
            </SideNavSection>
          </SideNav>
        </VStack>
        <VStack gap={3} style={{ flex: 1, minWidth: 0, padding: 16 }}>
          <Heading level={2}>{panel === 'profile' ? 'Profile' : 'Providers'}</Heading>
          {loadError && <Text color="secondary">Could not load settings. Try again.</Text>}
          {panel === 'profile' ? <ProfilePanel status={status} /> : <ProviderPanel status={status} setStatus={setStatus} onSaved={() => { load(); onChanged(); onOpenChange(false) }} />}
        </VStack>
      </HStack>
    </Dialog>
  )
}

export function App() {
  const agent = useAgent()
  const toast = useToast()
  const [value, setValue] = useState('')
  const [skillsOpen, setSkillsOpen] = useState(false)
  const [keyOpen, setKeyOpen] = useState(false)
  useEffect(() => { if (!DEMO && agent.status.hasKey === false) setKeyOpen(true) }, [agent.status.hasKey])
  const [previewOpen, setPreviewOpen] = useState(true)
  const railRef = useRef(null)
  const panel = usePanelTabs()
  const { view } = panel
  const [wide, setWide] = useState(false)
  // What the Files and Changes tabs were last looking at, kept here so it survives a change of tab.
  const [pick, setPick] = useState(null)
  const [fileFilter, setFileFilter] = useState('')
  const [openFiles, setOpenFiles] = useState({})
  const [changeFilter, setChangeFilter] = useState('')
  // The file or folder a row elsewhere asked Changes for. Only the tab knows whether its list holds it.
  const [asked, setAsked] = useState('')
  // What the panel was asked to show: a command in Terminal, or a subagent. A new object each time, so it scrolls again.
  const [focus, setFocus] = useState(null)
  const [sub, setSub] = useState(null)
  // The run whose agents card was pressed, for Parallel execution to open. `at` makes a second press count.
  const [picked, setPicked] = useState(null)
  const [renaming, setRenaming] = useState(null)
  const openPanel = (id, path) => {
    setPreviewOpen(true)
    if (id === 'files' && path) {
      setPick({ task: agent.activeId, path })
      setFileFilter('')
    }
    if (id === 'changes' && path) {
      setAsked(path)
      setChangeFilter('')
    }
    if (id === 'terminal' && path) setFocus({ task: agent.activeId, key: path })
    if (id === 'agent' && path) setSub({ task: agent.activeId, key: path, back: view === 'agent' ? sub?.back : view })
    if (id === 'parallel' && path) setPicked({ task: agent.activeId, key: path, at: Date.now() })
    panel.show(id)
  }
  const hidePanel = () => {
    setPreviewOpen(false)
    setWide(false)
  }
  // An expanded panel covers the thread, so showing something there brings it back first.
  const showInThread = (key) => {
    setWide(false)
    reveal(key)
  }
  useHotkeys(Object.entries(TAB_META).filter(([, t]) => t.keys).map(([id, t]) => ({ keys: t.keys, allowInInputs: true, onPress: () => openPanel(id) })))
  useOfferParallel(agent, panel.add)
  // The shell lives in its own origin's frame (ADR-127). It stays mounted across tabs once opened, so it keeps running.
  const shell = useRef(null)
  const pending = useRef('')
  const [shellUsed, setShellUsed] = useState(false)
  useEffect(() => { if (view === 'terminal') setShellUsed(true) }, [view])
  const post = (text) => shell.current?.contentWindow?.postMessage({ type: 'terminal-paste', text }, agent.status.terminal)
  const paste = (text) => {
    if (shell.current?.dataset.ready) post(text)
    else pending.current = text
    openPanel('terminal')
  }
  useEffect(() => {
    const onReady = (e) => {
      if (e.origin !== agent.status.terminal || e.source !== shell.current?.contentWindow) return
      // A finished command comes back as a draft. Nothing reaches the model until the person sends it.
      if (e.data?.type === 'terminal-result') return setValue((v) => mergeDraft(v, `I ran \`${String(e.data.command)}\` in the terminal. Output:\n\n\`\`\`\n${String(e.data.output) || '(no output)'}\n\`\`\``))
      if (e.data?.type !== 'terminal-ready') return
      shell.current.dataset.ready = '1'
      if (pending.current) post(pending.current)
      pending.current = ''
    }
    window.addEventListener('message', onReady)
    return () => window.removeEventListener('message', onReady)
  }, [agent.status.terminal])
  const resize = useResizable({ defaultSize: Math.max(262, Math.min(380, Math.round(window.innerWidth * 0.3))), minSize: 240, maxSize: 760, autoSaveId: 'flisk-preview-8' })
  const confirm = useImperativeAlertDialog()
  agent.onUndo = () =>
    confirm.show({
      title: `Undo all recorded changes for "${agent.active?.title || 'this task'}"?`,
      description: 'This restores the files the agent changed.',
      actionLabel: 'Undo',
      onAction: () => {
        confirm.hide()
        agent.undoAll()
      },
    })
  const deleteTasks = (list) =>
    confirm.show({
      title: list.length > 1 ? `Delete ${list.length} tasks?` : `Delete "${list[0].title}"?`,
      description: `${list.length > 1 ? `${list.map((t) => t.title).join(', ')}. ` : ''}The conversation is removed for good and its changes can no longer be undone here. Your files stay as they are.`,
      actionLabel: 'Delete',
      onAction: () => {
        confirm.hide()
        agent.remove(list.map((t) => t.id))
      },
    })
  // New Task is a page, not a dialog: no task is open, and the composer under the landing starts one.
  const newTask = () => {
    setWide(false)
    agent.select(null)
    requestAnimationFrame(() => document.querySelector('.fl-chat [contenteditable="true"], .fl-chat textarea')?.focus())
  }
  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        newTask()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [agent.select])

  return (
    <Card variant="transparent" padding={0} className="fl-window"><AppShell contentPadding={0} sideNav={<Rail agent={agent} handleRef={railRef} onNewTask={newTask} onOpenKey={() => setKeyOpen(true)} onSkills={() => setSkillsOpen(true)} onRename={(task) => !agent.demo && setRenaming(task)} onDelete={deleteTasks} />}>
      <HStack className={wide && previewOpen ? 'fl-main is-wide' : 'fl-main'} style={{ minWidth: 0, height: '100%' }}>
        <VStack className="fl-chat" style={{ flex: 1, minWidth: 0, height: '100%' }}>
        <Toolbar
          label="Task"
          dividers={['bottom']}
          startContent={
            <HStack gap={2} vAlign="center" className="fl-topleft">
              <Text as="h1" type="label" weight="semibold" className="fl-title">{agent.active ? agent.active.title || 'Untitled task' : 'No task selected'}</Text>
              <DropdownMenu
                button={{ label: 'Task actions', variant: 'ghost', size: 'sm', isIconOnly: true, icon: <Icon icon={ChevronDownIcon} size="sm" /> }}
                items={[
                  { label: 'Rename', isDisabled: !agent.active || agent.demo, onClick: () => setRenaming(agent.active) },
                  { label: agent.active?.archived ? 'Unarchive' : 'Archive', isDisabled: !agent.active || agent.demo, onClick: () => agent.update(agent.activeId, { archived: !agent.active.archived }) },
                ]}
              />
              {(agent.demo ? 'gomoku-ai' : agent.status.project) && <Badge label={agent.demo ? 'gomoku-ai' : agent.status.project} icon={<Icon icon={FolderIcon} size="sm" />} />}
              {agent.branch && <Badge label={agent.branch} icon={<Icon icon={BranchGlyph} size="sm" />} />}
              <MoreMenu size="sm" label="More" items={[{ label: previewOpen ? 'Hide panel' : 'Show panel', onClick: () => setPreviewOpen((v) => !v) }]} />
            </HStack>
          }
          endContent={
            <HStack gap={1} vAlign="center">
              <Pinned rows={agent.rows} onShow={showInThread} />
              <DropdownMenu
                button={{ label: 'Open in', variant: 'ghost', size: 'sm', icon: <Icon icon={FolderOpenIcon} size="sm" />, isIconOnly: true }}
                items={[{ label: 'Finder', isDisabled: true }, { label: 'Terminal', isDisabled: true }]}
              />
              <Button label="Report a bug" className="fl-textbtn" variant="ghost" size="sm" icon={<Icon icon={BugAntIcon} size="sm" />} onClick={() => window.open('https://github.com/flisk-sh/code/issues/new?labels=bug&title=' + encodeURIComponent('Bug: '), '_blank', 'noopener')} />
              <Button label="Share" className="fl-textbtn" variant="ghost" size="sm" icon={<Icon icon={LinkIcon} size="sm" />} onClick={() => toast({ body: 'Sharing is not available yet', uniqueID: 'share-task' })} />
              <EnvironmentPopover agent={agent} />
              <Button label={previewOpen ? 'Hide panel' : 'Show panel'} className={previewOpen ? 'fl-panel-toggle is-open' : 'fl-panel-toggle'} variant="ghost" size="sm" isIconOnly icon={<Icon icon={PanelIcon} size="sm" />} onClick={() => setPreviewOpen((v) => !v)} />
            </HStack>
          }
        />
          <ChatLayout density="spacious" style={{ flex: 1, minHeight: 0 }} composer={<Composer agent={agent} value={value} setValue={setValue} onOpenSettings={() => setKeyOpen(true)} skillsOpen={skillsOpen} setSkillsOpen={setSkillsOpen} />}>
            {agent.activeId ? <Thread agent={agent} onOpen={openPanel} onPaste={agent.status.terminal ? paste : undefined} /> : <Landing onPick={setValue} />}
          </ChatLayout>
        </VStack>
        {(previewOpen || shellUsed) && (
          <>
            {previewOpen && <ResizeHandle direction="horizontal" resizable={resize.props} isReversed hasDivider label="Resize panel" />}
            {/* A hidden panel stays mounted once the shell was opened, so the shell keeps running. */}
            <Section variant="transparent" padding={0} className={previewOpen ? 'fl-preview' : 'fl-preview is-hidden'} width={wide ? '100%' : resize.size}>
              <VStack style={{ height: '100%' }}>
                <PanelBar panel={panel} running={(agent.parallel.current?.count.running ?? 0) + agent.parallel.commands.length} wide={wide} onOpen={openPanel} onHide={hidePanel} onExpand={() => setWide((w) => !w)} />
                {agent.status.terminal && shellUsed && <iframe ref={shell} title="Your terminal" src={agent.status.terminal} className="fl-shell" hidden={view !== 'terminal'} />}
                <Preview
                  agent={agent}
                  view={view}
                  focus={focus}
                  sub={sub}
                  picked={picked}
                  files={{ pick, setPick, filter: fileFilter, setFilter: setFileFilter }}
                  changed={{ open: openFiles, setOpen: setOpenFiles, filter: changeFilter, setFilter: setChangeFilter, asked, setAsked }}
                  onOpen={openPanel}
                  onPaste={agent.status.terminal ? paste : undefined}
                  onReveal={showInThread}
                />
              </VStack>
            </Section>
          </>
        )}
      </HStack>
      {confirm.element}
      <RenameDialog agent={agent} task={renaming} onClose={() => setRenaming(null)} />
      <SettingsDialog isOpen={keyOpen} onOpenChange={setKeyOpen} onChanged={agent.refreshStatus} />
    </AppShell></Card>
  )
}
