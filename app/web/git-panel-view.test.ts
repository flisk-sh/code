import { describe, expect, test } from 'bun:test'
import { BINARY_TEXT, buildGitPanelView, friendlyGitError, CLEAN_TEXT, DETACHED_TEXT, fileRow, GIT_PANEL_TITLE, statsText, statusLabel, syncText } from './git-panel-view.js'
import { ApiError } from './api.js'
import { fetchGitPanel, GIT_ROUTE, mountGitPanel, refreshGitPanel } from './git-panel-mount.js'

const clean = { ok: true, branch: 'main', ahead: 0, behind: 0, files: [], totals: { files: 0, added: 0, deleted: 0 }, commitDraft: '', sensitive: [] }

describe('statusLabel and statsText', () => {
  test('known codes get a readable label, unknown codes are shown as given', () => {
    expect(statusLabel('type changed')).toBe('Type changed')
    expect(statusLabel('untracked')).toBe('Untracked')
    expect(statusLabel('odd')).toBe('odd')
    expect(statusLabel(undefined)).toBe('Unknown')
  })

  test('stats use plus and minus signs, and binary files say so', () => {
    expect(statsText(3, 1)).toBe('+3 −1')
    expect(statsText(0, 0, true)).toBe(BINARY_TEXT)
  })

  test('bad numbers count as zero', () => {
    expect(statsText(-2, NaN)).toBe('+0 −0')
    expect(statsText(2.7, 1)).toBe('+2 −1')
  })
})

describe('fileRow', () => {
  test('shapes a file into text fields', () => {
    expect(fileRow({ path: 'src/a.ts', status: 'modified', added: 3, deleted: 1, binary: false, untracked: false })).toEqual({
      key: 'src/a.ts',
      path: 'src/a.ts',
      statusLabel: 'Modified',
      stats: '+3 −1',
      added: 3,
      deleted: 1,
      binary: false,
      untracked: false,
      conflicted: false,
    })
  })

  test('keeps markup-like path text as plain text', () => {
    const row = fileRow({ path: '<img src=x onerror=alert(1)>.md', status: 'added', added: 1, deleted: 0 })
    expect(row.path).toBe('<img src=x onerror=alert(1)>.md')
    expect(row.key).toBe(row.path)
  })

  test('a missing path becomes an empty string', () => {
    expect(fileRow({}).path).toBe('')
  })
})

describe('conflicted group', () => {
  test('conflicted files come first, in their order, and are flagged', () => {
    const files = [{ path: 'a', status: 'modified' }, { path: 'b', status: 'conflicted' }, { path: 'c', status: 'added' }, { path: 'd', status: 'conflicted' }]
    const rows = buildGitPanelView({ ok: true, branch: 'm', files, totals: {} }).rows
    expect(rows.map((r: { path: string; conflicted: boolean }) => [r.path, r.conflicted])).toEqual([['b', true], ['d', true], ['a', false], ['c', false]])
  })
})

describe('syncText', () => {
  test('describes ahead and behind counts', () => {
    expect(syncText(2, 1)).toBe('2 ahead, 1 behind')
    expect(syncText(2, 0)).toBe('2 ahead')
    expect(syncText(0, 4)).toBe('4 behind')
  })

  test('is empty when level', () => {
    expect(syncText(0, 0)).toBe('')
  })
})

describe('buildGitPanelView', () => {
  test('a clean repo shows the clean text and no rows', () => {
    const v = buildGitPanelView(clean)
    expect(v).toMatchObject({
      title: GIT_PANEL_TITLE,
      error: null,
      branchLabel: 'main',
      syncLabel: '',
      summary: '',
      empty: true,
      emptyText: CLEAN_TEXT,
      rows: [],
      commitDraft: '',
      sensitive: [],
    })
  })

  test('a changed repo lists rows and a summary with the totals', () => {
    const v = buildGitPanelView({
      ...clean,
      ahead: 1,
      files: [
        { path: 'a.ts', status: 'modified', added: 3, deleted: 1, binary: false, untracked: false },
        { path: 'b.md', status: 'untracked', added: 0, deleted: 0, binary: false, untracked: true },
      ],
      totals: { files: 2, added: 3, deleted: 1 },
      commitDraft: 'Update 2 files',
    })
    expect(v.empty).toBe(false)
    expect(v.emptyText).toBe('')
    expect(v.summary).toBe('2 files, +3 −1')
    expect(v.syncLabel).toBe('1 ahead')
    expect(v.rows.map((r) => r.path)).toEqual(['a.ts', 'b.md'])
    expect(v.rows[1]).toMatchObject({ statusLabel: 'Untracked', untracked: true })
    expect(v.commitDraft).toBe('Update 2 files')
  })

  test('a single file uses the singular noun', () => {
    const v = buildGitPanelView({
      ...clean,
      files: [{ path: 'a.ts', status: 'modified', added: 1, deleted: 0, binary: false, untracked: false }],
      totals: { files: 1, added: 1, deleted: 0 },
    })
    expect(v.summary).toBe('1 file, +1 −0')
  })

  test('a detached HEAD says so instead of showing null', () => {
    expect(buildGitPanelView({ ...clean, branch: null }).branchLabel).toBe(DETACHED_TEXT)
  })

  test('a failed panel carries the reason as an error and no rows', () => {
    const v = buildGitPanelView({ ok: false, reason: 'status: not a git repository', sensitive: ['.git/config'] })
    expect(v).toMatchObject({
      error: 'Not a git repository',
      empty: true,
      rows: [],
      commitDraft: '',
      sensitive: ['.git/config'],
    })
  })

  test('a missing or malformed input never throws', () => {
    expect(buildGitPanelView(undefined)).toMatchObject({ error: 'Git status is unavailable', rows: [] })
    expect(buildGitPanelView(null)).toMatchObject({ error: 'Git status is unavailable' })
    expect(buildGitPanelView({ ok: true })).toMatchObject({ empty: true, rows: [], branchLabel: DETACHED_TEXT })
  })

  test('every field is a string, number, boolean or array of those', () => {
    const v = buildGitPanelView({
      ...clean,
      files: [{ path: 'x', status: 'modified', added: 1, deleted: 2, binary: false, untracked: false }],
      sensitive: ['.gitattributes'],
    })
    const scalars = [v.title, v.error, v.branchLabel, v.syncLabel, v.summary, v.emptyText, v.commitDraft]
    for (const s of scalars) expect(typeof s === 'string' || s === null).toBe(true)
    for (const r of v.rows) {
      for (const val of Object.values(r)) expect(['string', 'number', 'boolean']).toContain(typeof val)
    }
    expect(v.sensitive.every((s) => typeof s === 'string')).toBe(true)
  })

  test('does not mutate its input', () => {
    const input = {
      ...clean,
      files: [{ path: 'x', status: 'added', added: 1, deleted: 0, binary: false, untracked: false }],
      totals: { files: 1, added: 1, deleted: 0 },
    }
    const snapshot = JSON.stringify(input)
    buildGitPanelView(input)
    expect(JSON.stringify(input)).toBe(snapshot)
  })
})

describe('git panel mount', () => {
const panelData = {
  ok: true,
  branch: 'main',
  ahead: 1,
  behind: 0,
  files: [{ path: 'src/a.ts', status: 'modified', added: 3, deleted: 1, binary: false, untracked: false }],
  totals: { files: 1, added: 3, deleted: 1 },
  commitDraft: 'Update src/a.ts\n\n- modified src/a.ts (+3 -1)',
  sensitive: ['.git/config'],
}

const fakeFetch = (status: number, body: unknown, seen: string[] = []) =>
  (async (url: string) => {
    seen.push(url)
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch

describe('fetchGitPanel', () => {
  test('requests GET /api/git and returns the panel data', async () => {
    const seen: string[] = []
    const data = await fetchGitPanel(fakeFetch(200, panelData, seen))
    expect(seen).toEqual([GIT_ROUTE])
    expect(GIT_ROUTE).toBe('/api/git')
    expect(data).toEqual(panelData)
  })

  test('an HTTP failure throws ApiError with the server message', async () => {
    const err = await fetchGitPanel(fakeFetch(403, { error: 'no token' })).catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err.status).toBe(403)
    expect(err.message).toBe('no token')
  })
})

describe('refreshGitPanel', () => {
  test('renders the buildGitPanelView output for good data', async () => {
    const rendered: unknown[] = []
    const view = await refreshGitPanel(fakeFetch(200, panelData), (v: unknown) => rendered.push(v))
    expect(rendered).toHaveLength(1)
    expect(rendered[0]).toEqual(buildGitPanelView(panelData))
    expect(view).toEqual(buildGitPanelView(panelData))
    expect((view as any).branchLabel).toBe('main')
    expect((view as any).rows[0]).toMatchObject({ path: 'src/a.ts', statusLabel: 'Modified', stats: '+3 −1' })
    expect((view as any).sensitive).toEqual(['.git/config'])
  })

  test('a server error renders an error view instead of throwing', async () => {
    const rendered: any[] = []
    await refreshGitPanel(fakeFetch(500, { error: 'git panel unavailable' }), (v: unknown) => rendered.push(v))
    expect(rendered).toHaveLength(1)
    expect(rendered[0].error).toBe('Git status is unavailable')
    expect(rendered[0].rows).toEqual([])
  })

  test('a network failure renders an error view with the message', async () => {
    const rendered: any[] = []
    const broken = (async () => {
      throw new Error('offline')
    }) as unknown as typeof fetch
    await refreshGitPanel(broken, (v: unknown) => rendered.push(v))
    expect(rendered[0].error).toBe('Git status is unavailable')
  })

  test('an ok false body from the core keeps its reason and sensitive list', async () => {
    const rendered: any[] = []
    await refreshGitPanel(
      fakeFetch(200, { ok: false, reason: 'status: not a git repository', sensitive: ['.git/hooks/pre-commit'] }),
      (v: unknown) => rendered.push(v),
    )
    expect(rendered[0].error).toBe('Not a git repository')
    expect(rendered[0].sensitive).toEqual(['.git/hooks/pre-commit'])
  })
})

describe('mountGitPanel', () => {
  test('returns a refresh function that fetches and renders on every call', async () => {
    const seen: string[] = []
    const rendered: any[] = []
    const refresh = mountGitPanel(fakeFetch(200, panelData, seen), (v: unknown) => rendered.push(v))
    expect(typeof refresh).toBe('function')
    await refresh()
    await refresh()
    expect(seen).toEqual([GIT_ROUTE, GIT_ROUTE])
    expect(rendered).toHaveLength(2)
    expect(rendered[1]).toEqual(buildGitPanelView(panelData))
  })

  test('a failing fetch still renders an error view through the mounted refresh', async () => {
    const rendered: any[] = []
    const refresh = mountGitPanel(fakeFetch(500, { error: 'git panel unavailable' }), (v: unknown) => rendered.push(v))
    await refresh()
    expect(rendered[0].error).toBe('Git status is unavailable')
  })

  test('the refresh function resolves to the view it rendered', async () => {
    const view: any = await mountGitPanel(fakeFetch(200, clean), () => {})()
    expect(view.emptyText).toBe(CLEAN_TEXT)
  })
})
})

test('git errors map to friendly text, never raw stderr', () => {
  const raw = 'status: fatal: not a git repository (or any of the parent directories): .git'
  const v = buildGitPanelView({ ok: false, reason: raw, sensitive: [] })
  expect(v.error).toBe('Not a git repository')
  expect(v.hint).toBe('Changes are still tracked and can be undone')
  const o = buildGitPanelView({ ok: false, reason: 'boom: fatal: weird', sensitive: [] })
  expect(o.error).toBe('Git status is unavailable')
  expect(JSON.stringify(o)).not.toContain('weird')
})

test('names the refused setting only', () => {
  const raw = "diff: fatal: bad config variable 'core.fsmonitor' in file '/Users/x/repo/.git/config' line 7 refused\nhint: see docs"
  // Raw text is never shown, and a key is only read from Flisk Code's own sentence.
  const e = friendlyGitError(raw)
  expect(e.error).toBe('Git status is unavailable')
  const v = buildGitPanelView({ ok: false, reason: raw, sensitive: [] })
  expect(JSON.stringify(v)).not.toContain('/Users')
  expect(JSON.stringify(v)).not.toContain('fatal')
  const own = "fatal: detected dubious ownership in repository at '/srv/core.git'\nTo add an exception, set safe.directory /srv/core.git"
  expect(friendlyGitError(own).error).toBe('Git cannot read this folder')
  expect(friendlyGitError('fatal: refused in /home/core.fsmonitor/x').error).toBe('Git status is unavailable')
})

test('says in plain words that Flisk Code refuses because of a setting, naming every key', () => {
  const lfs = 'Git LFS filters run a program, so Flisk Code does not read git here. Git in a terminal still works.'
  const remove = 'Remove the setting, or use git in a terminal.'
  const cases: [string, string, string][] = [
    ['refused: repo config sets filter.lfs', 'filter.lfs', lfs],
    ['refused: repo config sets [include]', '[include]', remove],
    ['refused: repo config sets gpg.program', 'gpg.program', remove],
    ['refused: repo config sets diff.x.command', 'diff.x.command', remove],
    ['refused: repo config sets core.sshcommand, filter.lfs', 'core.sshcommand, filter.lfs', lfs],
    ['status: refused: repo config sets core.fsmonitor', 'core.fsmonitor', remove],
    ['diff: refused: repo config sets filter.lfs, core.sshcommand', 'filter.lfs, core.sshcommand', lfs],
    ['branch: refused: repo config sets gpg.program', 'gpg.program', remove],
  ]
  for (const [reason, keys, hint] of cases) {
    const e = friendlyGitError(reason)
    expect(e.error).toBe(`Git status is off: this repository sets ${keys}`)
    expect(e.hint).toBe(hint)
    expect(e.error).not.toContain('Git refused')
    const v = buildGitPanelView({ ok: false, reason, sensitive: [] })
    expect(v.error).toBe(e.error)
    expect(v.hint).toBe(e.hint)
  }
  const p = buildGitPanelView({ ok: false, reason: 'fatal: refused in /home/core.fsmonitor/x', sensitive: [] })
  expect(p.error).toBe('Git status is unavailable')
  expect(JSON.stringify(p)).not.toContain('core.fsmonitor')
  expect(JSON.stringify(p)).not.toContain('/home')
  expect(friendlyGitError('refused: repo config sets /home/core.fsmonitor/x').error).toBe('Git status is unavailable')
})

test("Changes keeps Flisk Code's own sentences, says too large and refused keys in plain words, and hides raw git text", () => {
  for (const s of ['This repository has no commits yet.', 'Open the repository root to see changes. This folder has no .git.', 'Open the repository root to see changes. git works on another folder here (core.worktree).']) {
    expect(friendlyGitError(s)).toEqual({ error: s, hint: '' })
    expect(friendlyGitError(`${s} in /home/x`).error).toBe('Git status is unavailable')
  }
  expect(friendlyGitError('Open the repository root to see changes.').error).toBe('Git status is unavailable')
  for (const r of ['output too large', 'status: output too large', 'diff: output too large', 'branch: output too large']) {
    expect(friendlyGitError(r).error).toContain('too many changes to show')
  }
  expect(friendlyGitError('fatal: output too large in /home/x').error).toBe('Git status is unavailable')
  for (const k of ['filter.git-crypt-a/b', 'diff.my tool.command']) {
    const e = friendlyGitError(`refused: repo config sets ${k}`)
    expect(e.error).toContain('repository')
    expect(e.error).not.toContain(k)
    expect(e.hint).toBe('Remove the setting, or use git in a terminal.')
  }
  expect(friendlyGitError('x', 'request').error).toContain('Could not reach')
  expect(friendlyGitError("fatal: bad object in '/Users/x/repo/.git/config'")).toEqual({ error: 'Git status is unavailable', hint: '' })
})
