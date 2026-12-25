// @ts-nocheck
// The "Changes" tab: everything the branch changed against its base (GET /api/changes), one file at a time. DiffView
// also draws a task's own diff in the thread and in Files.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { CodeBlock } from '@astryxdesign/core/CodeBlock'
import { Collapsible } from '@astryxdesign/core/Collapsible'
import { EmptyState } from '@astryxdesign/core/EmptyState'
import { Icon } from '@astryxdesign/core/Icon'
import { Spinner } from '@astryxdesign/core/Spinner'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { Text } from '@astryxdesign/core/Text'
import { TextInput } from '@astryxdesign/core/TextInput'
import { CodeBracketSquareIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline'
import { describeError } from '../web/dom.js'
import { friendlyGitError } from '../web/git-panel-view.js'
import { diffSegments, langOf, plural } from '../web/model.js'
import { Pane } from './PanelBar'

const MAX_LINES = 1500
const quiet = (text) => <Text type="supporting" color="secondary">{text}</Text>

// A unified diff as pieces that keep the file's own line numbers: a thin row for each hunk header, then the lines.
export function DiffView({ diff, path }) {
  const [all, setAll] = useState(false)
  const segments = useMemo(() => diffSegments(diff), [diff])
  const total = segments.reduce((n, s) => n + (s.lines?.length ?? 0), 0)
  const shown = []
  let room = all ? Infinity : MAX_LINES
  for (const s of segments) {
    if (room <= 0) break
    shown.push(s.lines ? { ...s, lines: s.lines.slice(0, room) } : s)
    room -= s.lines?.length ?? 0
  }
  if (!segments.length) return quiet('No text changes to show.')
  return (
    <div className="fl-diff">
      {shown.map((s, i) =>
        s.note ? <Text key={i} as="p" type="supporting" color="secondary">{s.note}</Text>
        : s.gap ? <div key={i} className="fl-gap">{s.gap}</div>
        : <CodeBlock key={i} code={s.lines.join('\n')} language={langOf(path)} startLineNumber={s.start} isDiff hasLineNumbers isWrapped container="section" size="sm" width="100%" hasCopyButton={false} hasLanguageLabel={false} />,
      )}
      {total > MAX_LINES && !all && <Button label={`Show all ${total} lines`} variant="ghost" size="sm" onClick={() => setAll(true)} />}
    </div>
  )
}

// Fetched when the file is first opened, and again after the list was reloaded. The old text stays until the new one is in.
function FileDiff({ agent, path, generation }) {
  const [got, setGot] = useState(null)
  useEffect(() => {
    let off = false
    agent.branchDiff(path).then(
      (r) => !off && setGot(r),
      (err) => !off && setGot({ note: err?.status === 404 ? 'No longer in the change list. Press Refresh.' : 'Could not load the changes.' }),
    )
    return () => {
      off = true
    }
  }, [path, generation])
  if (!got) return <Spinner size="sm" label="Loading changes" />
  return got.diff === undefined ? quiet(got.note || 'No text changes to show.') : <VStack gap={1} hAlign="stretch">{got.note ? quiet(got.note) : null}<DiffView diff={got.diff} path={path} /></VStack>
}

function ChangedFile({ agent, file, isOpen, onOpenChange, generation }) {
  // A diff is only asked for once the file was opened.
  const seen = useRef(false)
  seen.current ||= isOpen
  const cut = file.path.lastIndexOf('/') + 1
  return (
    <Collapsible className="fl-step" isOpen={isOpen} onOpenChange={onOpenChange} trigger={
      <span className="fl-line" title={file.from ? `${file.from} → ${file.path}` : file.path}>
        <b className="fl-name">{file.from ? `${file.from.slice(0, cut) === file.path.slice(0, cut) ? file.from.slice(cut) : file.from} → ` : ''}{file.path.slice(cut)}</b>
        <span className="fl-line-text">{file.path.slice(0, cut)}</span>
        <span className="fl-took">
          {file.status}
          {file.binary ? ' · binary' : null}
          {file.added > 0 && <span className="fl-pos"> +{file.added}</span>}
          {file.deleted > 0 && <span className="fl-neg"> −{file.deleted}</span>}
        </span>
      </span>
    }>
      {seen.current ? <FileDiff agent={agent} path={file.path} generation={generation} /> : null}
    </Collapsible>
  )
}

// The failure pane: plain words and one line on what to do, never the raw git text. Wraps in a narrow panel.
export function ChangesFailure({ reason, request, actions }) {
  const { error, hint } = friendlyGitError(reason, request ? 'request' : 'git')
  return (
    <Pane>
      <EmptyState isCompact icon={<Icon icon={CodeBracketSquareIcon} size="md" />} title={<span className="fl-wrap">{error}</span>} description={hint ? <span className="fl-wrap">{hint}</span> : undefined} actions={actions} />
    </Pane>
  )
}

// `open` and `filter` belong to the app, so they are still there after a look at another tab.
export function ChangesView({ agent, open, setOpen, filter, setFilter, asked, setAsked }) {
  const [list, setList] = useState(null)
  const [generation, setGeneration] = useState(0)
  const latest = useRef(0)
  const load = useCallback(() => {
    const mine = ++latest.current
    agent.branchChanges().then(
      (r) => {
        if (mine !== latest.current) return
        setList(r)
        setGeneration((g) => g + 1)
      },
      (err) => mine === latest.current && setList({ ok: false, request: true, reason: describeError(err) }),
    )
  }, [])
  // Again when a turn starts or ends and when the thread's own change count moves. No timer.
  useEffect(load, [agent.active?.working, agent.changes?.stat, agent.changes?.files.length])
  // A file or folder asked for from elsewhere narrows the list only when the list holds it. A filter that matches
  // nothing would stay, and leave this tab looking empty.
  const holds = (path) => list?.ok && list.files.some((f) => (path.endsWith('/') ? f.path.startsWith(path) : f.path === path))
  useEffect(() => {
    if (!asked || !holds(asked)) return
    setFilter(asked)
    if (!asked.endsWith('/')) setOpen((o) => ({ ...o, [asked]: true }))
    setAsked('')
  }, [asked, list])
  // What was not found is said once, until the person looks at something else.
  useEffect(() => () => setAsked(''), [])
  const refresh = <Button label="Refresh" variant="ghost" size="sm" onClick={load} />
  if (!list) return <Pane><Spinner size="sm" label="Loading changes" /></Pane>
  if (!list.ok) return <ChangesFailure reason={list.reason} request={list.request === true} actions={refresh} />
  const needle = filter.trim().toLowerCase()
  const files = list.files.filter((f) => f.path.toLowerCase().includes(needle))
  return (
    <Pane>
      <HStack gap={2} vAlign="center" hAlign="between">
        <Text type="label" weight="semibold" maxLines={1}>{list.base} → {list.branch ?? 'detached HEAD'}</Text>
        <HStack gap={2} vAlign="center">
          <Text type="supporting" className="fl-pos">+{list.totals.added}</Text>
          <Text type="supporting" className="fl-neg">−{list.totals.deleted}</Text>
          {refresh}
        </HStack>
      </HStack>
      {list.note ? quiet(list.note) : null}
      {asked && !holds(asked) && quiet(`${asked} is not in this list: it is the same as in ${list.base}, or has a name that is never shown.`)}
      {list.files.length === 0 ? (
        <EmptyState isCompact icon={<Icon icon={CodeBracketSquareIcon} size="md" />} title={list.hidden ? 'No changes to show' : list.base === 'HEAD' ? 'Nothing uncommitted' : `No changes against ${list.base}`} />
      ) : (
        <>
          <TextInput label="Filter by file name" isLabelHidden size="sm" value={filter} onChange={setFilter} placeholder="Filter by file name" startIcon={MagnifyingGlassIcon} hasClear />
          {!files.length && quiet('No file name matches.')}
          <VStack gap={0} hAlign="stretch">
            {files.map((f) => <ChangedFile key={f.path} agent={agent} file={f} isOpen={open[f.path] === true} onOpenChange={(isOpen) => setOpen((o) => ({ ...o, [f.path]: isOpen }))} generation={generation} />)}
          </VStack>
          {list.truncated && quiet('Some files are not shown.')}
        </>
      )}
      {list.hidden > 0 && quiet(`${plural(list.hidden, 'file')} not shown: names kept for secrets (.env…, keys, credentials…) are left out.`)}
    </Pane>
  )
}
