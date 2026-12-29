// @ts-nocheck
// The approval card (ADR-105) on Astryx, like the rest of the app, as its own small bundle for the approval origin.
// The secret arrives only in the URL fragment, moves into memory and leaves the address bar. Every text is a React
// text node, never HTML. Cards on screen are never rebuilt: each one keeps the data it was first shown with.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Theme } from '@astryxdesign/core/theme'
import { neutralTheme } from '@astryxdesign/theme-neutral/built'
import { Banner } from '@astryxdesign/core/Banner'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { CodeBlock } from '@astryxdesign/core/CodeBlock'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { Text } from '@astryxdesign/core/Text'
import { TextArea } from '@astryxdesign/core/TextArea'
import { TextInput } from '@astryxdesign/core/TextInput'
import { AUTOPILOT_CARD_LEAD } from './autopilot-copy'

// Characters that draw nothing or reorder what is drawn (controls, bidi, zero width). Newline and tab are fine.
const HIDDEN = /(?![\n\t])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu
const BLANK = /^[\s\p{Cc}\p{Default_Ignorable_Code_Point}]*$/u
const BLANK_RUN = 4

// The text as it will be drawn: hidden characters spelled out, and a long run of blank lines folded into one line
// that says so, so that nothing can be pushed far below what the person reads.
export function visible(raw) {
  const spell = (line) => line.replace(HIDDEN, (c) => `[U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}]`)
  const lines = raw.split('\n')
  const out = []
  let folded = false
  for (let i = 0; i < lines.length; ) {
    let j = i
    while (j < lines.length && BLANK.test(lines[j])) j++
    if (j - i >= BLANK_RUN) { folded = true; out.push(`[${j - i} blank lines]`); i = j } else out.push(spell(lines[i++]))
  }
  const hidden = (raw.match(HIDDEN) ?? []).length
  const notes = [hidden > 0 && `${hidden} invisible or control characters, shown as [U+....]`, folded && 'long runs of blank lines are folded: read to the end'].filter(Boolean)
  return { text: out.join('\n'), lines: raw.replace(/\n$/, '').split('\n').length, notes }
}

// The cards that cover future calls (ADR-125, 126, 135) read unlike the card for a single action.
const SPECIAL = {
  autopilot: ['Turn on Autopilot?', AUTOPILOT_CARD_LEAD, ['Turn on Autopilot', 'Keep Co-pilot']],
  ai: ['Turn on Claude (this computer)?', 'Your own Claude Code, with its own sign-in, works in this project. What it reads goes to Anthropic under your account. It asks before changes and commands, except in Autopilot. Commands are not sandboxed. For the owner of this computer only. It stays on after restarts until you turn it off in Settings.', ['Turn on Claude', 'Keep it off']],
  'factory-grant': ['Let this Factory run work on its own?', 'For up to 3 days its tasks edit files and run commands without asking you, and the app pushes and merges pull requests that pass its gate. Commands are not sandboxed. Stop in the task\'s Progress list ends it.', ['Start the run', 'Do not start', 'Ask for changes']],
  'factory-extend': ['Let this Factory run go on past its limit?', 'It reached the limit you approved and is paused. Yes gives it the time or tokens below once; the same plan and the same rules stay.', ['Extend it', 'Keep it paused']],
  'factory-check': ['Run this new check?', 'The app runs it itself, not inside a task.', ['Run it', 'Do not run it']],
  'factory-threads': ['Resolve these review threads?', 'Factory does not resolve them without you. The text below was written by reviewers and by its tasks.', ['Resolve them', 'Leave them open']],
  'factory-merge': ['Merge this pull request?', 'Factory does not merge it without you.', ['Merge', 'Do not merge']],
  'cabinet-on': ['Turn on this server?', 'Tasks can send text from your project to this address, and what it answers goes to the model. You are asked again if its address or its tools change.', ['Turn on', 'Not now']],
  folder: ['Allow another folder?', 'It reads files there without asking (secret files stay refused) and changes them like project files: with a card in Co-pilot, without asking in Autopilot. What it reads goes to the model. This lasts until Flisk Code is restarted.', ['Allow this folder', 'Do not allow']],
}
const RISK = [
  [/\brm\b|\brmdir\b|\bunlink\b|\bshred\b|\bpkill\b|\bkill\b|git\s+(clean|reset\s+--hard)|\bdrop\s+(table|database)\b/i, 'Can delete files or stop programs.'],
  [/(^|[^>])>>?\s*[^\s&]|\btee\b|\bmv\b|\bcp\b|\bsed\s+-i|\btouch\b|\bmkdir\b|git\s+(commit|push|checkout|merge|rebase)|\b(npm|bun|pnpm|yarn|pip)\s+(install|add|i)\b/i, 'Can write or change files.'],
  [/\b(curl|wget|ssh|scp|rsync|nc|ncat)\b|git\s+(push|pull|fetch|clone)|\b(npm|bun|pnpm|yarn|pip)\s+(install|add|i|publish)\b|https?:\/\//i, 'Can use the network.'],
]
const LABEL = { command: 'Command', cwd: 'Where', folder: 'Folder', asked_for: 'It wanted to', file_path: 'File', notebook_path: 'Notebook', url: 'Address', query: 'Search for', address: 'Address', made_by: 'Made by', account: 'Account', tools: 'Tools' }
const ORDER = ['description', 'command', 'cwd', 'address', 'made_by', 'account', 'tools']
const home = (p) => p.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~')
// A name a person reads: the tool's own name stays for tools this does not know (an MCP tool shows its server and action).
const TITLE = { Bash: 'Run a command?', Write: 'Create a file?', Edit: 'Change a file?', MultiEdit: 'Change a file?', NotebookEdit: 'Change a notebook?', WebFetch: 'Open a web page?', WebSearch: 'Search the web?' }
const toolTitle = (tool) => {
  const name = String(tool ?? 'unknown')
  const cut = name.startsWith('mcp__') ? name.indexOf('__', 6) : -1
  const mcp = cut > 0 && name.length > cut + 2 ? [name, name.slice(5, cut), name.slice(cut + 2)] : null
  return TITLE[name] ?? (mcp ? `Use ${visible(mcp[1]).text}: ${visible(mcp[2]).text.replace(/_/g, ' ')}?` : visible(name).text)
}

// What the card says, as plain blocks in reading order: [kind, text, label]. Every argument is shown in full, so
// nothing the person approves is hidden (a flag, a timeout, a second text).
export function view(a) {
  const { tool, args, autopilot, aiLogin, why } = a.payload ?? {}
  const x = args && typeof args === 'object' ? args : {}
  const special = SPECIAL[autopilot === true ? 'autopilot' : aiLogin ? 'ai' : tool === 'add_folder' ? 'folder' : tool]
  const blocks = typeof why === 'string' ? [['warn', `Autopilot asks before this one. ${why}`]] : []
  const noted = (label, v) => (v.notes.length > 0 ? [['warn', `${label}: ${v.notes.join('; ')}`]] : [])
  if (/^(maps|weather)_/.test(tool)) blocks.push(['warn', `Sends the values below over the internet to ${tool.startsWith('maps') ? 'maps.flisk.si' : 'open-meteo.com'}.`])
  if (typeof x.description === 'string') blocks.push(['what', visible(x.description).text], ...noted('Description', visible(x.description)))
  if (typeof x.command === 'string') for (const [re, hint] of RISK) if (re.test(x.command)) blocks.push(['warn', hint])
  if (typeof x.path === 'string') blocks.push(['muted', `Path: ${visible(x.path).text}`])
  for (const [key, value] of Object.entries(x).sort(([p], [q]) => (ORDER.indexOf(p) + 1 || 9) - (ORDER.indexOf(q) + 1 || 9))) {
    const str = typeof value === 'string'
    if ((key === 'description' || (tool === 'cabinet-on' && key === 'server')) && str) continue // said above
    const v = visible(str ? value : JSON.stringify(value, null, 2))
    const label = (str && LABEL[key]) || visible(key).text
    blocks.push(...noted(label, v))
    if (key === 'cwd' && str) blocks.push(['muted', `In ${home(v.text)}`, v.text])
    else if (key === 'timeout_seconds' && Number(value) > 0) blocks.push(['muted', `Time limit: ${Number(value) >= 120 && Number(value) % 60 === 0 ? `${Number(value) / 60} min` : `${Number(value)} s`}`])
    else if (/^timeout(_?ms)?$/i.test(key) && typeof value === 'number' && value > 0) blocks.push(['muted', `Time limit: ${value >= 1000 ? `${Math.round(value / 1000)} s` : `${value} ms`}`])
    else if (!(key === 'path' && str)) blocks.push(['code', v.text, v.lines > 1 ? `${label} (${v.lines} lines)` : label])
  }
  const task = typeof a.task === 'string' && a.task.trim() !== '' ? visible(a.task).text : null
  const title = tool === 'cabinet-on' && typeof x.server === 'string' ? `Turn on ${visible(x.server).text}?` : special?.[0]
  return { title: title ?? toolTitle(tool), task, lead: special?.[1], labels: special?.[2] ?? ['Approve', 'Deny'], note: !special || tool === 'add_folder', blocks }
}

// The token cap typed on a plan card, in millions, as tokens. Null: not a cap the server takes.
export const capFrom = (text) => { const n = /^\d+([.,]\d+)?$/.test(text.trim()) ? Math.round(Number(text.trim().replace(',', '.')) * 1e6) : 0; return n >= 1e5 && n <= 1e9 ? n : null }

// Keys act on the focused card only. Enter alone never approves; while the note is open the same keys confirm.
export const keyAction = (e, asking) => {
  const cmd = e.metaKey || e.ctrlKey
  return e.key === 'Escape' && asking ? 'back' : cmd && e.key === 'Enter' ? (asking ? 'deny' : 'approve') : cmd && e.key === 'Backspace' ? 'deny' : null
}

// The keys as they act now: while the note is open, Cmd+Enter confirms the denial, or sends the changes asked for.
export const keyHint = (note, asking, changes) => (changes && asking ? 'Cmd+Enter sends the changes, Esc goes back. Factory plans again and a new card shows what is different.' : !note ? 'Cmd+Enter approves.' : asking ? 'Cmd+Enter or Cmd+Backspace denies, Esc goes back.' : 'Cmd+Enter approves, Cmd+Backspace denies. Enter alone does nothing.')

export const clock = (s) => (s > 0 ? `Expires in ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : 'Expired: ask the task again.')

export const Approval = memo(function Approval({ a, decide }) {
  const v = useMemo(() => view(a), [a])
  const [now, setNow] = useState(Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState(false)
  const [note, setNote] = useState('')
  // A Factory plan card holds the run's token cap, which the person may change before saying yes.
  const shownCap = a.payload?.tokenCap
  const [million, setMillion] = useState(String(shownCap / 1e6))
  const tokens = shownCap ? capFrom(million) : undefined
  const box = useRef(null)
  // The buttons stay in view, but a long card is approved only after its end was on screen: until then the first button goes there.
  const end = useRef(null)
  const foot = useRef(null)
  const [more, setMore] = useState(false)
  useEffect(() => {
    const seen = new IntersectionObserver((all) => {
      const e = all.at(-1)
      const unread = !e.isIntersecting && e.boundingClientRect.top > 0
      setMore(unread)
      if (!unread) seen.disconnect()
      // Text behind the buttons is not on screen yet.
    }, { rootMargin: `0px 0px -${Math.max(0, foot.current.offsetHeight - 12)}px 0px` })
    seen.observe(end.current)
    return () => seen.disconnect()
  }, [])
  const s = Math.ceil((Number(a.expiresAt) - now) / 1000)
  const lapsed = Number(a.expiresAt) > 0 && s <= 0
  const go = async (path, extra) => {
    if (busy || lapsed) return
    setBusy(true)
    // The card stays on screen across refreshes, so a failed decision must leave it usable.
    if (await decide(path, { approvalId: a.approvalId, payloadSha256: a.payloadSha256, ...extra })) setBusy(false)
  }
  const toEnd = () => end.current?.scrollIntoView({ block: 'center' })
  const approve = () => (more ? toEnd() : tokens !== null && go('/approve', { tokens }))
  // A plan card has three answers: with the box open only the written changes can be sent, never a plain no.
  const changes = v.labels[2]
  const send = () => (note.trim() ? go('/deny', { note }) : box.current?.querySelector('textarea')?.focus())
  const deny = () => (v.note && !asking ? setAsking(true) : go('/deny', { note: v.note ? note : undefined }))
  const press = (e) => {
    const k = keyAction(e, asking)
    // Cmd+Backspace clears the line in the box or the cap field: it sends nothing.
    if (changes && (asking || e.target.tagName === 'INPUT') && e.key === 'Backspace') return
    if (k) e.preventDefault()
    // A held key repeats: the first press may only scroll to the end or open the note, and the repeats must not decide.
    if (e.repeat) return
    if (k === 'back') { setAsking(false); box.current?.focus() } else if (k) (changes && asking ? send : k === 'deny' ? deny : approve)()
  }
  // The text of the card never changes while it is on screen, so the second-by-second countdown does not redraw it.
  const body = useMemo(() => v.blocks.map(([kind, text, label], i) =>
    kind === 'warn' ? <Banner key={i} status="warning" title={text} collapsible={false} />
    : kind === 'what' ? <Text key={i} display="block">{text}</Text>
    : kind === 'muted' ? <Text key={i} display="block" type="supporting" color="secondary" title={label}>{text}</Text>
    : <VStack key={i} gap={1} hAlign="stretch"><Text type="supporting" color="secondary">{label}</Text><CodeBlock className="ap-code" code={text} isWrapped size="sm" width="100%" hasCopyButton={false} /></VStack>), [v])
  return (
    <div ref={box} tabIndex={0} className="ap-card" onKeyDown={press}>
      <Card variant="muted" padding={3}>
        <VStack gap={2} hAlign="stretch">
          {v.lead ? <Banner status="warning" title={v.title} description={v.lead} collapsible={false} /> : <Text display="block" weight="semibold">{v.title}</Text>}
          {v.task && <Text type="supporting" color="secondary" display="block">Asked by the task: {v.task}</Text>}
          {body}
          {shownCap && <TextInput label="Token cap for this run, in millions" description="Cache reads do not count. Flisk Code tells you at 80%, and the run pauses at the cap." value={million} onChange={setMillion} width={260} isDisabled={busy || lapsed} status={tokens === null ? { type: 'error', message: 'Enter a number from 0.1 to 1000.' } : undefined} />}
          <div ref={end} />
          <VStack ref={foot} gap={2} hAlign="stretch" className="ap-foot">
          <HStack gap={2} wrap="wrap">
            {!(changes && asking) && <Button label={more ? 'Read the rest ↓' : v.labels[0]} variant="primary" size="sm" isDisabled={busy || lapsed || (!more && tokens === null)} onClick={approve} />}
            {a.exact && !more && <Button label="Allow this exact command for this task" variant="secondary" size="sm" isDisabled={busy || lapsed} onClick={() => go('/approve', { always: true })} />}
            {changes && <Button label={asking ? 'Send the changes' : changes} variant={asking ? 'primary' : 'secondary'} size="sm" isDisabled={busy || lapsed || (asking && !note.trim())} onClick={() => (asking ? send() : setAsking(true))} />}
            {changes && asking
              ? <Button label="Back" variant="secondary" size="sm" isDisabled={busy} onClick={() => setAsking(false)} />
              : <Button label={asking ? `Confirm: ${v.labels[1]}` : v.labels[1]} variant="secondary" size="sm" isDisabled={busy || lapsed} onClick={deny} />}
          </HStack>
          {asking && <TextArea label={changes ? 'What the plan should do differently' : 'Optional: tell it what to do instead'} isLabelHidden placeholder={changes ? 'What the plan should do differently' : 'Optional: tell it what to do instead'} rows={2} htmlMaxLength={2000} hasAutoFocus value={note} onChange={setNote} />}
          <Text type="supporting" color="secondary">{more && !asking ? `${v.labels[0]} comes after the end of the text.` : keyHint(v.note, asking, changes)}</Text>
          <Text type="supporting" color={s <= 60 ? 'inherit' : 'secondary'} className={s <= 60 ? 'ap-late' : undefined}>{clock(s)}</Text>
          </VStack>
        </VStack>
      </Card>
    </div>
  )
})

// Cards already on screen are left alone: each keeps the data it was first shown with, so rebuilding one never happens
// and the person's place in it (scroll, selection, a typed note) survives every refresh.
export function keep(seen, approvals) {
  const waiting = new Set(approvals.map((a) => a.approvalId))
  for (const id of seen.keys()) if (!waiting.has(id)) seen.delete(id)
  for (const a of approvals) if (!seen.has(a.approvalId)) seen.set(a.approvalId, a)
  return [...seen.values()]
}

// The secret is read once from the URL fragment and the fragment is removed from the address bar.
// It is read first: the real location loses its fragment the moment replaceState runs.
export function takeSecret(loc, hist) {
  const secret = loc.hash.slice(1)
  hist.replaceState(null, '', loc.pathname)
  return secret
}

function App({ secret }) {
  const [shown, setShown] = useState([])
  const [status, setStatus] = useState('Loading...')
  // A failed decision is said until the next one: the refresh every two seconds must not wipe it.
  const [failed, setFailed] = useState(null)
  const seen = useRef(new Map())
  const refresh = useCallback(async () => {
    const r = await fetch('/pending', { headers: { 'x-approval-nonce': secret } }).catch(() => null)
    if (!r || !r.ok) return setStatus('Cannot load approvals. This page keeps its key only until it is loaded, so reloading it loses the key. Open the “approvals:” link printed in your terminal again, or use Open approvals (Shift-Cmd-A) in the app.')
    const { approvals } = await r.json()
    setStatus(approvals.length === 0 ? 'Nothing waiting for approval. A task that still says it needs you had a card that expired: send that task a message.' : `${approvals.length} waiting`)
    setShown(keep(seen.current, approvals))
  }, [secret])
  const decide = useCallback(async (path, body) => {
    setFailed(null)
    const err = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-approval-nonce': secret }, body: JSON.stringify({ ...body, nonce: secret }) })
      .then((r) => (r.ok ? null : `${path} failed: HTTP ${r.status}`), () => `${path} failed`)
    await refresh()
    setFailed(err)
    return err
  }, [secret, refresh])
  useEffect(() => { refresh(); const t = setInterval(refresh, 2000); return () => clearInterval(t) }, [refresh])
  return (
    <>
      <Text as="h1" display="block" weight="semibold" className="ap-head">Approvals</Text>
      <Text id="status" display="block" type="supporting" color="secondary" className="ap-head">{failed ? `${failed}. ${status}` : status}</Text>
      <div id="list">{shown.map((a) => <Approval key={a.approvalId} a={a} decide={decide} />)}</div>
    </>
  )
}

// The page is the bundle's only entry; the build defines this, so a test can import the pieces above.
if (process.env.APPROVALS_PAGE) {
  createRoot(document.querySelector('main')).render(<Theme theme={neutralTheme} mode="dark"><App secret={takeSecret(location, history)} /></Theme>)
}
