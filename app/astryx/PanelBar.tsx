// @ts-nocheck
// The right panel's tabs. Each one opens, closes and reopens, and the set is kept for the next visit.
import { useEffect, useRef, useState } from 'react'
import { Badge } from '@astryxdesign/core/Badge'
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu'
import { Icon } from '@astryxdesign/core/Icon'
import { IconButton } from '@astryxdesign/core/IconButton'
import { Kbd } from '@astryxdesign/core/Kbd'
import { Section } from '@astryxdesign/core/Section'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { Tab, TabList } from '@astryxdesign/core/TabList'
import { useContainerReveal } from '@astryxdesign/core/hooks'
import { mergeProps } from '@astryxdesign/core/utils'
import {
  ArrowsPointingInIcon,
  ArrowsPointingOutIcon,
  ChatBubbleLeftEllipsisIcon,
  CheckIcon,
  ChevronDownIcon,
  CodeBracketSquareIcon,
  CommandLineIcon,
  ComputerDesktopIcon,
  CpuChipIcon,
  DocumentTextIcon,
  FolderIcon,
  GlobeAltIcon,
  ListBulletIcon,
  PlusIcon,
  RectangleStackIcon,
  ViewColumnsIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline'

export const TAB_META = {
  details: { label: 'Details', icon: ListBulletIcon },
  parallel: { label: 'Background tasks', icon: RectangleStackIcon },
  changes: { label: 'Changes', icon: CodeBracketSquareIcon, keys: 'mod+shift+d' },
  preview: { label: 'Document', icon: DocumentTextIcon },
  files: { label: 'Files', icon: FolderIcon, keys: 'mod+shift+f' },
  terminal: { label: 'Terminal', icon: CommandLineIcon, keys: 'mod+j' },
  browser: { label: 'Browser', icon: GlobeAltIcon },
  agent: { label: 'Agent', icon: CpuChipIcon },
}
// "Agent" is not offered here: it shows the one agent a person picked.
const NEW_TABS = ['parallel', 'changes', 'terminal', 'files', 'browser', 'preview', 'details']
const DEFAULT_TABS = ['details', 'parallel', 'changes']
const KEPT = 'flisk-panel'
const DEFAULTS = { tabs: DEFAULT_TABS, view: DEFAULT_TABS[0] }

function kept() {
  try {
    const { tabs, view } = JSON.parse(localStorage.getItem(KEPT))
    const known = [...new Set(tabs)].filter((t) => Object.hasOwn(TAB_META, t))
    if (known.length) return { tabs: known, view: known.includes(view) ? view : known[0] }
  } catch {
    /* nothing kept yet */
  }
  return DEFAULTS
}

export function usePanelTabs() {
  const [state, set] = useState(kept)
  useEffect(() => {
    try {
      localStorage.setItem(KEPT, JSON.stringify(state))
    } catch {
      /* the choice lasts until the page closes */
    }
  }, [state])
  return {
    ...state,
    add: (id) => set((s) => (s.tabs.includes(id) ? s : { ...s, tabs: [...s.tabs, id] })),
    show: (id) => set((s) => ({ tabs: s.tabs.includes(id) ? s.tabs : [...s.tabs, id], view: id })),
    closeOthers: () => set((s) => ({ tabs: [s.view], view: s.view })),
    // True when that was the last tab: the tabs start over and the caller hides the panel.
    close: (id) => {
      const next = state.tabs.filter((t) => t !== id)
      const view = state.view === id ? next[Math.min(state.tabs.indexOf(id), next.length - 1)] : state.view
      set(next.length ? { tabs: next, view } : DEFAULTS)
      return next.length === 0
    },
  }
}

// The scrolling body of a tab.
export const Pane = ({ children }) => (
  <Section variant="transparent" padding={3} className="fl-pane">
    <VStack gap={3}>{children}</VStack>
  </Section>
)

// One tab and its own close button, which shows on hover or keyboard focus. A tab is a button, so the X sits beside it.
// Delete on a tab closes it too.
function PanelTab({ id, selected, count, onClose }) {
  const { getContainerProps, getContentRevealProps } = useContainerReveal()
  const { label, icon } = TAB_META[id]
  return (
    <span role="presentation" {...mergeProps(getContainerProps(), { className: selected ? 'fl-tabwrap is-on' : 'fl-tabwrap' })} title={label} onKeyDown={(e) => e.key === 'Delete' && onClose()}>
      <Tab
        value={id}
        label={count ? `${label}, ${count} running` : label}
        isLabelHidden
        icon={<Icon icon={icon} size="sm" />}
        endContent={<><span className="fl-tablabel">{label}</span>{count > 0 && <Badge label={String(count)} />}</>}
      />
      <span {...mergeProps(getContentRevealProps({ isLayoutPreserved: true }), { className: 'fl-tabx' })}>
        <IconButton label={`Close ${label}`} variant="ghost" size="sm" tabIndex={selected ? 0 : -1} icon={<Icon icon={XMarkIcon} size="xsm" />} onClick={onClose} />
      </span>
    </span>
  )
}

const menuButton = (label, icon) => ({ label, variant: 'ghost', size: 'sm', isIconOnly: true, icon: <Icon icon={icon} size="sm" /> })

export function PanelBar({ panel, running, wide, onOpen, onHide, onExpand }) {
  const { tabs, view } = panel
  // Closing takes away what had the focus, so it goes to the tab now shown and the keyboard keeps its place.
  const bar = useRef(null)
  const refocus = useRef(false)
  const close = (id) => {
    refocus.current = bar.current?.contains(document.activeElement) === true
    if (panel.close(id)) onHide()
  }
  useEffect(() => {
    if (refocus.current) bar.current?.querySelector(`[data-tab-value="${view}"]`)?.focus()
    refocus.current = false
  }, [tabs])
  // Not a Toolbar: that is one Tab stop for everything in it, and the arrows here stay on the tabs.
  return (
    <div ref={bar} className="fl-panelbar">
      <TabList size="sm" value={view} onChange={panel.show} aria-label="Panel tabs" overflow="visible">
        {tabs.map((id) => <PanelTab key={id} id={id} selected={id === view} count={id === 'parallel' ? running : 0} onClose={() => close(id)} />)}
      </TabList>
      <HStack gap={1} vAlign="center" className="fl-panelbuttons">
        <DropdownMenu
          menuMaxHeight={460}
          button={menuButton('Open tabs', ChevronDownIcon)}
          items={[
            { type: 'section', title: 'Open tabs', items: tabs.map((id) => ({ label: TAB_META[id].label, icon: TAB_META[id].icon, endContent: id === view ? <Icon icon={CheckIcon} size="sm" label="Shown" /> : undefined, onClick: () => panel.show(id) })) },
            { type: 'divider' },
            { label: 'Close current tab', onClick: () => close(view) },
            { label: 'Close other tabs', isDisabled: tabs.length < 2, onClick: panel.closeOthers },
          ]}
        />
        <DropdownMenu
          menuMaxHeight={460}
          button={menuButton('New tab', PlusIcon)}
          items={[
            ...NEW_TABS.map((id) => ({ label: TAB_META[id].label, icon: TAB_META[id].icon, endContent: TAB_META[id].keys ? <Kbd keys={TAB_META[id].keys} /> : undefined, onClick: () => onOpen(id) })),
            { type: 'divider' },
            { label: 'New side chat', icon: ChatBubbleLeftEllipsisIcon, isDisabled: true },
            { label: 'iOS Simulator', icon: ComputerDesktopIcon, isDisabled: true },
          ]}
        />
        <IconButton label="Expand panel" aria-pressed={wide} variant={wide ? 'secondary' : 'ghost'} size="sm" icon={<Icon icon={wide ? ArrowsPointingInIcon : ArrowsPointingOutIcon} size="sm" />} onClick={onExpand} />
        <IconButton label="Hide panel" variant="ghost" size="sm" icon={<Icon icon={ViewColumnsIcon} size="sm" />} onClick={onHide} />
      </HStack>
    </div>
  )
}
