import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createWorktree, trusted } from './worktrees'

const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), name)))

test('a .claude/worktrees that links out of the project gets no worktree', async () => {
  const [repo, dataDir, elsewhere] = [temp('wt-repo-'), temp('wt-data-'), temp('wt-else-')]
  const sh = (...a: string[]) => execFileSync('git', a, { cwd: repo, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })
  sh('init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'a.txt'), 'x')
  sh('add', '.')
  sh('commit', '-qm', 'one')
  mkdirSync(join(repo, '.claude'))
  symlinkSync(elsewhere, join(repo, '.claude', 'worktrees'), 'junction')
  const wt = await createWorktree(repo, dataDir, 'outside')
  expect(readdirSync(elsewhere)).toEqual([])
  expect(wt.path.startsWith(join(dataDir, 'worktrees'))).toBe(true)
  expect(trusted(repo, dataDir, wt)).toEqual(wt)
})

test('a project opened through a link still gets its worktree', async () => {
  const [repo, dataDir, links] = [temp('wt-repo-'), temp('wt-data-'), temp('wt-link-')]
  const sh = (...a: string[]) => execFileSync('git', a, { cwd: repo, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })
  sh('init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'a.txt'), 'x')
  sh('add', '.')
  sh('commit', '-qm', 'one')
  mkdirSync(join(repo, '.claude', 'worktrees'), { recursive: true })
  symlinkSync(repo, join(links, 'project'), 'junction')
  const wt = await createWorktree(join(links, 'project'), dataDir, 'linked')
  expect(wt.path.startsWith(join(repo, '.claude', 'worktrees'))).toBe(true)
})

test('a data folder whose worktrees link elsewhere gets nothing made there', async () => {
  const [repo, dataDir, elsewhere] = [temp('wt-repo-'), temp('wt-data-'), temp('wt-else-')]
  symlinkSync(elsewhere, join(dataDir, 'worktrees'), 'junction')
  await expect(createWorktree(repo, dataDir, 'linked')).rejects.toThrow('outside the project and the data folder')
  expect(readdirSync(elsewhere)).toEqual([])
})
