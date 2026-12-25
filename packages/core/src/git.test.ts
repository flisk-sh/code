import { afterAll, expect, test } from 'bun:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildArgv, configRefusals, gitRead, scanRepo } from './git'

const made: string[] = []
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }) })

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString()

// Temp repo with one committed file, a.txt.
function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'git-read-'))
  made.push(dir)
  git(dir, 'init', '-q')
  writeFileSync(join(dir, 'a.txt'), 'one\n')
  git(dir, 'add', 'a.txt')
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'init')
  return dir
}

const reasonOf = (call: Parameters<typeof buildArgv>[0]): string => {
  const r = buildArgv(call)
  if (r.ok) throw new Error(`expected refusal, got ${r.argv.join(' ')}`)
  return r.reason
}

test('status argv carries the forced -c guard and no diff flags', () => {
  const r = buildArgv({ sub: 'status', flags: ['-s'] })
  expect(r.ok).toBe(true)
  if (!r.ok) return
  expect(r.argv.slice(0, 22)).toEqual(['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.pager=cat', '-c', 'core.untrackedCache=false', '-c', 'diff.external=',
    '-c', 'log.showSignature=false', '-c', 'show.showSignature=false', '-c', 'gpg.program=', '-c', 'gpg.openpgp.program=', '-c', 'gpg.x509.program=', '-c', 'gpg.ssh.program='])
  expect(r.argv.slice(22)).toEqual(['status', '-s'])
})

test('diff and show add --no-ext-diff and --no-textconv after the subcommand', () => {
  for (const sub of ['diff', 'show']) {
    const r = buildArgv({ sub, revs: ['HEAD'] })
    expect(r.ok).toBe(true)
    if (!r.ok) continue
    const at = r.argv.indexOf(sub)
    expect(r.argv.slice(at + 1, at + 3)).toEqual(['--no-ext-diff', '--no-textconv'])
  }
})

test('revisions follow --end-of-options and paths follow --', () => {
  const r = buildArgv({ sub: 'diff', revs: ['HEAD~1', 'HEAD'], paths: ['src/a.ts'] })
  if (!r.ok) throw new Error(r.reason)
  const a = r.argv
  const at = a.indexOf('--end-of-options')
  expect(a.slice(at, at + 5)).toEqual(['--end-of-options', 'HEAD~1', 'HEAD', '--', 'src/a.ts'])
  // Anything after the path is the appended SECRET_EXCLUDES pathspecs only.
  const tail = a.slice(at + 5)
  expect(tail.length).toBeGreaterThan(0)
  expect(tail.every(t => t.startsWith(':(exclude,glob,icase)'))).toBe(true)
})

test('refuses the named dangerous flags in every form (e, G3)', () => {
  const cases: [string[], string][] = [
    [['-c', 'core.pager=sh'], 'refused flag: -c'],
    [['-C', '/etc'], 'refused flag: -C'],
    [['--config-env=core.x=FOO'], 'refused flag: --config-env'],
    [['--git-dir=/x'], 'refused flag: --git-dir'],
    [['--work-tree=/x'], 'refused flag: --work-tree'],
    [['--output=x'], 'refused flag: --output'],
    [['--ext-diff'], 'refused flag: --ext-diff'],
    [['--textconv'], 'refused flag: --textconv'],
  ]
  for (const [flags, want] of cases) expect(reasonOf({ sub: 'diff', flags })).toBe(want)
})

test('git diff --output=x is refused by the schema (test e)', () => {
  expect(reasonOf({ sub: 'diff', flags: ['--output=x'], revs: ['HEAD'] })).toBe('refused flag: --output')
})

test('refuses subcommands that are not read-only', () => {
  for (const sub of ['commit', 'config', 'push', 'checkout', 'submodule', 'clean']) {
    expect(reasonOf({ sub })).toBe(`not a read-only subcommand: ${sub}`)
  }
})

test('refuses flags outside the allowlist and valued flags with no =', () => {
  expect(reasonOf({ sub: 'status', flags: ['--exec=touch x'] })).toMatch(/^flag not allowed/)
  expect(reasonOf({ sub: 'log', flags: ['-n'] })).toMatch(/^flag not allowed/)
  expect(reasonOf({ sub: 'status', flags: ['-cfoo=bar'] })).toMatch(/^flag not allowed/)
})

test('refuses revisions that look like options or carry shell metacharacters', () => {
  expect(reasonOf({ sub: 'log', revs: ['--all'] })).toBe('bad revision: --all')
  expect(reasonOf({ sub: 'log', revs: ['HEAD;rm'] })).toBe('bad revision: HEAD;rm')
})

test('refuses paths that start with a dash', () => {
  expect(reasonOf({ sub: 'status', paths: ['-x'] })).toBe('bad path: -x')
})

test('show rev:path checks the path against the secret deny list', () => {
  expect(reasonOf({ sub: 'show', revs: ['HEAD:.env'] })).toBe('refused: secret path')
  expect(reasonOf({ sub: 'show', revs: ['HEAD:keys/id_rsa'] })).toBe('refused: secret path')
  expect(buildArgv({ sub: 'show', revs: ['HEAD:src/a.ts'] }).ok).toBe(true)
})

test('index-blob revisions (:<stage>:<path>) are checked against the secret deny list', () => {
  expect(reasonOf({ sub: 'show', revs: [':0:.env'] })).toBe('refused: secret path')
  expect(reasonOf({ sub: 'show', revs: [':1:./.env'] })).toBe('refused: secret path')
  expect(reasonOf({ sub: 'show', revs: ['HEAD:./.ENV'] })).toBe('refused: secret path')
  expect(reasonOf({ sub: 'show', revs: [':0:certs/server.pem'] })).toBe('refused: secret path')
  expect(reasonOf({ sub: 'show', revs: [':.env'] })).toBe('refused: secret path')
  expect(buildArgv({ sub: 'show', revs: [':0:src/a.ts'] }).ok).toBe(true)
})

test('branch and ls-files reject positional arguments that would write or leak', () => {
  expect(reasonOf({ sub: 'branch', revs: ['evil'] })).toBe('branch takes no revisions')
  expect(reasonOf({ sub: 'branch', paths: ['x'] })).toBe('branch takes no paths')
  expect(reasonOf({ sub: 'rev-parse', paths: ['x'] })).toBe('rev-parse takes no paths')
})

test('configRefusals flags execution keys and includes, and passes clean config', () => {
  expect(configRefusals('[core]\n\tfsmonitor = true\n')).toEqual(['core.fsmonitor'])
  expect(configRefusals('[core]\n\tsshCommand = ssh -o x\n\thooksPath = /tmp\n')).toEqual(['core.sshcommand', 'core.hookspath'])
  expect(configRefusals('[diff "bin"]\n\ttextconv = strings\n\tcommand = x\n')).toEqual(['diff.bin.textconv', 'diff.bin.command'])
  expect(configRefusals('[filter "lfs"]\n\tclean = git-lfs clean\n')).toEqual(['filter.lfs'])
  // What `git lfs install` writes is named apart; one changed value, one more key or a key on the header's line is not.
  const lfs = '[filter "lfs"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\tprocess = git-lfs filter-process\n\trequired = true\n'
  expect(configRefusals(`${lfs}[core]\n\tbare = false\n`)).toEqual(['filter.lfs (standard)'])
  for (const odd of [lfs.replace('git-lfs filter-process', 'evil'), `${lfs}\tother = x\n`, lfs.replace('"lfs"]', '"lfs"] clean = evil'), lfs.replace('"lfs"', '"LFS"')]) expect(configRefusals(odd)[0]).toMatch(/^filter\.lfs$/i)
  expect(configRefusals('[include]\n\tpath = ../x\n')).toEqual(['[include]'])
  expect(configRefusals('[includeIf "gitdir:/x/"]\n\tpath = ../y\n')).toEqual(['[includeif]'])
  expect(configRefusals('[core]\n\tbare = false\n[user]\n\tname = t\n[diff]\n\texternal = ok\n')).toEqual([])
})

test('configRefusals flags gpg programs and enabled showSignature (signature runs repo code)', () => {
  expect(configRefusals('[gpg]\n\tprogram = /x/evil.sh\n')).toEqual(['gpg.program'])
  expect(configRefusals('[gpg "ssh"]\n\tprogram = /x/evil.sh\n')).toEqual(['gpg.ssh.program'])
  expect(configRefusals('[log]\n\tshowSignature = true\n')).toEqual(['log.showSignature'])
  expect(configRefusals('[show]\n\tshowsignature\n')).toEqual(['show.showSignature'])
  expect(configRefusals('[log]\n\tshowSignature = false\n[gpg]\n\tformat = ssh\n')).toEqual([])
})

// A commit with a gpgsig header, and a fake gpg.program that leaves a marker when run.
function signedRepoWithFakeGpg(): { dir: string; marker: string } {
  const dir = makeRepo()
  const marker = join(dir, 'gpg-marker')
  const prog = join(dir, 'fake-gpg.sh')
  writeFileSync(prog, `#!/bin/sh\ntouch ${marker}\n`)
  chmodSync(prog, 0o755)
  git(dir, 'config', 'log.showSignature', 'true')
  git(dir, 'config', 'gpg.program', prog)
  const tree = git(dir, 'rev-parse', 'HEAD^{tree}').trim()
  const head = git(dir, 'rev-parse', 'HEAD').trim()
  const body = `tree ${tree}\nparent ${head}\nauthor t <t@example.com> 1 +0000\ncommitter t <t@example.com> 1 +0000\n` +
    'gpgsig -----BEGIN PGP SIGNATURE-----\n \n fake\n -----END PGP SIGNATURE-----\n\nsigned\n'
  const sha = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], { cwd: dir, input: body }).toString().trim()
  git(dir, 'update-ref', 'refs/heads/signed', sha)
  return { dir, marker }
}

test('a repo gpg.program with log.showSignature does not run on a gitRead log (no approval card)', async () => {
  const { dir, marker } = signedRepoWithFakeGpg()
  const r = await gitRead(dir, { sub: 'log', flags: ['--oneline'], revs: ['signed'] })
  expect(r.ok).toBe(false)
  expect(existsSync(marker)).toBe(false)
})

test('the forced guard neutralises gpg.program and showSignature even if config is not scanned', () => {
  const { dir, marker } = signedRepoWithFakeGpg()
  const argv = buildArgv({ sub: 'log', flags: ['--oneline'], revs: ['signed'] })
  if (!argv.ok) throw new Error(argv.reason)
  spawnSync('git', argv.argv, { cwd: dir, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }, stdio: 'pipe' })
  expect(existsSync(marker)).toBe(false)
})

test('a clean repo: status and diff run and show the working change', async () => {
  const dir = makeRepo()
  writeFileSync(join(dir, 'a.txt'), 'two\n')
  writeFileSync(join(dir, 'new.txt'), 'x\n')
  const st = await gitRead(dir, { sub: 'status', flags: ['--porcelain'] })
  expect(st.ok && st.stdout).toContain('?? new.txt')
  const df = await gitRead(dir, { sub: 'diff', paths: ['a.txt'] })
  expect(df.ok && df.stdout).toContain('+two')
  const show = await gitRead(dir, { sub: 'show', flags: ['--no-patch'], revs: ['HEAD'] })
  expect(show.ok && show.stdout).toContain('init')
})

test('show HEAD:.env is refused at run time, not only by buildArgv', async () => {
  const dir = makeRepo()
  const r = await gitRead(dir, { sub: 'show', revs: ['HEAD:.env'] })
  expect(r.ok).toBe(false)
})

test('test (a): core.fsmonitor set in repo config is refused and its marker is not created', async () => {
  const dir = makeRepo()
  const marker = join(dir, 'fsmon-marker')
  git(dir, 'config', 'core.fsmonitor', `touch ${marker}`)
  const r = await gitRead(dir, { sub: 'status', flags: ['--porcelain'] })
  expect(r.ok).toBe(false)
  if (!r.ok) expect(r.reason).toContain('core.fsmonitor')
  expect(existsSync(marker)).toBe(false)
})

test('test (b): diff.<driver>.textconv in repo config is refused and its marker is not created', async () => {
  const dir = makeRepo()
  const marker = join(dir, 'textconv-marker')
  writeFileSync(join(dir, '.gitattributes'), 'a.txt diff=bin\n')
  git(dir, 'config', 'diff.bin.textconv', `touch ${marker}`)
  writeFileSync(join(dir, 'a.txt'), 'two\n')
  const r = await gitRead(dir, { sub: 'diff', paths: ['a.txt'] })
  expect(r.ok).toBe(false)
  expect(existsSync(marker)).toBe(false)
})

test('a diff.external command in repo config is neutralised by the forced -c, marker absent', async () => {
  const dir = makeRepo()
  const marker = join(dir, 'ext-marker')
  git(dir, 'config', 'diff.external', `touch ${marker}`)
  writeFileSync(join(dir, 'a.txt'), 'two\n')
  const r = await gitRead(dir, { sub: 'diff', paths: ['a.txt'] })
  expect(r.ok && r.stdout).toContain('+two')
  expect(existsSync(marker)).toBe(false)
})

test('scanRepo lists execution-sensitive paths: .gitattributes and non-sample hooks', () => {
  const dir = makeRepo()
  writeFileSync(join(dir, '.gitattributes'), '*.md text\n')
  mkdirSync(join(dir, '.git', 'hooks'), { recursive: true })
  writeFileSync(join(dir, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 0\n')
  writeFileSync(join(dir, '.git', 'hooks', 'pre-push.sample'), '#!/bin/sh\n')
  const s = scanRepo(dir)
  expect(s.refuse).toEqual([])
  expect(s.sensitive).toEqual(expect.arrayContaining(['.git/config', '.gitattributes', '.git/hooks/pre-commit']))
  expect(s.sensitive).not.toContain('.git/hooks/pre-push.sample')
})

test('gitRead refuses a repo whose config has an include, before running git', async () => {
  const dir = makeRepo()
  git(dir, 'config', 'include.path', '/etc/hosts')
  const r = await gitRead(dir, { sub: 'status' })
  expect(r.ok).toBe(false)
  if (!r.ok) expect(r.reason).toContain('[include]')
})

test('scanRepo follows a linked worktree .git file to the common config and refuses core.fsmonitor', () => {
  const main = makeRepo()
  const wt = mkdtempSync(join(tmpdir(), 'git-read-wt-'))
  made.push(wt)
  git(main, 'worktree', 'add', '-q', '--detach', wt)
  git(main, 'config', 'core.fsmonitor', 'touch /tmp/x')
  const s = scanRepo(wt)
  expect(s.refuse).toContain('core.fsmonitor')
})

test('gitRead refuses a linked worktree whose common config sets core.fsmonitor, marker absent', async () => {
  const main = makeRepo()
  const wt = mkdtempSync(join(tmpdir(), 'git-read-wt-'))
  made.push(wt)
  git(main, 'worktree', 'add', '-q', '--detach', wt)
  const marker = join(main, 'fsmon-wt-marker')
  git(main, 'config', 'core.fsmonitor', `touch ${marker}`)
  const r = await gitRead(wt, { sub: 'status', flags: ['--porcelain'] })
  expect(r.ok).toBe(false)
  if (!r.ok) expect(r.reason).toContain('core.fsmonitor')
  expect(existsSync(marker)).toBe(false)
})

test('scanRepo refuses when a .git pointer file cannot be resolved', () => {
  const dir = mkdtempSync(join(tmpdir(), 'git-read-bad-'))
  made.push(dir)
  writeFileSync(join(dir, '.git'), 'gitdir: /nonexistent/path/xyz\n')
  const s = scanRepo(dir)
  expect(s.refuse.length).toBeGreaterThan(0)
})

test('paths after -- are checked against the secret deny list (ADR-116 G3, ADR-117)', () => {
  expect(reasonOf({ sub: 'diff', paths: ['.env'] })).toBe('refused: secret path')
  expect(reasonOf({ sub: 'log', paths: ['.npmrc'] })).toBe('refused: secret path')
  expect(reasonOf({ sub: 'show', revs: ['HEAD'], paths: ['config/.env.local'] })).toBe('refused: secret path')
  expect(reasonOf({ sub: 'status', paths: ['.ssh/config'] })).toBe('refused: secret path')
  expect(reasonOf({ sub: 'ls-files', paths: ['.aws/credentials'] })).toBe('refused: secret path')
  expect(reasonOf({ sub: 'diff', paths: ['.ENV'] })).toBe('refused: secret path')
  expect(reasonOf({ sub: 'diff', paths: ['certs/server.KEY'] })).toBe('refused: secret path')
  expect(reasonOf({ sub: 'log', paths: ['.config/gh/hosts.yml'] })).toBe('refused: secret path')
  expect(reasonOf({ sub: 'log', paths: ['Library/Keychains/login.keychain-db'] })).toBe('refused: secret path')
  expect(buildArgv({ sub: 'diff', paths: ['src/a.ts'] }).ok).toBe(true)
})

test('a modified .env in the repo is not printed by diff -- .env', async () => {
  const dir = makeRepo()
  writeFileSync(join(dir, '.env'), 'TOKEN=abc\n')
  git(dir, 'add', '.env')
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'env')
  writeFileSync(join(dir, '.env'), 'TOKEN=changed\n')
  const r = await gitRead(dir, { sub: 'diff', paths: ['.env'] })
  expect(r.ok).toBe(false)
  if (r.ok) expect(r.stdout).not.toContain('TOKEN')
})

test('pathspec magic and prefixes cannot hide a secret path from show, diff or log', () => {
  for (const p of [':(literal).env', ':(top).npmrc', ':/.env', './.env', 'config/.npmrc']) {
    expect(reasonOf({ sub: 'show', revs: ['HEAD'], paths: [p] })).toBe('refused: secret path')
    expect(reasonOf({ sub: 'diff', paths: [p] })).toBe('refused: secret path')
    expect(reasonOf({ sub: 'log', paths: [p] })).toBe('refused: secret path')
  }
})

test('wildcard pathspecs are refused because they cannot be checked against the deny list', () => {
  for (const p of ['.en*', '*env', '[.]env', '.?nv', ':(glob)**/.env']) {
    expect(reasonOf({ sub: 'show', revs: ['HEAD'], paths: [p] })).toMatch(/^refused: wildcard path/)
  }
})

test('ordinary paths and magic-free literal names are still allowed', () => {
  expect(buildArgv({ sub: 'show', revs: ['HEAD'], paths: ['src/a.ts'] }).ok).toBe(true)
  expect(buildArgv({ sub: 'log', paths: ['docs/environment.md'] }).ok).toBe(true)
})

test('a :(literal) path may hold [ ] but still cannot name a secret', () => {
  const r = buildArgv({ sub: 'diff', flags: ['--merge-base'], revs: ['origin/main'], paths: [':(literal)app/[id]/page.tsx'] })
  expect(r.ok && r.argv).toEqual(expect.arrayContaining(['--merge-base', ':(literal)app/[id]/page.tsx']))
  expect(reasonOf({ sub: 'diff', paths: ['app/[id]/page.tsx'] })).toMatch(/^refused: wildcard path/)
  expect(reasonOf({ sub: 'diff', paths: [':(glob)app/*'] })).toMatch(/^refused: wildcard path/)
  for (const p of [':(literal).env', ':(literal)app/[id]/.env', ':(literal)certs/[a].pem']) {
    expect(reasonOf({ sub: 'diff', paths: [p] })).toBe('refused: secret path')
  }
  expect(reasonOf({ sub: 'log', flags: ['--merge-base'] })).toBe('flag not allowed: --merge-base')
})

test('git reads a literal bracket path as that one file, not as a pattern', async () => {
  const dir = makeRepo()
  // As a pattern, app/[id] would match app/i.
  for (const folder of ['[id]', 'i']) {
    mkdirSync(join(dir, 'app', folder), { recursive: true })
    writeFileSync(join(dir, 'app', folder, 'page.tsx'), 'one\n')
  }
  git(dir, 'add', 'app')
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'pages')
  for (const folder of ['[id]', 'i']) writeFileSync(join(dir, 'app', folder, 'page.tsx'), 'two\n')
  const r = await gitRead(dir, { sub: 'diff', flags: ['--merge-base'], revs: ['HEAD'], paths: [':(literal)app/[id]/page.tsx'] })
  expect(r.ok && r.stdout).toContain('app/[id]/page.tsx')
  expect(r.ok && r.stdout).not.toContain('app/i/page.tsx')
})

test('the standard Git LFS setup can be read and its filter never runs; a folder inside a repository is checked like its root (ADR-179)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'git-lfs-'))
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null' } })
  g('init', '-q', '-b', 'main')
  mkdirSync(join(dir, 'apps/web'), { recursive: true })
  writeFileSync(join(dir, '.gitattributes'), '*.bin filter=lfs\n')
  writeFileSync(join(dir, 'a.bin'), 'pointer\n')
  g('add', '.')
  g('commit', '-qm', 'one')
  const config = readFileSync(join(dir, '.git/config'), 'utf8')
  // A git-lfs on the PATH that leaves a mark when it is started.
  const bin = mkdtempSync(join(tmpdir(), 'git-lfs-bin-'))
  writeFileSync(join(bin, 'git-lfs'), `#!/bin/sh\ntouch '${join(bin, 'ran')}'\ncat\n`, { mode: 0o755 })
  writeFileSync(join(dir, '.git/config'), `${config}[filter "lfs"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\tprocess = git-lfs filter-process\n\trequired = true\n`)
  writeFileSync(join(dir, 'a.bin'), 'changed\n')
  const path = process.env.PATH
  process.env.PATH = `${bin}:${path}`
  try {
    expect(await gitRead(dir, { sub: 'status', flags: ['-s'] })).toMatchObject({ ok: true, stdout: ' M a.bin\n' })
    expect(await gitRead(dir, { sub: 'diff', flags: ['--numstat'] })).toMatchObject({ ok: true })
    expect(existsSync(join(bin, 'ran'))).toBe(false)
  } finally { process.env.PATH = path }
  // Any other filter is refused, from a folder below the root too.
  writeFileSync(join(dir, '.git/config'), `${config}[filter "x"]\n\tclean = touch /tmp/PWNED\n`)
  expect(await gitRead(join(dir, 'apps/web'), { sub: 'status' })).toMatchObject({ ok: false, reason: 'refused: repo config sets filter.x' })
})

test('scanRepo refuses a filter driver set in config.worktree when extensions.worktreeConfig is on (G2)', () => {
  const dir = makeRepo()
  git(dir, 'config', 'extensions.worktreeConfig', 'true')
  writeFileSync(join(dir, '.git', 'config.worktree'), '[filter "x"]\n\tclean = touch /tmp/PWNED\n')
  const s = scanRepo(dir)
  expect(s.refuse).toContain('filter.x')
  expect(s.sensitive).toContain('.git/config.worktree')
})

test('gitRead refuses a filter driver in a linked worktree config.worktree, marker absent (G2)', async () => {
  const main = makeRepo()
  const wt = mkdtempSync(join(tmpdir(), 'git-read-wtc-'))
  made.push(wt)
  git(main, 'worktree', 'add', '-q', '--detach', wt)
  git(main, 'config', 'extensions.worktreeConfig', 'true')
  const marker = join(main, 'filter-wt-marker')
  const adminDir = readFileSync(join(wt, '.git'), 'utf8').replace(/^gitdir:\s*/, '').trim()
  writeFileSync(join(adminDir, 'config.worktree'), `[filter "x"]\n\tclean = touch ${marker}\n`)
  writeFileSync(join(wt, '.gitattributes'), '* filter=x\n')
  const r = await gitRead(wt, { sub: 'status', flags: ['--porcelain'] })
  expect(r.ok).toBe(false)
  if (!r.ok) expect(r.reason).toContain('filter.x')
  expect(existsSync(marker)).toBe(false)
})

test('git status works when core.hooksPath is the only refused setting', async () => {
  const dir = makeRepo()
  const marker = join(dir, 'hook-ran')
  const hooks = mkdtempSync(join(tmpdir(), 'git-read-hooks-'))
  made.push(hooks)
  const hook = join(hooks, 'post-index-change')
  writeFileSync(hook, `#!/bin/sh\ntouch "${marker}"\n`)
  chmodSync(hook, 0o755)
  git(dir, 'config', 'core.hooksPath', hooks)
  expect(scanRepo(dir).refuse).toEqual(['core.hookspath'])
  writeFileSync(join(dir, 'a.txt'), 'two\n')
  const r = await gitRead(dir, { sub: 'status' })
  expect(r.ok).toBe(true)
  expect(existsSync(marker)).toBe(false)
  // Any other refused setting still refuses, and names itself.
  git(dir, 'config', 'core.fsmonitor', 'true')
  const r2 = await gitRead(dir, { sub: 'status' })
  expect(r2.ok).toBe(false)
  if (!r2.ok) expect(r2.reason).toContain('core.fsmonitor')
  expect(existsSync(marker)).toBe(false)
})
