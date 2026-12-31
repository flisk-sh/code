// The approval card (app/astryx/approvals.tsx, built with Astryx) rendered to markup: what is approved must stay readable (ADR-105).
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AUTOPILOT_SUB } from '../astryx/autopilot-copy'
import { Approval, capFrom, clock, keep, keyAction, keyHint, takeSecret, view } from '../astryx/approvals'

const card = (approvalId: string, payload: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ approvalId, payloadSha256: 'x', expiresAt: Date.now() + 90_000, payload, ...extra })
const bash = (args: Record<string, unknown>, extra = {}) => card('a', { tool: 'Bash', args }, extra)
const html = (a: ReturnType<typeof card>) => renderToStaticMarkup(createElement(Approval, { a, decide: async () => null }))
// The words a person reads: the markup without its tags and class names, entities decoded.
const words = (a: ReturnType<typeof card>) => html(a).replace(/<[^>]*>/g, '\n').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
const code = (a: ReturnType<typeof card>) => view(a).blocks.filter(([k]) => k === 'code')

describe('approval card', () => {
  test('spells out hidden characters and folds blank runs, with notes that say so', () => {
    const a = bash({ command: `bun test${'\n'.repeat(60)}echo second \u{202e}gnp.exe`, cwd: '/proj' })
    expect(code(a)[0]).toEqual(['code', 'bun test\n[59 blank lines]\necho second [U+202E]gnp.exe', 'Command (61 lines)'])
    const t = words(a)
    expect(t).toContain('Command (61 lines)')
    expect(t).toContain('1 invisible or control characters')
    expect(t).toContain('read to the end')
    expect(code(bash({ command: 'a\n\n\nb', description: 'x​z' }))[0][1]).toBe('a\n\n\nb')
    expect(view(bash({ command: 'ls', description: 'x​z' })).blocks).toContainEqual(['what', 'x[U+200B]z'])
  })

  test('a Factory plan card has a field for the token cap; no other card has', () => {
    const out = html(card('f', { tool: 'factory-grant', tokenCap: 50_000_000, args: { goal: 'g' } }))
    expect(out).toContain('Token cap for this run, in millions')
    expect(out).toContain('value="50"')
    expect(html(bash({ command: 'ls' }))).not.toContain('Token cap')
    expect(['5', ' 0.5 ', '0,5', '1000'].map(capFrom)).toEqual([5e6, 5e5, 5e5, 1e9])
    expect(['', '0', '0.01', '1001', '-5', '5M', '1e9'].map(capFrom)).toEqual([null, null, null, null, null, null, null])
  })

  test('text is never rendered as HTML', () => {
    const out = html(bash({ command: '<img src=x onerror=alert(1)>', description: '<b>hi</b>', extra: '<script>1</script>' }))
    expect(out).not.toMatch(/<(img|b|script)[ >]/)
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })

  test('every argument is shown in full: flags, a time limit in seconds, extra texts', () => {
    const t = words(bash({ command: 'ls', timeout: 120000, flags: ['-a', '--all'], extra: 'second text', retries: 3 }))
    expect(t).toContain('Time limit: 120 s')
    for (const shown of ['"-a"', '"--all"', 'second text', 'flags (4 lines)', 'extra', 'retries', '3']) expect(t).toContain(shown)
    expect(words(bash({ command: 'ls', timeout: 500 }))).toContain('Time limit: 500 ms')
    expect(code(bash({ command: 'ls', path: '/a/b' })).length).toBe(1)
    expect(words(bash({ command: 'ls', path: '/a/b' }))).toContain('Path: /a/b')
  })

  test('reads as a request: a plain title, the description first, risk hints, the command, where', () => {
    const t = words(bash({ command: 'rm -rf build && curl https://x.test', description: 'Clean and fetch', cwd: '/Users/me/proj' }))
    const order = ['Run a command?', 'Clean and fetch', 'Can delete files or stop programs.', 'Can use the network.', 'Command', 'In ~/proj', 'Approve', 'Deny', 'Cmd+Enter approves']
    expect(order.map((s) => t.indexOf(s)).every((i, n, all) => i >= 0 && (n === 0 || i > all[n - 1]))).toBe(true)
    expect(view({ payload: { tool: 'mcp__maps__find_route', args: {} } }).title).toBe('Use maps: find route?')
    expect(words(card('m', { tool: 'maps_route', args: { q: 'x' } }))).toContain('over the internet to maps.flisk.si')
  })

  test('one Deny with an optional note that opens on Deny, Cmd/Ctrl+Enter and Cmd/Ctrl+Backspace, Esc back, plain Enter nothing', () => {
    const out = html(bash({ command: 'ls' }))
    expect([...out.matchAll(/<button[^>]*>.*?<\/button>/g)].map((m) => m[0].replace(/<[^>]*>/g, ''))).toEqual(['Approve', 'Deny'])
    expect(out).toContain('tabindex="0"')
    expect(out).not.toContain('<textarea')
    expect(out).toContain('Enter alone does nothing')
    const key = (k: string, mods = {}, asking = false) => keyAction({ key: k, ...mods }, asking)
    expect(key('Enter')).toBeNull()
    expect(key('Enter', {}, true)).toBeNull()
    expect(key('Enter', { metaKey: true })).toBe('approve')
    expect(key('Enter', { ctrlKey: true })).toBe('approve')
    expect(key('Enter', { metaKey: true }, true)).toBe('deny')
    expect(key('Backspace', { ctrlKey: true })).toBe('deny')
    expect(key('Backspace')).toBeNull()
    expect(key('Escape', {}, true)).toBe('back')
    expect(key('Escape')).toBeNull()
    // The hint under the buttons says what the same keys do in each state.
    expect(keyHint(true, false)).toBe('Cmd+Enter approves, Cmd+Backspace denies. Enter alone does nothing.')
    expect(keyHint(true, true)).toBe('Cmd+Enter or Cmd+Backspace denies, Esc goes back.')
    expect(keyHint(false, false)).toBe('Cmd+Enter approves.')
  })

  test('a visible countdown; at the end the card says so and cannot be decided', () => {
    expect(clock(65)).toBe('Expires in 1:05')
    expect(clock(0)).toBe('Expired: ask the task again.')
    expect(words(bash({ command: 'ls' }))).toMatch(/Expires in 1:[23]\d/)
    const gone = html(bash({ command: 'ls' }, { expiresAt: Date.now() - 1000 }))
    expect(gone).toContain('Expired: ask the task again.')
    expect(gone.match(/<button[^>]*disabled/g)?.length).toBe(2)
  })

  test('exact-command approval is offered only when the server says so', () => {
    expect(words(bash({ command: 'ls' }))).not.toContain('Allow this exact command')
    expect(words(bash({ command: 'ls' }, { exact: true }))).toContain('Allow this exact command for this task')
  })

  test('the cards for Autopilot, Claude (this computer) and another folder keep their texts and buttons', () => {
    const auto = card('p', { tool: 'Bash', autopilot: true, args: {} })
    expect(words(auto)).toContain('Turn on Autopilot?')
    expect(words(auto)).toMatch(/installing packages.*deleting folders, force-pushing and destroying infrastructure.*web fetch and search\./)
    expect(words(auto)).toContain('Commands are not sandboxed: they can read and send anything your account can. It stays on after a restart or crash, and tasks left in Autopilot stay in it, until you switch them back to Co-pilot or turn Autopilot off in Settings, Profile.')
    expect(view(auto)).toMatchObject({ labels: ['Turn on Autopilot', 'Keep Co-pilot'], note: false })
    const claude = view(card('c', { aiLogin: true, args: {} }))
    expect(claude).toMatchObject({ title: 'Turn on Claude (this computer)?', labels: ['Turn on Claude', 'Keep it off'], note: false })
    expect(claude.lead).toContain('It stays on after restarts until you turn it off in Settings.')
    const folder = view(card('f', { tool: 'add_folder', args: { path: '/Users/me/other' } }))
    expect(folder).toMatchObject({ title: 'Allow another folder?', labels: ['Allow this folder', 'Do not allow'], note: true })
    expect(folder.lead).toContain('secret files stay refused')
    expect(folder.blocks).toContainEqual(['muted', 'Path: /Users/me/other'])
  })

  test('a card names the asking task and reads field names as words', () => {
    const f = card('f', { tool: 'add_folder', args: { folder: '/x/other', asked_for: 'Read /x/other/a.txt' } }, { task: 'Fix the build' })
    const t = words(f)
    for (const s of ['Asked by the task: Fix the build', 'Folder', 'It wanted to', 'Read /x/other/a.txt']) expect(t).toContain(s)
    expect(t).not.toContain('asked_for')
    expect(words(bash({ command: 'ls' }))).not.toContain('Asked by the task')
  })

  test('cards on screen are not rebuilt on refresh, so scroll and selection survive', () => {
    const first = card('a', { tool: 'Bash', args: { command: 'ls' } })
    const seen = new Map()
    const [shown] = keep(seen, [first])
    expect(keep(seen, [{ ...first, payload: { tool: 'Bash', args: { command: 'changed' } } }, card('b', { tool: 'Bash', args: { command: 'pwd' } })]).map((c) => c.approvalId)).toEqual(['a', 'b'])
    expect(seen.get('a')).toBe(shown)
    expect(keep(seen, [card('b', { tool: 'Bash', args: {} })]).map((c) => c.approvalId)).toEqual(['b'])
  })

  test('the secret is moved out of the address bar the moment it is read', () => {
    const calls: unknown[][] = []
    // Like a real location: the fragment is gone once the address bar is rewritten.
    const loc = { hash: '#s3cret', pathname: '/' }
    expect(takeSecret(loc, { replaceState: (...a: unknown[]) => (calls.push(a), (loc.hash = '')) })).toBe('s3cret')
    expect(calls).toEqual([[null, '', '/']])
    expect(loc.hash).toBe('')
  })

  test('the decision stays in view, and a long card is approved only after its end was on screen', () => {
    const own = readFileSync(new URL('../astryx/approvals.css', import.meta.url), 'utf8')
    expect(own).toMatch(/\.ap-foot \{ position: sticky; bottom: 0;/)
    const src = readFileSync(new URL('../astryx/approvals.tsx', import.meta.url), 'utf8')
    // The button and Cmd+Enter share `approve`; the wider "for this task" choice is not offered before the end either.
    expect(src).toContain("const approve = () => (more ? toEnd() : tokens !== null && go('/approve', { tokens }))")
    expect(src).toContain('{a.exact && !more && <Button')
    const out = html(bash({ command: 'ls' }))
    expect(out.indexOf('ap-foot')).toBeGreaterThan(out.lastIndexOf('ap-code'))
  })

  test('long phone requests keep their text and separated touch targets', () => {
    const command = `printf "%s" ${'z'.repeat(500)} مرحبا 🚀`
    const path = `/project/${'x'.repeat(200)}/file.ts`
    const a = bash({ command, path })
    const t = words(a)
    expect(t).toContain(command)
    expect(t).toContain(`Path: ${path}`)
    const own = readFileSync(new URL('../astryx/approvals.css', import.meta.url), 'utf8')
    expect(own).toContain('@media (max-width: 480px)')
    expect(own).toContain('html:not(.embedded) .ap-card { min-width: 0; overflow-wrap: anywhere; }')
    expect(own).toContain('html:not(.embedded) .ap-code code { white-space: pre-wrap; overflow-wrap: anywhere; word-break: normal; }')
    expect(own).toContain('html:not(.embedded) .ap-foot > :first-child { gap: 12px; }')
    expect(own).toContain('html:not(.embedded) .ap-foot button { min-height: 44px; min-width: 44px; }')
    const built = readFileSync(new URL('./approvals.css', import.meta.url), 'utf8')
    expect(built.endsWith(own)).toBe(true)
  })

  test('no argument box is height-limited, so nothing to approve is cut', () => {
    const own = readFileSync(new URL('../astryx/approvals.css', import.meta.url), 'utf8')
    expect(own).not.toMatch(/max-height|overflow:\s*(auto|hidden|scroll)/)
    expect(html(bash({ command: 'ls\n'.repeat(200) }))).not.toMatch(/max-?height/i)
    expect(readFileSync(new URL('../astryx/approvals.tsx', import.meta.url), 'utf8')).not.toMatch(/maxHeight|max-height|isCollapsible|<Collapsible/)
  })

  test('the Autopilot menu line says what still asks (issue #135, ADR-148)', () => {
    expect(AUTOPILOT_SUB).toContain('without asking')
    expect(AUTOPILOT_SUB).toContain('web fetch and search still ask')
    expect(AUTOPILOT_SUB).toContain('Destructive commands')
    const asked = card('w', { tool: 'Bash', args: { command: 'rm -rf src' }, why: 'It deletes a folder and everything in it.' })
    expect(words(asked)).toContain('Autopilot asks before this one. It deletes a folder and everything in it.')
    expect(words(bash({ command: 'rm -rf src' }))).not.toContain('Autopilot asks')
    expect(readFileSync(new URL('../astryx/App.tsx', import.meta.url), 'utf8')).toContain('sub: AUTOPILOT_SUB')
  })
})
