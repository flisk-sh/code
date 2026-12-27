// Integration render tests: panels.js and dom.js run against a minimal fake DOM defined below (no deps).
import { beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { renderApprovals, renderChanges, renderGit, renderGoal, renderTasks, renderTranscript } from './panels.js'

class FakeNode {
  parentNode: FakeEl | null = null
  detach() {
    if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((c) => c !== this)
    this.parentNode = null
  }
}

class FakeText extends FakeNode {
  constructor(public data: string) {
    super()
  }
  get textContent(): string {
    return this.data
  }
}

class FakeEl extends FakeNode {
  children: FakeNode[] = []
  attrs = new Map<string, string>()
  listeners = new Map<string, Array<(e: unknown) => void>>()
  hidden = false
  constructor(
    public tagName: string,
    public namespaceURI = '',
  ) {
    super()
  }
  get className(): string {
    return this.attrs.get('class') ?? ''
  }
  set className(v: string) {
    this.attrs.set('class', String(v))
  }
  get classes(): string[] {
    return this.className.split(/\s+/).filter(Boolean)
  }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, String(v))
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null
  }
  addEventListener(type: string, fn: (e: unknown) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
  }
  private adopt(nodes: unknown[]): FakeNode[] {
    return nodes.map((n) => {
      const node = n instanceof FakeNode ? n : new FakeText(String(n))
      node.detach()
      node.parentNode = this
      return node
    })
  }
  append(...nodes: unknown[]) {
    this.children.push(...this.adopt(nodes))
  }
  prepend(...nodes: unknown[]) {
    this.children.unshift(...this.adopt(nodes))
  }
  replaceChildren(...nodes: unknown[]) {
    for (const c of this.children) c.parentNode = null
    this.children = []
    this.append(...nodes)
  }
  before(...nodes: unknown[]) {
    const parent = this.parentNode!
    const at = parent.children.indexOf(this)
    const added = parent.adopt(nodes)
    parent.children.splice(at, 0, ...added)
  }
  after(...nodes: unknown[]) {
    const parent = this.parentNode!
    const at = parent.children.indexOf(this)
    parent.children.splice(at + 1, 0, ...parent.adopt(nodes))
  }
  querySelector(sel: string): FakeEl | null {
    return qa(this, sel)[0] ?? null
  }
  get textContent(): string {
    return this.children.map((c) => c.textContent).join('')
  }
  set textContent(v: string) {
    this.replaceChildren(String(v ?? ''))
  }
}

// All element descendants of root, in document order.
function walk(root: FakeEl): FakeEl[] {
  return root.children.flatMap((c) => (c instanceof FakeEl ? [c, ...walk(c)] : []))
}

// Supports the selectors these panels need: a tag, class names, or both (for example "li.done").
function qa(root: FakeEl, sel: string): FakeEl[] {
  const [, tag = '', classes = ''] = /^([a-z0-9]*)((?:\.[\w-]+)*)$/.exec(sel) ?? []
  const wanted = classes.split('.').filter(Boolean)
  return walk(root).filter((e) => (!tag || e.tagName === tag) && wanted.every((c) => e.classes.includes(c)))
}
const q = (root: FakeEl, sel: string): FakeEl => {
  const hit = qa(root, sel)[0]
  if (!hit) throw new Error(`no match for ${sel}`)
  return hit
}

const documentBody = { root: new FakeEl('body') }
const fakeDocument = {
  createElement: (tag: string) => new FakeEl(tag),
  createElementNS: (ns: string, tag: string) => new FakeEl(tag, ns),
  createTextNode: (s: string) => new FakeText(s),
  getElementById: (id: string) => walk(documentBody.root).find((e) => e.getAttribute('id') === id) ?? null,
}
;(globalThis as any).document = fakeDocument
;(globalThis as any).Node = FakeNode

// Mirrors the ids that index.html provides to the panels.
function mountShell() {
  const body = new FakeEl('body')
  const header = new FakeEl('header')
  const h1 = new FakeEl('h1')
  h1.setAttribute('id', 'active-title')
  header.append(h1)
  const ids: Array<[string, string]> = [
    ['sidebar-status', 'p'],
    ['task-list', 'ul'],
    ['transcript', 'div'],
    ['git-panel', 'div'],
    ['goal-panel', 'div'],
    ['approval-cards', 'div'],
    ['change-summary', 'div'],
    ['undo-result', 'div'],
  ]
  for (const [id, tag] of ids) {
    const node = new FakeEl(tag)
    node.setAttribute('id', id)
    body.append(node)
  }
  const undo = new FakeEl('button')
  undo.setAttribute('id', 'undo-button')
  body.append(header, undo)
  documentBody.root = body
  return { body, undo }
}

const panel = (id: string) => fakeDocument.getElementById(id) as FakeEl

beforeEach(() => {
  mountShell()
})

describe('sidebar rows', () => {
  test('groups rows by project, newest first, and flags the active task', () => {
    const now = Date.now()
    renderTasks(
      [
        { id: 'a', title: 'Old task', state: 'done', updatedAt: now - 3 * 3_600_000, project: 'flisk' },
        { id: 'b', title: 'Fix login', state: 'running', updatedAt: now - 5 * 60_000, project: 'flisk' },
        { id: 'c', title: 'Loose task', state: 'bogus', updatedAt: now - 2 * 86_400_000 },
      ],
      'b',
    )
    const groups = qa(panel('task-list'), 'li.project-group')
    expect(groups.map((g) => q(g, '.project-name').textContent)).toEqual(['flisk', 'Tasks'])
    expect(qa(groups[0], '.task-title').map((t) => t.textContent)).toEqual(['Fix login', 'Old task'])

    const active = q(panel('task-list'), '.task-item.active')
    expect(active.getAttribute('data-id')).toBe('b')
    expect(active.getAttribute('aria-current')).toBe('true')
    expect(active.getAttribute('aria-label')).toBe('Fix login, Running')
    expect(qa(active, 'span.task-dot')).toHaveLength(1)
    expect(q(active, '.task-age').textContent).toBe('5m')

    const idle = q(panel('task-list'), '.task-item.state-idle')
    expect(idle.getAttribute('aria-current')).toBeNull()
    expect(q(idle, '.task-age').textContent).toBe('2d')
    expect(panel('sidebar-status').textContent).toBe('')
  })

  test('shows the empty-state line when there are no tasks', () => {
    renderTasks([], null)
    expect(panel('sidebar-status').textContent).toBe('No tasks yet.')
    expect(qa(panel('task-list'), 'li')).toHaveLength(0)
  })
})

describe('transcript tool lines', () => {
  test('folds tool messages into one steps group with verb lines, counts and file chips', () => {
    renderTranscript(
      [
        { role: 'user', content: 'Please fix `build`' },
        { role: 'tool', content: 'Explored src/app.js' },
        { role: 'tool', content: 'Ran bun test' },
        { role: 'tool', content: 'Edited app/web/panels.js +12 -3' },
        { role: 'assistant', content: 'Done.' },
      ],
      true,
    )
    const box = panel('transcript')
    expect(q(box, 'div.message.user').textContent).toContain('You')
    expect(qa(box, 'code.inline-code')[0].textContent).toBe('build')

    const steps = q(box, 'details.steps')
    expect(q(steps, 'summary').textContent).toBe('3 steps')
    const lines = qa(steps, 'div.activity-line')
    expect(lines).toHaveLength(3)

    expect(q(lines[0], '.activity-verb').textContent).toBe('Explored')
    expect(q(lines[0], 'use').getAttribute('href')).toBe('#i-search')
    expect(q(lines[0], '.file-name').textContent).toBe('src/app.js')
    expect(q(lines[0], '.file-type').textContent).toBe('JS')

    expect(q(lines[1], 'code.command').textContent).toBe('bun test')
    expect(q(lines[1], 'use').getAttribute('href')).toBe('#i-terminal')

    expect(q(lines[2], 'use').getAttribute('href')).toBe('#i-pencil')
    expect(q(lines[2], '.file-name').textContent).toBe('app/web/panels.js')
    expect(q(lines[2], '.stat-add').textContent).toBe('+12')
    expect(q(lines[2], '.stat-del').textContent).toBe('-3')

    expect(qa(box, 'div.message').at(-1)?.textContent).toContain('Done.')
  })

  test('asks for a task when none is active', () => {
    renderTranscript([], false)
    expect(panel('transcript').textContent).toContain('Where should we start?')
  })
})

describe('files-changed card', () => {
  test('lists files with kind chips and moves the page Undo button into the card', () => {
    const { undo } = mountShell()
    renderChanges({
      task: 't1',
      files: [
        { path: 'app/web/panels.js', added: 12, removed: 3 },
        { path: 'README.md', added: 1, removed: 0 },
      ],
      added: 13,
      removed: 3,
    })
    const card = q(panel('change-summary'), '.changes-card')
    expect(q(card, '.changes-title').textContent).toBe('2 files changed')
    expect(qa(q(card, '.changes-head'), '.stat-add')[0].textContent).toBe('+13')
    expect(undo.parentNode?.classes).toContain('changes-head')
    expect(undo.hidden).toBe(false)

    expect(q(card, 'details.changes-files').getAttribute('open')).toBeNull()
    const rows = qa(card, 'li.change-row')
    expect(rows).toHaveLength(2)
    expect(q(rows[0], '.file-name').textContent).toBe('app/web/panels.js')
    expect(q(rows[1], '.file-type').classes).toContain('kind-md')
    expect(q(rows[0], '.stat-del').textContent).toBe('-3')
  })

  test('hides Undo when there is nothing to undo', () => {
    const { undo } = mountShell()
    renderChanges({ task: 't1', files: [], added: 0, removed: 0 })
    expect(undo.hidden).toBe(true)
    expect(q(panel('change-summary'), '.changes-title').textContent).toBe('0 files changed')

    renderChanges(null)
    expect(panel('change-summary').textContent).toContain('No changes recorded.')
    expect(undo.hidden).toBe(true)
  })
})

describe('goal checklist', () => {
  test('marks finished items done with strikethrough styling and shows progress', () => {
    renderGoal({
      text: 'Restyle the app',
      state: 'running',
      checklist: [
        { id: '1', label: 'Sidebar', done: true },
        { id: '2', label: 'Composer', done: false },
      ],
      budget: { unit: 'steps', budget: { ceiling: 10, used: 4 } },
    })
    const box = panel('goal-panel')
    expect(q(box, '.goal-state').textContent).toBe('Working')
    const [doneItem, todoItem] = qa(box, 'li')
    expect(doneItem.classes).toContain('done')
    expect(q(doneItem, '.check-label').textContent).toBe('Sidebar')
    expect(q(doneItem, 'use').getAttribute('href')).toBe('#i-check-circle')
    expect(todoItem.classes).toContain('todo')
    expect(qa(todoItem, 'use')).toHaveLength(0)
    expect(q(box, 'progress').getAttribute('value')).toBe('1')
    expect(q(box, 'progress').getAttribute('max')).toBe('2')
    expect(box.textContent).toContain('Budget: 4 of 10 steps')
  })

  test('shows a placeholder without a goal', () => {
    renderGoal(null)
    expect(panel('goal-panel').textContent).toBe('No goal for this task.')
  })
})

describe('git tools rows', () => {
  test('renders change, branch and commit rows, and the branch chip in the top bar', () => {
    renderTasks([{ id: 't', title: 'Work', project: 'flisk' }], 't')
    renderChanges({ task: 't', files: [], added: 12, removed: 3 })
    renderGit({
      branch: 'feature/x',
      changes: [
        { path: 'src/a.ts', status: 'M' },
        { path: 'new.md', status: '??' },
      ],
      commits: [{ hash: 'abcdef1234', subject: 'feat: add panel' }],
    })
    const box = panel('git-panel')
    const rows = qa(box, 'div.git-row')
    expect(rows).toHaveLength(3)
    expect(q(rows[0], '.git-label').textContent).toBe('Changes')
    expect(q(rows[0], '.stat-add').textContent).toBe('+12')
    expect(q(rows[0], '.stat-del').textContent).toBe('-3')
    expect(q(rows[1], '.git-label').textContent).toBe('feature/x')
    expect(q(rows[2], '.git-trail').textContent).toBe('feat: add panel')

    // The Git tools card lists no files; the files-changed card under the transcript carries them.
    expect(qa(box, 'li.git-change')).toHaveLength(0)
    expect(panel('topbar-chips').textContent).toContain('feature/x')
  })

  test('shows zero stats when no change summary is known, and a hint when git data is missing', () => {
    renderChanges(null)
    renderGit({ branch: 'main', changes: [], commits: [] })
    const rows = qa(panel('git-panel'), 'div.git-row')
    expect(q(rows[0], '.stat-add').textContent).toBe('+0')
    expect(q(rows[0], '.stat-del').textContent).toBe('-0')
    expect(q(rows[2], '.git-trail').textContent).toBe('...')

    renderGit(null)
    expect(panel('git-panel').textContent).toBe('No git data for this task.')
  })
})

describe('git tools commit row and duplicate heading', () => {
  const view = {
    title: 'Git',
    error: null,
    branchLabel: 'main',
    syncLabel: '2 ahead',
    summary: '',
    empty: true,
    emptyText: 'Clean',
    rows: [],
    commitDraft: '',
    sensitive: [],
  }

  test('the third git row is labelled Commit and shows the latest subject, else the sync state', () => {
    renderChanges(null)
    renderGit(view)
    let rows = qa(panel('git-panel'), 'div.git-row')
    expect(q(rows[2], '.git-label').textContent).toBe('Commit')
    expect(q(rows[2], '.git-trail').textContent).toBe('2 ahead')

    renderGit({ ...view, commits: [{ hash: 'abc', subject: 'fix: trust links' }] })
    rows = qa(panel('git-panel'), 'div.git-row')
    expect(q(rows[2], '.git-label').textContent).toBe('Commit')
    expect(q(rows[2], '.git-trail').textContent).toBe('fix: trust links')
  })

  test('the Git tools card has no duplicate Changes heading; the files-changed card keeps its id', () => {
    const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
    expect(html).not.toMatch(/<h3 class="sub-heading">Changes<\/h3>/)
    expect(html).toMatch(/<div id="change-summary">/)
  })
})

describe('shared rendering contract', () => {
  test('every icon points at a symbol in the index.html sprite and the checklist strikes done items', () => {
    const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
    const symbols = new Set([...html.matchAll(/<symbol id="(i-[\w-]+)"/g)].map((m) => m[1]))
    renderTasks([{ id: 't', title: 'Work', project: 'flisk' }], 't')
    renderGit({ branch: 'main', changes: [{ path: 'a.ts', status: 'M' }], commits: [] })
    renderGoal({ text: 'g', state: 'done', checklist: [{ id: '1', label: 'x', done: true }], budget: { unit: 'steps', budget: { ceiling: 1, used: 1 } } })
    renderApprovals([])
    const hrefs = walk(documentBody.root)
      .filter((e) => e.tagName === 'use')
      .map((e) => e.getAttribute('href') ?? '')
    expect(hrefs.length).toBeGreaterThan(0)
    for (const href of hrefs) expect(symbols.has(href.slice(1))).toBe(true)

    const css = readFileSync(new URL('./components.css', import.meta.url), 'utf8')
    expect(css).toMatch(/\.checklist li\.done \.check-label\s*\{[^}]*line-through/)
  })
})

describe('goal and progress empty states', () => {
  test('a goal without budget or text renders no "null" and no budget line', () => {
    renderGoal({ text: null, state: null, checklist: [] })
    expect(panel('goal-panel').textContent).not.toMatch(/null|undefined|Budget:/)
  })

  test('the Goal card shows the Complete label and the steps, time and tokens line', () => {
    renderGoal({
      text: 'Ship it',
      state: 'done',
      elapsedMs: 120_000,
      tokens: 89_000,
      checklist: [{ id: '1', label: 'x', done: true }],
      budget: { unit: 'steps', budget: { ceiling: 5, used: 5 } },
    })
    const box = panel('goal-panel')
    expect(q(box, '.goal-state').textContent).toBe('Complete')
    expect(q(box, '.goal-meta').textContent).toBe('1/1 · 2m · 89K tokens')
  })

  test('an empty checklist shows a hint instead of a 0 of 0 bar', () => {
    renderGoal({ text: 'g', state: 'idle', checklist: [] })
    const box = panel('goal-panel')
    expect(box.textContent).toContain('No checklist items yet')
    expect(box.textContent).not.toContain('0 of 0')
    expect(qa(box, 'progress')).toHaveLength(0)
  })
})

// The Astryx Details panel (app/astryx/App.tsx) rendered to markup: with no task selected it shows the project's
// own content only, so no Goal or Progress card and no "this task" wording (issue #133).
describe('astryx details panel', () => {
  // agent.ts reads window and location when it loads, as it does in a browser; stand in for them before the import.
  // The fake DOM above is for the classic panels and React's browser entry misreads it, so hide it while the panel
  // renders to markup (the approval-card test renders Astryx markup the same way, with no document at all).
  const renderOf = async (module: string, name: string, props: Record<string, unknown>) => {
    const g = globalThis as any
    const fake = { document: g.document, Node: g.Node, requestAnimationFrame: g.requestAnimationFrame }
    g.document = undefined
    g.Node = undefined
    g.location ??= new URL('http://localhost/')
    g.window ??= g
    // With a `window`, Astryx's entry animation asks for a frame; nothing paints here, so a timer stands in.
    g.requestAnimationFrame ??= (fn: () => void) => setTimeout(fn, 0)
    try {
      const [mod, { createElement }, { renderToStaticMarkup }] = await Promise.all([
        module === 'Factory' ? import('../astryx/Factory') : module === 'Changes' ? import('../astryx/Changes') : module === 'Scheduled' ? import('../astryx/Scheduled') : import('../astryx/App'),
        import('react'),
        import('react-dom/server'),
      ])
      return renderToStaticMarkup(createElement((mod as any)[name], props))
    } finally {
      g.document = fake.document
      g.Node = fake.Node
      g.requestAnimationFrame = fake.requestAnimationFrame
    }
  }
  const render = (agent: Record<string, unknown>) => renderOf('App', 'Details', { agent, onOpen: () => {} })
  // The words a person reads: the markup without its tags, entities decoded.
  const words = (html: string) => html.replace(/<[^>]*>/g, '\n').replace(/&#x27;/g, "'").replace(/&amp;/g, '&')
  const git = { branchLabel: 'main', rows: [{ key: 'README.md', path: 'README.md', statusLabel: 'M', conflicted: false }] }
  const base = { active: null, activeId: null, lost: false, goal: null, approvals: [], rawTasks: [], changes: null, git }

  test('no task selected: working-tree changes only, no Goal, Progress or "this task"', async () => {
    const text = words(await render(base))
    expect(text).toContain('Working tree changes')
    expect(text).toContain("The project folder's uncommitted files, not a task's.")
    expect(text).not.toMatch(/this task|"Goal"|Goal\n|Progress\n|No goal for this task|Nothing to show yet/)
  })

  test('Rail Open Workspace opens the Mac folder chooser', async () => {
    const props = { agent: { demo: false, status: {}, tasks: [] }, planning: null, handleRef: null, routineCount: 0 }
    const rail = (extra: Record<string, unknown>) => renderOf('App', 'Rail', { ...props, ...extra }).catch((e) => `ERR ${e}`)
    const withRow = words(await rail({ onChooseFolder: () => {} }))
    const without = words(await rail({}))
    expect(withRow).not.toContain('ERR ')
    expect(withRow).toContain('Open Workspace')
    expect(without).not.toContain('Open Workspace')
  })

  test('a selected task keeps the Goal and Progress cards and the Changes label', async () => {
    const text = words(await render({ ...base, active: { id: '1' }, activeId: '1' }))
    expect(text).toContain('Changes')
    expect(text).not.toContain('Working tree changes')
    expect(text).toContain('No goal for this task.')
    expect(text).toContain('Nothing to show yet.')
  })

  test('Details and the Changes failure pane say Flisk Code refuses because of a setting, in the same words', async () => {
    const { friendlyGitError } = await import('./git-panel-view.js')
    for (const reason of ['refused: repo config sets filter.lfs', 'refused: repo config sets [include]', 'status: refused: repo config sets core.sshcommand, filter.lfs']) {
      const { error, hint } = friendlyGitError(reason)
      const details = words(await render({ ...base, git: { error, hint, rows: [] } }))
      const pane = words(await renderOf('Changes', 'ChangesFailure', { reason, actions: null }))
      for (const t of [details, pane]) {
        expect(t).toContain(error)
        expect(t).toContain(hint)
        expect(t).not.toContain('Git refused')
        expect(t).not.toContain('status:')
      }
    }
    const lfs = words(await renderOf('Changes', 'ChangesFailure', { reason: 'refused: repo config sets filter.lfs', actions: null }))
    expect(lfs).toContain('Git LFS filters run a program, so Flisk Code does not read git here. Git in a terminal still works.')
    const raw = words(await renderOf('Changes', 'ChangesFailure', { reason: 'fatal: refused in /home/core.fsmonitor/x', actions: null }))
    expect(raw).toContain('Git status is unavailable')
    expect(raw).not.toContain('/home')
    expect(raw).not.toContain('core.fsmonitor')
  })

  // The Factory question card (ADR-158): drawn from the run the way the app draws it.
  test('the question card names itself, lists each question with its options as buttons, and offers typing', async () => {
    const { cardOf } = await import('../astryx/factory-steps')
    const run = { id: 'r', state: 'asking', questions: ['Which branch?', 'Add tests?'], choices: [['main', 'develop'], []] }
    const factory = { card: cardOf(run), run, picks: {}, error: '', pick: () => {}, answer: async () => true, answerWith: async () => true }
    const html = await renderOf('Factory', 'QuestionCard', { factory, value: '', onType: () => {}, onSent: () => {} })
    expect(html).toContain('aria-label="Factory question"')
    const text = words(html)
    expect(text).toContain('Which branch?')
    expect(text).toContain('Add tests?')
    expect(html.match(/<button[^>]*>[\s\S]*?<\/button>/g)!.map((b) => words(b).trim()).filter(Boolean)).toContain('develop')
    expect(text).toContain('or type your own answer below')
    // Two questions: the card sends once, with a button that waits for a pick of each.
    expect(text).toContain('Answer Factory')
    expect(html).toMatch(/<button[^>]*disabled[^>]*>[\s\S]*?Answer Factory/)
  })
  // The chat task's card (ADR-168): the same component, drawn from an ask block of the latest message.
  test('the chat question card draws the ask block as buttons and plain text, and is not the Factory card', async () => {
    const { askCardOf } = await import('../astryx/factory-steps')
    const evil = '<img src=x onerror=alert(1)>'
    const body = JSON.stringify({ questions: [{ q: 'Which?', options: ['main', evil] }, { q: 'Tests?', options: ['yes', 'no'] }] })
    const rows = [{ kind: 'message', role: 'assistant', text: `Need a call.\n\`\`\`ask\n${body}\n\`\`\`` }]
    const factory = { card: askCardOf(rows), recard: (typed: string) => askCardOf(rows, {}, {}, typed), error: '', pick: () => {}, answer: async () => true, answerWith: async () => true }
    const html = await renderOf('Factory', 'QuestionCard', { factory, value: '', onType: () => {}, onSent: () => {} })
    expect(html).toContain('aria-label="Question"')
    expect(html).not.toContain('Factory question')
    const text = words(html)
    expect(text).toContain('Which?')
    expect(text).toContain('Send answer')
    expect(text).not.toContain('Answer Factory')
    expect(text).toContain('or type your own answer below')
    // Hostile text is a button's words, never a tag.
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    // Several questions: sending waits for a pick of each.
    expect(html).toMatch(/<button[^>]*disabled[^>]*>[\s\S]*?Send answer/)
    expect(await renderOf('Factory', 'QuestionCard', { factory: { card: askCardOf([{ kind: 'message', role: 'user', text: 'x' }]) }, value: '', onType: () => {}, onSent: () => {} })).toBe('')
  })
  test('each scheduled routine can be edited', async () => {
    const r = { id: 'a', name: 'Issues', prompt: 'List them', schedule: { every: 'minutes', interval: 120 }, enabled: true, nextRun: null }
    const html = await renderOf('Scheduled', 'ScheduledPage', { status: {}, routines: { routines: [r] }, babysit: { watches: [] }, onNew: () => {}, onEdit: () => {}, onDelete: () => {} })
    expect(words(html)).toContain('Every 2 hours')
    expect(words(html)).toMatch(/\nEdit\n/)
  })
  test('QuestionCard offers Stop with a run, and none for a chat question', async () => {
    const { cardOf, askCardOf } = await import('../astryx/factory-steps')
    const run = { id: 'r', state: 'asking', questions: ['What next?'] }
    const stops = (h: string) => (h.match(/<button[^>]*>[\s\S]*?<\/button>/g) || []).filter((b) => words(b).trim() === 'Stop').length
    const props = { value: '', onType: () => {}, onSent: () => {} }
    expect(stops(await renderOf('Factory', 'QuestionCard', { factory: { card: cardOf(run), run, picks: {}, act: () => {} }, ...props }))).toBe(1)
    const rows = [{ kind: 'message', role: 'assistant', text: 'Need.\n```ask\n{"questions":[{"q":"Which?","options":["a"]}]}\n```' }]
    expect(stops(await renderOf('Factory', 'QuestionCard', { factory: { card: askCardOf(rows), recard: (t: string) => askCardOf(rows, {}, {}, t) }, ...props }))).toBe(0)
  })
  test('a question without options still shows, with only the typing line; no card when nothing is asked', async () => {
    const { cardOf } = await import('../astryx/factory-steps')
    const run = { id: 'r', state: 'asking', questions: ['What next?'] }
    const html = await renderOf('Factory', 'QuestionCard', { factory: { card: cardOf(run), run, picks: {}, error: 'The server said no.' }, value: '', onType: () => {}, onSent: () => {} })
    const text = words(html)
    expect(text).toContain('What next?')
    expect(text).toContain('or type your own answer below')
    expect(text).toContain('The server said no.')
    expect(text).not.toContain('Answer Factory')
    expect(await renderOf('Factory', 'QuestionCard', { factory: { card: null }, value: '', onType: () => {}, onSent: () => {} })).toBe('')
  })
})
