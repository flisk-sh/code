// Demo fixtures for the ?demo=1 page (reference screen). Plain data only: app.js renders these through the
// existing render functions and never calls the server in demo mode. Ages are minutes before "now", so the
// sidebar labels (2m, 9m, 1h) stay the same on every load.

export const DEMO_ACTIVE_ID = 'gm-1'
export const DEMO_BRANCH_CHIP = 'upgrade/v3.0'

const MINUTE_MS = 60 * 1000

// Sidebar projects in display order. "zcode-desktop" has no tasks, so app.js draws its collapsed group itself.
export const DEMO_PROJECTS = ['gomoku-ai', 'zcode-website', 'zcode-desktop']

export const DEMO_TASK_ROWS = [
  { id: 'gm-1', project: 'gomoku-ai', ageMin: 2, title: 'Create an intelligent Gomoku (Five-in-a-Row) game where the computer moves with a heuristic algorithm' },
  { id: 'gm-2', project: 'gomoku-ai', ageMin: 9, title: 'Refine start prompts, turn-state messaging, and restart flow' },
  { id: 'gm-3', project: 'gomoku-ai', ageMin: 14, title: 'Wire in heuristic AI turns after player moves' },
  { id: 'gm-4', project: 'gomoku-ai', ageMin: 27, title: 'Adapt board scaling and layout for mobile' },
  { id: 'gm-5', project: 'gomoku-ai', ageMin: 51, title: 'Add rules copy, restart entry points, and empty states' },
  { id: 'zw-1', project: 'zcode-website', ageMin: 8, title: 'Fix bottom pinning when streaming' },
  { id: 'zw-2', project: 'zcode-website', ageMin: 3, title: 'Refresh hero visual work' },
  { id: 'zw-3', project: 'zcode-website', ageMin: 42, title: 'Tighten homepage English' },
  { id: 'zw-4', project: 'zcode-website', ageMin: 60, title: 'Tune hero breakpoints for mobile' },
  { id: 'zw-5', project: 'zcode-website', ageMin: 120, title: 'Add pricing FAQ content and links' },
  { id: 'zw-6', project: 'zcode-website', ageMin: 300, title: 'Improve docs search highlighting' },
]

// Task list in the shape app.js keeps in state.tasks (the same keys toTask() returns), with updatedAt in epoch ms.
export function demoTasks(now = Date.now()) {
  return DEMO_TASK_ROWS.map((row) => ({
    id: row.id,
    project: row.project,
    title: row.title,
    state: row.id === DEMO_ACTIVE_ID ? 'done' : 'idle',
    goal: row.id === DEMO_ACTIVE_ID ? DEMO_GOAL : null,
    updatedAt: now - row.ageMin * MINUTE_MS,
  }))
}

// Transcript rows for the active task, as { role, content } messages (role 'tool' = a tool-activity line).
export const DEMO_MESSAGES = {
  [DEMO_ACTIVE_ID]: [
    {
      role: 'assistant',
      content:
        "I'm going to inspect the current Gomoku project structure first, then I'll identify what already exists for board state, rendering, and game flow before wiring in AI and win detection.",
    },
    { role: 'tool', content: 'Explored 1 search, 1 file Failed' },
    {
      role: 'assistant',
      content:
        "The repository looks either empty or nearly empty. I'm checking the actual directory contents now and confirming whether there's an existing app to extend or whether I should build the game from scratch.",
    },
    { role: 'tool', content: 'Ran git status --short Failed' },
    {
      role: 'assistant',
      content:
        "There isn't an existing app here, so I'm building a self-contained implementation from scratch. I'm checking whether there are any local project conventions to respect, then I'll add a browser-based Gomoku with a heuristic AI, turn handling, and explicit five-in-a-row detection.",
    },
    { role: 'tool', content: 'Wrote index.html, app.js, styles.css +733' },
    {
      role: 'assistant',
      content:
        "The full UI and core logic are in place. I'm verifying the JavaScript parses cleanly and reviewing the move-scoring logic for edge cases like first-move response, draw handling, and long-line wins.",
    },
    { role: 'tool', content: 'Ran node --check app.js' },
    {
      role: 'assistant',
      content:
        "I found one avoidable dependency: the page was pulling a web font. I'm removing that so the game stays fully local and works by opening `index.html` with no network requirement.",
    },
    { role: 'tool', content: 'Updated styles.css, index.html +1 -7' },
    {
      role: 'assistant',
      content:
        'Built a standalone browser Gomoku game in index.html, styles.css, and app.js. It renders a 15x15 board, lets the player place black stones, detects wins in all four directions, highlights the winning line, tracks turns and move count, and supports restarting the match.',
    },
    {
      role: 'assistant',
      content:
        'The AI is heuristic rather than random. It searches nearby candidate moves, scores offensive patterns for itself, scores defensive blocks against the player, adds center preference, and chooses the strongest move. There’s also an optional “AI focus area” overlay so you can see the strongest candidate points it considered.',
    },
    {
      role: 'assistant',
      content:
        'Verification: `node --check app.js` passed. I did not run an interactive browser session here, so the remaining step is to open index.html in a browser and play.',
    },
  ],
}

// Goal card for the active task (goal.ts shape). Five of five checklist items done, two minutes, 89K tokens.
export const DEMO_GOAL = {
  text: 'Gomoku vs. AI — implement computer moves with a heuristic algorithm',
  state: 'done',
  elapsedMs: 2 * 60 * 1000,
  tokens: 89000,
  checklist: [
    { id: 'c1', label: 'Initialize board, piece rendering, and the 15×15 grid layout', done: true },
    { id: 'c2', label: 'Implement player move interaction and win-detection logic', done: true },
    { id: 'c3', label: 'Integrate a heuristic AI for automatic computer moves', done: true },
    { id: 'c4', label: 'Adapt board scaling and portrait/landscape layout for mobile', done: true },
    { id: 'c5', label: 'Add rules copy, restart entry points, and empty-state guidance', done: true },
  ],
}

// Git panel input (git_read shape). The commit list is empty, so the commit row reads "...".
export const DEMO_GIT = {
  branch: 'feat/gomoku-ai',
  changes: [
    { path: 'app.js', status: 'M' },
    { path: 'index.html', status: 'M' },
    { path: 'styles.css', status: 'M' },
  ],
  commits: [],
}

// Files-changed summary for the active task (ChangeSummary shape from undo.ts).
export const DEMO_CHANGES = {
  task: DEMO_ACTIVE_ID,
  added: 734,
  removed: 7,
  files: [
    { path: 'app.js', added: 471, removed: 0 },
    { path: 'index.html', added: 62, removed: 6 },
    { path: 'styles.css', added: 201, removed: 1 },
  ],
}

// Composer values shown in the demo.
export const DEMO_COMPOSER = {
  mode: 'ask',
  modelLabel: 'GLM-5.4',
  effortValue: 'high',
  effortLabel: 'Max',
}

// Footer avatar: a small SVG figure (blue helmet, yellow face, blue suit) on a pale blue disc, so no image file is served.
export function demoAvatar() {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 25 25')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('class', 'demo-avatar')
  const parts = [
    ['rect', { x: 0, y: 0, width: 25, height: 25, fill: '#a9c3cc' }],
    ['path', { d: 'M3 25 C4 19 8 17 12.5 17 C17 17 21 19 22 25 Z', fill: '#2c8fe0' }],
    ['ellipse', { cx: 12.5, cy: 11, rx: 6.2, ry: 6.4, fill: '#2f93e6' }],
    ['rect', { x: 8.6, y: 8.6, width: 7.8, height: 6.4, rx: 2.4, fill: '#f4d08a' }],
    ['path', { d: 'M9.8 12.2 H15.2 C15 14 14 14.8 12.5 14.8 C11 14.8 10 14 9.8 12.2 Z', fill: '#2a1f33' }],
  ]
  for (const [tag, attrs] of parts) {
    const node = document.createElementNS(ns, tag)
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v))
    svg.append(node)
  }
  return svg
}
