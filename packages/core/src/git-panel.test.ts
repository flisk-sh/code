import { describe, expect, test } from 'bun:test'
import type { GitReadResult, ReadCall } from './git'
import {
  buildCommitDraft,
  loadBranchChanges,
  loadGitPanel,
  parseNumstat,
  parseStatus,
  unquotePath,
  type FileChange,
  type GitRead,
} from './git-panel'

const ok = (stdout: string, sensitive: string[] = []): GitReadResult => ({ ok: true, stdout, sensitive })
const fail = (reason: string, sensitive: string[] = []): GitReadResult => ({ ok: false, reason, sensitive })

// Fake reader keyed by subcommand. Records every call so tests can check the exact argv inputs.
function fakeRead(replies: Partial<Record<string, GitReadResult | (() => never)>>) {
  const calls: ReadCall[] = []
  const read: GitRead = async (call) => {
    calls.push(call)
    const reply = replies[call.sub]
    if (typeof reply === 'function') return reply()
    return reply ?? ok('')
  }
  return { read, calls }
}

const file = (over: Partial<FileChange>): FileChange => ({
  path: 'a.txt',
  status: 'modified',
  added: 0,
  deleted: 0,
  binary: false,
  untracked: false,
  ...over,
})

describe('parseStatus', () => {
  test('reads ahead and behind counts from the branch header', () => {
    const r = parseStatus('## main...origin/main [ahead 2, behind 1]\n M a.txt\n')
    expect(r.ahead).toBe(2)
    expect(r.behind).toBe(1)
    expect(r.entries).toEqual([{ path: 'a.txt', status: 'modified', untracked: false }])
  })

  test('zero counts when the header has no bracket', () => {
    const r = parseStatus('## main...origin/main\n')
    expect(r).toEqual({ ahead: 0, behind: 0, entries: [] })
  })

  test('maps index and worktree codes to status words', () => {
    const text = [
      '## main',
      'M  staged.txt',
      ' M work.txt',
      'A  new.txt',
      ' D gone.txt',
      'D  removed.txt',
      'UU clash.txt',
      'T  link.txt',
    ].join('\n')
    const statuses = parseStatus(text).entries.map((e) => [e.path, e.status])
    expect(statuses).toEqual([
      ['staged.txt', 'modified'],
      ['work.txt', 'modified'],
      ['new.txt', 'added'],
      ['gone.txt', 'deleted'],
      ['removed.txt', 'deleted'],
      ['clash.txt', 'conflicted'],
      ['link.txt', 'type changed'],
    ])
  })

  test.each(['AA', 'DD', 'AU', 'UA', 'DU', 'UD', 'UU'])('unmerged %s is conflicted', (xy) => {
    expect(parseStatus(`## main\n${xy} f.txt\n`).entries).toEqual([{ path: 'f.txt', status: 'conflicted', untracked: false }])
  })

  test('marks untracked files and skips ignored ones', () => {
    const r = parseStatus('## main\n?? notes.md\n!! build/\n')
    expect(r.entries).toEqual([{ path: 'notes.md', status: 'untracked', untracked: true }])
  })

  test('takes the new path of a rename', () => {
    const r = parseStatus('## main\nR  old name.txt -> new name.txt\n')
    expect(r.entries).toEqual([{ path: 'new name.txt', from: 'old name.txt', status: 'renamed', untracked: false }])
  })

  test('unknown codes are kept, not dropped', () => {
    const r = parseStatus('## main\nX  odd.txt\n')
    expect(r.entries).toEqual([{ path: 'odd.txt', status: 'unknown', untracked: false }])
  })

  test('an empty status has no entries', () => {
    expect(parseStatus('## main\n')).toEqual({ ahead: 0, behind: 0, entries: [] })
    expect(parseStatus('')).toEqual({ ahead: 0, behind: 0, entries: [] })
  })
})

describe('parseNumstat', () => {
  test('reads added and deleted counts per path', () => {
    const m = parseNumstat('3\t1\tsrc/a.ts\n10\t0\tb.md\n')
    expect(m.get('src/a.ts')).toEqual({ added: 3, deleted: 1, binary: false })
    expect(m.get('b.md')).toEqual({ added: 10, deleted: 0, binary: false })
  })

  test('binary files show dashes and count as zero with a flag', () => {
    const m = parseNumstat('-\t-\timage.png\n')
    expect(m.get('image.png')).toEqual({ added: 0, deleted: 0, binary: true })
  })

  test('keeps tabs in a path and ignores malformed lines', () => {
    const m = parseNumstat('1\t2\tweird\tname\nnot a row\n\n')
    expect(m.get('weird\tname')).toEqual({ added: 1, deleted: 2, binary: false })
    expect(m.size).toBe(1)
  })
})

describe('unquotePath', () => {
  test('leaves plain paths alone', () => {
    expect(unquotePath('src/a b.ts')).toBe('src/a b.ts')
  })

  test('decodes C escapes', () => {
    expect(unquotePath('"a\\tb\\"c\\\\d"')).toBe('a\tb"c\\d')
  })

  test('decodes octal escapes as UTF-8 bytes', () => {
    // "é" is 0xC3 0xA9 in UTF-8, written as octal escapes by git.
    expect(unquotePath('"caf\\303\\251.txt"')).toBe('café.txt')
  })

  test('a lone quote is not treated as quoted', () => {
    expect(unquotePath('"')).toBe('"')
  })
})

describe('buildCommitDraft', () => {
  test('is empty when nothing changed', () => {
    expect(buildCommitDraft([])).toBe('')
  })

  test('never proposes a file that holds secrets, and keeps a name with a line break on one line (issue 305)', () => {
    const draft = buildCommitDraft([file({ path: '.env' }), file({ path: 'config/secrets.yml' }), file({ path: 'new\nline.txt' })])
    expect(draft).not.toMatch(/\.env|secrets/)
    expect(draft).toContain('"new\\nline.txt"')
    expect(draft.trim().split('\n')).toHaveLength(3)
    expect(buildCommitDraft([file({ path: '.env' })])).toBe('')
  })

  test('names a single file in the subject', () => {
    const draft = buildCommitDraft([file({ path: 'src/a.ts', added: 2, deleted: 1 })])
    expect(draft).toBe('Update src/a.ts\n\n- modified src/a.ts (+2 -1)')
  })

  test('counts several files in the subject and lists each one', () => {
    const draft = buildCommitDraft([file({ path: 'a' }), file({ path: 'b', added: 4 })])
    expect(draft.split('\n')[0]).toBe('Update 2 files')
    expect(draft).toContain('- modified b (+4 -0)')
  })

  test('uses Remove when every file is deleted', () => {
    const draft = buildCommitDraft([file({ path: 'x', status: 'deleted', deleted: 9 })])
    expect(draft.split('\n')[0]).toBe('Remove x')
  })

  test('uses Add when every file is new or untracked', () => {
    const draft = buildCommitDraft([file({ path: 'x', status: 'added' }), file({ path: 'y', status: 'untracked', untracked: true })])
    expect(draft.split('\n')[0]).toBe('Add 2 files')
  })

  test('a mixed change set says Update', () => {
    const draft = buildCommitDraft([file({ path: 'x', status: 'added' }), file({ path: 'y', status: 'deleted' })])
    expect(draft.split('\n')[0]).toBe('Update 2 files')
  })
})

// Answers the calls of loadBranchChanges. `refs` verify, `head` is origin's default, `forks` is how many merge bases.
function branchRead(o: { head?: string; refs?: string[]; forks?: number; numstat?: string; names?: string; others?: GitReadResult; where?: string }) {
  const calls: ReadCall[] = []
  const read: GitRead = async (call) => {
    calls.push(call)
    if (call.flags?.includes('--is-inside-work-tree')) return ok(o.where ?? 'true\n\n')
    if (call.sub === 'branch') return ok('work\n')
    if (call.sub === 'ls-files') return o.others ?? ok('')
    if (call.sub === 'diff') return ok((call.flags?.includes('--numstat') ? o.numstat : o.names) ?? '')
    if (call.flags?.includes('--verify')) return [...(o.refs ?? []), 'HEAD'].includes(call.revs![0]!) ? ok('abc\n') : fail('fatal: Needed a single revision')
    if (call.flags?.includes('--abbrev-ref')) return o.head ? ok(`--end-of-options\n${o.head}\n`) : fail('fatal: ambiguous argument')
    return ok(`--end-of-options\naaa\nbbb\n${'^ccc\n'.repeat(o.forks ?? 1)}`)
  }
  return { read, calls }
}

describe('loadBranchChanges', () => {
  const baseOf = async (o: Parameters<typeof branchRead>[0]) => {
    const r = await loadBranchChanges(branchRead(o).read)
    return r.ok ? r.base : r.reason
  }

  test("the base is origin's default branch, else the first usual name that exists, else HEAD", async () => {
    expect(await baseOf({ head: 'origin/develop', refs: ['origin/main'] })).toBe('origin/develop')
    expect(await baseOf({ refs: ['main', 'origin/master'] })).toBe('origin/master')
    expect(await baseOf({ refs: ['master'] })).toBe('master')
    expect(await baseOf({})).toBe('HEAD')
  })

  test('with no merge base, or two, only what is not committed is compared', async () => {
    expect(await baseOf({ head: 'origin/main', forks: 0 })).toBe('HEAD')
    expect(await baseOf({ head: 'origin/main', forks: 2 })).toBe('HEAD')
  })

  test('tracked files carry git counts and status words, untracked ones follow without counts', async () => {
    const { read, calls } = branchRead({
      head: 'origin/main',
      numstat: '3\t1\ta.ts\0-\t-\tlogo.png\x002\t0\tcafé.txt\x000\t4\tgone\x001\t1\tlink\x001\t0\t\0docs/old => x.md\0docs/new.md\0',
      names: 'M\ta.ts\nM\tlogo.png\nA\t"caf\\303\\251.txt"\nD\tgone\nT\tlink\nR090\tdocs/old => x.md\tdocs/new.md\n',
      // `gone` was dropped from the index and is still on disk: it is listed once.
      others: ok('new file.txt\0gone\0'),
    })
    const file = (path: string, status: string, added: number | null, deleted: number | null, binary = false) => ({ path, status, added, deleted, binary })
    expect(await loadBranchChanges(read)).toEqual({
      ok: true,
      base: 'origin/main',
      branch: 'work',
      truncated: false,
      files: [file('a.ts', 'modified', 3, 1), file('logo.png', 'modified', null, null, true), file('café.txt', 'added', 2, 0), file('gone', 'deleted', 0, 4), file('link', 'type changed', 1, 1), { ...file('docs/new.md', 'renamed', 1, 0), from: 'docs/old => x.md' }, file('new file.txt', 'untracked', null, null)] as any,
    })
    for (const c of calls.filter((c) => c.sub === 'diff')) {
      expect(c).toMatchObject({ flags: expect.arrayContaining(['--merge-base', '--find-renames']), revs: ['origin/main'] })
    }
  })

  test('a base git cannot compare with, as in a partial clone that cannot download, gives way to HEAD', async () => {
    const { read } = branchRead({ head: 'origin/main', others: ok('new.md\0') })
    const offline: GitRead = async (call) => (call.sub === 'diff' && call.revs![0] !== 'HEAD' ? fail('fatal: could not read Username') : read(call))
    expect(await loadBranchChanges(offline)).toMatchObject({ ok: true, base: 'HEAD', files: [{ path: 'new.md' }] })
  })

  test('says why there is nothing to compare, and keeps tracked changes when untracked ones cannot be listed', async () => {
    expect(await loadBranchChanges(async () => fail('fatal: Needed a single revision'))).toEqual({ ok: false, reason: 'This repository has no commits yet.' })
    expect(await loadBranchChanges(async () => fail('refused: repo config sets core.fsmonitor'))).toEqual({ ok: false, reason: 'refused: repo config sets core.fsmonitor' })
    expect(await loadBranchChanges(branchRead({ others: fail('output too large') }).read)).toMatchObject({ ok: true, truncated: true })
    expect(await loadBranchChanges(branchRead({ others: fail('spawn failed') }).read)).toEqual({ ok: false, reason: 'ls-files: spawn failed' })
    // core.worktree: this folder is outside the work tree, or only a part of it.
    for (const where of ['false\n', 'true\nsub/\n']) {
      expect(await loadBranchChanges(branchRead({ where }).read)).toEqual({ ok: false, reason: expect.stringContaining('core.worktree') })
    }
  })
})

describe('loadGitPanel', () => {
  test('combines status, branch and numstat into one panel', async () => {
    const { read, calls } = fakeRead({
      status: ok('## main...origin/main [ahead 1]\n M src/a.ts\n?? notes.md\n'),
      branch: ok('main\n'),
      diff: ok('3\t1\tsrc/a.ts\n'),
    })
    const panel = await loadGitPanel(read)
    expect(panel).toEqual({
      ok: true,
      branch: 'main',
      ahead: 1,
      behind: 0,
      files: [
        { path: 'src/a.ts', status: 'modified', added: 3, deleted: 1, binary: false, untracked: false },
        { path: 'notes.md', status: 'untracked', added: null, deleted: null, binary: false, untracked: true },
      ],
      totals: { files: 2, added: 3, deleted: 1 },
      commitDraft: 'Update 2 files\n\n- modified src/a.ts (+3 -1)\n- untracked notes.md',
      sensitive: [],
    })
    expect(calls).toEqual([
      { sub: 'status', flags: ['-s', '-b', '--untracked-files=all'] },
      { sub: 'branch', flags: ['--show-current'] },
      { sub: 'diff', flags: ['--numstat', '--find-renames', '-z'], revs: ['HEAD'] },
    ])
  })

  test('issues only read-only subcommands with no paths, and no revision but HEAD', async () => {
    const { read, calls } = fakeRead({})
    await loadGitPanel(read)
    for (const c of calls) {
      expect(c.revs ?? ['HEAD']).toEqual(['HEAD'])
      expect(c.paths).toBeUndefined()
    }
  })

  test('untracked files are named one by one, but in git\'s short form when there are very many', async () => {
    const seen: string[][] = []
    const many = `## main\n${Array.from({ length: 600 }, (_, i) => `?? node_modules/f${i}`).join('\n')}\n`
    const read: GitRead = async (call) => {
      if (call.sub !== 'status') return ok('')
      seen.push(call.flags!)
      return ok(call.flags!.includes('--untracked-files=all') ? many : '## main\n?? node_modules/\n')
    }
    expect(await loadGitPanel(read)).toMatchObject({ ok: true, files: [{ path: 'node_modules/', added: null }] })
    expect(seen).toHaveLength(2)
  })

  test('a clean repo gives an empty file list and an empty draft', async () => {
    const { read } = fakeRead({ status: ok('## main\n'), branch: ok('main\n'), diff: ok('') })
    const panel = await loadGitPanel(read)
    expect(panel).toMatchObject({ ok: true, files: [], totals: { files: 0, added: 0, deleted: 0 }, commitDraft: '' })
  })

  test('a detached HEAD gives a null branch', async () => {
    const { read } = fakeRead({ status: ok('## HEAD (no branch)\n'), branch: ok('\n'), diff: ok('') })
    const panel = await loadGitPanel(read)
    expect(panel).toMatchObject({ ok: true, branch: null })
  })

  test('a diff failure on a repo with no commits is reported, not swallowed', async () => {
    const { read } = fakeRead({ status: ok('## No commits yet on main\n?? a.txt\n'), branch: ok('main\n'), diff: fail('bad revision') })
    const panel = await loadGitPanel(read)
    expect(panel).toMatchObject({ ok: false, reason: 'diff: bad revision' })
  })

  test('a failed status stops the load and names the call', async () => {
    const { read, calls } = fakeRead({ status: fail('not a git repository') })
    const panel = await loadGitPanel(read)
    expect(panel).toEqual({ ok: false, reason: 'status: not a git repository', sensitive: [] })
    // The three reads start together; the status failure still decides the reason.
    expect(calls.map((c) => c.sub)).toEqual(['status', 'branch', 'diff'])
  })

  test('a refusal names the refused setting in the panel reason', async () => {
    const { read } = fakeRead({ status: fail('refused: repo config sets core.fsmonitor') })
    expect(await loadGitPanel(read)).toMatchObject({ ok: false, reason: 'status: refused: repo config sets core.fsmonitor' })
  })

  test('a failed branch call is reported, and the diff read runs alongside it', async () => {
    const { read, calls } = fakeRead({ status: ok('## main\n'), branch: fail('refused: repo config') })
    const panel = await loadGitPanel(read)
    expect(panel).toMatchObject({ ok: false, reason: 'branch: refused: repo config' })
    expect(calls.map((c) => c.sub)).toEqual(['status', 'branch', 'diff'])
  })

  test('a failed diff call returns the failure', async () => {
    const { read } = fakeRead({ status: ok('## main\n'), branch: ok('main\n'), diff: fail('output too large') })
    const panel = await loadGitPanel(read)
    expect(panel).toMatchObject({ ok: false, reason: 'diff: output too large' })
  })

  test('a thrown read becomes a failure rather than a rejection', async () => {
    const { read } = fakeRead({ status: () => { throw new Error('spawn failed') } })
    const panel = await loadGitPanel(read)
    expect(panel).toEqual({ ok: false, reason: 'status: spawn failed', sensitive: [] })
  })

  test('sensitive paths from every call are collected once', async () => {
    const { read } = fakeRead({
      status: ok('## main\n', ['.git/config']),
      branch: ok('main\n', ['.git/config', '.gitattributes']),
      diff: ok('', ['.git/config']),
    })
    const panel = await loadGitPanel(read)
    expect(panel).toMatchObject({ ok: true, sensitive: ['.git/config', '.gitattributes'] })
  })

  test('sensitive paths are kept on failure too', async () => {
    const { read } = fakeRead({ status: fail('refused', ['.git/hooks/pre-commit']) })
    const panel = await loadGitPanel(read)
    expect(panel).toEqual({ ok: false, reason: 'status: refused', sensitive: ['.git/hooks/pre-commit'] })
  })

  test('binary files report binary with zero counts', async () => {
    const { read } = fakeRead({
      status: ok('## main\n M logo.png\n'),
      branch: ok('main\n'),
      diff: ok('-\t-\tlogo.png\n'),
    })
    const panel = await loadGitPanel(read)
    expect(panel).toMatchObject({ ok: true, files: [{ path: 'logo.png', binary: true, added: 0, deleted: 0 }] })
  })

  test('an untracked file in status is not dropped when numstat omits it', async () => {
    const { read } = fakeRead({ status: ok('## main\n?? new.txt\n'), branch: ok('main\n'), diff: ok('') })
    const panel = await loadGitPanel(read)
    expect(panel).toMatchObject({ ok: true, files: [{ path: 'new.txt', untracked: true }] })
  })
})
