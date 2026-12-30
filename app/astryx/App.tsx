// @ts-nocheck
// The agent UI built from real @astryxdesign/core components: AppShell + SideNav (shell-side-nav template),
// ChatLayout/ChatMessage/ChatComposer (ai-chat and ai-chat-landing templates) and a resizable preview panel.
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AppShell, useAppShellMobile } from '@astryxdesign/core/AppShell'
import { Avatar } from '@astryxdesign/core/Avatar'
import { Badge } from '@astryxdesign/core/Badge'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { Token } from '@astryxdesign/core/Token'
import { TextArea } from '@astryxdesign/core/TextArea'
import { ComposerQueueButton } from './ComposerQueue'
import { ChatComposer, ChatSendButton, ChatComposerDrawer, ChatComposerInput, ChatLayout, ChatMessage, ChatMessageBubble, ChatMessageList, ChatSystemMessage, useChatLayoutContext } from '@astryxdesign/core/Chat'
import { VoiceMic } from './VoiceMic'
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
import { Banner } from '@astryxdesign/core/Banner'
import { Find } from './Find'
import { searchTasks } from '../web/api.js'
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
  ArchiveBoxIcon,
  Bars3Icon,
  HandRaisedIcon,
  MinusCircleIcon,
  BoltIcon, AdjustmentsHorizontalIcon,
  ViewColumnsIcon,
  CommandLineIcon,
  FolderIcon,
  ListBulletIcon,
  CpuChipIcon,
  PencilIcon,
  ChevronDownIcon,
  ClockIcon,
  ChevronUpIcon,
  PaperClipIcon,
  BoltIcon,
  ArrowPathIcon,
  PuzzlePieceIcon,
  PencilIcon,
  CalendarIcon,
  RocketLaunchIcon,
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
  BugAntIcon,
  SparklesIcon,
  UserCircleIcon,
  ArrowUturnLeftIcon,
  CodeBracketIcon,
  RocketLaunchIcon,
  XMarkIcon,
  ChartBarIcon,
  StopCircleIcon,
  WrenchScrewdriverIcon,
  BuildingOffice2Icon,
} from '@heroicons/react/24/outline'
import { useAgent, HOSTED, approvalsBy, openApprovals, chooseFolder, DEMO } from './agent'
import { BabysitPanel, DAYS, useBabysit } from './Babysit'
import { chipMode } from './watches'
// When a card appears, the thread's last rows move up above the native card instead of under it. Stable, so it runs once.
const toRoom = (e) => e?.scrollIntoView({ block: 'end' })
import { addFiles, putFile, takeBack, clampDraft, draftChanges, draftKey, draftsToStore, filesNotice, withStored, imagesOf, readDraft, writeDraft, overLimit, withFiles, MESSAGE_LIMIT, fromLink } from './attach'
import { ComposerImages, MessageBody } from './ImageViews'
import { splitAttached, visionNote } from './images'
import { ModelPicker } from './ModelPicker'
import { LimitRing, LimitsBanner, useLimits } from './Limits'
import { listProblem, liveMessage, modelCommand, modelOption, providerFor, settingsModelOptions } from './models'
import { composerKey, followUps, withSuggestion } from './followup'
import { taskMatches } from './match'
import { SkillMenu } from './SkillPicker'
import { UsagePage, fmtTokens } from './Usage'
import { AppUpdate, updateText, useAppUpdate } from './AppUpdate'
import { SetAside } from './SetAside'
import { cabinetCall, CabinetPanel } from './Cabinet'
import { linkIds } from './cabinet-text'
import { AutopilotCard, AutopilotKept } from './AutopilotOn'
import { hintIdle, normalizePrompt, similar, stripAttachments } from '../web/routines.js'
import { FactoryProgress, ProposedGoal, QuestionCard, useAsk, useFactory, waitsOn, waitsOnCard } from './Factory'
import { daysShown, goalHint, hideAsk, hideFactoryData, planningRow, onlySpaces, panelStartsOpen, placeholderFor, restateStopped, rovingNext, sendLabelFor, skillsClick, stoppedNote, waitsOnAutopilot, where as approvalsWhere } from './factory-steps'
import { draftFor, RepeatHint, ScheduleDialog, ScheduledPage, useRepeat, useRoutines } from './Scheduled'
import { createKeyScreen } from '../web/key-screen.js'
import { call, enhancePrompt } from '../web/api.js'
import { createPrettify } from '../web/prettify.js'
import { describeError } from '../web/dom.js'
import { composing, escAction, overlayOpen, shortcutKey, wireZoom } from '../web/keyboard-wire.js'
import { mergeDraft } from '../web/task-start.js'
import { agentState, attention, localLink, matchPath, langOf, plural, ranCommands, shellLines, timed, toolCalls, truncate, turns, pickRows, readOpen, writeOpen, readableTitle, byFactory, shortLinks, unmarked } from '../web/model.js'
import { Collapsible } from '@astryxdesign/core/Collapsible'
import { agentCalls, Calls, Checklist, Mark, reveal, Steps, Terminal, Took, usePlanLinks } from './Steps'
import { useOfferParallel, WaitLine, WorkLine, WorkSay } from './Live'
import { branchLabel, folderLabel, topbarItems } from './topbar'
import { useTopbarFit } from './TopbarFit'
import { BranchChip, FolderChip, WorkIn } from './WorkIn'
import { Actions, BranchGlyph, PinGlyph, Pinned, PrGlyph, s20MessageNote, useReadAloud } from './Actions'
import { keepsWorktree, pullRequestLinks } from '../web/tasks-list.js'
import { ChangesView, DiffView } from './Changes'
import { Pane, PanelBar, TAB_META, usePanelTabs } from './PanelBar'
import { ParallelView } from './Parallel'
import { Selector } from '@astryxdesign/core/Selector'
import { Switch } from '@astryxdesign/core/Switch'
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import { PuzzlePieceIcon, ServerStackIcon } from '@heroicons/react/24/outline'
import { AUTOPILOT_SUB } from './autopilot-copy'

const DOT = { idle: 'neutral', running: 'accent', done: 'success', stopped: 'warning' }
const MODES = [
  { value: 'ask', label: 'Co-pilot', sub: 'Asks before every change and command', icon: HandRaisedIcon },
  { value: 'autopilot', label: 'Autopilot', sub: AUTOPILOT_SUB, icon: RocketLaunchIcon },
  { value: 'babysit', label: 'Babysit PRs', sub: "Watches this task's PRs and fixes CI, conflicts and review comments until green", icon: CalendarIcon },
  { value: 'factory-co', label: 'Co-Factory', sub: 'Your message is a goal: it plans, then asks you at each merge', icon: WrenchScrewdriverIcon },
  { value: 'factory-auto', label: 'Auto-Factory', sub: 'Your message is a goal: it asks once, then merges what passes', icon: BuildingOffice2Icon },
]
const EFFORTS = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
]
const FOOT_TIGHT = 460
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

// Shift+F10 opens a task's menu from the keyboard. A Mac has no menu key, and its browsers give Shift+F10 no meaning.
function openMenuKey(e) {
  if (e.key !== 'F10' || !e.shiftKey) return
  e.preventDefault()
  const { left, bottom } = e.currentTarget.getBoundingClientRect()
  e.currentTarget.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: left + 24, clientY: bottom }))
}

function TaskItem({ task, picked, menu, onPick, onRename, onMenu }) {
  return (
    <ContextMenu label={`Actions for ${task.title}`} items={menu} onOpenChange={(open) => open && onMenu(task.id)}>
    <SideNavItem
      aria-keyshortcuts="Shift+F10"
      onKeyDown={openMenuKey}
      className={picked ? 'fl-task is-picked' : 'fl-task'}
      aria-description={[picked && 'In the selection', !picked && task.pinned && 'Pinned', task.factory && 'Made by Factory'].filter(Boolean).join(', ') || undefined}
      onDoubleClick={() => onRename(task)}
      label={task.title}
      href="#"
      isSelected={task.active}
      onClick={(e) => {
        e.preventDefault()
        onPick(task.id, { shift: e.shiftKey, toggle: e.metaKey || e.ctrlKey })
      }}
      endContent={<HStack gap={1} vAlign="center">{task.working && !task.waiting && <Spinner size="sm" label="Running" isLabelHidden />}{task.pr && <span className={`fl-pr is-${task.pr.state}`} role="img" aria-label={`Pull request: ${task.pr.state}`} title={`Pull request: ${task.pr.state}`}><PrGlyph width={12} height={12} /></span>}{task.pinned && <span className="fl-task-mark" title="Pinned"><PinGlyph width={12} height={12} /></span>}{(task.waiting || task.outcome) && <span className={`fl-task-mark is-${task.waiting || task.outcome === 'Needs you' ? 'you' : task.outcome === 'Goal done' ? 'done' : 'open'}`} role="img" aria-label={task.waiting ? 'Needs you' : task.outcome} title={task.stateLabel}><Icon icon={task.waiting || task.outcome === 'Needs you' ? HandRaisedIcon : task.outcome === 'Goal done' ? CheckIcon : MinusCircleIcon} size="sm" /></span>}<Text type="supporting" color="secondary">{task.time}</Text></HStack>}
    />
    </ContextMenu>
  )
}

export function Rail({ onChooseFolder = null as null | (() => void), agent, planning, needs = [] as string[], onNewTask, onOpenKey, onSkills, onScheduled, onUsage, usagePage, onLeavePage, onConvert, scheduled, routineCount, onRename, onUpdate, onDelete, handleRef, showCurrent = 0 }) {
  // On a narrow window the rail is a drawer, so its button opens and closes that instead of collapsing the rail.
  const { isMobile, toggleMobileNav } = useAppShellMobile()
  const [archived, setArchived] = useState(false)
  // Unarchive in the open task's own menu: that task is among the current ones now. From the list, the archived view
  // stays while it still holds something.
  useEffect(() => setArchived(false), [showCurrent])
  const held = agent.tasks.some((t) => t.archived)
  useEffect(() => { if (!held) setArchived(false) }, [held])
  // The search box: after a pause the server is asked which tasks hold the words in their name or messages.
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<{ q: string; ids: string[] | null } | null>(null)
  useEffect(() => {
    const q = query.trim()
    if (!q || agent.demo) { setFound(null); return }
    const timer = setTimeout(() => searchTasks(fetch, q).then((ids) => setFound({ q, ids }), () => setFound({ q, ids: null })), 250)
    return () => clearTimeout(timer)
  }, [query, agent.demo])
  // Until the server has answered for this text, an empty list is not yet "no match".
  const asking = query.trim() !== '' && !agent.demo && found?.q !== query.trim()
  const groups = groupByProject(agent.tasks.filter((t) => t.archived === archived && taskMatches(t.title, t.id, query, found)).map((t) => ({ ...t, project: agent.rawTasks.find((r) => String(r.id) === t.id)?.project })), agent.status.project)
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
    if (!keys.shift && !keys.toggle) {
      onLeavePage()
      agent.select(id)
    }
  }
  const menu = (task) => {
    const on = chosen.includes(task.id) ? rows.filter((t) => chosen.includes(t.id)) : [task]
    const many = on.length > 1 ? ` ${on.length} tasks` : ''
    const pin = !on.every((t) => t.pinned)
    const change = async (patch) => {
      setPicked([])
      // Nothing is marked any more, so the next Cmd-click starts from the open task, not from an unmarked row.
      anchor.current = null
      for (const t of on) await onUpdate(t.id, patch)
    }
    return [
      ...(on.length > 1 ? [] : [{ label: 'Rename', isDisabled: agent.demo, onClick: () => onRename(task) }, { label: 'Convert to Scheduled', isDisabled: agent.demo, onClick: () => onConvert(task) }]),
      { label: `${pin ? 'Pin' : 'Unpin'}${many}`, isDisabled: agent.demo, onClick: () => change({ pinned: pin }) },
      { label: `${archived ? 'Unarchive' : 'Archive'}${many}`, isDisabled: agent.demo, onClick: () => change({ archived: !archived }) },
      { label: `Delete${many}`, isDisabled: agent.demo, onClick: () => onDelete(on) },
    ]
  }
  // A right click outside the selection drops it.
  const onMenu = (id) => { if (!chosen.includes(id)) { setPicked([]); anchor.current = null } }
  return (
    <SideNav
      handleRef={handleRef}
      collapsible
      resizable={{ defaultWidth: 300, minWidth: 220, maxWidth: 520, autoSaveId: 'flisk-rail-7' }}
      header={
        <HStack gap={1} vAlign="center" className="fl-sidehead">
          <span className="fl-lights" aria-hidden />
          <Button label="Toggle sidebar" variant="ghost" size="sm" isIconOnly icon={<Icon icon={SidebarGlyph} size="sm" />} onClick={() => (isMobile ? toggleMobileNav() : handleRef?.current?.getCollapseState()?.toggle())} />
        </HStack>
      }
      footer={
        <SideNavSection title="Project" isHeaderHidden>
          <Item density="compact" startContent={<Avatar name={agent.demo ? 'Ryan Bot' : agent.status.project || 'Local project'} size="xsm" />} label={<Text type="label" weight="semibold">{agent.demo ? 'Ryan Bot' : agent.status.project || 'Local project'}</Text>} endContent={<Button label="Settings" className="fl-gear" variant="ghost" size="sm" isIconOnly icon={<Icon icon={Cog6ToothIcon} size="sm" />} onClick={onOpenKey} />} />
        </SideNavSection>
      }>
      <SideNavSection title="Menu" isHeaderHidden>
        <SideNavItem label="New Task" icon={PlusCircleIcon} href="#" endContent={<Text type="supporting" color="secondary">⌘N</Text>} onClick={(e) => { e.preventDefault(); onNewTask() }} />
        {onChooseFolder && <SideNavItem label="Open Workspace" icon={FolderPlusIcon} href="#" onClick={(e) => { e.preventDefault(); onChooseFolder() }} />}
        <SideNavItem label="Skills" icon={WandIcon} href="#" onClick={(e) => { e.preventDefault(); onSkills() }} />
        <SideNavItem label="Scheduled" icon={CalendarIcon} href="#" isSelected={scheduled} endContent={routineCount > 0 ? <Text type="supporting" color="secondary">{routineCount}</Text> : undefined} onClick={(e) => { e.preventDefault(); onScheduled() }} />
        <SideNavItem label="Usage" icon={ChartBarIcon} href="#" isSelected={usagePage} onClick={(e) => { e.preventDefault(); onUsage() }} />
      </SideNavSection>
      <SideNavSection title={archived ? 'Archived' : 'Tasks'} endContent={<Button label={archived ? 'Show current tasks' : 'Show archived tasks'} variant={archived ? 'secondary' : 'ghost'} size="sm" isIconOnly icon={<Icon icon={ArchiveBoxIcon} size="sm" />} onClick={() => setArchived((v) => !v)} />}>
        <TextInput label="Search tasks" isLabelHidden size="sm" value={query} onChange={setQuery} placeholder="Search tasks" startIcon={MagnifyingGlassIcon} hasClear autoComplete="off" />
        {planning && !archived && !query.trim() && <><SideNavItem label={planning.label} icon={ClockIcon} href="#" isSelected onClick={(e) => e.preventDefault()} /><Text type="supporting" color="secondary" className="fl-time">{planning.detail}</Text></>}
        {groups.length === 0 && !asking && !planning && <Text type="supporting" color="secondary">{query.trim() ? 'No task matches.' : archived ? 'No archived tasks.' : 'No tasks yet. Start one with New Task.'}</Text>}
        {groups.map(([name, items]) => {
          const rows = (
            <VStack key={name} gap={0.5}>
              {items.map((t) => (
                <TaskItem key={t.id} task={needs.includes(t.id) ? { ...t, waiting: true, stateLabel: 'Factory waits for you' } : t} picked={chosen.includes(t.id)} menu={menu(t)} onPick={pick} onRename={onRename} onMenu={onMenu} />
              ))}
            </VStack>
          )
          // One project, the open one: its name is at the bottom of the sidebar already, so no folder row over the tasks.
          return groups.length === 1 && name === agent.status.project ? rows : <SideNavItem key={name} label={name} icon={FolderIcon} collapsible={{ defaultIsCollapsed: false }}>{rows}</SideNavItem>
        })}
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
          <ClickableCard key={s.heading} label={s.heading} variant="muted" padding={3} onClick={() => onPick(s.prompt)}>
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
// `extra` is what the footer had no room for (Skills and Effort), listed under the usual rows so nothing is lost.
function PlusMenu({ onAttach, extra = [] }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover placement="above" alignment="start" width={240} label="Add" isOpen={open} onOpenChange={setOpen} content={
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
        {extra.length > 0 && <Divider />}
        {extra.map((it) => (
          <button key={it.label} type="button" className="fl-plus-row" aria-pressed={it.on} onClick={() => { setOpen(false); it.run() }}>
            <Icon icon={it.icon} size="sm" /><span>{it.label}</span>{it.on && <Icon icon={CheckIcon} size="sm" />}
          </button>
        ))}
      </VStack>
    }>
      {(trigger) => <Button label="Add" variant="ghost" size="sm" isIconOnly className="fl-plus-btn" icon={<Icon icon={PlusIcon} size="sm" />} {...trigger} />}
    </Popover>
  )
}

// Co-pilot or Autopilot (ADR-126). Both chips are drawn neutral; the mode is named on the chip.
function ModePicker({ value, onChange, days, onDays }) {
  const [open, setOpen] = useState(false)
  const menu = useRef(null)
  const mode = MODES.find((m) => m.value === value) ?? MODES[0]
  const rows = () => [...(menu.current?.querySelectorAll('[role="menuitemradio"]') ?? [])]
  // The chosen row takes the focus when the list opens, and the arrows move it (Tab leaves the list).
  useEffect(() => {
    if (!open) return
    const frame = requestAnimationFrame(() => (rows().find((b) => b.getAttribute('aria-checked') === 'true') ?? rows()[0])?.focus())
    return () => cancelAnimationFrame(frame)
  }, [open])
  const onKeyDown = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); return }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    e.preventDefault()
    const all = rows()
    const at = all.indexOf(document.activeElement)
    all[rovingNext(e.key, at < 0 ? 0 : at, all.length)]?.focus()
  }
  return (
    <span className="fl-mode-wrap">
    <Popover placement="above" alignment="start" width={300} label="Mode" isOpen={open} onOpenChange={setOpen} content={
      <VStack gap={0} className="fl-mode-menu" ref={menu} role="menu" aria-label="Mode" onKeyDown={onKeyDown}>
        {MODES.map((m) => (
          <button key={m.value} type="button" role="menuitemradio" aria-checked={m.value === mode.value} tabIndex={m.value === mode.value ? 0 : -1} className={`fl-mode-row fl-mode-${m.value}`} onClick={() => { setOpen(false); onChange(m.value) }}>
            <Icon icon={m.icon} size="sm" />
            <span className="fl-mode-text"><span>{m.label}</span><span className="fl-mode-sub">{m.sub}</span></span>
            {m.value === mode.value && <Icon icon={CheckIcon} size="sm" />}
          </button>
        ))}
      </VStack>
    }>
      {(trigger) => <Button label={`Mode: ${mode.label}`} title={`Mode: ${mode.label}`} variant="ghost" size="sm" className={`fl-mode-btn fl-mode-${mode.value}`} icon={<Icon icon={mode.icon} size="sm" />} {...trigger}>{mode.label}</Button>}
    </Popover>
    {onDays && daysShown(value) && <span className="fl-days is-shown"><Selector label="Watch length" isLabelHidden value={days} onChange={onDays} options={DAYS} width={110} /></span>}
    </span>
  )
}

// Spec item 7: effort popover, Cycle shortcut, step buttons. Option+T cycles up, Option+Shift+T cycles down.
function EffortPicker({ value, onChange }) {
  const [open, setOpen] = useState(false)
  const i = Math.max(0, EFFORTS.findIndex((e) => e.value === value))
  const step = (d) => onChange(EFFORTS[Math.min(EFFORTS.length - 1, Math.max(0, i + d))].value)
  // Past the last level it starts again at the first; the step buttons stop there instead.
  const cycle = (d) => onChange(EFFORTS[(i + d + EFFORTS.length) % EFFORTS.length].value)
  useEffect(() => {
    const onKey = (e) => {
      if (!e.altKey || e.metaKey || e.ctrlKey || e.code !== 'KeyT') return
      e.preventDefault()
      cycle(e.shiftKey ? -1 : 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  return (
    <HStack gap={1} vAlign="center" className="fl-effort">
      <Popover placement="above" alignment="start" width={220} label="Effort" isOpen={open} onOpenChange={setOpen} content={
        <VStack gap={0} className="fl-effort-menu">
          <Text color="secondary" className="fl-effort-title">Effort</Text>
          {EFFORTS.map((e) => (
            <button key={e.value} type="button" className="fl-effort-row" aria-pressed={e.value === value} onClick={() => { onChange(e.value); setOpen(false) }}>
              <span>{e.label}</span>{e.value === value && <Icon icon={CheckIcon} size="sm" />}
            </button>
          ))}
          <Divider />
          <button type="button" className="fl-effort-row" onClick={() => cycle(1)}>
            <span>Cycle</span><Kbd keys="alt+t" />
          </button>
        </VStack>
      }>
        {(trigger) => <Button label={`Effort: ${EFFORTS[i].label}`} title={`Effort: ${EFFORTS[i].label}`} variant="ghost" size="sm" className="fl-effort-btn" {...trigger}>{EFFORTS[i].label}</Button>}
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

// The box at the bottom grows with a queued message, an attached file or a long draft, and ChatLayout watches the thread's
// height only. A reader at the end stays there; one who scrolled up is left alone.
function StayAtEnd() {
  const ref = useChatLayoutContext()?.scrollContainerRef
  useEffect(() => {
    const el = ref?.current
    const dock = el && [...el.children].find((c) => c.querySelector(COMPOSER_BOX))
    if (!dock) return
    let was = dock.offsetHeight
    const watch = new ResizeObserver(() => {
      const grown = dock.offsetHeight - was
      was = dock.offsetHeight
      if (grown > 0 && el.scrollHeight - el.scrollTop - el.clientHeight - grown <= 10) el.scrollTop = el.scrollHeight
    })
    watch.observe(dock)
    return () => watch.disconnect()
  }, [ref])
  return null
}

// Everything done between two things the model said is one row of parts, in the order it began: calls, and batches of
// subagents started by one reply. A part is a call (toolCalls) or `{ agents }`.
function threadRows(rows) {
  const out = []
  for (const row of rows) {
    if (row.kind !== 'agent' && row.kind !== 'group') {
      out.push(row)
      continue
    }
    if (out.at(-1)?.kind !== 'tools') out.push({ kind: 'tools', key: row.key, parts: [] })
    const { parts } = out.at(-1)
    if (row.kind === 'group') parts.push(...toolCalls(row.items, row.verb))
    // Only a batch of subagents takes the next one: a plain call before it has no `agents` to join.
    else if (parts.at(-1)?.agents && parts.at(-1).agents[0].batch === row.batch) parts.at(-1).agents.push(row)
    else parts.push({ key: row.key, agents: [row] })
  }
  return out
}

// What is open in a changed-files list, remembered per task. Key "" is the list itself, a path is one file's diff.
function useOpen(id, where) {
  const task = `${id}/${where}`
  const [open, setOpen] = useState(() => readOpen(task))
  const [seen, setSeen] = useState(task)
  if (seen !== task) {
    setSeen(task)
    setOpen(readOpen(task))
  }
  return [open, (key) => setOpen((o) => {
    const next = { ...o, [key]: !o[key] }
    writeOpen(task, next)
    return next
  })]
}

// The server only has the diff of files this task changed, so only those rows offer one.
const diffsOf = (agent) => (path) => {
  const hit = agent.changes?.files.find((f) => f.path === matchPath(agent.changes.files.map((x) => x.path), path))
  return hit && <Diff agent={agent} path={hit.path} stat={hit.stat} />
}

// What a screen reader hears: the turn starting and ending, an error, a request waiting for the person.
// Focus that was on Stop or Send now (gone once pressed or the turn ends) goes back to the composer.
function Announcer({ agent }) {
  const running = !agent.demo && !agent.lost && !!(agent.running || agent.active?.canStop)
  const waiting = agent.approvals.find((a) => !a.expired)?.title
  const [done, setDone] = useState('')
  const was = useRef(false)
  const queued = agent.queue?.items?.length ?? 0
  const items = useRef(queued)
  useEffect(() => {
    const ended = was.current && !running
    const sentNow = queued < items.current
    setDone(ended ? 'Turn finished' : '')
    was.current = running
    items.current = queued
    if (ended || sentNow) requestAnimationFrame(() => { if (!document.activeElement || document.activeElement === document.body) document.querySelector('.fl-chat [contenteditable="true"], .fl-chat textarea')?.focus() })
  }, [running, queued])
  // A command that fails while the turn works is announced once, firmly.
  const failed = useMemo(() => {
    const last = turns(agent.rows).at(-1)
    return last ? attention(threadRows(last.work).flatMap((r) => r.parts ?? []).flatMap((p) => p.agents ?? [p])).n.failed ?? 0 : 0
  }, [agent.rows])
  const [failMsg, setFailMsg] = useState('')
  const failedBefore = useRef(failed)
  useEffect(() => {
    if (running && failed > failedBefore.current) {
      setFailMsg('An action failed.')
      const t = setTimeout(() => setFailMsg(''), 5000)
      failedBefore.current = failed
      return () => clearTimeout(t)
    }
    failedBefore.current = failed
  }, [failed, running])
  const m = liveMessage({ running, notice: agent.notice, waiting, failed: failMsg, title: agent.active?.title })
  return (
    <>
      <div className="fl-sr" role="status" aria-live="polite" aria-atomic="true">{m.urgent || running ? '' : done}</div>
      <div className="fl-sr" role="alert" aria-live="assertive" aria-atomic="true">{m.urgent ? m.text : ''}</div>
    </>
  )
}

// Escape in the detail of an open row closes it (the nearest open trigger above it) and puts focus back on that trigger.
const escapeRow = (e) => {
  if (e.key !== 'Escape') return
  let trigger = null
  for (let up = e.target.closest?.('.fl-detail'); up && !trigger; up = up.parentElement) trigger = up.querySelector(':scope > [aria-expanded="true"]')
  if (!trigger) return
  trigger.click()
  requestAnimationFrame(() => trigger.focus())
}

// How many rows of a task this browser has shown with the window in front. Rows past it get a "New" divider when
// the task is opened again or the window comes back to the front; rows arriving while you watch do not.
function useSeen(id, n) {
  const [at, setAt] = useState({ id, at: -1 })
  const key = `fl-seen:${id}`
  const seen = () => { try { return Number(localStorage.getItem(key) ?? Number.NaN) } catch { return Number.NaN } }
  const keep = () => { try { if (document.hasFocus()) localStorage.setItem(key, String(n)) } catch { /* private window */ } }
  const back = () => { const s = seen(); setAt({ id, at: s < n ? s : -1 }); keep() }
  // Once per opening: a new task's thread is empty for a moment, and that is not a return to it.
  const opened = useRef(null)
  useEffect(() => {
    if (opened.current?.id !== id) opened.current = { id, done: false }
    if (id && n && !opened.current.done) { opened.current.done = true; back() }
  }, [id, n > 0])
  // Not the 0 of a task still loading: the next look would count from there.
  useEffect(() => { if (id && n) keep() }, [id, n])
  useEffect(() => { window.addEventListener('focus', back); return () => window.removeEventListener('focus', back) })
  return at.id === id ? at.at : -1
}

const NewLine = () => <div className="fl-new" role="separator" aria-label="New messages"><span>New</span></div>

// A Factory task's thread: the plan data block is not for reading, a stopped run says what to do next.
const factoryRows = (agent, run) => {
  if (!run) {
    // A chat task: the ask block of a message is for the question card (ADR-168), not for reading.
    const rows = hideAsk(agent.rows)
    return rows.length === agent.rows.length && rows.every((r, i) => r === agent.rows[i]) ? agent : { ...agent, rows }
  }
  const rows = restateStopped(hideFactoryData(agent.rows), run)
  return rows.length === agent.rows.length && rows.every((r, i) => r === agent.rows[i]) ? agent : { ...agent, rows }
}

function Thread({ agent, onOpen, onPaste }) {
  const { reading, toggle } = useReadAloud(agent.activeId)
  const since = useSeen(agent.activeId, agent.demo ? 0 : agent.rows.length)
  const [opened, flip] = useOpen(agent.activeId, 'thread')
  const busy = !agent.demo && !agent.lost && agent.active?.state === 'running'
  const links = usePlanLinks(agent.activeId, agent.goal?.checklist ?? [], busy, agent.rows)
  if (!agent.activeId) return null
  const waiting = agent.approvals.find((a) => !a.expired)
  const all = turns(agent.rows, busy)
  const fresh = since < 0 ? null : all.flatMap((t) => t.answer).find((r) => agent.rows.indexOf(r) >= since)?.key
  const on = { onOpen, onPaste, diffOf: diffsOf(agent), folder: agent.status.project }
  // The row under a message. Fork and Pin write to the saved thread: not in the demo, nor with the server not answering.
  // The message of a turn still running cannot be forked yet.
  const saved = !agent.demo && !agent.lost
  const actions = (row, text, { ms, waited, running } = {}) => {
    const index = Number(row.key.slice(2))
    return (
      <Actions
        text={text}
        // The demo's times are placeholders, not times anything was said.
        at={agent.demo ? undefined : row.at}
        ms={ms}
        waited={waited}
        pinned={row.pinned}
        onFork={saved && !running ? () => agent.fork(index) : undefined}
        onPin={saved ? () => agent.pin(index, !row.pinned) : undefined}
        onRead={toggle && row.role === 'assistant' ? () => toggle(row.key, text) : undefined}
        reading={reading === row.key}
      />
    )
  }
  // `foot` is the row of actions under a reply; the person's own message always carries one, shown on hover.
  const show = (row, { running = false, foot, latest = false } = {}) => {
    if (row.role === 'notice') return <ChatSystemMessage key={row.key}>{busy && row.waitUntil && row === agent.rows.at(-1) ? <WaitLine row={row} /> : row.text}</ChatSystemMessage>
    if (row.role === 'assistant' && /^Interrupted: /.test(row.text)) {
      // A closed-app notice is a system line, not the assistant's words; once the task runs again it no longer holds.
      const latest = all.at(-1)?.answer.includes(row)
      // The message box says it, next to Continue.
      if (latest && (busy || agent.interrupted)) return null
      return <ChatSystemMessage key={row.key} className={`s20-interrupted-notice${latest ? '' : ' s20-interrupted-resolved'}`}><Icon icon={BoltIcon} size="sm" /> {row.text}{latest ? '' : ' Resumed since.'}</ChatSystemMessage>
    }
    if (row.role === 'user') {
      return (
        <ChatMessage key={row.key} sender="user" className="fl-asked" data-call={row.key} metadata={actions(row, splitAttached(row.text).words, { running })}>
          <ChatMessageBubble className="fl-user-bubble"><MessageBody text={row.text} pics={row.pics} task={agent.activeId} /></ChatMessageBubble>
        </ChatMessage>
      )
    }
    return (
      <ChatMessage key={row.key} sender="assistant" className={foot ? (latest ? 's20-message-has-row is-latest' : 's20-message-has-row') : undefined} data-call={row.key} metadata={foot ?? (row.pinned ? actions(row, row.text) : undefined)}>
        <ChatMessageBubble variant="ghost" width="100%" className="fl-assistant-text">
          <Markdown density="compact">{row.text}</Markdown>
          {!busy && row === agent.rows.at(-1) && /^This turn failed\. /.test(row.text) && <HStack><Button label="Try again" variant="secondary" size="sm" onClick={() => void agent.send('Try again', [])} /></HStack>}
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
      <StayAtEnd />
      {agent.unread && <ChatSystemMessage>This thread cannot be loaded while Flisk Code is not answering.</ChatSystemMessage>}
      {agent.opening && <div className="fl-opening"><Spinner size="sm" label="Opening the task" /></div>}
      {all.map((turn, i) => {
        const isLast = i === all.length - 1
        // The actions go under the last reply of a turn that has ended, and cover the whole reply.
        // An "Interrupted: ..." line is a note about the turn, not a reply: the row goes under the reply before it.
        const said = turn.answer.filter((row) => !s20MessageNote(row))
        const reply = isLast && busy && said.length === turn.answer.length ? undefined : said.at(-1)
        const text = said.map((row) => row.text).join('\n\n')
        return (
          <Fragment key={turn.key}>
            {turn.ask && show(turn.ask, { running: isLast && busy })}
            {(() => {
              const rows = threadRows(turn.work)
              const live = isLast && busy
              const inside = rows.filter((r) => r.kind === 'tools' || (r.role === 'assistant' && !/^Interrupted: /.test(r.text)))
              const calls = inside.flatMap((r) => (r.parts ?? []).flatMap((p) => p.agents ?? [p]))
              const plan = isLast ? agent.goal?.checklist ?? [] : []
              const files = isLast && agent.changes && !agent.changes.empty ? agent.changes : null
              const ask = live && !!waiting
              const alive = isLast && agent.working
              // Only a group that nothing was said after may carry the waiting label: above newer words it reads out of order.
              const lastGroup = inside.at(-1)?.kind === 'tools' ? inside.at(-1) : undefined
              return (
                <>
                  {rows.filter((r) => !inside.includes(r)).map((r) => show(r))}
                  {inside.length > 0 && (
                    <div className="fl-turn" role="presentation" onKeyDown={escapeRow}>
                      {inside.map((r) => r.kind === 'tools'
                        ? <Steps key={r.key} parts={r.parts} busy={live} alive={alive} stepOf={links.stepOf} plan={plan} ask={ask && r === lastGroup} card={ask && r === lastGroup ? waiting : null} run={turn.key} {...on} />
                        : <div key={r.key} className="fl-say" data-call={r.key}><Markdown density="compact">{r.text}</Markdown>{r.pinned && actions(r, r.text)}</div>)}
                    </div>
                  )}
                  {turn.answer.map((row) => <Fragment key={row.key}>{row.key === fresh && <NewLine />}{show(row, { foot: row === reply ? actions(row, text, { ms: turn.ms, waited: turn.waited }) : undefined, latest: isLast })}</Fragment>)}
                  {files && (
                    <Card variant="muted" padding={0} width="100%" className="fl-changes">
                      <div className="fl-turn" role="presentation" onKeyDown={escapeRow}>
                        <div className="fl-changes-head">
                          <b>{files.title}</b><span className="fl-pos">{files.stat.split(' ')[0]}</span><span className="fl-neg">{files.stat.split(' ')[1]}</span>
                          <HStack gap={1} className="fl-undo">
                            {files.turn && <Button label="Undo last turn" variant="ghost" size="sm" onClick={() => agent.onUndo({ turn: true })} />}
                            <Button label={files.turn ? 'Undo all' : 'Undo'} variant="ghost" size="sm" endContent={<Icon icon={ArrowUturnLeftIcon} size="sm" />} onClick={() => agent.onUndo({})} />
                          </HStack>
                        </div>
                        {files.files.map((f) => (
                          <Collapsible key={f.path} className="fl-step" isOpen={opened[f.path] === true} onOpenChange={() => flip(f.path)} trigger={
                            <span className="fl-line">
                              <FileMark path={f.path} />
                              <span className="fl-label">{f.path.startsWith('/') ? `…/${f.path.split('/').slice(-3).join('/')}` : f.path}</span>
                              <span className="fl-time"><span className="fl-pos">+{f.added}</span> <span className="fl-neg">-{f.removed}</span></span>
                            </span>
                          }>
                            {opened[f.path] === true && <div className="fl-detail"><Diff agent={agent} path={f.path} stat={f.stat} /><HStack gap={1}><Button label="Open file" variant="ghost" size="sm" onClick={() => onOpen('files', f.path)} /><Button label="Undo this file" variant="ghost" size="sm" onClick={() => agent.onUndo({ path: f.path })} /></HStack></div>}
                          </Collapsible>
                        ))}
                      </div>
                    </Card>
                  )}
                  {isLast && agent.changes?.gone && <ChatSystemMessage>These changes can no longer be undone, because their history was removed after 14 days or to save space: {agent.changes.gone.slice(0, 12).join(', ')}{agent.changes.gone.length > 12 ? ` and ${agent.changes.gone.length - 12} more` : ''}.</ChatSystemMessage>}
                  {plan.length > 0 && (
                    <div className="fl-plan">
                      <div className="fl-plan-head"><b>Plan</b><span>{plan.filter((i) => i.done).length} of {plan.length}</span></div>
                      <Checklist items={plan} busy={busy} counts={links.counts} />
                    </div>
                  )}
                  {live && !waiting && <div className="fl-turn fl-working"><WorkLine rows={agent.rows} parts={calls} alive={alive} lost={agent.lost} /></div>}
                  {isLast && <WorkSay rows={agent.rows} busy={live} ask={ask} card={ask ? waiting : null} />}
                </>
              )
            })()}
          </Fragment>
        )
      })}
      {/* Thread tail: the undo notice, then what waits for the person. */}
      {agent.undo && <ChatSystemMessage>{agent.undo.text}</ChatSystemMessage>}
      {waiting ? (
        <VStack gap={1} hAlign="stretch" className="s20-waiting">
          <span className="fl-act-row s20-waiting-row"><span className="fl-act-mark"><Icon icon={ClockIcon} size="sm" color="secondary" label="Waiting for approval" /></span><span className="fl-act-body"><span className="fl-act-label">Waiting for you: {waiting.title}</span><span className="fl-elapsed s20-waiting-hint">Decide {approvalsWhere(approvalsBy)}.</span></span></span>
          <div className="s20-waiting-cmd"><CodeBlock code={waiting.summary} isWrapped maxHeight={160} size="sm" width="100%" /></div>
          {openApprovals && <HStack><Button label="Open approvals" variant="secondary" size="sm" onClick={openApprovals} /></HStack>}
          {/* The Mac app draws the card in a native view over the bottom of the thread (ADR-105): keep room under the last row so nothing stays covered. */}
          {openApprovals && <div className="s20-approval-room" aria-hidden="true" ref={toRoom} />}
        </VStack>
      ) : null}
    </ChatMessageList>
  )
}

// Messages waiting for this task (ADR-142), oldest first. Paused ones go only when the person says so.
function Queue({ agent }) {
  const { items, held } = agent.queue
  return (
    <VStack gap={1} hAlign="stretch" className="fl-queue">
      <HStack gap={2} vAlign="center" hAlign="between">
        <Text type="supporting" color="secondary">{!held ? `Queued (${items.length}). Sends when this turn ends.` : agent.occupied ? 'Queue paused. Press Send next after this turn.' : 'Queue paused. Nothing sends on its own.'}</Text>
        {held && !agent.occupied && !agent.lost && <Button label="Send next" variant="secondary" size="sm" onClick={() => agent.sendQueued(agent.activeId)} />}
      </HStack>
      <VStack gap={0} hAlign="stretch" role="list" aria-label="Queued messages">
        {items.map((m, i) => (
          <div role="listitem" key={m.key}>
            <Item density="compact" label={m.words} labelLines={2} description={m.names.length ? `Attached: ${m.names.join(', ')}` : undefined} endContent={<HStack gap={1} vAlign="center">{agent.occupied && !agent.lost && <Button label="Send now" variant="secondary" size="sm" onClick={() => agent.sendNow(agent.activeId, m.key)} />}<IconButton label={`Remove queued message ${i + 1}`} variant="ghost" size="sm" icon={<Icon icon={XMarkIcon} size="sm" />} onClick={() => agent.removeQueued(agent.activeId, m.key)} /></HStack>} />
          </div>
        ))}
      </VStack>
    </VStack>
  )
}

// Prettify prompt: the legacy composer's one-step rewrite (web/prettify.js) on the controlled composer text.
// `status` is shown under the composer and read out (role=status). Ctrl+P runs it from the box; Cmd/Ctrl+Z restores
// the original while the box still holds the rewrite.
const COMPOSER_BOX = '.fl-chat [contenteditable="true"], .fl-chat textarea'
// Puts the caret at the end of the message box, once the text just set is drawn.
const focusBox = () => requestAnimationFrame(() => {
  const el = document.querySelector(COMPOSER_BOX)
  if (!el) return
  el.focus()
  if (el.isContentEditable) {
    const r = document.createRange()
    r.selectNodeContents(el)
    r.collapse(false)
    const sel = window.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(r)
  } else if (typeof el.setSelectionRange === 'function') el.setSelectionRange(el.value.length, el.value.length)
})
// Every draft (`at`) has its own rewrite, undo and status line, so a switch of task in between touches no other draft.
function usePrettify({ at, textOf, setValue, disabled }) {
  const [, draw] = useState(0)
  const now = useRef({})
  now.current = { at, textOf }
  const slots = useRef({})
  const slotOf = (key) => (slots.current[key] ??= (() => {
    const s = { status: '', busy: false, canUndo: false, improved: '' }
    const set = (patch) => { Object.assign(s, patch); draw((n) => n + 1) }
    const focus = () => { if (now.current.at === key) focusBox() }
    s.pretty = createPrettify({
      box: {
        get value() { return now.current.textOf(key) },
        set value(v) { s.improved = v; setValue(v, key) },
        focus,
      },
      enhance: (text) => enhancePrompt(keyFetch, text),
      onStatus: (status) => set({ status }),
      onBusy: (busy) => { set({ busy }); if (!busy) focus() },
      onUndoChange: (canUndo) => set({ canUndo }),
    })
    return s
  })())
  const slot = slotOf(at)
  const { status, busy, canUndo } = slot
  const value = textOf(at)
  const run = () => { if (!disabled) void slot.pretty.run() }
  const undo = () => slot.pretty.undo()
  const forget = () => slot.pretty.forget()
  // Any other text in the box ends the undo, which would overwrite it.
  useEffect(() => { if (canUndo && value !== slot.improved) forget() }, [value, canUndo, at])
  const keys = useRef({ run, undo })
  keys.current = { run, undo, undoes: canUndo && value === slot.improved }
  useEffect(() => {
    const onKey = (e) => {
      const el = document.querySelector(COMPOSER_BOX)
      if (!el || !(e.target === el || el.contains(e.target))) return
      const k = shortcutKey(e)
      if (e.ctrlKey && !e.metaKey && !e.altKey && k === 'p') {
        e.preventDefault()
        keys.current.run()
      } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && k === 'z' && keys.current.undoes) {
        e.preventDefault()
        keys.current.undo()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [])
  return { status, busy, canUndo, run, undo, forget }
}

function Composer({ agent, babysit, factory, value, textOf, setValue, files, setFiles, lostImages, onOpenSettings, skillsOpen, setSkillsOpen, limits, onUsage }) {
  const toast = useToast()
  const effort = EFFORTS.find((m) => m.value === agent.effort) ?? EFFORTS[1]
  // Ready to type on open. Not on touch screens, where focus would put the keyboard over the page.
  useEffect(() => { if (!matchMedia('(pointer: coarse)').matches) focusBox() }, [])
  // Babysit is Autopilot plus a watch; picking Co-pilot or Autopilot itself takes the choice back.
  const pickMode = (v) => {
    babysit.choose(v === 'babysit')
    // 'chat' is a person's own pick of a normal mode: it overrides a run still being planned, which would keep Factory picked.
    factory.choose(v.startsWith('factory-') ? v.slice(8) : 'chat')
    if (v.startsWith('factory-')) return agent.dropConfirm()
    agent.setMode(v === 'babysit' ? 'autopilot' : v)
  }
  const soon = (what) => toast({ body: `${what} is not available yet`, uniqueID: what })
  // The follow-up suggestion shown as the placeholder: Tab fills the empty box with it (filled), Escape or typing clears it.
  const suggestion = agent.activeId && !agent.willQueue && !stoppedNote(factory.run) ? followUps(agent.rows)[0] : undefined
  const [filled, setFilled] = useState(null)
  const onComposerKey = (e) => {
    const act = composerKey(e.key, value, suggestion, filled, e.shiftKey, e.metaKey || e.ctrlKey)
    if (!act) return
    e.preventDefault()
    if (act === 'accept') { setValue(suggestion); setFilled(suggestion) }
    else if (act === 'clear') { setValue(''); setFilled(null) }
    else { setValue(e.key); setFilled(null) }
  }
  const prettify = usePrettify({ at: draftKey(agent.activeId), textOf, setValue, disabled: agent.demo || agent.lost })
  // Why files were refused, and the draft it is about: another task does not show it.
  const [refusal, setRefusal] = useState({ at: '', why: [] })
  const refused = refusal.at === draftKey(agent.activeId) ? refusal.why : []
  const setRefused = (why, at = draftKey(agent.activeId)) => setRefusal({ at, why })
  const [openModel, setOpenModel] = useState(0)
  const toggleSkills = useRef(null)
  const picker = useRef(null)
  // Below this footer width Skills and Effort leave the row for the + menu (the same width as the container query in shell.css).
  const mark = useRef(null)
  const [tight, setTight] = useState(false)
  useEffect(() => {
    const foot = mark.current?.parentElement?.parentElement
    if (!foot || typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(() => setTight(foot.clientWidth < FOOT_TIGHT))
    watch.observe(foot)
    return () => watch.disconnect()
  }, [])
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
      if (!p) return failed(`No provider matches “${target}”. Try flisk, openrouter, chatgpt, nexus, opencode-go or claude-local.`)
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
        if (!list?.ok) { console.error('model list failed', p.id, list); return failed(listProblem(p.id, list?.body?.status)) }
        model = String(list.body?.models?.[0] ?? '')
      }
      if (!model) return failed(`${p.label} listed no models. Open the picker and choose one.`)
      const saved = await call(keyFetch, '/api/settings', { method: 'PUT', body: JSON.stringify({ active: p.id, providers: { [p.id]: { model } } }) })
      if (!saved?.ok) { console.error('model switch failed', saved); return failed(saved?.body?.error ? `Could not switch model: ${saved.body.error}` : `Could not switch model (${saved?.status ?? 'network'}). Try again.`) }
      agent.refreshStatus?.()
      toast({ body: `Model: ${p.label} · ${model}`, uniqueID: 'modelcmd' })
    } catch {
      failed('Could not switch model. Try again.')
    }
  }
  const attach = async (picked) => {
    const at = draftKey(agent.activeId)
    const got = await addFiles(files, picked)
    // Added to what is attached by now: another paste may have ended first.
    setFiles((all) => got.files.filter((f) => !files.includes(f)).reduce((kept, f) => putFile(kept, f), all), at)
    setRefused(got.refused, at)
  }
  // Why a file was refused ("at most 4 images") is said until the attachments change, and only in its own task.
  const detach = (gone) => {
    setFiles((all) => all.filter((x) => !gone(x)))
    setRefused([])
  }
  // The size gate (attach.ts): a paste, a drop or a key that would take the message past MESSAGE_LIMIT is refused with a
  // note, so the box never grows into a megabyte that every keystroke has to re-read.
  const sizeNow = useRef(() => 0)
  sizeNow.current = () => (files.length ? withFiles(value, files).length : value.length)
  const tooBig = (added) => {
    const sel = window.getSelection()
    const box = document.querySelector(COMPOSER_BOX)
    const replaced = sel && box?.contains(sel.anchorNode) ? sel.toString().length : 0
    const note = overLimit(sizeNow.current(), replaced, added)
    if (note) toast({ body: note, type: 'error', uniqueID: 'too-long' })
    return note !== null
  }
  const gate = useRef(tooBig)
  gate.current = tooBig
  useEffect(() => {
    const onBefore = (e) => {
      const box = document.querySelector(COMPOSER_BOX)
      if (!box || !(e.target === box || box.contains(e.target)) || !e.inputType.startsWith('insert') || e.inputType === 'insertFromPaste') return
      const added = e.data?.length ?? e.dataTransfer?.getData('text/plain').length ?? 1
      if (gate.current(added)) e.preventDefault()
    }
    document.addEventListener('beforeinput', onBefore, true)
    return () => document.removeEventListener('beforeinput', onBefore, true)
  }, [])
  const [blank, setBlank] = useState(false)
  // The first message while its task is being made (a worktree takes seconds): the page says so until the task opens.
  const [starting, setStarting] = useState('')
  useEffect(() => { if (agent.activeId != null) setStarting('') }, [agent.activeId])
  const hint = goalHint(factory.route, value, withFiles(value, files).length, blank && value === '')
  const pictures = files.filter((f) => f.image).map((f) => f.image)
  const blind = pictures.length ? visionNote(agent.status.provider, agent.status.model) : undefined
  const notes = [...refused, ...(blind ? [blind] : [])]
  // A first turn that failed (429, offline) hands its text back so the person does not retype it.
  useEffect(() => {
    const lost = agent.activeId == null ? undefined : agent.retry[agent.activeId]
    if (lost === undefined) return
    const back = takeBack(lost.content, lost.images)
    setValue((v) => mergeDraft(v, back.text))
    if (back.files.length) setFiles((all) => back.files.reduce((kept, f) => putFile(kept, f), all))
    if (lost.unknown) toast({ body: 'Flisk Code stopped answering, so it is not known whether this message arrived. Look in the thread before you send it again.', type: 'error', uniqueID: 'unknown' })
    agent.clearRetry(agent.activeId)
  }, [agent.retry, agent.activeId])
  return (
    <SkillMenu value={value} forced={skillsOpen} setForced={setSkillsOpen} toggle={toggleSkills} onCommand={(name) => name === 'model' && switchModel('')}>
    <div className="fl-prettify-status" role="status" aria-live="polite" aria-atomic="true">{prettify.status}</div>
    <ChatComposer
      input={<ChatComposerInput onFiles={attach} onKeyDown={onComposerKey} onKeyUp={() => setBlank(onlySpaces(document.querySelector(COMPOSER_BOX)?.textContent ?? '', value))} onPaste={(_e, text) => tooBig(text.length)} />}
      drawer={files.length || lostImages || agent.queue || refused.length || agent.interrupted ? (
        <ChatComposerDrawer>
          {agent.queue && <Queue agent={agent} />}
          {agent.interrupted && (
            <HStack gap={2} vAlign="center">
              <Text type="supporting" color="secondary">Flisk Code was closed during the last turn.</Text>
              <Button label="Continue" className="fl-whole" variant="secondary" size="sm" onClick={() => agent.send('Continue where you stopped.')} />
            </HStack>
          )}
          <ComposerImages images={pictures} onRemove={(name) => detach((x) => x.name === name)} />
          <HStack gap={1} wrap="wrap">
            {files.filter((f) => !f.image).map((f) => <Token key={f.name} label={f.name} icon={<Icon icon={PaperClipIcon} size="sm" />} onRemove={() => detach((x) => x === f)} />)}
          </HStack>
          {filesNotice(files.length, lostImages) && <Text type="supporting" color="secondary" className="fl-attach-note" role="status">{filesNotice(files.length, lostImages)}</Text>}
          {notes.length > 0 && <Text type="supporting" color="secondary" className="fl-attach-note" role="status">{notes.join(' ')}</Text>}
        </ChatComposerDrawer>
      ) : undefined}
      sendButton={sendLabelFor(factory.route) ? <ChatSendButton label={sendLabelFor(factory.route)} title={sendLabelFor(factory.route)} /> : agent.willQueue ? <ComposerQueueButton /> : undefined}
      value={value}
      onChange={(v) => setValue(v)}
      onSubmit={async (text) => {
        if (agent.demo) return
        // The slot this message was written in: a task opened while it sends must not receive its leftovers.
        const at = draftKey(agent.activeId)
        const command = modelCommand(text)
        if (command) return switchModel(command.target)
        const hadTask = agent.activeId != null
        const message = withFiles(text, files)
        // Nothing can answer yet: open the sign-in and keep the words, instead of making a task that fails.
        if (agent.status.hasKey === false) {
          await null
          setValue((v) => mergeDraft(v, text), at)
          return onOpenSettings()
        }
        if (message.length > MESSAGE_LIMIT) {
          // After the composer has emptied itself, or the emptying would take the text back out.
          await null
          setValue((v) => mergeDraft(v, text), at)
          return toast({ body: `Message and files are over ${MESSAGE_LIMIT} characters. Remove a file or shorten the text.`, uniqueID: 'attach' })
        }
        if (factory.cannot(message)) {
          await null
          return setValue((v) => mergeDraft(v, text), at)
        }
        setFiles([], at)
        setRefused([])
        prettify.forget()
        // In a Factory mode the message is the run's goal (or the answer to its question), not a chat turn.
        setStarting(hadTask ? '' : text)
        const taken = await factory.take(message, imagesOf(files))
        if (taken === true) return setStarting('')
        const ok = taken === null && await agent.send(message, imagesOf(files), { words: text, names: files.map((f) => f.name) })
        setStarting('')
        // The composer empties itself on submit, so nothing to clear on success. A failed follow-up comes back through
        // agent.retry; a failed create (no task yet, so no retry slot) puts the text back here.
        if (!ok && (!hadTask || taken === false) && text.trim() !== '') {
          setValue((v) => mergeDraft(v, text), at)
          setFiles(files, at)
        }
      }}
      placeholder={(starting && `Starting “${truncate(starting.replace(/\s+/g, ' '), 60)}”…`) || placeholderFor(factory.route, factory.mode, factory.run) || (agent.willQueue ? (agent.queue?.held ? 'Add to the paused queue' : 'Queue the next message') : agent.activeId ? (stoppedNote(factory.run) || (followUps(agent.rows)[0] ?? 'Ask for follow-up changes')) : 'Describe a task to start')}
      status={agent.notice ? { type: 'error', message: agent.notice } : hint ? { type: 'warning', message: hint } : factory.note ? { type: 'warning', message: factory.note } : factory.error ? { type: 'error', message: factory.error } : factory.notice ? { type: 'warning', message: factory.notice } : factory.pending ? { type: 'warning', message: `Factory is reading the repository to write a plan for: ${factory.pending.goal.slice(0, 200)}` } : factory.run && waitsOnCard(factory.run, factory.card, !!openApprovals) ? { type: 'warning', message: waitsOnCard(factory.run, factory.card, !!openApprovals) } : stoppedNote(factory.run) ? { type: 'warning', message: stoppedNote(factory.run) } : waitsOnAutopilot(agent.confirming, factory.mode) ? { type: 'warning', message: `To turn on Autopilot, confirm it on the approvals page ${approvalsBy === 'button' ? 'with the Open approvals button.' : openApprovals ? '(opened in your browser; ⇧⌘A opens it again).' : '(the “approvals:” link in your terminal).'}` } : undefined}
      sendActions={
        <>
          {(starting || agent.demo || (!agent.lost && agent.running && !agent.active?.canStop)) && <Spinner size="sm" label="Working" isLabelHidden />}
          <ModelPicker label={agent.modelLabel} onChanged={agent.refreshStatus} onOpenSettings={onOpenSettings} openSignal={openModel} />
          <EffortPicker value={effort.value} onChange={agent.setEffort} />
          <LimitRing limits={limits} onSeeAll={onUsage} />
          <VoiceMic value={value} setValue={setValue} />
        </>
      }
      footerActions={
        <>
          <input ref={picker} type="file" multiple hidden onChange={(e) => { void attach([...e.target.files]); e.target.value = '' }} />
          <span ref={mark} hidden />
          <PlusMenu onAttach={() => picker.current.click()} extra={tight ? [{ label: 'Skills', icon: BoltIcon, run: () => setSkillsOpen(true) }, ...EFFORTS.map((e) => ({ label: `Effort: ${e.label}`, icon: AdjustmentsHorizontalIcon, on: e.value === effort.value, run: () => agent.setEffort(e.value) }))] : []} />
          <Button label="Skills" variant="ghost" size="sm" isIconOnly className="fl-plus-btn" icon={<Icon icon={BoltIcon} size="sm" />} onClick={() => toggleSkills.current()} />
          <ModePicker value={factory.mode ? `factory-${factory.mode}` : chipMode(agent.mode, babysit.chosen, babysit.mine)} onChange={pickMode} days={babysit.days} onDays={babysit.setDays} />
          <WorkIn agent={agent} />
          {factory.pending && <Button label="Stop Factory" variant="ghost" size="sm" onClick={factory.stopPending} />}
          <Tooltip content="Prettify prompt"><Button label="Prettify prompt" variant="ghost" size="sm" isIconOnly className="fl-plus-btn" aria-keyshortcuts="Control+P" aria-busy={prettify.busy} isDisabled={prettify.busy || agent.demo || agent.lost} icon={prettify.busy ? <Spinner size="sm" label="Improving" isLabelHidden /> : <Icon icon={SparklesIcon} size="sm" />} onClick={prettify.run} /></Tooltip>
          {prettify.canUndo && <Button label="Undo prettify" variant="ghost" size="sm" onClick={prettify.undo} />}
          {waitsOnAutopilot(agent.confirming, factory.mode) && openApprovals && <Button label="Open approvals" variant="ghost" size="sm" onClick={openApprovals} />}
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
        node = { id, label: name, startContent: <span data-file={isDir ? undefined : full}><FileMark path={isDir ? 'x.dir' : full} isDir={isDir} /></span> }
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

// A picked file as it is now: Markdown as a document, anything else as code.
function FileText({ agent, path, stat }) {
  const [got, setGot] = useState(null)
  useEffect(() => {
    let off = false
    agent.fileText(path).then(
      (r) => !off && setGot({ ...r, asked: path }),
      (err) => !off && setGot({ asked: path, note: err?.status === 404 ? 'Only files that differ from the default branch can be read here.' : 'Could not load this file.' }),
    )
    return () => { off = true }
  }, [path, stat, agent.working])
  if (got?.asked !== path) return <Spinner size="sm" label="Loading file" />
  const note = <Text type="supporting" color="secondary">{got.note || 'Nothing to show.'}</Text>
  if (got.diff !== undefined) return <VStack gap={1} hAlign="stretch">{note}<DiffView diff={got.diff} path={path} /></VStack>
  if (got.text === undefined) return note
  if (got.note) return <VStack gap={1} hAlign="stretch">{note}<CodeBlock code={got.text} language={langOf(path)} hasLineNumbers isWrapped size="sm" width="100%" /></VStack>
  if (/\.(md|markdown)$/i.test(path)) return <Markdown>{got.text}</Markdown>
  return <CodeBlock code={got.text} language={langOf(path)} hasLineNumbers isWrapped size="sm" width="100%" />
}

// The pick and the filter belong to the app, so they are still there after a look at another tab.
// The tab shows the tree, or the one picked file.
function FilesView({ agent, pick, setPick, filter, setFilter }) {
  const [mode, setMode] = useState('content')
  const picked = pick?.task === agent.activeId ? pick.path : ''
  const changed = agent.changes?.files ?? []
  const all = [...new Set([...changed.map((f) => f.path), ...(agent.git?.rows ?? []).map((r) => r.path)])].filter((p) => !p.endsWith('/'))
  const paths = all.filter((p) => p.toLowerCase().includes(filter.trim().toLowerCase()))
  const sel = picked ? matchPath(all, picked) : ''
  const row = (agent.git?.rows ?? []).find((r) => r.path === sel)
  const stat = changed.find((f) => f.path === sel)
  // Opening a file from the list, and going back to it, takes away what had the focus: it moves to the file, or to its row.
  const pane = useRef(null)
  const from = useRef(null)
  useEffect(() => {
    const was = from.current
    if (was === null) return
    if (sel) pane.current?.querySelector('button')?.focus()
    else pane.current?.querySelector(`[data-file="${CSS.escape(was)}"]`)?.closest('[role="treeitem"]')?.focus()
    if (!sel) from.current = null
  }, [sel])
  if (sel) {
    return (
      <div ref={pane}><Pane>
        <HStack gap={2} vAlign="center">
          <IconButton label="All files" variant="ghost" size="sm" icon={<Icon icon={ArrowLeftIcon} size="sm" />} onClick={() => { from.current = sel; setPick(null) }} />
          <Heading level={3} accessibilityLevel={2} maxLines={1}>{sel.split('/').pop()}</Heading>
        </HStack>
        <Text type="supporting" color="secondary" maxLines={1}>{sel} · {row?.statusLabel ?? 'Changed'}{row?.from ? ` from ${row.from}` : ''}{stat ? ` · +${stat.added} −${stat.removed}` : ''}</Text>
        {stat && (
          <TabList size="sm" value={mode} onChange={setMode} aria-label="File view">
            <Tab value="content" label="Content" />
            <Tab value="changes" label="Changes" />
          </TabList>
        )}
        {stat && mode === 'changes' ? <Diff agent={agent} path={sel} stat={stat.stat} /> : <FileText agent={agent} path={sel} stat={stat?.stat} />}
      </Pane></div>
    )
  }
  if (!all.length) return <EmptyState isCompact icon={<Icon icon={FolderIcon} size="md" />} title="No changed files" description="Files the agent changes in this project show up here." />
  return (
    <div ref={pane}><Pane>
      <TextInput label="Filter files" isLabelHidden size="sm" value={filter} onChange={setFilter} placeholder="Filter files" startIcon={MagnifyingGlassIcon} hasClear />
      {!paths.length && <Text type="supporting" color="secondary">No changed file matches. This list holds changed files only.</Text>}
      <TreeList aria-label="Changed files" density="compact" items={treeOf(paths, (path) => { from.current = path; setPick({ task: agent.activeId, path }) }, sel)} />
    </Pane></div>
  )
}

// `focus` is the command "Show in terminal tab" was pressed on: scroll to it and mark it.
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
      {!shown.length && agent.status.terminal && <Text type="supporting" color="secondary">{tab === 'terminal' ? 'No commands from the agent yet.' : 'No problems.'}</Text>}
      {!shown.length && !agent.status.terminal && <EmptyState isCompact icon={<Icon icon={TermIcon} size="md" />} title={tab === 'terminal' ? 'No commands yet' : 'No problems'} description="Commands the agent runs are listed here." />}
    </Pane>
  )
}

// One subagent: what it was asked, what it did, what it answered.
function AgentView({ agent, focus, onOpen, onPaste, onReveal }) {
  const at = focus?.task === agent.activeId ? agent.rows.findIndex((r) => r.kind === 'agent' && r.key === focus.key) : -1
  const back = <IconButton label="Back" variant="ghost" size="sm" icon={<Icon icon={ArrowLeftIcon} size="sm" />} onClick={() => onOpen(focus?.back ?? 'parallel')} />
  if (at < 0) return <EmptyState isCompact icon={<Icon icon={CpuChipIcon} size="md" />} title="No agent picked" description="Pick an agent in Background tasks or in the thread." actions={<Button label="Open Background tasks" variant="secondary" size="sm" onClick={() => onOpen('parallel')} />} />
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
  const [typed, setUrl] = useState('http://localhost:3000')
  const url = typed.trim()
  const local = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?([/?#]|$)/i.test(url)
  const go = () => window.open(url, '_blank', 'noopener')
  return (
    <Pane>
      <TextInput label="Address" isLabelHidden size="sm" value={typed} onChange={setUrl} onKeyDown={(e) => e.key === 'Enter' && local && go()} startIcon={GlobeAltIcon} />
      <Button label="Open in a new tab" variant="secondary" size="sm" isDisabled={!local} onClick={go} />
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
    ...(agent.active?.worktree ? [{ icon: FolderIcon, label: `Worktree: ${agent.active.worktree.name}` }] : []),
    { icon: BranchGlyph, label: branchLabel(agent) ?? 'No branch' },
    { icon: CpuChipIcon, label: agent.modelLabel || 'Model set by the launcher' },
    { icon: HandRaisedIcon, label: `Mode: ${agent.mode === 'autopilot' ? 'Autopilot' : 'Co-pilot'}` },
  ]
  const tokens = agent.demo ? DEMO_CONTEXT.used : agent.goal?.tokens ?? null
  const u = agent.active?.usage
  const used = u && u.input + u.output > 0 ? u : null
  return (
    <>
      <Popover placement="below" alignment="end" width={340} label="Environment" content={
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
            <Text color="secondary">{used ? `This task: ${fmtTokens(used.input)} in / ${fmtTokens(used.output)} out, as the provider reported.` : tokens ? `${fmtK(tokens)} tokens used by this goal.` : 'No token usage reported for this task yet.'}</Text>
          )}
          {(agent.active?.turns ?? []).slice(-5).map((t) => (
            <Text key={t.at} type="supporting" color="secondary">{`Turn: ${t.steps} steps · ${fmtTokens(t.input + t.output + t.cacheRead + t.cacheWrite)} tokens`}</Text>
          ))}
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
        </HStack>
      </HStack>
      {/* The header above already says the title, so the copy's own first heading is not drawn twice. */}
      <Markdown>{doc.markdown.replace(/^# [^\n]*\n+/, '')}</Markdown>
    </Pane>
  )
}

function Preview({ agent, factory, view, focus, sub, files, changed, onOpen, onPaste, onReveal }) {
  if (view === 'details') return <Details agent={agent} factory={factory} onOpen={onOpen} />
  if (view === 'parallel') return <ParallelView agent={agent} onOpen={onOpen} onReveal={onReveal} />
  if (view === 'changes') return <ChangesView agent={agent} {...changed} />
  if (view === 'files') return <FilesView agent={agent} {...files} />
  if (view === 'terminal') return <TerminalView agent={agent} focus={focus} onReveal={onReveal} />
  if (view === 'agent') return <AgentView agent={agent} focus={sub} onOpen={onOpen} onPaste={onPaste} onReveal={onReveal} />
  if (view === 'browser') return <BrowserView />
  return <DocumentView doc={agent.doc} />
}

// Exported for the render test (app/web/render.test.ts): the panel with no task selected is project-level only.
export function Details({ agent, factory, onOpen }) {
  const { git, goal, approvals } = agent
  const [opened, flip] = useOpen(agent.activeId, 'details')
  const open = opened[''] === true
  // No task selected: Goal and Progress belong to a task, so the panel shows only the project's own content.
  const hasTask = Boolean(agent.active)
  // What git has not committed. The Changes tab shows the whole branch.
  const loose = git && !git.error ? git.rows : []
  const prs = hasTask ? pullRequestLinks(agent.rawTasks.find((t) => String(t.id) === String(agent.activeId))) : []
  const prState = (url) => agent.rawTasks.find((t) => String(t.id) === String(agent.activeId))?.pullRequests?.find((p) => p?.url === url)?.state
  return (
    <VStack gap={0} className="fl-details">
      <VStack gap={1} className="fl-card">
        <Text as="h2" type="supporting" color="secondary" className="fl-h">Git tools</Text>
        <Item density="compact" startContent={<Icon icon={DocumentTextIcon} size="sm" />} label={!hasTask ? 'Working tree changes' : agent.active.worktree ? 'Changes' : 'Changes in the project folder'} onClick={() => flip('')} endContent={loose.length ? <Text type="supporting" color="secondary">{plural(loose.length, 'file')}</Text> : undefined} />
        {!hasTask && <Text type="supporting" color="secondary">The project folder's uncommitted files, not a task's.</Text>}
        <Item density="compact" startContent={<Icon icon={BranchGlyph} size="sm" />} label={git?.error ? 'Git' : !agent.active?.worktree && agent.active?.madeBranch ? agent.active.madeBranch : git?.branchLabel ? `${agent.active?.worktree ? '' : 'checkout: '}${git.branchLabel}` : 'no branch'} onClick={() => onOpen('changes')} />
        {git?.error && <Text as="p" type="supporting" color="secondary" className="fl-wrap">{git.error}</Text>}
        {git?.error && git.hint ? <Text as="p" type="supporting" color="secondary" className="fl-wrap">{git.hint}</Text> : null}
        {prs.map((pr) => (
          <Item key={pr.url} density="compact" startContent={<span className={`fl-pr is-${prState(pr.url) ?? 'linked'}`}><PrGlyph width={16} height={16} /></span>} label={`${pr.label}${prState(pr.url) ? ` · ${prState(pr.url)}` : ''}`} description={pr.branch ? <span title={`Found by this task's branch ${pr.branch}`}>{pr.title}</span> : pr.title} onClick={() => window.open(pr.url, '_blank', 'noopener,noreferrer')} />
        ))}
        {open && <Text type="supporting" color="secondary">{git?.error ? 'Git could not list uncommitted files.' : loose.length ? 'Not committed yet' : 'Nothing uncommitted'}</Text>}
        {open && loose.some((r) => r.conflicted) && <Text type="supporting" color="secondary">Conflicted</Text>}
        {open && loose.map((r, i) => (
          <Fragment key={r.key}>
            {i > 0 && loose[i - 1].conflicted && !r.conflicted && <Text type="supporting" color="secondary">Other changes</Text>}
          <Collapsible className="fl-step" isOpen={opened[r.path] === true} onOpenChange={() => flip(r.path)} trigger={
            <span className="fl-line" title={r.path}><FileMark path={r.path} /><span className="fl-line-text fl-base">{r.path.split('/').pop()}</span><span className="fl-line-text fl-dir">{r.path.split('/').slice(0, -1).join('/')}</span><span className="fl-took">{r.statusLabel}</span></span>
          }>
            {opened[r.path] === true && <VStack gap={1} hAlign="stretch">{diffsOf(agent)(r.path)}<HStack><Button label="Open in Changes" variant="ghost" size="sm" onClick={() => onOpen('changes', r.path)} /></HStack></VStack>}
          </Collapsible>
          </Fragment>
        ))}
        {approvals.map((a) => (
          <Item key={a.id} density="compact" label={a.title} description={`${a.summary} ${a.expired ? 'Expired' : `Expires in about ${Math.ceil(a.remainingMs / 60_000)} min`}. Decide ${approvalsWhere(approvalsBy)}.`} endContent={openApprovals ? <Button label="Open approvals" variant="ghost" size="sm" onClick={openApprovals} /> : undefined} />
        ))}
      </VStack>
      {hasTask && (
        <>
          <Divider />
          <VStack gap={1} className="fl-card">
            <HStack><Text as="h2" type="supporting" color="secondary" className="fl-h">Goal</Text><Spacer /><Text type="supporting" color="secondary">{agent.lost && goal?.tone === 'busy' ? '' : goal?.statusLabel === 'Done' ? 'Complete' : goal?.statusLabel}</Text></HStack>
            {goal ? <Item density="compact" align="start" startContent={<Icon icon={ViewfinderCircleIcon} size="sm" />} label={<span title={unmarked(goal.text)}>{shortLinks(unmarked(goal.text))}</span>} labelLines={3} description={goal.meta} /> : <Text color="secondary">No goal for this task.</Text>}
            {goal?.followUps.length > 0 && <ul className="fl-asks" aria-label="Also asked">{goal.followUps.length > 3 && <li className="fl-time">+{goal.followUps.length - 3} earlier</li>}{goal.followUps.slice(-3).map((a, n) => <li key={n} title={a}>{shortLinks(a)}</li>)}</ul>}
          </VStack>
          <Divider />
          <VStack gap={1} className="fl-card">
            <Text as="h2" type="supporting" color="secondary" className="fl-h">Progress</Text>
            {factory?.run ? <FactoryProgress factory={factory} busy={!agent.lost} /> : goal?.checklist.length ? <Checklist items={goal.checklist} busy={!agent.lost && agent.active?.state === 'running'} /> : <Text color="secondary">Nothing to show yet.</Text>}
            {!factory?.run && goal?.checklist.length > 0 && goal.progress.done === 0 && agent.active?.state === 'idle' && <Text type="supporting" color="secondary">The agent has not marked any step as done. Its last reply may be newer than this list.</Text>}
            {goal && goal.budget.used > 0 && <Text type="supporting" color="secondary">Budget {goal.budget.used}/{goal.budget.ceiling} {goal.budget.unit}</Text>}
          </VStack>
        </>
      )}
    </VStack>
  )
}

// The longest name the server takes (MAX_TITLE_CHARS in routes-agent.ts).
const TITLE_LIMIT = 200

function RenameDialog({ onUpdate, task, onClose }) {
  const [text, setText] = useState('')
  useEffect(() => setText(task?.title ?? ''), [task?.id])
  const save = () => {
    if (text.trim() === '') return
    onUpdate(task.id, { title: text.trim() })
    onClose()
  }
  return (
    <Dialog isOpen={task !== null} onOpenChange={onClose} purpose="form" width={520}>
      <DialogHeader title="Rename task" onOpenChange={onClose} hasDivider />
      <VStack gap={3} className="fl-dialog-body">
        <TextInput label="Task name" value={text} onChange={setText} onKeyDown={(e) => e.key === 'Enter' && !composing(e) && save()} hasAutoFocus maxLength={TITLE_LIMIT} />
        <HStack gap={2} hAlign="end">
          <Button label="Cancel" variant="ghost" onClick={onClose} />
          <Button label="Rename" variant="primary" isDisabled={text.trim() === ''} onClick={save} />
        </HStack>
      </VStack>
    </Dialog>
  )
}

// Only ever this app's own server, whatever ends up in the address.
const keyFetch = async (url, init = {}) => {
  const to = new URL(url, window.location.origin)
  if (to.origin !== window.location.origin) throw new Error('not an address of this app')
  return fetch(to, { ...init, credentials: 'same-origin' })
}

// Settings, built from the Astryx settings-dialog layout: a navigation rail with grouped panels, and one card per
// subject. Providers: pick the active one, then its base URL, API key and model. Profile: this local project.
const PROVIDER_ICON = ServerStackIcon

function ProviderPanel({ status, setStatus, onSaved }) {
  const toast = useToast()
  const providers = status?.providers ?? []
  const [tab, setTab] = useState(providers.find((p) => p.id === status?.active)?.id ?? providers[0]?.id ?? 'flisk')
  const [drafts, setDrafts] = useState({})
  const [keyValue, setKeyValue] = useState('')
  // Replacing a saved key: the usage account follows only if the person says the new key is the same account.
  const [sameAccount, setSameAccount] = useState(false)
  // Not window.confirm: the Mac app's web view shows none and answers no.
  const confirm = useImperativeAlertDialog()
  const [models, setModels] = useState({})
  const [catalog, setCatalog] = useState(null)
  const [loadingModels, setLoadingModels] = useState('') // the provider whose list is on its way
  const [listFailed, setListFailed] = useState({})
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const current = providers.find((p) => p.id === tab) ?? providers[0]
  // Sign in with Flisk (ADR-170): the page in the browser and this card show the same code until the person answers there.
  // Continue with ChatGPT (ADR-182) goes the same way, without a code. `login.at` is the route of the sign-in that is open.
  const [login, setLogin] = useState(null)
  // An AI account (ADR-190) is connected on inference.flisk.si, which keeps the login. Without a Flisk key the same press signs in there first.
  const account = current?.account
  const connected = !!account?.on
  const loginAt = current?.plan ? '/api/chatgpt-login' : account ? `/api/ai-accounts/${current.id}` : '/api/flisk-login'
  const fliskKey = !!providers.find((p) => p.id === 'flisk')?.hasKey
  const waiting = login?.at === loginAt ? login : null
  const signIn = async () => {
    setMessage('')
    setBusy(true)
    const r = await call(keyFetch, loginAt, { method: 'POST' }).catch(() => null)
    setBusy(false)
    if (r?.body?.state !== 'waiting') { setMessage(r?.body?.error ?? 'Could not start the sign-in. Try again.'); return }
    setLogin({ ...r.body, at: loginAt })
    window.open(r.body.url, '_blank', 'noopener')
  }
  // A key that was pasted cannot be read back, so the person says yes before a sign-in takes its place.
  const askSignIn = () => (!current.hasKey || current.signedIn ? signIn() : confirm.show({
    title: 'Replace the saved key?',
    description: 'When you finish signing in, the key from your Flisk account takes the place of the saved one. Flisk Code cannot bring the old key back.',
    actionLabel: 'Sign in',
    onAction: () => { confirm.hide(); void signIn() },
  }))
  // OpenAI wants a clear yes before a plan is used while the person is away.
  const askChatgpt = () => confirm.show({
    title: 'Use your ChatGPT plan here?',
    description: 'Your browser opens OpenAI, where you allow it. Then the tasks you start, and the scheduled tasks, Babysit PRs and Auto-Factory runs you turn on, use your ChatGPT plan, also while you are away. What they read goes to OpenAI under your account.',
    actionLabel: 'Continue with ChatGPT',
    actionVariant: 'primary',
    onAction: () => { confirm.hide(); void signIn() },
  })
  const stopSignIn = () => {
    setLogin(null)
    call(keyFetch, loginAt, { method: 'DELETE' }).catch(() => {})
  }
  // Settings were closed while the browser page was still open: show the code again.
  useEffect(() => {
    // An account connected or ended elsewhere, or a provider that is new on Inference.
    if (!DEMO && fliskKey) call(keyFetch, '/api/ai-accounts').then((r) => (r?.body?.ok ? call(keyFetch, '/api/status') : null)).then((r) => { if (r?.ok) setStatus(r.body) }).catch(() => {})
    if (!DEMO) for (const at of ['/api/flisk-login', '/api/chatgpt-login', '/api/ai-accounts/openrouter']) call(keyFetch, at).then((r) => { if (r?.body?.state === 'waiting') setLogin({ ...r.body, at }) }).catch(() => {})
  }, [])
  useEffect(() => {
    if (!login) return
    const timer = setInterval(async () => {
      const r = await call(keyFetch, login.at).catch(() => null)
      if (!r?.ok) return
      // From Flisk to the provider: the address changes, and the code is no longer shown.
      if (r.body?.state === 'waiting') { if (r.body.url !== login.url) setLogin({ ...r.body, at: login.at }); return }
      setLogin(null)
      if (r.body?.state === 'done') {
        setDrafts({})
        const plan = login.at === '/api/chatgpt-login'
        // Without a model list nothing was switched, so Settings stays open for the person to pick one.
        if (plan) toast({ body: r.body.active ? "You're using your ChatGPT plan" : 'Signed in to ChatGPT. Pick a model and turn on Use for chat.', uniqueID: 'plan' })
        else if (login.at.startsWith('/api/ai-accounts/')) toast({ body: r.body.active ? 'Connected. Chat runs on it now.' : 'Connected. Pick a model and turn on Use for chat.', uniqueID: 'plan' })
        else toast({ body: 'Signed in', uniqueID: 'plan' })
        onSaved(login.at === '/api/flisk-login' || r.body.active)
      }
      else setMessage(r.body?.error ?? 'The sign-in stopped. Try again.')
    }, 1000)
    return () => clearInterval(timer)
  }, [login])
  const draft = drafts[tab] ?? { baseUrl: current?.baseUrl ?? '', model: current?.model ?? '' }
  const setDraft = (patch) => setDrafts((d) => ({ ...d, [tab]: { ...draft, ...patch } }))

  useEffect(() => {
    setKeyValue('')
    setSameAccount(false)
    setMessage('')
    const flisk = tab === 'flisk'
    if (DEMO || (flisk ? catalog : models[tab]) || (!flisk && (!(current?.hasKey || current?.agent) || current?.off))) return
    void loadModels()
  }, [tab])

  // A list that did not load is not kept, so coming back to the provider asks again.
  const loadModels = () => {
    const flisk = tab === 'flisk'
    setLoadingModels(tab)
    return call(keyFetch, flisk ? '/api/catalog' : `/api/models?provider=${encodeURIComponent(tab)}`)
      .catch(() => null)
      .then((r) => {
        const list = r?.ok && Array.isArray(r.body?.models) ? r.body.models : null
        setListFailed((f) => ({ ...f, [tab]: list ? '' : listProblem(tab, r?.body?.status) }))
        if (list && flisk) setCatalog(list)
        else if (list) setModels((m) => ({ ...m, [tab]: list }))
        setLoadingModels((now) => (now === tab ? '' : now))
      })
  }

  const save = async () => {
    setBusy(true)
    setMessage('')
    const hasKey = !!current?.hasKey || keyValue.trim() !== ''
    try {
      if (keyValue.trim() !== '') {
        const r = await call(keyFetch, '/api/key', { method: 'PUT', body: JSON.stringify({ key: keyValue, provider: tab, sameAccount: !!current?.hasKey && sameAccount }) })
        if (!r?.ok) { setMessage(r?.status === 400 ? 'That does not look like a valid key. Check for missing or extra characters.' : 'Could not save the key. Try again.'); return }
        setKeyValue('')
        // The key is in even when the settings below are refused.
        setStatus((s) => ({ ...s, providers: s.providers.map((p) => (p.id === tab ? { ...p, hasKey: true } : p)) }))
      }
      // Chat cannot run on a provider with no model: what was typed is saved, and chat stays where it is until one is picked.
      const ready = !!current?.agent || !!draft.model
      const r = await call(keyFetch, '/api/settings', { method: 'PUT', body: JSON.stringify({ ...(ready ? { active: tab } : {}), providers: { [tab]: { baseUrl: draft.baseUrl, model: draft.model } } }) })
      if (!r?.ok) { setMessage(r?.status === 400 && !current?.agent ? 'Check the base URL: https, or http on localhost only.' : 'Could not save. Try again.'); return }
      if (!ready) {
        onSaved(false)
        setMessage(hasKey ? 'Saved. Choose a model, then press Save to use it for chat.' : 'Saved. Paste its API key to list its models.')
        if (hasKey) await loadModels()
        return
      }
      setDrafts({})
      onSaved()
    } catch {
      setMessage('Could not save. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const modelOptions = settingsModelOptions(tab, models[tab] ?? [], catalog ?? [], draft.model)
  const isActive = status?.active === tab
  const askRemoveKey = () => confirm.show({
    title: current.plan ? 'Sign out of ChatGPT?' : connected ? `Disconnect ${current.label}?` : current.signedIn ? 'Sign out of Flisk?' : `Remove the saved ${current.label} key?`,
    description: current.plan ? 'Flisk Code stops using your plan, also for tasks that are running.' : connected ? 'It is disconnected from your Flisk account, so also for other Flisk apps and for tasks that are running.' : current.signedIn ? 'Its key stops working, also for tasks that are running.' : 'Tasks already running on it will stop being able to call it.',
    actionLabel: connected ? 'Disconnect' : current.plan || current.signedIn ? 'Sign out' : 'Remove',
    onAction: () => { confirm.hide(); void removeKey() },
  })
  const removeKey = async () => {
    const r = await call(keyFetch, `/api/key?provider=${encodeURIComponent(tab)}`, { method: 'DELETE' }).catch(() => null)
    if (!r?.ok) { setMessage(r?.body?.error ?? 'Could not remove the key. Try again.'); return }
    setModels((m) => ({ ...m, [tab]: undefined }))
    if (r.body?.stillConnected) setMessage(current.plan ? 'Signed out on this computer, but OpenAI did not answer. Disconnect Flisk Code in your ChatGPT settings too.' : 'The key is gone from this computer, but Flisk did not answer. Disconnect the app at account.flisk.si too.')
    if (r.body?.manage) setMessage(`Disconnected. To end the key itself too, delete it at ${r.body.manage}`)
    onSaved(!r.body?.stillConnected && !r.body?.manage)
  }
  const turnOff = async () => {
    const r = await call(keyFetch, '/api/ai-login', { method: 'DELETE' }).catch(() => null)
    if (!r?.ok) { setMessage('Could not turn it off. Try again.'); return }
    onSaved()
  }
  return (
    <VStack gap={3}>
      <SegmentedControl value={tab} onChange={setTab} label="Provider" style={{ flexWrap: 'wrap', height: 'auto' }}>
        {providers.map((p) => <SegmentedControlItem key={p.id} value={p.id} label={p.label} />)}
      </SegmentedControl>
      <Card variant="muted" padding={3}>
        <VStack gap={3}>
          <HStack gap={3} vAlign="center" hAlign="between" style={{ width: '100%' }}>
            <VStack gap={0}>
              <Text type="label" weight="semibold">Use for chat</Text>
              <Text type="supporting" color="secondary">Chat runs on the active provider.</Text>
            </VStack>
            <Switch label="Use for chat" isLabelHidden isDisabled={!!current?.off || isActive} disabledMessage={isActive ? 'Chat runs on this provider. To change it, turn on another one.' : undefined} value={isActive} onChange={(on) => on && save()} />
          </HStack>
          <Divider />
          {current?.agent ? <Text color="secondary">{current.note} {current.off ? 'It is off. To turn it on, pick one of its models in the model picker under the message box. ' : ''}{current.hasKey ? 'Claude Code was found on this computer. If it is not signed in, run claude auth login in a terminal.' : 'Claude Code was not found: install it, then run claude auth login in a terminal.'}</Text> : <>
          {current?.plan ? <>
            <HStack gap={3} vAlign="center" hAlign="between" style={{ width: '100%' }}>
              <VStack gap={0}>
                <Text type="label" weight="semibold">ChatGPT account</Text>
                <Text type="supporting" color="secondary">{waiting ? 'Allow Flisk Code on the page in your browser.' : current.hasKey ? (status.active === current.id ? 'You\'re using your ChatGPT plan.' : 'Signed in.') : 'For ChatGPT Plus and Pro. No key to copy, and Flisk charges nothing for it.'} {current.hasKey && <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'underline' }}>Manage usage</a>}</Text>
              </VStack>
              {waiting ? <Button label="Cancel" variant="ghost" onClick={stopSignIn} /> : <Button label="Continue with ChatGPT" style={{ flexShrink: 0 }} variant={current.hasKey ? 'secondary' : 'primary'} isDisabled={busy} onClick={askChatgpt} />}
            </HStack>
            {waiting && <Text role="status"><a href={waiting.url} target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'underline' }}>Open the page again</a></Text>}
          </> : <>
          {account && <>
            <HStack gap={3} vAlign="center" hAlign="between" style={{ width: '100%' }}>
              <VStack gap={0}>
                <Text type="label" weight="semibold">{current.label} account</Text>
                <Text type="supporting" color="secondary">{waiting ? 'Go on in your browser.' : connected ? 'Connected. Flisk Inference keeps the login, not this computer.' : HOSTED && !fliskKey ? 'Save a Flisk key under Free with Flisk first.' : fliskKey ? 'One press, no key to copy.' : 'One press, no key to copy. You sign in with Flisk first.'} {account.note}</Text>
              </VStack>
              {waiting ? <Button label="Cancel" variant="ghost" onClick={stopSignIn} /> : <Button label={connected ? 'Connect again' : `Connect ${current.label}`} style={{ flexShrink: 0 }} variant={current.hasKey ? 'secondary' : 'primary'} isDisabled={busy || (HOSTED && !fliskKey)} onClick={signIn} />}
            </HStack>
            {waiting && <Text role="status">{waiting.code && <>Sign in with Flisk: tick "Flisk AI", then press Allow. The page must show the code <strong>{waiting.code}</strong>. </>}<a href={waiting.url} target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'underline' }}>Open the page again</a></Text>}
          </>}
          {account && !account.only && !connected && <Divider />}
          {!account?.only && !connected && <>
          <HStack gap={3} vAlign="center" hAlign="between" style={{ width: '100%' }}>
            <Text type="label" weight="semibold">Base URL</Text>
            <TextInput label="Base URL" isLabelHidden value={draft.baseUrl} onChange={(v) => setDraft({ baseUrl: v })} width={260} autoComplete="off" />
          </HStack>
          <Divider />
          {/* The sign-in answers to an address on this computer (ADR-170), which a cloud machine does not have. */}
          {current?.signIn && HOSTED && <Text type="supporting" color="secondary">Make a free key at <a href="https://inference.flisk.si" target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'underline' }}>inference.flisk.si</a> and paste it here. It is saved on your cloud machine only.</Text>}
          {current?.signIn && !HOSTED && <>
            <HStack gap={3} vAlign="center" hAlign="between" style={{ width: '100%' }}>
              <VStack gap={0}>
                <Text type="label" weight="semibold">Flisk account</Text>
                <Text type="supporting" color="secondary">{waiting ? 'Tick "Flisk AI" on the page in your browser, then press Allow.' : current.signedIn ? 'Signed in.' : 'Free. No key to copy.'}</Text>
              </VStack>
              {waiting ? <Button label="Cancel" variant="ghost" onClick={stopSignIn} /> : <Button label={current.signedIn ? 'Sign in again' : 'Sign in with Flisk'} variant={current.hasKey ? 'secondary' : 'primary'} isDisabled={busy} onClick={askSignIn} />}
            </HStack>
            {waiting && <Text role="status">The page must show the code <strong>{waiting.code}</strong>. <a href={waiting.url} target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'underline' }}>Open the page again</a></Text>}
            <Divider />
          </>}
          <HStack gap={3} vAlign="center" hAlign="between" style={{ width: '100%' }}>
            <VStack gap={0}>
              <Text type="label" weight="semibold">{account || (current?.signIn && !HOSTED) ? 'Or an API key' : 'API key'}</Text>
              <Text type="supporting" color="secondary">{current?.signedIn ? 'Comes from your sign-in. A pasted key replaces it.' : current?.hasKey ? 'Saved. Paste a new key to replace it.' : 'Not saved yet.'}</Text>
            </VStack>
            <TextInput label="API key" isLabelHidden type="password" value={keyValue} onChange={setKeyValue} placeholder={current?.hasKey ? 'Replace key' : 'Paste key'} autoComplete="off" width={260} />
          </HStack>
          {current?.hasKey && keyValue.trim() !== '' && (
            <HStack gap={3} vAlign="center" hAlign="between" style={{ width: '100%' }}>
              <VStack gap={0}>
                <Text type="label" weight="semibold">Same account</Text>
                <Text type="supporting" color="secondary">On keeps its token usage together. Off counts the new key as a different account.</Text>
              </VStack>
              <Switch label="Same account" isLabelHidden value={sameAccount} onChange={setSameAccount} />
            </HStack>
          )}
          </>}
          </>}
          </>}
          <Divider />
          <HStack gap={3} vAlign="center" hAlign="between" style={{ width: '100%' }}>
            <Text type="label" weight="semibold">Model</Text>
            <Selector label="Model" isLabelHidden isDisabled={!!current?.off} value={draft.model} onChange={(v) => setDraft({ model: v })} options={modelOptions} isLoading={loadingModels === tab} hasSearch={modelOptions.length > 8} placeholder={current?.hasKey || current?.agent ? 'Choose a model' : current?.plan ? 'Sign in to list models' : account?.only ? 'Connect to list models' : 'Save a key to list models'} width={260} />
          </HStack>
        </VStack>
      </Card>
      {listFailed[tab] && loadingModels !== tab && <Text color="secondary">{listFailed[tab]}</Text>}
      {message && <Text color="secondary">{message}</Text>}
      <HStack gap={2} hAlign="end">
        {!current?.agent && current?.hasKey && <Button label={connected ? 'Disconnect' : current.plan || current.signedIn ? 'Sign out' : 'Remove key'} variant="ghost" onClick={askRemoveKey} />}
        {current?.canTurnOff && <Button label={`Turn off ${current.label}`} variant="ghost" onClick={turnOff} />}
        <Button label="Save" variant="primary" isDisabled={busy || !!current?.off} isLoading={busy} onClick={save} />
      </HStack>
      <Text type="supporting" color="secondary">Another provider, such as OpenAI or Claude: <a href="https://inference.flisk.si/?section=model" target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'underline' }}>add it on Flisk Inference</a> and it shows here.</Text>
      {confirm.element}
    </VStack>
  )
}

// The token limits of the profile, in the unit each is typed in.
const CEILINGS = {
  tokenWarn: { label: 'Warn at (million tokens)', about: 'Per task, cache reads included. 0 turns it off.', unit: 1_000_000 },
  tokenStop: { label: 'Stop at (million tokens)', about: 'Per task, cache reads included. 0 turns it off.', unit: 1_000_000 },
  factoryTokens: { label: 'Factory run cap (million tokens)', about: 'Per run, cache reads not counted. The plan card can change it for one run. 0 goes back to 50.', unit: 1_000_000 },
  historyTokens: { label: 'History per request (thousand tokens)', about: 'The most of a thread that is sent to the model each time. 0 sends what the model can take.', unit: 1000 },
}
function ProfilePanel({ status, setStatus, onChanged }) {
  // Shown at once, and put back with a note when the server did not take it.
  const [failed, setFailed] = useState('')
  const change = async (key, value, before) => {
    setFailed('')
    setStatus((s) => ({ ...s, [key]: value }))
    const r = await call(keyFetch, '/api/settings', { method: 'PUT', body: JSON.stringify({ [key]: value }) }).catch(() => null)
    if (r?.ok) return
    setStatus((s) => ({ ...s, [key]: before }))
    setFailed(key)
  }
  const failNote = (key) => failed === key && <Text type="supporting" color="secondary">Not saved. Try again.</Text>
  const on = status?.attribution !== false
  // The pre-prompt (ADR-152): null asks the server for its default again.
  const [pre, setPre] = useState(null)
  const [preNote, setPreNote] = useState('')
  const text = pre ?? status?.prePrompt ?? ''
  // The token ceilings of a task (ADR-166), shown and typed in millions.
  // Saved on Enter or on leaving the field, never while typing: the "1" of "100" would stop a running task.
  const [draft, setDraft] = useState({})
  const [ceilingNote, setCeilingNote] = useState({})
  const saveCeiling = async (key) => {
    const value = draft[key]
    if (value === undefined) return
    const say = (note) => setCeilingNote((n) => ({ ...n, [key]: note }))
    const tokens = value.trim() ? Math.round(Number(value) * CEILINGS[key].unit) : -1
    if (!Number.isSafeInteger(tokens) || tokens < 0) return say('Not saved. Type a number, like 25 or 0.5.')
    const r = await call(keyFetch, '/api/settings', { method: 'PUT', body: JSON.stringify({ [key]: tokens }) }).catch(() => null)
    if (!r?.ok) return say('Not saved. Try again.')
    setStatus((s) => ({ ...s, [key]: tokens }))
    setDraft((d) => (d[key] === value ? { ...d, [key]: undefined } : d))
    say('Saved')
  }
  const autoStart = status?.factoryAutoStart !== false
  const factoryMode = status?.factoryMode === 'co' ? 'co' : 'auto'
  const autoUpdate = status?.autoUpdate !== false
  const app = useAppUpdate()
  const [checking, setChecking] = useState(false)
  const release = updateText(app.update, { asked: true })
  const [defaultNote, setDefaultNote] = useState('')
  const saveDefault = async (value) => {
    const r = await call(keyFetch, '/api/settings', { method: 'PUT', body: JSON.stringify({ defaultMode: value }) }).catch(() => null)
    if (!r?.ok) return setDefaultNote('Not saved')
    setStatus((s) => ({ ...s, defaultMode: value }))
    setDefaultNote('Saved. New tasks start on it after the app is opened again.')
  }
  const [envNames, setEnvNames] = useState(null)
  const [envNote, setEnvNote] = useState('')
  const saveEnv = async () => {
    if (envNames === null) return
    const allowEnv = envNames.split(/[\s,]+/).filter(Boolean)
    const r = await call(keyFetch, '/api/settings', { method: 'PUT', body: JSON.stringify({ allowEnv }) }).catch(() => null)
    if (!r?.ok) return setEnvNote(r?.body?.error ? `Not saved: ${r.body.error}.` : 'Not saved. Try again.')
    setStatus((s) => ({ ...s, allowEnv }))
    setEnvNames(null)
    setEnvNote('Saved')
  }
  const savePre = async (value) => {
    const r = await call(keyFetch, '/api/settings', { method: 'PUT', body: JSON.stringify({ prePrompt: value }) }).catch(() => null)
    if (!r?.ok) return setPreNote('Not saved')
    const s = await call(keyFetch, '/api/status').catch(() => null)
    if (s?.ok) setStatus(s.body)
    setPre(null)
    setPreNote(value === null ? 'Default restored' : 'Saved')
  }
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
      <Card variant="muted" padding={3}>
        <HStack gap={3} vAlign="center" hAlign="between" style={{ width: '100%' }}>
          <VStack gap={1}>
            <Text type="label" weight="semibold">Say Flisk Code made it</Text>
            <Text type="supporting" color="secondary">Adds a line with a link to Flisk Code to commit messages, pull requests and issues it writes.</Text>
            {failNote('attribution')}
          </VStack>
          <Switch label="Say Flisk Code made it" isLabelHidden value={on} isDisabled={!status} onChange={(v) => change('attribution', v, on)} />
        </HStack>
      </Card>
      <AutopilotCard status={status} onChanged={() => { setStatus((s) => ({ ...s, autopilot: undefined })); onChanged?.() }} />
      <Card variant="muted" padding={3}>
        <VStack gap={2}>
          <Selector label="Default mode for new tasks" value={status?.defaultMode ?? 'ask'} isDisabled={!status} onChange={saveDefault} options={MODES.map((m) => ({ value: m.value, label: m.label }))} width={220} />
          <Text type="supporting" color="secondary">{defaultNote || 'The mode a new task starts in. The mode menu changes it for one task only.'}</Text>
        </VStack>
      </Card>
      <Card variant="muted" padding={3}>
        <VStack gap={3}>
          <HStack gap={3} vAlign="center" hAlign="between" style={{ width: '100%' }}>
            <VStack gap={1}>
              <Text type="label" weight="semibold">Auto-Factory starts its own plans</Text>
              <Text type="supporting" color="secondary">When on, an Auto-Factory run goes to work as soon as its plan has no question. Co-Factory still shows the plan card.</Text>
              {failNote('factoryAutoStart')}
            </VStack>
            <Switch label="Auto-Factory starts its own plans" isLabelHidden value={autoStart} isDisabled={!status} onChange={(v) => change('factoryAutoStart', v, autoStart)} />
          </HStack>
          <Selector label="Factory mode" value={factoryMode} isDisabled={!status} onChange={(v) => change('factoryMode', v, factoryMode)} options={[{ value: 'auto', label: 'Auto-Factory' }, { value: 'co', label: 'Co-Factory' }]} width={220} />
          <Text type="supporting" color="secondary">The mode of a goal proposed through the agent API. The composer always sends its own.</Text>
          {failNote('factoryMode')}
        </VStack>
      </Card>
      {HOSTED && <Card variant="muted" padding={3}>
        <VStack gap={1}>
          <Text type="label" weight="semibold">Your cloud machine</Text>
          <Text type="supporting" color="secondary">Your files and tasks are on a machine of your own. <a href="/__hosted/machine" style={{ textDecoration: 'underline' }}>Sign out or delete it</a></Text>
        </VStack>
      </Card>}
      <Card variant="muted" padding={3}>
        <HStack gap={3} vAlign="center" hAlign="between" style={{ width: '100%' }}>
          <VStack gap={1}>
            <Text type="label" weight="semibold">Automatic updates</Text>
            <Text type="supporting" color="secondary">{status?.canUpdate === false ? 'This app was installed as a finished build, so it cannot update itself. Install a newer build to update it.' : app.update ? 'Looks for a newer version when the app opens and once a day, and installs it when nothing is working and you are not using the app. Off means no request and no update until you ask.' : 'When no Factory run or task is working, the app rebuilds from a newer main and restarts.'}</Text>
            {failNote('autoUpdate')}
            {release && <Text type="supporting" color={release.error ? 'error' : 'secondary'} role="status">{release.title}{release.text ? `. ${release.text}` : ''}</Text>}
            {app.update && (!app.update.step || release?.button) && (
              <HStack gap={2}>
                {!app.update.step && <Button label="Check for updates" variant="secondary" size="sm" isLoading={checking} onClick={async () => { setChecking(true); await app.check(); setChecking(false) }} />}
                {release?.button && <Button label={release.button} variant="primary" size="sm" onClick={app.install} />}
              </HStack>
            )}
          </VStack>
          <Switch label="Automatic updates" isLabelHidden value={autoUpdate && status?.canUpdate !== false} isDisabled={!status || status.canUpdate === false} onChange={(v) => change('autoUpdate', v, autoUpdate)} />
        </HStack>
      </Card>
      {status?.notify !== undefined && <Card variant="muted" padding={3}>
        <HStack gap={3} vAlign="center" hAlign="between" style={{ width: '100%' }}>
          <VStack gap={1}>
            <Text type="label" weight="semibold">Notifications</Text>
            <Text type="supporting" color="secondary">Your Mac tells you when a task or a Factory run waits for you, stops or finishes. A turn under a minute ends quietly.</Text>
            {failNote('notify')}
          </VStack>
          <Switch label="Notifications" isLabelHidden value={status.notify} onChange={(v) => change('notify', v, status.notify)} />
        </HStack>
      </Card>}
      <Card variant="muted" padding={3}>
        <VStack gap={2}>
          {Object.entries(CEILINGS).map(([key, { label, about, unit }]) => (
            <VStack key={key} gap={1} onBlur={() => saveCeiling(key)}>
              <TextInput label={label} description={about} value={draft[key] ?? (status ? String((status[key] ?? 0) / unit) : '')} isDisabled={!status} onChange={(v) => { setDraft((d) => ({ ...d, [key]: v })); setCeilingNote((n) => ({ ...n, [key]: '' })) }} onEnter={() => saveCeiling(key)} />
              {ceilingNote[key] && <Text type="supporting" color="secondary">{ceilingNote[key]}</Text>}
            </VStack>
          ))}
        </VStack>
      </Card>
      <Card variant="muted" padding={3}>
        <VStack gap={1} onBlur={saveEnv}>
          <TextInput label="More variables for commands" description="Names only, like NODE_ENV. Commands already get PATH, HOME, proxy and certificate variables, JAVA_HOME and CI. A name that looks like a secret is refused." value={envNames ?? (status?.allowEnv ?? []).join(' ')} isDisabled={!status} onChange={(v) => { setEnvNames(v); setEnvNote('') }} onEnter={saveEnv} />
          {envNote && <Text type="supporting" color="secondary">{envNote}</Text>}
        </VStack>
      </Card>
      <Card variant="muted" padding={3}>
        <VStack gap={2}>
          <TextArea label="Pre-prompt" description="Added to the instructions of every task, for every model. Clear it to send nothing." rows={8} htmlMaxLength={8000} value={text} isDisabled={!status} onChange={(v) => { setPre(v); setPreNote('') }} />
          <HStack gap={2} hAlign="end" vAlign="center">
            {preNote && <Text type="supporting" color="secondary">{preNote}</Text>}
            <Button label="Reset to default" variant="ghost" isDisabled={!status || status.prePromptIsDefault} onClick={() => savePre(null)} />
            <Button label="Save" variant="primary" isDisabled={pre === null} onClick={() => savePre(pre)} />
          </HStack>
        </VStack>
      </Card>
      <Text type="supporting" color="secondary">This is a local profile. Cloud sign-in is not part of this app; provider accounts appear under Usage.</Text>
    </VStack>
  )
}

// The settings dialog: a navigation rail of panels and the open panel. Status is loaded when it opens.
function SettingsDialog({ isOpen, onOpenChange, onChanged, link }) {
  const [panel, setPanel] = useState('providers')
  useEffect(() => { if (link) setPanel('cabinet') }, [link])
  const [status, setStatus] = useState(null)
  const [loadError, setLoadError] = useState(false)
  // The providers panel mounts once the status of this opening is here: it starts on the active provider and lists its models.
  const [ready, setReady] = useState(DEMO)
  const load = () => {
    if (DEMO) return
    call(keyFetch, '/api/status')
      .then((r) => { if (r?.ok) { setStatus(r.body); setLoadError(false); setReady(true) } else setLoadError(true) })
      .catch(() => setLoadError(true))
  }
  useEffect(() => { if (isOpen) { setReady(DEMO); load() } }, [isOpen])
  return (
    <Dialog isOpen={isOpen} onOpenChange={onOpenChange} purpose="form" width={860}>
      <DialogHeader title="Settings" onOpenChange={onOpenChange} hasDivider />
      {/* The dialog is at most 75% of the window high and clips what is longer: the panel scrolls under the header (90px with the padding). */}
      <HStack gap={0} style={{ height: 'min(520px, 75dvh - 90px)', maxHeight: 'calc(75dvh - 90px)' }}>
        <VStack gap={0} style={{ width: 200, flexShrink: 0, overflow: 'clip', padding: 8, borderRight: '1px solid var(--color-border)' }}>
          <SideNav aria-label="Settings sections">
            <SideNavSection title="Profile" isHeaderHidden>
              <SideNavItem label="Profile" icon={UserCircleIcon} isSelected={panel === 'profile'} href="#" onClick={(e) => { e.preventDefault(); setPanel('profile') }} />
            </SideNavSection>
            <SideNavSection title="Workspace" isHeaderHidden>
              <SideNavItem label="Providers" icon={PROVIDER_ICON} isSelected={panel === 'providers'} href="#" onClick={(e) => { e.preventDefault(); setPanel('providers') }} />
              <SideNavItem label="Cabinet" icon={PuzzlePieceIcon} isSelected={panel === 'cabinet'} href="#" onClick={(e) => { e.preventDefault(); setPanel('cabinet') }} />
              <SideNavItem label="Usage" icon={ChartBarIcon} isSelected={panel === 'usage'} href="#" onClick={(e) => { e.preventDefault(); setPanel('usage') }} />
            </SideNavSection>
          </SideNav>
        </VStack>
        <VStack gap={3} style={{ flex: 1, minWidth: 0, padding: 16, overflowY: 'auto' }}>
          <Heading level={2}>{panel === 'profile' ? 'Profile' : panel === 'cabinet' ? 'Cabinet' : panel === 'usage' ? 'Usage' : 'Providers'}</Heading>
          {loadError && <Text color="secondary">Could not load settings. Try again.</Text>}
          {/* Both stay mounted, so what is typed in one is still there after a look at the other. */}
          {isOpen && panel === 'usage' && <UsagePage status={status ?? {}} inDialog />}
          <div hidden={panel !== 'profile'}><ProfilePanel status={status} setStatus={setStatus} onChanged={onChanged} /></div>
          <div hidden={panel !== 'cabinet'}><CabinetPanel shown={isOpen && panel === 'cabinet' && (link ?? true)} /></div>
          <div hidden={panel !== 'providers'}>{ready && <ProviderPanel status={status} setStatus={setStatus} onSaved={(close = true) => { load(); onChanged(); if (close) onOpenChange(false) }} />}</div>
        </VStack>
      </HStack>
    </Dialog>
  )
}

export function App() {
  const agent = useAgent()
  const toast = useToast()
  // Every write to the box goes through clampDraft, so nothing the app puts back can grow it past DRAFT_CEILING.
  // Each task keeps its own draft (text and files); New Task has its own slot (attach.ts, issue 271).
  const [drafts, setDrafts] = useState({})
  const draftAt = draftKey(agent.activeId)
  const atNow = useRef(draftAt)
  atNow.current = draftAt
  const value = readDraft(drafts, draftAt).text
  const files = readDraft(drafts, draftAt).files
  const setValue = useCallback((next, at = atNow.current) => setDrafts((all) => writeDraft(all, at, { text: clampDraft(typeof next === 'function' ? next(readDraft(all, at).text) : next) })), [])
  const setFiles = useCallback((next, at = atNow.current) => setDrafts((all) => writeDraft(all, at, { files: typeof next === 'function' ? next(readDraft(all, at).files) : next })), [])
  // Drafts are also kept on the server (/api/drafts), so they survive a reload and an app restart. Pictures are not kept.
  const synced = useRef(false)
  useEffect(() => {
    let live = true
    keyFetch('/api/drafts').then((r) => (r.ok ? r.json() : null)).then((body) => {
      if (!live) return
      const stored = body?.drafts ?? {}
      synced.current = true
      known.current = stored
      setDrafts((all) => withStored(all, stored))
    }).catch(() => {})
    return () => { live = false }
  }, [])
  const known = useRef({})
  const draftsNow = useRef(drafts)
  draftsNow.current = drafts
  // Counts drafts the server could not be given, so that they are tried again.
  const [unsaved, setUnsaved] = useState(0)
  const saveDrafts = useCallback((leaving = false) => {
    if (!synced.current) return
    for (const [id, next] of draftChanges(draftsToStore(draftsNow.current), known.current)) {
      const was = known.current[id]
      known.current = { ...known.current, [id]: next }
      const failed = () => {
        if (known.current[id] !== next) return // a newer text is on its way or in
        known.current = { ...known.current, [id]: was }
        setUnsaved((n) => n + 1)
      }
      // `keepalive` lets the request outlive the page.
      keyFetch('/api/drafts', { method: 'PUT', keepalive: leaving, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: id, ...next }) }).then((r) => { if (r.status >= 500) failed() }, failed)
    }
  }, [])
  useEffect(() => {
    const timer = setTimeout(saveDrafts, 400)
    return () => clearTimeout(timer)
  }, [drafts])
  useEffect(() => {
    if (!unsaved) return
    const timer = setTimeout(saveDrafts, 3000)
    return () => clearTimeout(timer)
  }, [unsaved])
  // What was typed just before a reload or a quit does not wait for the pause above.
  useEffect(() => {
    const leave = () => saveDrafts(true)
    window.addEventListener('pagehide', leave)
    return () => window.removeEventListener('pagehide', leave)
  }, [])
  const [skillsOpen, setSkillsOpen] = useState(false)
  const [keyOpen, setKeyOpen] = useState(false)
  const [cabinetLink, setCabinetLink] = useState(null)
  useEffect(() => { if (!DEMO && agent.status.hasKey === false) setKeyOpen(true) }, [agent.status.hasKey])
  const [previewOpen, setPreviewOpen] = useState(() => panelStartsOpen(window.innerWidth))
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
  const [renaming, setRenaming] = useState(null)
  // Scheduled routines (ADR-144): the page that replaces the thread, the draft being converted, and the repeat hint.
  const [page, setPage] = useState(null)
  const babysit = useBabysit(agent, page === 'scheduled')
  // A file can be set aside while the app runs: a page asks again when it opens.
  useEffect(() => { if (page) agent.refreshStatus() }, [page])
  const limits = useLimits()
  const factory = useFactory(agent.activeId, agent.select, agent.defaultMode)
  const ask = useAsk(agent, !!factory.run)
  const fit = useTopbarFit(page)
  const reportBug = () => window.open('https://github.com/flisk-sh/code/issues/new?labels=bug&title=' + encodeURIComponent('Bug: '), '_blank', 'noopener')
  const [converting, setConverting] = useState(null)
  const routines = useRoutines()
  const repeat = useRepeat(agent.rawTasks, routines.routines, routines.dismissed)
  useEffect(() => { if (agent.activeId) setPage(null) }, [agent.activeId])
  // The dialog opens with the first real message of the task, read from its transcript (attachments cut off).
  const convert = async (task) => {
    const raw = agent.rawTasks.find((t) => String(t.id) === String(task.id)) ?? task
    setConverting(await draftFor(raw))
  }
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
    panel.show(id)
  }
  // A link in a reply to a file or a heading stays in the app. Followed by the browser it would leave this page.
  const followLink = (e) => {
    const a = e.target.closest?.('.astryx-markdown a[href]')
    const to = a && localLink(a.getAttribute('href'), [...(agent.changes?.files ?? []), ...(agent.git?.rows ?? [])].map((f) => f.path))
    if (!to) return
    e.preventDefault()
    if (to.path) openPanel('files', to.path)
    else a.closest('.astryx-markdown').querySelector(`[id="${CSS.escape(to.id)}"]`)?.scrollIntoView({ block: 'start' })
  }
  const hidePanel = () => {
    setPreviewOpen(false)
    setWide(false)
  }
  // An expanded panel covers the thread, and so does any panel in a narrow window: showing something there brings it back first.
  const showInThread = (key) => {
    if (panelStartsOpen(window.innerWidth)) setWide(false)
    else hidePanel()
    reveal(key)
  }
  useHotkeys(Object.entries(TAB_META).filter(([, t]) => t.keys).map(([id, t]) => ({ keys: t.keys, allowInInputs: true, onPress: () => { setPage(null); openPanel(id) } })))
  useOfferParallel(agent, panel.add)
  // The shell lives in its own origin's frame (ADR-127). It stays mounted across tabs once opened, so it keeps running.
  const shell = useRef(null)
  const pending = useRef(null)
  // The folder this task works in: a line typed for it must not run in another checkout.
  const folder = agent.active?.dir
  const [shellUsed, setShellUsed] = useState(false)
  useEffect(() => { if (view === 'terminal') setShellUsed(true) }, [view])
  const post = (message) => shell.current?.contentWindow?.postMessage(message, agent.status.terminal)
  // `from` comes back with the result, so the result goes to the draft of the task that pasted the command.
  const paste = (text) => {
    if (agent.active?.worktree?.missing) return toast({ body: "Not pasted: this task's worktree folder is gone, so the command would run in another checkout.", type: 'error', uniqueID: 'terminal' })
    const message = { type: 'terminal-paste', text, folder, from: draftAt }
    if (shell.current?.dataset.ready) post(message)
    else pending.current = message
    openPanel('terminal')
  }
  const tellFolder = useRef(null)
  tellFolder.current = () => { if (shell.current?.dataset.ready) post({ type: 'terminal-folder', folder }) }
  useEffect(() => tellFolder.current(), [folder])
  const taskThere = useRef(null)
  taskThere.current = (at) => at === draftKey(null) || agent.rawTasks.some((t) => draftKey(t.id) === at)
  useEffect(() => {
    const onReady = (e) => {
      if (e.origin !== agent.status.terminal || e.source !== shell.current?.contentWindow) return
      // A finished command comes back as a draft. Nothing reaches the model until the person sends it.
      if (e.data?.type === 'terminal-result') {
        const at = String(e.data.from)
        if (!taskThere.current(at)) return toast({ body: 'The task that pasted this command is gone, so its output was not kept.', uniqueID: 'terminal' })
        return setValue((v) => mergeDraft(v, `I ran \`${String(e.data.command)}\` in the terminal. Output:\n\n\`\`\`\n${String(e.data.output) || '(no output)'}\n\`\`\``), at)
      }
      if (e.data?.type !== 'terminal-ready') return
      shell.current.dataset.ready = '1'
      if (pending.current) post(pending.current)
      else tellFolder.current()
      pending.current = null
    }
    window.addEventListener('message', onReady)
    return () => window.removeEventListener('message', onReady)
  }, [agent.status.terminal])
  const resize = useResizable({ defaultSize: Math.max(262, Math.min(380, Math.round(window.innerWidth * 0.3))), minSize: 240, maxSize: 760, autoSaveId: 'flisk-preview-8' })
  const confirm = useImperativeAlertDialog()
  agent.onUndo = async (scope) => {
    const ask = await agent.askUndo(scope, agent.active?.title || 'this task')
    if (!ask) return
    confirm.show({
      title: ask.title,
      description: ask.lines.map((line, i) => <span key={i} className="fl-ask-line">{line}</span>),
      actionLabel: ask.nothing ? 'OK' : 'Undo',
      onAction: () => {
        confirm.hide()
        if (!ask.nothing) void agent.undoNow(ask.id, ask.scope)
      },
    })
  }
  // The thread shows why an action on a task failed. A page in its place (Usage, Scheduled) does not, so a toast says it.
  const sayFailed = (failed) => { if (failed && page) toast({ body: failed, type: 'error', uniqueID: 'task' }) }
  const [showCurrent, setShowCurrent] = useState(0)
  const updateTask = async (id, patch) => sayFailed(await agent.update(id, patch))
  const removeTasks = async (ids, force) => {
    const { held, failed } = await agent.remove(ids, force)
    sayFailed(failed)
    return held
  }
  const deleteTasks = (all) => {
    // The server refuses these until they are archived (ADR-162), so the dialog does not offer to delete them.
    const kept = all.filter((t) => keepsWorktree(t.id, agent.rawTasks))
    const list = all.filter((t) => !kept.includes(t))
    if (list.length === 0) {
      return confirm.show({
        title: kept.length > 1 ? `Archive ${kept.length} tasks first?` : `Archive "${kept[0].title}" first?`,
        description: `${kept.length > 1 ? `${kept.map((t) => t.title).join(', ')}. ` : ''}A task that is not archived keeps its worktree, so no work is lost. Archive it now, then delete it from the archived tasks.`,
        actionLabel: 'Archive',
        onAction: async () => {
          confirm.hide()
          for (const t of kept) await updateTask(t.id, { archived: true })
        },
      })
    }
    confirm.show({
      title: list.length > 1 ? `Delete ${list.length} tasks?` : `Delete "${list[0].title}"?`,
      description: `${list.length > 1 ? `${list.map((t) => t.title).join(', ')}. ` : ''}The conversation is removed for good and its changes can no longer be undone here. ${list.flatMap((t) => { const w = agent.rawTasks.find((x) => String(x.id) === t.id)?.worktree; return w && !w.shared ? [`Its worktree ${w.name} is removed with it; branch ${w.branch} stays in the repository. `] : [] }).join('')}Your other files stay as they are.${kept.length ? ` Not deleted, because a task keeps its worktree until it is archived: ${kept.map((t) => t.title).join(', ')}.` : ''}`,
      actionLabel: 'Delete',
      onAction: async () => {
        confirm.hide()
        // A worktree with uncommitted files is kept until the person says to remove it anyway.
        const held = await removeTasks(list.map((t) => t.id))
        if (held.length) confirm.show({ title: 'This work is only on this computer', description: held.map((h) => h.message).join(' '), actionLabel: 'Delete anyway', onAction: () => { confirm.hide(); void removeTasks(held.map((h) => h.id), true) } })
      },
    })
  }
  const deleteRoutine = (r) =>
    confirm.show({
      title: `Delete "${r.name}"?`,
      description: 'The routine stops running. Tasks it already made stay in your list.',
      actionLabel: 'Delete',
      onAction: async () => {
        confirm.hide()
        const failed = await routines.remove(r.id)
        if (failed) toast({ body: failed, uniqueID: 'routine' })
      },
    })
  // After the next paint: the box may only now be coming back in place of a page.
  // New Task is a page, not a dialog: no task is open, and the composer under the landing starts one.
  const newTask = () => {
    setWide(false)
    setPage(null)
    agent.select(null)
    focusBox()
  }
  useEffect(() => wireZoom(document), [])
  // A flisk-code:// link (mac/FliskCode.swift) opens New Task with its text in the box. Nothing is sent.
  const openLink = useRef(null)
  openLink.current = (raw) => {
    const text = fromLink(raw)
    if (!text) return
    newTask()
    // What is already in the box stays; the link's text goes under it.
    setValue((v) => (v.trim() ? `${v.trimEnd()}\n\n${text}` : text), draftKey(null))
  }
  useEffect(() => {
    window.fliskPrefill = (text) => openLink.current(text)
    // flisk-code://cabinet?add=<ids>: the servers are put in the cabinet, off, and the page is opened. Nothing is turned on.
    window.fliskCabinet = async (raw) => {
      const ids = linkIds(raw)
      if (!ids.length) return
      const { error } = await cabinetCall({ action: 'add', ids, link: true })
      if (error) toast({ body: error, uniqueID: 'cabinet' })
      setCabinetLink({})
      setKeyOpen(true)
    }
    window.webkit?.messageHandlers?.prefillReady?.postMessage(true)
    return () => { delete window.fliskPrefill; delete window.fliskCabinet }
  }, [])
  useEffect(() => {
    const onKey = (e) => {
      // Esc stops the running turn, but not while typing; a run that changed files asks first.
      const act = escAction(e, { canStop: !agent.lost && agent.active?.canStop, changed: agent.changes && !agent.changes.empty, menuOpen: overlayOpen(document) })
      if (act) {
        e.preventDefault()
        if (act === 'stop') agent.stop()
        else confirm.show({ title: 'Stop this task?', description: 'It already changed files. They stay as they are; Undo is still there afterwards.', actionLabel: 'Stop', onAction: () => { confirm.hide(); agent.stop() } })
        return
      }
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return
      const key = shortcutKey(e)
      if (key === 'n') {
        e.preventDefault()
        newTask()
      } else if (key !== e.key.toLowerCase()) {
        // useHotkeys reads the typed letter only, so a panel shortcut from another alphabet is matched here.
        const tab = Object.keys(TAB_META).find((id) => TAB_META[id].keys === `mod+${e.shiftKey ? 'shift+' : ''}${key}`)
        if (!tab) return
        e.preventDefault()
        setPage(null)
        openPanel(tab)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [agent.select, agent.stop, agent.active?.canStop, agent.lost, agent.changes])

  // Only a task with a worktree has a folder of its own to open.
  const ownFolder = agent.active?.worktree && !agent.active.worktree.missing ? agent.openFolder : null
  return (
    <Card variant="transparent" padding={0} className="fl-window"><AppShell contentPadding={0} sideNav={<Rail onChooseFolder={chooseFolder} agent={agent} planning={planningRow(factory.pending)} needs={factory.needs} handleRef={railRef} onNewTask={newTask} onOpenKey={() => setKeyOpen(true)} onSkills={() => { const to = skillsClick(page); setPage(to.page); setSkillsOpen(to.skillsOpen); focusBox() }} onScheduled={() => { setPage('scheduled'); routines.load() }} onUsage={() => setPage('usage')} usagePage={page === 'usage'} onLeavePage={() => setPage(null)} onConvert={convert} scheduled={page === 'scheduled'} routineCount={routines.routines.length} onRename={(task) => !agent.demo && setRenaming(task)} onUpdate={updateTask} onDelete={deleteTasks} showCurrent={showCurrent} />}>
      {page === 'usage' ? <UsagePage status={agent.status} /> : page === 'scheduled' ? <ScheduledPage status={agent.status} routines={routines} babysit={babysit} tasks={agent.rawTasks} onOpen={(id) => { setPage(null); agent.select(id) }} onNew={() => setConverting({ name: '', prompt: '' })} onEdit={setConverting} onDelete={deleteRoutine} /> : null}
      {/* Behind a page the thread stays mounted once the shell was opened: its frame leaving the page would end the shell. */}
      {(!page || shellUsed) && (
      <HStack key="main" onClick={followLink} className={wide && previewOpen ? 'fl-main is-wide' : 'fl-main'} style={{ minWidth: 0, height: '100%', ...(page ? { display: 'none' } : {}) }}>
        <VStack className="fl-chat" style={{ flex: 1, minWidth: 0, height: '100%' }}>
        <Announcer agent={agent} />
        <Toolbar
          label="Task"
          dividers={['bottom']}
          startContent={
            <HStack gap={2} vAlign="center" className="fl-topleft">
              <Text as="h1" type="label" weight="semibold" className="fl-title" title={unmarked(agent.active?.title) || undefined}>{agent.active ? readableTitle(agent.active.title) || 'Untitled task' : 'No task selected'}</Text>
              {/* In the header and not in the list: there every icon takes room from the task names. */}
              {byFactory(agent.active) && <span className="fl-task-mark" role="img" aria-label="Made by Factory" title="A Factory run made this task and runs it"><Icon icon={WrenchScrewdriverIcon} size="sm" /></span>}
              {agent.active && <DropdownMenu
                button={{ label: 'Task actions', variant: 'ghost', size: 'sm', isIconOnly: true, icon: <Icon icon={ChevronDownIcon} size="sm" /> }}
                items={[
                  { label: 'Rename', isDisabled: agent.demo, onClick: () => setRenaming(agent.active) },
                  { label: 'Convert to Scheduled', isDisabled: agent.demo, onClick: () => convert(agent.active) },
                  { label: agent.active?.archived ? 'Unarchive' : 'Archive', isDisabled: agent.demo, onClick: () => { if (agent.active.archived) setShowCurrent((n) => n + 1); void updateTask(agent.activeId, { archived: !agent.active.archived }) } },
                  { label: agent.active?.pinned ? 'Unpin' : 'Pin', isDisabled: agent.demo, onClick: () => updateTask(agent.activeId, { pinned: !agent.active.pinned }) },
                  { label: 'Delete', isDisabled: agent.demo, onClick: () => deleteTasks([{ ...agent.active, id: agent.activeId }]) },
                ]}
              />}
              {/* A folder that is gone needs no chip of its own: the branch chip says so. */}
              {fit < 3 && !agent.active?.worktree?.missing && <FolderChip agent={agent} project={agent.demo ? 'gomoku-ai' : agent.status.project} />}
              {!agent.lost && agent.active?.canStop && <Tooltip content="Stop this task (Esc)"><Button label="Stop" variant="ghost" size="sm" isIconOnly className="s20-topbar-stop" icon={<Icon icon={StopCircleIcon} size="sm" />} onClick={agent.stop} /></Tooltip>}
              {!agent.lost && !agent.active?.canStop && agent.active?.cancelled && <Badge label="Cancelled" />}
              {agent.active?.worktreeError && <Tooltip content={`No worktree: this task edits the shared folder${agent.branch ? ` (${agent.branch})` : ''}. ${agent.active.worktreeError}`}><Badge variant="warning" className="fl-shared" label="Shared folder" /></Tooltip>}
              {fit < 4 && <BranchChip agent={agent} />}
              {fit > 0 && <MoreMenu size="sm" label="More" items={topbarItems(fit, { report: reportBug, folder: folderLabel(agent, agent.demo ? 'gomoku-ai' : agent.status.project), openFolder: ownFolder, branch: branchLabel(agent) })} />}
            </HStack>
          }
          endContent={
            <HStack gap={1} vAlign="center">
              <Pinned rows={agent.rows} onShow={showInThread} />
              {fit < 2 && ownFolder && <Tooltip content="Open this task's folder"><Button label="Open this task's folder" variant="ghost" size="sm" isIconOnly icon={<Icon icon={FolderOpenIcon} size="sm" />} onClick={agent.openFolder} /></Tooltip>}
              {fit < 1 && <Button label="Report a bug" className="fl-textbtn" variant="ghost" size="sm" icon={<Icon icon={BugAntIcon} size="sm" />} onClick={reportBug} />}
              <EnvironmentPopover agent={agent} />
              {!previewOpen && <Button label="Show panel" className="fl-panel-toggle" variant="ghost" size="sm" isIconOnly icon={<Icon icon={PanelIcon} size="sm" />} onClick={() => setPreviewOpen(true)} />}
            </HStack>
          }
        />
          {agent.activeId && <Find taskId={agent.activeId} />}
          <ChatLayout density="spacious" style={{ flex: 1, minHeight: 0 }} composer={<><AppUpdate /><SetAside status={agent.status} onPicked={agent.refreshStatus} /><AutopilotKept status={agent.status} onChanged={agent.refreshStatus} />{agent.active?.tokenWarning && <Banner status="warning" title="High token use" description={agent.active.tokenWarning} />}<LimitsBanner limits={limits} busy={!agent.lost && agent.active?.state === 'running'} /><BabysitPanel babysit={babysit} /><ProposedGoal factory={factory} /><QuestionCard factory={factory.card ? factory : ask} value={value} onType={() => document.querySelector(COMPOSER_BOX)?.focus()} onSent={() => setValue('')} /><Composer agent={agent} babysit={babysit} factory={factory} value={value} setValue={setValue} textOf={(at) => readDraft(drafts, at).text} files={files} setFiles={setFiles} lostImages={readDraft(drafts, draftAt).lost ?? 0} onOpenSettings={() => setKeyOpen(true)} skillsOpen={skillsOpen} setSkillsOpen={setSkillsOpen} limits={limits} onUsage={() => setPage('usage')} /></>}>
            {agent.activeId ? <Thread agent={factoryRows(agent, factory.run)} onOpen={openPanel} onPaste={agent.status.terminal ? paste : undefined} /> : <Landing onPick={(prompt) => { setValue((v) => withSuggestion(v, prompt, SUGGESTIONS.map((s) => s.prompt))); focusBox() }} />}
            {!agent.demo && <div className="s20-hint-row"><RepeatHint repeat={repeat && similar(repeat.key, normalizePrompt(stripAttachments(agent.goal?.text))) ? repeat : null} idle={hintIdle(agent)} onConvert={(x) => setConverting({ name: x.prompt.slice(0, 60), prompt: x.prompt })} onNever={async (x) => { const failed = await routines.dismiss(x.key); if (failed) toast({ body: failed, uniqueID: 'routine' }) }} /></div>}
          </ChatLayout>
        </VStack>
        {(previewOpen || shellUsed) && (
          <>
            {previewOpen && <ResizeHandle direction="horizontal" resizable={resize.props} isReversed hasDivider label="Resize panel" />}
            {/* A hidden panel stays mounted once the shell was opened, so the shell keeps running. */}
            <Section variant="transparent" padding={0} className={previewOpen ? 'fl-preview' : 'fl-preview is-hidden'} width={wide ? '100%' : resize.size}>
              <VStack style={{ height: '100%' }}>
                <PanelBar panel={panel} running={agent.parallel.running.length} wide={wide} onOpen={openPanel} onHide={hidePanel} onExpand={() => setWide((w) => !w)} />
                {agent.status.terminal && shellUsed && <iframe ref={shell} title="Your terminal" src={agent.status.terminal} className="fl-shell" hidden={view !== 'terminal'} />}
                <Preview
                  agent={agent}
                  factory={factory}
                  view={view}
                  focus={focus}
                  sub={sub}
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
      )}
      {confirm.element}
      <ScheduleDialog
        draft={converting}
        onClose={() => setConverting(null)}
        onSave={async (r) => {
          const id = converting?.id
          const failed = await (id ? routines.update(id, r) : routines.create(r))
          if (!failed) { setPage('scheduled'); toast({ body: id ? 'Routine saved.' : 'Routine created.', uniqueID: 'routine' }) }
          return failed
        }}
      />
      <RenameDialog onUpdate={updateTask} task={renaming} onClose={() => setRenaming(null)} />
      <SettingsDialog isOpen={keyOpen} onOpenChange={setKeyOpen} onChanged={agent.refreshStatus} link={cabinetLink} />
    </AppShell></Card>
  )
}
