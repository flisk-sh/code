import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CommandDenied, runCommand, validateCommand } from './command'
import { askList, whyAsk } from './destructive'

const ROOT = '/projects/demo'

// 60-case corpus (ADR-114): 30 allowed argv, 30 denied argv. Denied entries must never spawn.
const ALLOWED: string[][] = [
  ['ls'], ['ls', '-la'], ['git', 'status'], ['git', 'diff', '--stat'], ['git', 'log', '-p', '-n', '3'],
  ['bun', 'test'], ['bun', 'test', 'packages/core/src/command.test.ts'], ['bun', 'test', '--timeout', '5000'],
  ['npm', 'test'], ['npm', 'run', 'build'], ['npx', 'tsc', '--noEmit'], ['node', 'scripts/check.js'],
  ['node', '--version'], ['node', '-v'], ['python3', '-m', 'pytest', '-q'], ['python3', '-m', 'unittest'],
  ['cargo', 'test'], ['go', 'test', './...'], ['make', 'test'], ['/bin/ls'],
  ['cat', 'README.md'], ['grep', '-rn', 'TODO', 'src'], ['echo', 'hello; rm -rf /'], ['rg', '--files'],
  ['ruby', 'script.rb'], ['perl', '-w', 'x.pl'], ['python', 'script.py', '--count', '3'], ['gh', 'pr', 'view', '12'],
  ['wc', '-l', 'a.txt'], ['pwd'],
]
const DENIED: string[][] = [
  ['sh', '-c', 'ls'], ['bash', '-c', 'rm -rf x'], ['/bin/sh', '-c', 'id'], ['zsh'], ['dash', '-s'],
  ['eval', 'ls'], ['exec', 'ls'], ['env', 'sh', '-c', 'id'], ['xargs', 'rm'], ['sudo', 'ls'],
  ['busybox', 'sh'], ['node', '-e', '1'], ['node', '-p', '1'], ['node', '--eval', '1'], ['node', '-pe', '1'],
  ['node', '-r', 'x.js'], ['python', '-c', 'print(1)'], ['python3', '-Sc', 'x'], ['python3', '-E', '-c', 'x'],
  ['perl', '-e', '1'], ['perl', '-E', 'say 1'], ['ruby', '-e', '1'], ['bun', '-e', '1'],
  ['bun', '--eval=1'], ['deno', 'eval', '1'], ['lua', '-e', '1'], ['php', '-r', 'x'],
  ['nohup', 'x'], ['timeout', '5', 'ls'], ['ls\u0000x'],
]

test('corpus has 30 allowed and 30 denied argv', () => {
  expect(ALLOWED.length).toBe(30)
  expect(DENIED.length).toBe(30)
})
for (const argv of ALLOWED) {
  test(`allows ${JSON.stringify(argv)}`, () => {
    expect(validateCommand(argv, ROOT)).toEqual({ ok: true })
  })
}
for (const argv of DENIED) {
  test(`denies ${JSON.stringify(argv)}`, () => {
    expect(validateCommand(argv, ROOT).ok).toBe(false)
  })
}

test('rejects non-array, empty, non-string and empty-program argv', () => {
  expect(validateCommand('ls -la', ROOT).ok).toBe(false)
  expect(validateCommand([], ROOT).ok).toBe(false)
  expect(validateCommand(['ls', 3], ROOT).ok).toBe(false)
  expect(validateCommand(['ls', null], ROOT).ok).toBe(false)
  expect(validateCommand([''], ROOT).ok).toBe(false)
})
test('denies inline code on versioned interpreter names and attached flags (ADR-114 s.2)', () => {
  const bypass: string[][] = [
    ['python3.12', '-c', 'print(1)'], ['python3', '-cprint(1)'], ['node22', '-e', '1'],
    ['node', '--require', 'x.js'], ['node', '--import=x.mjs'], ['python3.12', '-Sc', 'x'],
    ['bun', '-eprint(1)'], ['/usr/bin/python3.12', '-c', 'x'], ['perl5.36', '-e', '1'],
    ['deno1.4', 'eval', '1'],
  ]
  for (const argv of bypass) expect(validateCommand(argv, ROOT).ok).toBe(false)
})
test('denies inline code on Debian aliases and Windows-style interpreter variants', () => {
  const aliases: string[][] = [
    ['nodejs', '-e', 'process.exit(0)'], ['nodejs', '--eval=x'], ['nodejs22', '-p', '1'],
    ['python3w', '-c', 'x'], ['pythonw', '-c', 'x'], ['perl5', '-e', '1'],
  ]
  for (const argv of aliases) expect(validateCommand(argv, ROOT).ok).toBe(false)
  expect(validateCommand(['nodejs', '--version'], ROOT)).toEqual({ ok: true })
})
test('denies shells missing from SHELLS, find -exec family and git config-run flags (ADR-114 s.1-2)', () => {
  const denied: string[][] = [
    ['ash', '-c', 'id'], ['mksh', '-c', 'id'], ['yash', '-c', 'id'], ['rbash', '-c', 'id'], ['/bin/ash', '-c', 'id'],
    ['find', '.', '-exec', 'sh', '-c', 'id', ';'], ['find', '.', '-execdir', 'sh', '-c', 'id', ';'],
    ['find', '.', '-ok', 'id', ';'], ['find', '.', '-okdir', 'id', ';'],
    ['git', '-c', 'core.pager=sh -c id', 'log'], ['git', '--config-env=core.pager=X', 'log'],
    ['git', '--config-env', 'core.pager=X', 'log'], ['git', '--exec-path=/tmp/x', 'status'],
  ]
  for (const argv of denied) expect(validateCommand(argv, ROOT).ok).toBe(false)
  expect(validateCommand(['find', '.', '-name', '*.ts', '-type', 'f'], ROOT)).toEqual({ ok: true })
  expect(validateCommand(['git', 'log', '-n', '3'], ROOT)).toEqual({ ok: true })
  for (const argv of [['luajit', '-e', '1'], ['pypy3', '-c', 'x'], ['jruby', '-e', '1'], ['tclsh', 'x']]) {
    expect(validateCommand(argv, ROOT).ok).toBe(argv[0] === 'tclsh' ? true : false)
  }
})
test('cwd must be the project root; the model cannot pick another', () => {
  expect(validateCommand(['ls'], ROOT, ROOT)).toEqual({ ok: true })
  expect(validateCommand(['ls'], ROOT, '/etc').ok).toBe(false)
  expect(validateCommand(['ls'], ROOT, `${ROOT}/..`).ok).toBe(false)
})
test('project root must be absolute', () => {
  expect(validateCommand(['ls'], 'demo').ok).toBe(false)
})
test('denies programs that exec another program: wrappers, awk, npx/bunx, git run-subcommands, sed e, make -f', () => {
  const escapes: string[][] = [
    ['npx', '-y', 'left-pad'], ['npx', '--yes', 'x'], ['npx', '-p', 'evil', 'x'], ['npx', '--package=evil', 'x'],
    ['npx', '-c', 'id'], ['npx', '--call=id'],
    ['bunx', 'cowsay', 'hi'], ['pnpx', 'x'], ['uvx', 'x'], ['pipx', 'run', 'x'],
    ['awk', 'BEGIN{system("id")}'], ['gawk', 'BEGIN{system("id")}'], ['mawk', 'BEGIN{system("id")}'], ['nawk', 'x'],
    ['git', 'submodule', 'foreach', 'id'], ['git', 'bisect', 'run', 'sh', 'x'],
    ['git', 'rebase', '--exec', 'id', 'main'], ['git', 'rebase', '-x', 'id'], ['git', 'rebase', '--exec=id'],
    ['git', 'filter-branch', '--tree-filter', 'id'], ['git', 'difftool', '--extcmd=id'], ['git', 'help', '-w', 'status'],
    ['sed', '1e id', 'x'], ['sed', 'e id'], ['sed', 'p;e id', 'x'], ['sed', '-e', '1e id', 'x'], ['sed', '-ne', 'e id'],
    ['sed', '--expression=1e id', 'x'], ['sed', '-f', 'x.sed', 'x'],
    ['make', '-f', 'x'], ['make', '--file=x'], ['make', '-C', '/etc'], ['make', '--directory=/etc'],
    ['make', '--eval=x'], ['make', 'X=$(shell id)'],
  ]
  for (const argv of escapes) expect(validateCommand(argv, ROOT).ok).toBe(false)
})
test('still allows the project-local forms of those programs', () => {
  const local: string[][] = [
    ['npx', 'tsc', '--noEmit'], ['make', 'test'], ['git', 'rebase', 'main'], ['git', 'submodule', 'status'],
    ['sed', 's/foo/bar/', 'src/e.ts'], ['sed', '-n', '1p', 'x'],
  ]
  for (const argv of local) expect(validateCommand(argv, ROOT)).toEqual({ ok: true })
})
test('runCommand rejects a denied argv before spawning', async () => {
  await expect(runCommand(['sh', '-c', 'echo hi'], { root: ROOT })).rejects.toBeInstanceOf(CommandDenied)
})

const waitFor = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 25))
  return cond()
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test('runs with shell:false: metacharacters are literal arguments', async () => {
  const r = await runCommand(['echo', 'a; echo PWNED'], { root: tmpdir(), source: { PATH: process.env.PATH } })
  expect(r.code).toBe(0)
  expect(r.stdout).toBe('a; echo PWNED\n')
})

test('child cwd is the project root', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmd-cwd-'))
  writeFileSync(join(dir, 'cwd.js'), 'console.log(process.cwd())')
  const r = await runCommand([process.execPath, join(dir, 'cwd.js')], { root: dir, source: { PATH: process.env.PATH } })
  expect(realpathSync(r.stdout.trim())).toBe(realpathSync(dir))
})

test('child env is the allowlist: HOME reaches the child, secrets do not (ADR-139)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmd-env-'))
  writeFileSync(join(dir, 'env.js'), 'console.log(JSON.stringify(Object.keys(process.env)))')
  const r = await runCommand([process.execPath, join(dir, 'env.js')], {
    root: dir,
    source: { PATH: process.env.PATH, LANG: 'en_US.UTF-8', HOME: '/Users/x', GH_TOKEN: 'g', ANTHROPIC_API_KEY: 'k' },
  })
  const keys: string[] = JSON.parse(r.stdout)
  for (const kept of ['PATH', 'HOME', 'LANG']) expect(keys).toContain(kept)
  for (const secret of ['GH_TOKEN', 'ANTHROPIC_API_KEY']) expect(keys).not.toContain(secret)
})

test('git, gh and ssh cannot wait for a prompt: the child env says so', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmd-noprompt-'))
  writeFileSync(join(dir, 'e.js'), 'console.log(process.env.GIT_TERMINAL_PROMPT + process.env.GH_PROMPT_DISABLED)')
  const r = await runCommand([process.execPath, join(dir, 'e.js')], { root: dir, source: { PATH: process.env.PATH } })
  expect(r.stdout.trim()).toBe('01')
})

test('cancel kills the whole process group, including grandchildren', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmd-kill-'))
  const pidFile = join(dir, 'pid')
  writeFileSync(
    join(dir, 'spawner.js'),
    "const { spawn } = require('node:child_process'); const fs = require('node:fs');" +
      "const c = spawn('sleep', ['30'], { stdio: 'ignore' }); fs.writeFileSync(process.argv[2], String(c.pid));" +
      'setInterval(() => {}, 1000)',
  )
  const ac = new AbortController()
  const run = runCommand([process.execPath, join(dir, 'spawner.js'), pidFile], {
    root: dir,
    signal: ac.signal,
    source: { PATH: process.env.PATH },
  })
  expect(await waitFor(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').length > 0)).toBe(true)
  const grandchild = Number(readFileSync(pidFile, 'utf8'))
  expect(alive(grandchild)).toBe(true)
  ac.abort()
  const r = await run
  expect(r.cancelled).toBe(true)
  expect(await waitFor(() => !alive(grandchild))).toBe(true)
})

test('reports exit code and stderr for a failing argv', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmd-fail-'))
  writeFileSync(join(dir, 'fail.js'), "console.error('boom'); process.exit(3)")
  const r = await runCommand([process.execPath, join(dir, 'fail.js')], { root: dir, source: { PATH: process.env.PATH } })
  expect(r.code).toBe(3)
  expect(r.stderr).toContain('boom')
  expect(r.cancelled).toBe(false)
})

test('multibyte UTF-8 split across pipe chunks is decoded without U+FFFD', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmd-utf8-'))
  const file = join(dir, 'euro.txt')
  writeFileSync(file, '€'.repeat(300_000), 'utf8') // 900,000 bytes: spans many 64 KiB pipe chunks
  const r = await runCommand(['cat', file], { root: dir, source: { PATH: process.env.PATH } })
  expect(r.stdout.includes('�')).toBe(false)
  expect(r.stdout.length).toBe(300_000)
  expect(r.stdout).toBe('€'.repeat(300_000))
})

// Regression: ordinary project test commands must pass; only real inline code is denied (ADR-114 s.2).
test('allows ordinary python test flags after -m (pytest -c, -rA, -p)', () => {
  expect(validateCommand(['python3', '-m', 'pytest', '-c', 'pytest.ini'], ROOT)).toEqual({ ok: true })
  expect(validateCommand(['python3', '-m', 'pytest', '-rA'], ROOT)).toEqual({ ok: true })
  expect(validateCommand(['python3', '-m', 'pytest', '-p', 'no:cacheprovider'], ROOT)).toEqual({ ok: true })
  expect(validateCommand(['python3', '-W', 'ignore', '-m', 'pytest'], ROOT)).toEqual({ ok: true })
})
test('denies python inline code even after value-taking options (-W, -X)', () => {
  expect(validateCommand(['python3', '-W', 'ignore', '-c', 'x'], ROOT).ok).toBe(false)
  expect(validateCommand(['python3', '-Wignore', '-c', 'x'], ROOT).ok).toBe(false)
  expect(validateCommand(['python3', '-X', 'dev', '-c', 'x'], ROOT).ok).toBe(false)
  expect(validateCommand(['python3', '-W', 'ignore', '-Sc', 'x'], ROOT).ok).toBe(false)
})
test('p, r and E are inline only for the interpreters that mean inline code', () => {
  expect(validateCommand(['perl', '-Mstrict', 'x.pl'], ROOT)).toEqual({ ok: true })
  expect(validateCommand(['ruby', '-rjson', 'script.rb'], ROOT)).toEqual({ ok: true })
  expect(validateCommand(['ruby', '-rjson', '-e', '1'], ROOT).ok).toBe(false)
  expect(validateCommand(['node', '--title', 'x', '-e', '1'], ROOT).ok).toBe(false)
  expect(validateCommand(['node', '-C', 'dev', '-e', '1'], ROOT).ok).toBe(false)
})

test('a flag that starts another program is refused, the everyday use of the same program is not (issue 295)', () => {
  const ok = (line: string) => validateCommand(line.split(' '), ROOT).ok
  for (const line of ['rg --pre sh x .', 'rg --pre=sh x', 'fd -x sh', 'fd --exec-batch rm', 'tar cf /dev/null --checkpoint=1 --checkpoint-action=exec=sh .', 'tar xf a.tar --to-command=sh', 'ssh -o ProxyCommand=x host', 'rsync -e sh a b:c', 'rsync -ave sh a b:c', 'npm exec -- sh', 'yarn dlx evil', 'pnpm dlx evil', 'bun x evil', 'git grep --open-files-in-pager=sh x', 'git grep -Osh x', 'vim -c !sh', 'vim +!sh f', 'less +!sh f', 'man -P sh ls', 'emacs --batch --eval x', 'gdb -batch -ex x', 'tcpdump -z sh -w f', 'osascript -e x', 'expect -c x', 'sqlite3 db .shell']) expect([line, ok(line)]).toEqual([line, false])
  for (const line of ['rg --pretty x .', 'rg -e x', 'fd -tx', 'fd -e ts', 'tar xzf a.tgz', 'tar -czf a.tgz src', 'ssh host uptime', 'rsync -a a b', 'rsync -av -e ssh a b:c', 'npm run build', 'npm test', 'bun test', 'pnpm install', 'git grep x', 'git grep -n Only', 'git log -Ofoo', 'vim f', 'less f', 'man ls', 'cargo run', 'go generate ./...']) expect([line, ok(line)]).toEqual([line, true])
})

// Autopilot's short list (ADR-183). Nothing here is run: the lines are only read.
const ASKS: string[] = [
  'rm -rf src', 'rm -r -f .', 'rm --recursive old', 'rm -rf ~/build/my-app', 'rm -rf /', 'rm -rf "$DIR"', 'rm -rf dist/../src', 'rm -rf dist src', 'rm -rf /tmp', 'rm -rf /tmp/*', 'rm -rf /tmp/a/../../home',
  'cd app && rm -rf src', 'sudo -u me rm -rf /opt/x', 'A=1 rm -rf src', 'bash -lc "cd x; rm -rf src"', 'eval "rm -rf src"', 'echo "$(rm -rf src)"', 'echo `rm -rf src`', '(rm -rf src)', 'echo "$( (ls); rm -rf src)"',
  'if true; then rm -rf src; fi', 'for d in a b; do rm -rf $d; done', 'ls | xargs -n 1 rm -rf', 'ls 2>&1 | grep x\nrm -rf src', 'timeout 5 rm -rf src', 'ssh -p 22 host "rm -rf /srv"', 'bash <<EOF\nrm -rf src\nEOF', 'x=$((1<<2))\nrm -rf src', 'cat <<EOF\nhi\nEOF\nrm -rf src',
  'find . -name "*.ts" -delete', 'find . -type d -exec rm -rf {} \\;',
  'git push --force', 'git push -f origin main', 'git push --force-with-lease', 'git -C app push origin +main', 'git push --mirror', 'git reset --hard HEAD~5', 'git clean -fdx', '/usr/bin/git clean -d --force',
  'terraform destroy -auto-approve', 'terraform apply -destroy', 'pulumi destroy --yes', 'kubectl -n prod delete ns prod', 'helm uninstall web', 'aws s3 rm s3://b --recursive', 'aws s3 rb s3://b', 'aws ec2 terminate-instances --instance-ids i-1', 'gcloud projects delete p', 'npx wrangler delete',
  'gh repo delete o/r --yes', 'gh api -X DELETE repos/o/r', 'psql -c "DROP TABLE users"', 'dropdb app', 'dd if=x of=/dev/disk2', 'mkfs.ext4 /dev/sda1', 'diskutil eraseDisk APFS x disk2',
]
const RUNS: string[] = [
  'rm a.txt', 'rm -f a.txt b.txt', 'rm -rf node_modules dist', 'rm -rf ./app/dist/', 'rm -rf dist/*', 'rm -rf /home/me/app/node_modules', 'rm -rf /tmp/build-1', 'echo "rm -rf src"', "git commit -m 'stop rm -rf src'", 'grep -rn "git push --force" docs', '# rm -rf src\nls',
  'git commit -m "$(cat <<\'EOF\'\nIt\'s about git push --force (and rm -rf src)\nrm -rf src\nEOF\n)"', 'cat > notes.md <<EOF\nrm -rf src\nEOF', 'command -v rm -rf',
  'git push', 'git push -u origin fix/force', 'git push origin --delete old', 'git reset HEAD~1', 'git clean -ndx', 'git checkout main && git merge --no-ff x', 'terraform plan -destroy', 'terraform apply', 'kubectl get pods', 'aws s3 cp a s3://b', 'aws s3 rm s3://b/one', 'gh pr merge 1 --delete-branch',
  'gh api -X DELETE repos/o/r/issues/comments/1', 'psql -c "select 1"', 'dd if=/dev/zero of=/dev/null', 'find . -name "*.log"', 'npm install && npm test', 'curl https://example.com | tee out',
]
test('the short list: these ask in Autopilot, everyday commands and quoted text do not (ADR-183)', () => {
  const ask = (command: string) => whyAsk('Bash', { command })
  expect(ASKS.filter((c) => !ask(c))).toEqual([])
  expect(RUNS.filter(ask)).toEqual([])
  expect(whyAsk('Monitor', { command: 'rm -rf src' })).toContain('folder')
  expect(whyAsk('run_command', { argv: ['rm', '-rf', 'src'] })).toContain('folder')
  for (const argv of ['rm -rf src', '["rm","-rf","src"]']) expect(whyAsk('run_command', { argv })).toContain('folder') // argv as text runs too
  expect(whyAsk('run_command', { argv: ['echo', 'x; rm -rf src'] })).toBeNull()
  expect(whyAsk('Write', { command: 'rm -rf src' })).toBeNull()
})

test('a project adds commands to the list, and a tangled or huge line asks or ends quickly (ADR-183)', () => {
  const own = askList('# ours\nnpm publish   # the registry\n\nmake deploy\n')
  expect(own).toEqual([['npm', 'publish'], ['make', 'deploy']])
  for (const c of ['npm publish --tag next', 'cd x && CI=1 make deploy', 'sudo npm publish']) expect(whyAsk('Bash', { command: c }, own)).toContain('.flisk/ask')
  expect(whyAsk('Bash', { command: 'npm pack; make' }, own)).toBeNull()
  const start = performance.now()
  expect(whyAsk('Bash', { command: '$('.repeat(50_000) })).toContain('too deep')
  for (const s of ['find . -exec ', 'echo <<A\n', "'", '"$x ', '/', 'rm -rf ']) whyAsk('Bash', { command: `rm -r ${s.repeat(100_000 / s.length)}x` })
  whyAsk('Bash', { command: 'find . -exec '.repeat(7000) })
  whyAsk('Bash', { command: `bash -${'c'.repeat(99_000)}1` })
  whyAsk('Bash', { command: `rm -r ${`${'/'.repeat(4000)}x `.repeat(24)}` })
  expect(performance.now() - start).toBeLessThan(2000)
})
