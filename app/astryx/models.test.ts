import { describe, expect, test } from 'bun:test'
import { composerKey, followUps, withSuggestion } from './followup'
import { byFactory, readableTitle, sidebarTasks } from '../web/model.js'
import { readFileSync } from 'node:fs'
import { putFile, takeBack, draftChanges, draftsToStore, filesNotice, withStored, addFiles, clampDraft, draftKey, overLimit, readDraft, withFiles, writeDraft, DRAFT_CEILING, MESSAGE_LIMIT } from './attach'
import { MAX_MESSAGE_CHARS } from '../server/routes-agent'
import { bytesOf, previewUrl, sentImages, sizeLabel, splitAttached, visionNote } from './images'
import { LOGOS } from './logos'
import { dequeue, drain, enqueue, hold, isWaiting, putBack, release, takeNow, wouldQueue, type Queues } from './queue'
import { FIND_ROOTS, matchOffsets, taskMatches } from './match'
import { chipMode, openUrls, planText, stateLabel, unwatched } from './watches'
import { buildRows, companyOf, listProblem, liveMessage, modelCommand, modelOption, providerFor, searchRows, settingsModelOptions, FLISK_PROVIDER_LABEL, FREE, KEYED, LOCAL } from './models'

const providers = [
  { id: 'flisk', label: 'Flisk inference' },
  { id: 'opencode-go', label: 'OpenCode Go', hasKey: false },
  { id: 'claude-local', label: 'Claude (this computer)', agent: true, hasKey: true, models: ['sonnet', 'opus'] },
]
const entry = (provider: string, providerName: string, model: string, name: string, free = false) => ({ id: model || provider, name, provider, providerName, price: free ? 'free' : '$', free, model })
const catalog = [
  entry('anthropic', 'Anthropic', 'claude-opus-5-5', 'Claude Opus 5.5'),
  entry('flisk', 'Flisk', 'flisk-wolf-chat', 'Flisk Wolf', true),
  entry('bedrock', 'Amazon', 'amazon.ergo-1.0', 'Amazon Ergo'),
  entry('opencode', 'OpenCode', 'deepseek-v4.1-flash', 'DeepSeek V4.1 Flash (OpenCode Zen)'),
  entry('openrouter', 'OpenRouter', '', 'OpenRouter'),
]
const rows = buildRows(providers, catalog)
const labels = (q: string) => searchRows(rows, q).map((r) => r.label)
const labelsOf = (list: typeof rows, q: string) => searchRows(list, q).map((r) => r.label)

test('logins on this computer come first, then free models, then the ones that need a key', () => {
  expect([...new Set(rows.map((r) => r.group))]).toEqual([LOCAL, FREE, KEYED])
  expect(rows[0]).toMatchObject({ id: 'claude-local/sonnet', label: 'Claude Sonnet', kind: 'local', company: 'anthropic' })
  expect(rows.at(-1)).toMatchObject({ id: 'add/opencode-go', kind: 'settings' })
  expect(rows.find((r) => r.company === 'deepseek')?.label).toBe('DeepSeek V4.1 Flash')
})

test('search matches company names as well as model names, word by word', () => {
  expect(labels('anthropic')).toEqual(['Claude Sonnet', 'Claude Opus', 'Claude Opus 5.5'])
  expect(labels('Anthropic opus')).toEqual(['Claude Opus', 'Claude Opus 5.5'])
  expect(labels('aws')).toEqual(['Amazon Ergo'])
  expect(labels('zen')).toContain('DeepSeek V4.1 Flash')
  expect(labels('nothing-like-this')).toEqual([])
})

test('every row, and every provider in the rail, has a company logo', () => {
  const oc = buildRows([{ id: 'opencode-go', label: 'OpenCode Go', hasKey: true }], [], { 'opencode-go': ['glm-5.2', 'kimi-k3', 'qwen3.7-max', 'minimax-m3', 'vendor/unknown-1'] })
  const nexus = buildRows([{ id: 'nexus', label: 'Nexus (Fireworks)', hasKey: true }], [], { nexus: ['auto'] })
  for (const r of [...rows, ...oc, ...nexus]) {
    expect(LOGOS[r.company]).toBeDefined()
    if (r.kind !== 'local') expect(LOGOS[companyOf('', r.provider)]).toBeDefined()
  }
})

test('Nexus lists Fireworks models once its key is saved, and asks for the key before that', () => {
  const withKey = buildRows([{ id: 'nexus', label: 'Nexus (Fireworks)', hasKey: true }], [], { nexus: ['auto', 'accounts/fireworks/models/auto', 'accounts/fireworks/models/llama-v3p3-70b-instruct'] })
  expect(withKey.map((r) => r.id)).toEqual(['nexus/auto', 'nexus/accounts/fireworks/models/llama-v3p3-70b-instruct'])
  expect(withKey[0]).toMatchObject({ provider: 'nexus', group: 'Nexus (Fireworks)', kind: 'use', company: 'nexus' })
  expect(labelsOf(withKey, 'fireworks')).toHaveLength(2)
  expect(withKey.find((r) => r.label.includes('llama'))).toMatchObject({ label: 'llama-v3p3-70b-instruct', company: 'meta', model: 'accounts/fireworks/models/llama-v3p3-70b-instruct' })
  const noKey = buildRows([{ id: 'nexus', label: 'Nexus (Fireworks)', hasKey: false }], [])
  expect(noKey).toEqual([expect.objectContaining({ id: 'add/nexus', kind: 'settings', company: 'nexus' })])
})

test('/model is a command only as the whole message', () => {
  expect(modelCommand('  /model  ')).toEqual({ target: '' })
  expect(modelCommand('/model nexus')).toEqual({ target: 'nexus' })
  expect(modelCommand('/MODEL Fireworks')).toEqual({ target: 'Fireworks' })
  expect(modelCommand('/modelling')).toBeNull()
  expect(modelCommand('please /model nexus')).toBeNull()
})

test('a provider is found by its id or by a word of its label', () => {
  const list = [
    { id: 'flisk', label: 'Flisk inference' },
    { id: 'nexus', label: 'Nexus (Fireworks)' },
    { id: 'opencode-go', label: 'OpenCode Go' },
  ]
  expect(providerFor(list, 'nexus')?.id).toBe('nexus')
  expect(providerFor(list, 'Fireworks')?.id).toBe('nexus')
  expect(providerFor(list, 'opencode')?.id).toBe('opencode-go')
  expect(providerFor(list, 'inference')?.id).toBe('flisk')
  expect(providerFor(list, 'claude')).toBeNull()
  expect(providerFor(list, '')).toBeNull()
})

test('attached text files travel inside the message', async () => {
  const { files, refused } = await addFiles([], [new File(['a ``` b'], 'a.md')])
  expect(refused).toEqual([])
  expect(withFiles(' look ', files)).toBe('look\n\nAttached file: a.md\n````\na ``` b\n````')
})

test('binary and oversized files are refused, and secrets are masked', async () => {
  const got = await addFiles([], [new File(['\0'], 'a.png'), new File(['x'.repeat(MESSAGE_LIMIT)], 'big.txt'), new File(['DB_PASSWORD=hunter2hunter2'], '.env')])
  expect(got.refused).toHaveLength(2)
  expect(got.files).toEqual([{ name: '.env', text: 'DB_PASSWORD=[redacted]' }])
})

// The composer size gate: 30 pastes of 1000 words once made every keystroke take 265 ms in WebKit and grew without end.
test('the composer limit is the server limit', () => {
  expect(MESSAGE_LIMIT).toBe(MAX_MESSAGE_CHARS)
  expect(DRAFT_CEILING).toBeGreaterThan(MESSAGE_LIMIT)
})

test('a paste or key that takes the message past the limit is refused with a note', () => {
  const words = 'lorem ipsum '.repeat(500) // about 1000 words
  let size = 0
  let pasted = 0
  for (let i = 0; i < 30; i++) if (overLimit(size, 0, words.length) === null) { size += words.length; pasted++ }
  expect(pasted).toBe(Math.floor(MESSAGE_LIMIT / words.length))
  expect(size).toBeLessThanOrEqual(MESSAGE_LIMIT)
  expect(overLimit(size, 0, words.length)).toContain('One message holds 20,000')
  expect(overLimit(MESSAGE_LIMIT, 0, 1)).not.toBeNull()
  expect(overLimit(MESSAGE_LIMIT, 1, 1)).toBeNull() // typing over a selection
  expect(overLimit(MESSAGE_LIMIT + 5, 0, 0)).toBeNull() // deleting is always allowed
})

test('text the app puts back is cut at the ceiling', () => {
  expect(clampDraft('short')).toBe('short')
  expect(clampDraft('x'.repeat(DRAFT_CEILING * 3))).toHaveLength(DRAFT_CEILING)
})

// Static check: the gates stay wired. A new composer input, or a setter that skips clampDraft, fails here.
test('every composer write and input goes through the size gate', () => {
  const app = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
  const inputs = app.match(/<ChatComposerInput\b.*?\/>/g) ?? []
  expect(inputs.length).toBeGreaterThan(0)
  for (const tag of inputs) expect(tag).toContain('onPaste={(_e, text) => tooBig(text.length)}')
  expect(app).toContain("document.addEventListener('beforeinput', onBefore, true)")
  expect(app).toContain('writeDraft(all, at, { text: clampDraft(')
  expect(app.match(/writeDraft\(all, at, \{ text:/g)).toHaveLength(1)
})

// 'a' was submitted before 'b', and so on: the key says so.
const said = (words: string) => ({ key: words.charCodeAt(0), words, names: [], content: words })
const keys = (q: Queues, id: string) => q[id]?.items.map((m) => m.words)
const two = enqueue(enqueue({}, 't', said('a')), 't', said('b'))
const idle = { id: 't', ended: 'ok' }

test('a queued message goes after a turn that ended well, oldest first and only once', () => {
  expect(wouldQueue({}, 't', false)).toBe(false)
  expect(wouldQueue({}, 't', true)).toBe(true)
  // The turn just ended and 'a' has not left yet: a new message does not jump ahead of it.
  expect(wouldQueue(two, 't', false)).toBe(true)
  // Working, waiting for approval (still working), being stopped, in flight from here, or not listed: nothing leaves.
  for (const task of [{ ...idle, working: true }, { ...idle, canStop: true }]) expect(drain(two, [task], new Set())).toEqual({ queues: two, send: [] })
  expect(drain(two, [idle], new Set(['t'])).send).toEqual([])
  expect(drain(two, [], new Set())).toEqual({ queues: two, send: [] })
  const first = drain(two, [idle], new Set())
  expect(first.send).toEqual([{ id: 't', item: said('a') }])
  expect(keys(first.queues, 't')).toEqual(['b'])
  const last = drain(first.queues, [idle], new Set())
  expect(last.send.map((s) => s.item.words)).toEqual(['b'])
  expect(last.queues).toEqual({})
  // Every task has its own queue, the one on screen or not.
  const both = enqueue(two, 'u', said('c'))
  expect(drain(both, [idle, { id: 'u', ended: 'ok' }], new Set()).send.map((s) => s.item.words)).toEqual(['a', 'c'])
})

test('after Stop or a turn that did not finish the queue waits for the person', () => {
  for (const task of [{ id: 't', ended: 'halted' }, { id: 't' }, { ...idle, archived: true }]) {
    const got = drain(two, [task], new Set())
    expect(got.send).toEqual([])
    expect(got.queues.t).toEqual({ items: two.t!.items, held: true })
  }
  const held = hold(two, 't')
  expect(drain(held, [idle], new Set()).send).toEqual([])
  expect(isWaiting(held)).toBe(false)
  expect(isWaiting(two)).toBe(true)
  // A message typed now goes straight out; while a turn runs it joins the paused queue, which stays paused.
  expect(wouldQueue(held, 't', false)).toBe(false)
  expect(enqueue(held, 't', said('c')).t!.held).toBe(true)
  const [rest, item] = release(held, 't')
  expect(item).toEqual(said('a'))
  expect(rest.t).toEqual({ items: [said('b')], held: false })
  expect(release({}, 't')).toEqual([{}, undefined])
})

test('a message that did not get through goes back in front, and removing the last one forgets the pause', () => {
  const [rest, item] = release(two, 't')
  expect(keys(putBack(rest, 't', item!, false), 't')).toEqual(['a', 'b'])
  expect(putBack({}, 't', item!, true).t!.held).toBe(true)
  expect(putBack(hold(rest, 't'), 't', item!, false).t!.held).toBe(true)
  expect(keys(dequeue(two, 't', said('a').key), 't')).toEqual(['b'])
  expect(dequeue(dequeue(hold(two, 't'), 't', said('a').key), 't', said('b').key)).toEqual({})
  expect(dequeue({}, 't', said('a').key)).toEqual({})
  expect(hold({}, 't')).toEqual({})
})

test('a message refused as busy keeps its place ahead of what was typed after it', () => {
  // 'b' was typed while 'a' was still on its way, and 'a' came back refused.
  const behind = enqueue({}, 't', said('b'))
  expect(keys(putBack(behind, 't', said('a'), false), 't')).toEqual(['a', 'b'])
  // A paused queue already held an older one: the order stays the order of typing, and it stays paused.
  const paused = enqueue(hold(enqueue({}, 't', said('a')), 't'), 't', said('c'))
  const got = putBack(paused, 't', said('b'), false)
  expect(keys(got, 't')).toEqual(['a', 'b', 'c'])
  expect(got.t!.held).toBe(true)
})

// The page and the Mac app agree on one name. WKWebView shows no leave-page prompt, so without it Cmd-R drops the queue.
test('the Mac app is told while messages wait, and asks before it drops them', async () => {
  const read = (path: string) => Bun.file(new URL(path, import.meta.url)).text()
  const [page, app] = await Promise.all([read('./agent.ts'), read('../../mac/FliskCode.swift')])
  expect(page).toContain('messageHandlers?.unsent')
  expect(page).toContain('nativeUnsent?.postMessage(unsent)')
  expect(app).toContain('userContentController.add(self, name: "unsent")')
  for (const action of ['Quit', 'Restart', 'Choose Folder', 'Reload']) expect(app).toContain(`mayDropQueue("${action}")`)
})

test('the Mac app opens the folder chooser from the sidebar row', async () => {
  const read = (path: string) => Bun.file(new URL(path, import.meta.url)).text()
  const [page, app] = await Promise.all([read('./agent.ts'), read('../../mac/FliskCode.swift')])
  expect(page).toContain('messageHandlers?.chooseProject')
  expect(page).toContain('nativeChooser.postMessage')
  expect(app).toContain('userContentController.add(self, name: "chooseProject")')
  expect(app).toMatch(/message\.name == "chooseProject" \{ chooseProject\(\); return \}/)
})

test('takeNow takes the chosen queued message and holds the rest', () => {
  const m = (key: number) => ({ key, words: `m${key}`, names: [], content: `m${key}` })
  const q = enqueue(enqueue(enqueue({}, 't', m(1)), 't', m(2)), 't', m(3))
  const [next, item] = takeNow(q, 't', 2)
  expect(item?.key).toBe(2)
  expect(next.t?.items.map((x) => x.key)).toEqual([1, 3])
  expect(next.t?.held).toBe(true)
  expect(takeNow(q, 't', 9)).toEqual([q, undefined])
})

test('matchOffsets finds every match, ignoring case, without overlap', () => {
  expect(matchOffsets('Foo foo FOO', 'foo')).toEqual([0, 4, 8])
  expect(matchOffsets('aaaa', 'aa')).toEqual([0, 2])
  expect(matchOffsets('abc', '')).toEqual([])
  // İ is two units in lower case: an offset past the end of the text threw and took the whole page down.
  expect(matchOffsets('İİ abc istanbul İstanbul', 'abc')).toEqual([3])
  expect(matchOffsets('istanbul İstanbul', 'İstanbul')).toEqual([0, 9])
})
test('liveMessage: errors and waiting approvals are urgent, a running turn is polite', () => {
  expect(liveMessage({ running: true, title: 'Fix' })).toEqual({ text: 'Working on Fix', urgent: false })
  expect(liveMessage({ running: true, failed: 'An action failed.' })).toEqual({ text: 'An action failed.', urgent: true })
  expect(liveMessage({ running: true, waiting: 'Approve write_file?' }).text).toBe('Waiting for you: Approve write_file. Decide on the approvals page.')
  expect(liveMessage({ running: false })).toEqual({ text: '', urgent: false })
  expect(liveMessage({ running: true, notice: 'Boom' })).toEqual({ text: 'Boom', urgent: true })
  expect(liveMessage({ waiting: 'Run ls' }).urgent).toBe(true)
  expect(liveMessage({ waiting: 'Run ls', notice: 'Boom' }).text).toBe('Boom')
})

test('taskMatches: the server answer decides once it is for this text; until then the names, never a flash of nothing', () => {
  const found = { q: 'needle', ids: ['b'] }
  expect(taskMatches('Fix login', 'a', '  ', null)).toBe(true)
  expect(taskMatches('Fix login', 'a', 'needle', found)).toBe(false)
  expect(taskMatches('Other', 'b', 'needle', found)).toBe(true)
  // Waiting for the answer to "needles": a name match shows, and so does a task the last answer held.
  expect(taskMatches('Needles', 'a', 'needles', found)).toBe(true)
  expect(taskMatches('Other', 'b', 'needles', found)).toBe(true)
  expect(taskMatches('Other', 'c', 'needles', found)).toBe(false)
  // The server could not answer: names only.
  expect(taskMatches('Fix login', 'a', 'login', { q: 'login', ids: null })).toBe(true)
  expect(taskMatches('Fix login', 'a', 'zzz', { q: 'zzz', ids: null })).toBe(false)
})
test('Cmd+F looks through the changed-files card as well as the rows', () => {
  expect(FIND_ROOTS).toContain('[data-call]')
  expect(FIND_ROOTS).toContain('.fl-changes')
})

test('find-in-thread: matches stay readable in the dark theme, the count is announced, and closing returns focus', async () => {
  const css = await Bun.file(new URL('./shell.css', import.meta.url)).text()
  const lum = (c: number[]) => { const l = c.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }); return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2] }
  for (const name of ['fl-find', 'fl-find-now']) {
    const m = css.match(new RegExp(`data-astryx-scheme="dark"\\]::highlight\\(${name}\\) \\{ background: rgba\\((\\d+), (\\d+), (\\d+), ([\\d.]+)\\)`))
    expect(m).not.toBeNull()
    const [r, g, b, a] = m!.slice(1).map(Number)
    const bg = [r, g, b].map((v) => v * a + 22 * (1 - a)) // over the dark page, #161616
    const ratio = (lum([237, 237, 237]) + 0.05) / (lum(bg) + 0.05) // body text is #ededed
    expect(ratio).toBeGreaterThanOrEqual(4.5)
  }
  const find = await Bun.file(new URL('./Find.tsx', import.meta.url)).text()
  expect(find).toContain('role="status"')
  expect(find).toContain('Match ')
  expect(find).toContain('opener.current')
})

test('a raw command lives only in the opened detail of its row, with its own Copy, and the working state has one look', async () => {
  const css = await Bun.file(new URL('./shell.css', import.meta.url)).text()
  const steps = await Bun.file(new URL('./Steps.tsx', import.meta.url)).text()
  expect(steps).not.toContain('function CommandLine')
  expect(steps).toContain("() => copy(call.target)")
  expect(steps).toContain('<div className="fl-detail">')
  expect(css).not.toMatch(/\.fl-(working|now|quiet|plantag|cmd)\b|\.s20-command-(box|text)/)
  // One surface: a rule for the container, and no uppercase tag or pill in the working state.
  expect(css).toContain('.fl-turn { width:100%;')
  expect(css.slice(css.indexOf('.fl-turn {'))).not.toMatch(/text-transform|box-shadow/)
})

test('task header folds Report a bug, the folder button, folder, branch away in that order as the chat narrows', async () => {
  const { topbarHidden, topbarItems } = await import('./topbar')
  expect([680, 650, 600, 560, 520, 400].map(topbarHidden)).toEqual([0, 1, 2, 3, 4, 5])
  const labels = (openFolder: any) => topbarItems(2, { report() {}, folder: 'proj', openFolder, branch: 'main' }).map((i) => i.label)
  expect(labels(() => {})).toEqual(['Report a bug', "Open this task's folder"])
  // No folder of its own: no entry that can never be used (issue 414).
  expect(labels(null)).toEqual(['Report a bug'])
  // Folded away, the folder of a task still opens; a project folder has nothing to open.
  const openFolder = () => {}
  expect(topbarItems(4, { folder: 'wt', openFolder, branch: 'main' })[2]).toEqual({ label: 'Folder: wt', onClick: openFolder, isDisabled: false })
  expect(topbarItems(4, { folder: 'proj', openFolder: null, branch: 'main' })[1]?.isDisabled).toBe(true)
})

test('the branch and folder names are the same on the chip, in the ... menu and under Environment', async () => {
  const { branchLabel, folderLabel, sameNames } = await import('./topbar')
  // One chip when the folder and the branch share a name, two when they do not or the folder is gone.
  expect([{ name: 'a-1', branch: 'claude/a-1' }, { name: 'a-1', branch: 'feat' }, { name: 'a-1', branch: 'claude/a-1', missing: true }, undefined].map(sameNames)).toEqual([true, false, false, false])
  const agent = (over: object) => ({ activeId: '1', active: null, branch: 'main', workIn: 'worktree', status: { gitRepo: true }, ...over })
  expect(branchLabel(agent({ activeId: null }))).toBe('new worktree')
  expect(branchLabel(agent({ activeId: null, workIn: 'folder' }))).toBe('main')
  expect(branchLabel(agent({ active: { madeBranch: 'feat' } }))).toBe('feat')
  expect(branchLabel(agent({ branch: '' }))).toBe(null)
  const gone = agent({ active: { worktree: { name: 'wt', branch: 'b', missing: true } } })
  expect([branchLabel(gone), folderLabel(gone, 'proj'), folderLabel(agent({}), 'proj')]).toEqual(['folder gone: b', 'wt (folder gone)', 'proj'])
})

test('the task header has no Share button', async () => {
  const app = await Bun.file(new URL('./App.tsx', import.meta.url)).text()
  expect(app).not.toMatch(/shareTask|Sharing is not available|label="Share"/)
})

test('the turn keeps one order: actions, the reply, files changed, plan, then what waits for the person', async () => {
  const app = await Bun.file(new URL('./App.tsx', import.meta.url)).text()
  const at = (s: string) => app.indexOf(s)
  const order = [at('<Steps key={r.key}'), at('{turn.answer.map((row)'), at('{files && (\n'), at('>Plan</b>'), at('{waiting ? (')]
  expect(order.every((n) => n > 0)).toBe(true)
  expect(order).toEqual([...order].sort((a, b) => a - b))
})

const img = { name: 'a.png', mediaType: 'image/png', base64: 'AAAA' }
test('a sent message splits into words and image names, and pairs them with the kept pictures', () => {
  const text = 'look at this\n\nAttached image: a.png\n\nAttached image: b one.png'
  expect(splitAttached(text)).toEqual({ words: 'look at this', names: ['a.png', 'b one.png'] })
  expect(splitAttached('plain')).toEqual({ words: 'plain', names: [] })
  expect(sentImages(text, [{ id: 'x'.repeat(32), name: 'a.png' }])).toEqual({ words: 'look at this', shown: [{ name: 'a.png', id: 'x'.repeat(32) }, { name: 'b one.png' }] })
  expect(sentImages('plain').shown).toEqual([])
})
test('sizes and blob previews', () => {
  expect(bytesOf('AAAA')).toBe(3)
  expect(bytesOf('AAA=')).toBe(2)
  expect(sizeLabel(500)).toBe('1 KB')
  expect(sizeLabel(3 * 1024 * 1024)).toBe('3.0 MB')
  expect(previewUrl(img)).toMatch(/^blob:/)
  expect(previewUrl(img)).toBe(previewUrl(img))
})
test('says when the active model cannot take images', () => {
  expect(visionNote('claude-local', 'sonnet')).toBeUndefined()
  expect(visionNote('nexus', 'accounts/fireworks/models/qwen2p5-vl-72b')).toBeUndefined()
  expect(visionNote('opencode-go', 'gpt-4o')).toBeUndefined()
  expect(visionNote('flisk', 'flisk-wolf-chat')).toContain('Free Flisk models cannot take images')
  expect(visionNote('nexus', 'deepseek-v3')).toContain('may not read images')
})

test('the composer footer is one row on desktop, sized by its own container, and its + menu takes what leaves the row', async () => {
  const css = await Bun.file(new URL('./shell.css', import.meta.url)).text()
  const app = await Bun.file(new URL('./App.tsx', import.meta.url)).text()
  expect(css).toMatch(/div:has\(> div > input\[type="file"\]\) \{ container: fl-foot \/ inline-size; flex-wrap: nowrap;/)
  expect(css).not.toMatch(/fl-mp-long \{ display: none; \} \.fl-mp-short|row-gap: 4px; column-gap: 4px/)
  // Skills and Effort leave the row at the width where the + menu starts to list them.
  const tight = Number(app.match(/const FOOT_TIGHT = (\d+)/)![1])
  expect(css).toContain(`@container fl-foot (max-width: ${tight - 1}px)`)
  expect(app).toContain("label: 'Skills'")
  expect(app).toContain('`Effort: ${e.label}`')
})

test('the phone composer wraps and uses 44px controls with a 16px message input', async () => {
  const css = await Bun.file(new URL('./shell.css', import.meta.url)).text()
  const start = css.indexOf('/* Phone composer (#724)')
  expect(start).toBeGreaterThan(-1)
  const phone = css.slice(start, css.indexOf('/* Mode picker', start))
  expect(phone).toContain('@media (max-width: 640px)')
  expect(phone).toMatch(/Message input"\] \{ font-size: 16px;/)
  expect(phone).toContain('flex-wrap: wrap; row-gap: 4px;')
  expect(phone).toContain('min-width: 44px !important;')
  expect(phone).toContain('height: 44px !important;')
})

test('Settings and model picker share the Flisk provider label and catalog model display names', async () => {
  const { PRESETS } = await import('../server/provider-settings')
  expect(PRESETS.find((p) => p.id === 'flisk')?.label).toBe(FLISK_PROVIDER_LABEL)
  expect(FREE).toBe(FLISK_PROVIDER_LABEL)
  const catalog = [{ id: 'wolf-lite', name: 'Flisk Wolf Lite', provider: 'flisk', providerName: 'Flisk', price: 'Free', free: true, model: 'flisk-wolf-chat-lite' }]
  expect(modelOption('flisk-wolf-chat-lite', catalog)).toEqual({ value: 'flisk-wolf-chat-lite', label: 'Flisk Wolf Lite' })
})

test('Settings offers only the public chat models for the Flisk provider', () => {
  const catalog = [
    { id: 'wolf', name: 'Flisk Wolf', provider: 'flisk', providerName: 'Flisk', price: 'free', free: true, model: 'flisk-wolf-chat' },
    { id: 'wolf-lite', name: 'Flisk Wolf Lite', provider: 'flisk', providerName: 'Flisk', price: 'free', free: true, model: 'flisk-wolf-chat-lite' },
  ]
  const options = settingsModelOptions('flisk', ['flisk-wolf', 'flisk-wolf-large', 'flisk-wolf-vision'], catalog, 'flisk-wolf-chat')
  expect(options.map((option) => (typeof option === 'string' ? option : option.value))).toEqual(['flisk-wolf-chat', 'flisk-wolf-chat-lite'])
  expect(options.map((option) => (typeof option === 'string' ? option : option.label))).toEqual(['Flisk Wolf', 'Flisk Wolf Lite'])
  expect(settingsModelOptions('flisk', [], catalog, 'flisk-wolf').map((option) => (typeof option === 'string' ? option : option.value))).toEqual(['flisk-wolf-chat', 'flisk-wolf-chat-lite', 'flisk-wolf'])
})

// Follow-up suggestions for the composer placeholder (followup.ts).
test('follow-up suggestions come from the last real reply', () => {
  expect(followUps([])).toEqual([])
  expect(followUps([{ role: 'user', text: 'make a page' }])).toEqual([])
  const rows = [
    { role: 'assistant', text: 'Added the page. Two tests failed.' },
    { role: 'assistant', text: 'Interrupted: stopped' },
    { role: 'assistant', kind: 'tools', text: 'ran npm test' },
  ]
  expect(followUps(rows)[0]).toBe('Fix the failing part and run the tests again')
  expect(followUps([{ role: 'assistant', text: 'All done.' }])).toEqual(['Show me the diff', 'Explain what you changed'])
  expect(followUps([{ role: 'assistant', text: 'Added X, TODO: Y' }], 2)).toEqual(['Finish what is still open from the last reply', 'Add a test for this change'])
})

// Tab fills the empty composer with the follow-up suggestion; Escape or typing clears the filled text (followup.ts).
test('Tab accepts the follow-up suggestion; Escape and typing clear it', () => {
  const s = 'Show me the diff'
  expect(composerKey('Tab', '', s, null)).toBe('accept')
  expect(composerKey('Tab', '', undefined, null)).toBe(null)
  expect(composerKey('Tab', 'typed', s, null)).toBe(null)
  expect(composerKey('Tab', '', s, null, true)).toBe(null)
  expect(composerKey('Escape', s, s, s)).toBe('clear')
  expect(composerKey('k', s, s, s)).toBe('type')
  expect(composerKey('k', s, s, s, false, true)).toBe(null)
  expect(composerKey('Enter', s, s, s)).toBe(null)
  expect(composerKey('k', 'edited', s, s)).toBe(null)
  expect(composerKey('Escape', '', s, null)).toBe(null)
})

// Babysit PRs (ADR-156): the labels, the planned schedule text and when to propose a PR again.
const at = (d: number, h: number, m: number) => new Date(2026, 11, d, h, m).getTime()
const watch = (url: string, state = 'planned') => ({ id: url, task: 't1', url, number: 1, title: 'x', days: 7, openedAt: 0, addedAt: 0, state, next: null, step: 0, fixes: 0, until: 0, plan: [] })

test('babysit state labels are plain words', () => {
  expect(stateLabel('needs-you')).toBe('needs you')
  expect(stateLabel('green')).toBe('green')
  expect(stateLabel('planned')).toBe('planned')
})

test('babysit plan text lists the first checks, then hourly until the date', () => {
  const plan = [at(12, 14, 3), at(12, 14, 6), at(12, 14, 12), at(12, 14, 24), at(12, 14, 48)]
  expect(planText(plan, at(19, 14, 3))).toBe('checks 14:03, 14:06, 14:12, 14:24, then hourly until Dec 19')
  expect(planText([at(12, 9, 5)], at(12, 9, 5))).toBe('checks 09:05')
  expect(planText([], at(19, 1, 0))).toBe('no checks planned')
})

test('the chip says Babysit PRs only in Autopilot with a chosen or live watch', () => {
  expect(chipMode('autopilot', true, [])).toBe('babysit')
  expect(chipMode('autopilot', false, [watch('a', 'waiting')])).toBe('babysit')
  expect(chipMode('autopilot', false, [watch('a', 'needs-you')])).toBe('babysit')
  for (const state of ['done', 'green', 'planned']) expect(chipMode('autopilot', false, [watch('a', state)])).toBe('autopilot')
  expect(chipMode('ask', true, [watch('a')])).toBe('ask')
})

test('open PRs are proposed again only when no watch holds them', () => {
  const prs = [{ url: 'a', state: 'open' }, { url: 'b', state: 'merged' }, { url: 'c', state: 'open' }, { url: 'd' }]
  expect(openUrls(prs)).toEqual(['a', 'c'])
  expect(unwatched(['a', 'c'], [watch('a')])).toEqual(['c'])
  expect(unwatched(['a'], [watch('a', 'done')])).toEqual([])
})

test('two different files with one name are both kept, the same file once (issues 393 and 394)', async () => {
  const png = (n: number) => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, n])], 'image.png', { type: 'image/png' })
  const pictures = (await addFiles([], [png(1), png(2), png(1), png(3)])).files
  expect(pictures.map((f: any) => [f.name, f.image.name])).toEqual([['image.png', 'image.png'], ['image (2).png', 'image (2).png'], ['image (3).png', 'image (3).png']])
  const first = (await addFiles([], [new File(['api'], 'index.ts')])).files
  const both = (await addFiles(first, [new File(['web'], 'index.ts'), new File(['api'], 'index.ts'), new File(['x'], 'Makefile'), new File(['y'], 'Makefile')])).files
  expect(both).toEqual([{ name: 'index.ts', text: 'api' }, { name: 'index (2).ts', text: 'web' }, { name: 'Makefile', text: 'x' }, { name: 'Makefile (2)', text: 'y' }])
  expect(putFile(both, first[0]!)).toEqual(both)
})

test('an image is what its first bytes say, not what its name says', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0])
  const pdf = new TextEncoder().encode('%PDF-1.4 ...')
  const got = await addFiles([], [new File([pdf], 'fake.png', { type: 'image/png' }), new File([png], 'real.png', { type: 'image/png' }), new File([jpeg], 'photo.png', { type: 'image/png' })])
  expect(got.refused).toHaveLength(1)
  expect(got.refused[0]).toContain('fake.png is not really')
  expect(got.files.map((f: any) => [f.name, f.image.mediaType])).toEqual([['real.png', 'image/png'], ['photo.png', 'image/jpeg']])
})

test('each task keeps its own draft: text and files are slots keyed by task, New Task has its own', () => {
  const pic = { name: 'a.png', image: { name: 'a.png', mediaType: 'image/png', base64: 'AA' } }
  let all = writeDraft({}, draftKey(null), { text: 'new one' })
  all = writeDraft(all, draftKey('7'), { text: 'seven', files: [pic] })
  all = writeDraft(all, draftKey('8'), { text: 'eight' })
  expect(readDraft(all, draftKey(null))).toEqual({ text: 'new one', files: [] })
  expect(readDraft(all, draftKey('7'))).toEqual({ text: 'seven', files: [pic] })
  expect(readDraft(all, draftKey('8')).files).toEqual([])
  // Sending clears only the sending slot.
  const sent = writeDraft(writeDraft(all, draftKey('7'), { text: '' }), draftKey('7'), { files: [] })
  expect(readDraft(sent, draftKey('7'))).toEqual({ text: '', files: [] })
  expect(readDraft(sent, draftKey('8')).text).toBe('eight')
  expect(readDraft(sent, draftKey(null)).text).toBe('new one')
  // The wiring: App.tsx keeps text and files in the keyed store, not in one shared useState each.
  const app = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
  expect(app).toContain('readDraft(drafts, draftAt).text')
  expect(app).toContain('readDraft(drafts, draftAt).files')
  expect(app).toContain('writeDraft(all, at, { files:')
  expect(app).not.toMatch(/const \[files, setFiles\] = useState/)
  expect(app).not.toMatch(/const \[value, setBox\] = useState/)
  expect(app).toContain('setFiles([], at)')
})

test('only drafts that changed are saved, and a slot that is gone is saved as empty', () => {
  const known = { a: { text: 'one', files: 0 }, b: { text: 'two', files: 1 }, c: { text: 'three', files: 0 } }
  expect(draftChanges({ a: { text: 'one', files: 0 }, b: { text: 'two', files: 0 }, d: { text: 'new', files: 0 } }, known)).toEqual([['b', { text: 'two', files: 0 }], ['d', { text: 'new', files: 0 }], ['c', { text: '', files: 0 }]])
  expect(draftChanges(known, known)).toEqual([])
})

test('draft images are not kept: the page saves text and a count, loads into empty slots, and says so', () => {
  const pic = { name: 'a.png', image: 'x' } as never
  const txt = (n: number) => ({ name: `f${n}.txt` }) as never
  const all = writeDraft(writeDraft({}, draftKey('7'), { text: 'seven', files: [pic] }), draftKey(null), { text: 'new one' })
  expect(draftsToStore(all)).toEqual({ '7': { text: 'seven', files: 1 }, new: { text: 'new one', files: 0 } })
  // Five text files: the count is saved as it is, so the text is never refused.
  expect(draftsToStore(writeDraft({}, draftKey('7'), { text: 'gamma', files: [1, 2, 3, 4, 5].map(txt) }))['7']).toEqual({ text: 'gamma', files: 5 })
  // A stored draft fills an empty slot but never replaces what was typed before it arrived.
  const back = withStored({ 'task:8': { text: 'typed', files: [] } }, { '7': { text: 'seven', files: 1 }, '8': { text: 'old', files: 0 }, new: { text: 'n', files: 0 } })
  expect(readDraft(back, 'task:7')).toEqual({ text: 'seven', files: [], lost: 1 })
  expect(readDraft(back, 'task:8').text).toBe('typed')
  expect(readDraft(back, 'new')).toEqual({ text: 'n', files: [] })
  // Load, then the first save: the stored count is saved again, not overwritten with 0, also for a draft with no text.
  const loaded = withStored({}, { '7': { text: '', files: 2 }, '9': { text: 'nine', files: 1 } })
  expect(draftsToStore(loaded)).toEqual({ '7': { text: '', files: 2 }, '9': { text: 'nine', files: 1 } })
  expect(draftsToStore(withStored(loaded, draftsToStore(loaded)))).toEqual(draftsToStore(loaded))
  // The notice ends when the text is emptied or files are attached again, not before.
  expect(readDraft(writeDraft(loaded, 'task:9', { text: 'nine more' }), 'task:9').lost).toBe(1)
  expect(readDraft(writeDraft(loaded, 'task:9', { text: '' }), 'task:9')).toEqual({ text: '', files: [] })
  expect(readDraft(writeDraft(loaded, 'task:7', { files: [txt(1)] }), 'task:7').lost).toBeUndefined()
  // The line is true for text files too.
  expect(filesNotice(0, 0)).toBe('')
  expect(filesNotice(1, 0)).toContain('images and files are not kept')
  expect(filesNotice(0, 1)).toContain('not kept')
  const app = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
  expect(app).toContain("keyFetch('/api/drafts'")
  expect(app).toContain('filesNotice(files.length, lostImages)')
})

test("the UI never uses the browser's own dialogs: the Mac app's web view shows none and answers no", async () => {
  for await (const f of new Bun.Glob('*.{ts,tsx}').scan(import.meta.dir)) {
    if (!f.includes('.test.')) expect(await Bun.file(new URL(`./${f}`, import.meta.url)).text()).not.toMatch(/window\.(confirm|alert|prompt)\(/)
  }
})

test('settings scroll under their header, a provider with no model does not take over chat, and a shortcut leaves a page', async () => {
  const app = await Bun.file(new URL('./App.tsx', import.meta.url)).text()
  expect(app).toContain("maxHeight: 'calc(75dvh - 90px)'")
  expect(app).toContain("padding: 16, overflowY: 'auto' }}>\n          <Heading level={2}>{panel")
  expect(app).toContain('...(ready ? { active: tab } : {})')
  expect(app).toContain('onPress: () => { setPage(null); openPanel(id) }')
})

test('a missing model list says why, and a sign-in asks before it replaces a pasted key', async () => {
  expect(listProblem('nexus', 401)).toContain('refused the saved key')
  expect(listProblem('nexus', 403)).toContain('plan and region')
  expect(listProblem('nexus', 402)).toContain('billing')
  expect(listProblem('nexus', 404)).toContain('base URL')
  expect(listProblem('nexus', 500)).not.toContain('key')
  expect(listProblem('nexus')).toContain('Could not reach')
  const app = await Bun.file(new URL('./App.tsx', import.meta.url)).text()
  expect(app).toContain('!current.hasKey || current.signedIn ? signIn() : confirm.show(')
  expect(app).toContain('onClick={askSignIn}')
})

test('the title is clear of the pill when the sidebar is closed, and nothing points to Flisk Browser', async () => {
  const read = (path: string) => Bun.file(new URL(path, import.meta.url)).text()
  const [css, swift, page] = await Promise.all([read('./shell.css'), read('../../mac/FliskCode.swift'), read('./agent.ts')])
  // the closed sidebar is 48px wide; in the Mac app the pill with the window buttons ends before x 136
  const pads = [...css.matchAll(/Expand sidebar"\]\) \.fl-(?:chat|main)[^{]*\{ padding-left: (\d+)px/g)].map((m) => 48 + Number(m[1]))
  expect(pads).toHaveLength(2)
  for (const x of pads) expect(x).toBeGreaterThan(136)
  for (const text of [swift, page]) expect(text).not.toMatch(/flisk[ ./-]*browser|openBrowser/i)
  expect(css).toContain('.fl-topleft > .fl-title { flex: 0 1 auto; max-width: 330px; }')
  expect(css).toContain('.fl-topleft > .fl-title { min-width: 120px; flex-shrink: 1; }')
})

test('every popover opens above or below its button', async () => {
  // Astryx knows 'above' and 'below'; 'top' and 'bottom' fell back to the side and covered the button
  for (const file of ['App.tsx', 'Limits.tsx']) expect(await Bun.file(new URL(`./${file}`, import.meta.url)).text()).not.toMatch(/placement="(top|bottom)"/)
})

test('the Factory mark is in the task header, and takes no room from the names in the list', async () => {
  const app = await Bun.file(new URL('./App.tsx', import.meta.url)).text()
  expect(app.match(/title="A Factory run made this task and runs it"/g)).toHaveLength(1)
  expect(app).toMatch(/className="fl-title"[^\n]*\n[^\n]*\n\s*\{byFactory\(agent\.active\) && /)
  expect(app).toContain("task.factory && 'Made by Factory'")
  // the header reads the task as the server sends it
  expect(byFactory({ title: 'My name for it', goal: { text: '[factory:1645d433:item-1] Build' } })).toBe(true)
  expect(byFactory({ title: 'Fix [factory:x] parsing' })).toBe(false)
  expect(byFactory(null)).toBe(false)
})

test("a Factory's mark is not part of the title", () => {
  expect(readableTitle('[factory:1645d433:plan] Plan the checkout')).toBe('Plan the checkout')
  expect(readableTitle('Fix [factory:x] parsing')).toBe('Fix [factory:x] parsing')
  // The task list marks what a run made; a person's own task that only names the mark is not one (#273).
  const list = sidebarTasks([{ id: 1, title: 'My name for it', goal: { text: '[factory:1645d433:item-1] Build' } }, { id: 2, title: 'Fix [factory:x] parsing' }] as never)
  expect(list.map((t) => t.factory)).toEqual([true, false])
})

// The saved default mode for new tasks.
import { afterCreate, DEFAULT_MODES, startMode } from './default-mode'

describe('the default mode for new tasks', () => {
  test('a restart starts on each saved value', () => {
    expect(DEFAULT_MODES).toEqual(['ask', 'autopilot', 'babysit', 'factory-co', 'factory-auto'])
    expect(startMode('ask', true)).toMatchObject({ mode: 'ask', babysit: false, factory: null, confirm: false })
    expect(startMode('autopilot', true)).toMatchObject({ mode: 'autopilot', babysit: false, factory: null, confirm: false })
    expect(startMode('babysit', true)).toMatchObject({ mode: 'autopilot', babysit: true, factory: null, confirm: false })
    expect(startMode('factory-co', false)).toMatchObject({ mode: 'ask', babysit: false, factory: 'co', confirm: false })
    expect(startMode('factory-auto', false)).toMatchObject({ mode: 'ask', babysit: false, factory: 'auto', confirm: false })
  })
  test('nothing saved, or an unknown value, is Co-pilot', () => {
    for (const v of [undefined, null, '', 'turbo']) expect(startMode(v, true)).toMatchObject({ value: 'ask', mode: 'ask', factory: null, confirm: false })
  })
  test('Autopilot or Babysit as default still needs the confirmation until it is given', () => {
    expect(startMode('autopilot', false).confirm).toBe(true)
    expect(startMode('babysit', false).confirm).toBe(true)
    expect(startMode('autopilot', true).confirm).toBe(false)
    expect(startMode('ask', false).confirm).toBe(false)
  })
  test('the page reads it from /api/status and no menu pick writes it', () => {
    const agent = readFileSync(new URL('./agent.ts', import.meta.url), 'utf8')
    const app = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
    expect(agent).toContain('startMode(r.body?.defaultMode')
    expect(agent).toContain("setMode('autopilot')")
    expect(app.match(/defaultMode: value/g)).toHaveLength(2)
    expect(app).toContain('Default mode for new tasks')
    expect(app).toContain('Auto-Factory starts its own plans')
    expect(app).toContain("change('factoryAutoStart', v, autoStart)")
    // A token limit is saved on Enter or on leaving the field: a half-typed "100" would stop a running task at 1M.
    expect(app).toContain('onBlur={() => saveCeiling(key)}')
    expect(app).not.toContain('onChange={(v) => saveCeiling')
    const pick = app.slice(app.indexOf('const pickMode = (v) =>'), app.indexOf('const soon ='))
    expect(pick).not.toContain('/api/settings')
  })
})

test('a one-task override of a Babysit default does not lose the default for the next new task', () => {
  const next = afterCreate({ '': false }, '7', 'babysit')
  expect(next['']).toBe(true)
  expect(next['7']).toBeUndefined()
  expect(afterCreate({ '': true }, '8', 'babysit')).toMatchObject({ '': true, '8': true })
  expect(afterCreate({ '': true }, '9', 'ask')).toMatchObject({ '': false, '9': true })
})

test('a failed confirmation request does not let the task be made in Autopilot', () => {
  const agent = readFileSync(new URL('./agent.ts', import.meta.url), 'utf8')
  expect(agent).toContain("(await autopilotState(fetchImpl).catch(() => 'off')) !== 'on') return false")
})

test('a landing card keeps the words already typed, and another card only swaps the prompt', () => {
  const prompts = ['Fix the bug in', 'Write tests for']
  expect(withSuggestion('', prompts[0]!, prompts)).toBe('Fix the bug in: ')
  expect(withSuggestion('the login page', prompts[0]!, prompts)).toBe('Fix the bug in: the login page')
  expect(withSuggestion('Fix the bug in: the login page', prompts[1]!, prompts)).toBe('Write tests for: the login page')
})

test('a message that did not get through comes back with its images attached, not only named', () => {
  const image = { name: 'a.png', mediaType: 'image/png', base64: 'AA==' }
  const sent = withFiles('look at this', [{ name: 'n.txt', text: 'hi' }, { name: 'a.png', image }])
  const back = takeBack(sent, [image])
  expect(back.files).toEqual([{ name: 'a.png', image }])
  expect(back.text).toBe('look at this\n\nAttached file: n.txt\n```\nhi\n```')
  expect(takeBack('plain')).toEqual({ text: 'plain', files: [] })
})

test('the update offer shows once per version over the composer, and always in Settings (ADR-180)', async () => {
  const { updateText } = await import('./AppUpdate')
  const u = { current: '0.4.0', latest: '0.5.0' }
  expect(updateText(null)).toBe(null)
  expect(updateText({ current: '0.4.0' })).toBe(null)
  expect(updateText({ current: '0.4.0' }, { asked: true })?.title).toBe('Flisk Code 0.4.0 is the newest version')
  expect(updateText(u)?.button).toBe('Update to 0.5.0')
  expect(updateText(u, { put: '0.5.0' })).toBe(null)
  expect(updateText(u, { put: '0.5.0', asked: true })?.button).toBe('Update to 0.5.0')
  expect(updateText({ ...u, step: 'waiting' }, { put: '0.5.0' })?.title).toBe('Flisk Code 0.5.0 is ready')
  // An automatic update (ADR-191) downloads quietly and then offers a restart now.
  expect(updateText({ ...u, step: 'downloading', auto: true })).toBe(null)
  expect(updateText({ ...u, step: 'downloading', auto: true }, { asked: true })?.title).toBe('Downloading Flisk Code 0.5.0')
  expect(updateText({ ...u, step: 'waiting', auto: true })?.button).toBe('Restart now')
  expect(updateText({ ...u, step: 'waiting', auto: true }, { put: '0.5.0' })).toBe(null)
  expect(updateText({ ...u, problem: 'No.' })).toMatchObject({ error: true, button: 'Try again' })
  // A failed daily check is not worth a banner; in Settings it is said.
  expect(updateText({ current: '0.4.0', problem: 'No.' })).toBe(null)
  expect(updateText({ current: '0.4.0', problem: 'No.' }, { asked: true })?.title).toBe('No.')
})
