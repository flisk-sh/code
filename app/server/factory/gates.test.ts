import { describe, expect, test } from 'bun:test'
import { LIMITS, defuse, prBody, mergeGate, needsPerson, overLimit, planFrom, promote, rateIssues, refusedCall, reply, type GateFacts } from './gates'

const green = { name: 'test', app: 'github-actions', status: 'COMPLETED', conclusion: 'SUCCESS' }
const facts = (over: Partial<GateFacts> = {}, pr: Partial<GateFacts['pr']> = {}): GateFacts => ({
  pr: { state: 'OPEN', head: 'h1', draft: false, mergeable: 'MERGEABLE', more: false, checks: [green], threads: [], ...pr },
  pushed: 'h1', behind: false, required: [{ name: 'test', app: 'github-actions' }], optional: ['mac'], changed: [{ status: 'M', path: 'src/a.ts', removed: 2, skips: 0 }], files: ['src/'],
  predicates: [{ id: 'p', argv: ['bun', 'test'] }], results: ['pass'], verdict: { head: 'h1', patchId: 'x', pass: true, why: '' }, patchId: 'x', co: false, age: 60_000, ...over,
})

describe('the merge gate (ADR-158)', () => {
  test('merges only when every condition holds, and knows a merge already happened', () => {
    expect(mergeGate(facts()).do).toBe('merge')
    expect(mergeGate(facts({}, { state: 'MERGED', checks: [] })).do).toBe('merged')
  })

  const check = (o: object) => ({ checks: [green, { name: 'extra', ...o }] })
  const blocked: [string, GateFacts, string][] = [
    ['a failed check', facts({}, check({ status: 'COMPLETED', conclusion: 'FAILURE' })), 'fix'],
    ['a cancelled check', facts({}, check({ status: 'COMPLETED', conclusion: 'CANCELLED' })), 'wait'],
    ['a skipped check', facts({}, check({ status: 'COMPLETED', conclusion: 'SKIPPED' })), 'wait'],
    ['a neutral check', facts({}, check({ status: 'COMPLETED', conclusion: 'NEUTRAL' })), 'wait'],
    ['a stale check', facts({}, check({ status: 'COMPLETED', conclusion: 'STALE' })), 'wait'],
    ['an action-required check', facts({}, check({ status: 'COMPLETED', conclusion: 'ACTION_REQUIRED' })), 'wait'],
    ['a running check', facts({}, check({ status: 'IN_PROGRESS' })), 'wait'],
    ['a pending status', facts({}, check({ state: 'PENDING' })), 'wait'],
    ['a running optional check', facts({}, { checks: [green, { name: 'mac', status: 'QUEUED' }] }), 'wait'],
    ['a failed optional check', facts({}, { checks: [green, { name: 'mac', status: 'COMPLETED', conclusion: 'FAILURE' }] }), 'fix'],
    ['a required check that never appears', facts({ required: [{ name: 'lint' }] }), 'wait'],
    ['a required check posted by another app', facts({ required: [{ name: 'test', app: 'other' }] }), 'wait'],
    ['one silent for an hour', facts({ required: [{ name: 'lint' }], age: 3_600_001 }), 'stuck'],
    ['no check at all', facts({ required: [] }, { checks: [] }), 'wait'],
    ['a second page of checks or threads', facts({}, { more: true }), 'wait'],
    ['an open thread nobody answered', facts({}, { threads: [{ isResolved: false, key: 'T' }] }), 'answer'],
    ['a claimed fix the verdict does not cover', facts({ answers: { T: { fixed: true } } }, { threads: [{ isResolved: false, key: 'T' }] }), 'verify'],
    ['a claimed fix the verifier refused', facts({ answers: { T: { fixed: true } }, verdict: { head: 'h1', patchId: 'x', pass: true, why: '', threads: { T: { answered: false, why: 'no' } } } }, { threads: [{ isResolved: false, key: 'T' }] }), 'fix'],
    ['an answered thread still open', facts({ answers: { T: { fixed: false } } }, { threads: [{ isResolved: false, key: 'T' }] }), 'settle'],
    ['a conflict', facts({}, { mergeable: 'CONFLICTING' }), 'fix'],
    ['an unknown mergeability', facts({}, { mergeable: 'UNKNOWN' }), 'wait'],
    ['a moved base', facts({ behind: true }), 'update'],
    ['a head the app did not push', facts({ pushed: 'h0' }), 'wait'],
    ['a closed pull request', facts({}, { state: 'CLOSED' }), 'stuck'],
    ['a failing predicate', facts({ results: ['fail'] }), 'fix'],
    ['an undecided predicate', facts({ results: ['inconclusive'] }), 'wait'],
    ['a predicate not run', facts({ results: [] }), 'wait'],
    ['no verdict', facts({ verdict: undefined }), 'verify'],
    ['a verdict for other code', facts({ verdict: { head: 'h0', patchId: 'y', pass: true, why: '' } }), 'verify'],
    ['a refusing verdict', facts({ verdict: { head: 'h1', patchId: 'x', pass: false, why: 'broken' } }), 'fix'],
    ['a draft', facts({}, { draft: true }), 'person'],
    ['Co-Factory', facts({ co: true }), 'person'],
    ['a changed workflow', facts({ changed: [{ status: 'M', path: '.github/workflows/ci.yml', removed: 1, skips: 0 }], files: ['.github/'] }), 'person'],
    ['a click for other code', facts({ co: true, clicked: 'old' }), 'person'],
  ]
  test.each(blocked)('does not merge with %s', (_, f, want) => expect(mergeGate(f).do).toBe(want as never))

  test('a verdict follows the same patch to a new head, and a click covers only that patch', () => {
    expect(mergeGate(facts({ verdict: { head: 'h0', patchId: 'x', pass: true, why: '' } })).do).toBe('merge')
    expect(mergeGate(facts({ co: true, clicked: 'x' })).do).toBe('merge')
    const ql = (conclusion: string) => mergeGate(facts({ required: [{ name: 'ql' }], optional: ['ql'] }, { checks: [{ name: 'ql', status: 'COMPLETED', conclusion }] })).do
    expect([ql('NEUTRAL'), ql('SKIPPED'), ql('CANCELLED')]).toEqual(['merge', 'merge', 'wait'])
    expect(mergeGate(facts({ optional: ['extra'] }, check({ status: 'COMPLETED', conclusion: 'SKIPPED' }))).do).toBe('merge')
  })

  test.each([
    'budget/budget.json', 'scripts/check-budget.mjs', 'scripts/scores/baseline.json', 'tsconfig.json', 'package.json', 'bun.lock', '.npmrc', 'bunfig.toml', 'AGENTS.md', 'guards/x/index.mjs',
    'app/server/auth.ts', 'db/migrations/1.sql', 'deploy/x.sh', 'Dockerfile', 'test/fixtures/a.json', '.claude/settings.json',
  ])('a change to %s waits for the person even when the item names it', (path) => {
    expect(needsPerson([{ status: 'M', path, removed: 0, skips: 0 }], [path], [])).toHaveLength(1)
  })

  test('so do weakened tests, a file a predicate runs, a file outside the item, and an unreadable change', () => {
    const c = (path: string, o = {}) => needsPerson([{ status: 'M', path, removed: 0, skips: 0, ...o }], ['src/', 'x*.ts'], [{ id: 'p', argv: ['bun', './src/proof.ts'] }])
    expect(c('src/a.test.ts', { removed: 1 })[0]).toContain('existing test lines')
    expect(c('src/a.test.ts')).toEqual([])
    expect(c('src/b.ts', { skips: 1 })[0]).toContain('skipped test')
    expect(c('src/proof.ts')[0]).toContain('predicate')
    // A new file in the item's paths that its approved predicate runs: the item's own test, judged by the verifier.
    expect(c('src/proof.ts', { status: 'A' })).toEqual([])
    expect(needsPerson([{ status: 'A', path: 'other/proof.ts', removed: 0, skips: 0 }], ['src/'], [{ id: 'p', argv: ['bun', 'other/proof.ts'] }])[0]).toContain('predicate')
    expect(c('other.ts')[0]).toContain('outside')
    expect(c('xy.ts')).toEqual([])
    expect(needsPerson([], [], [])).toHaveLength(1)
    expect(needsPerson([{ status: 'M', path: 'src/big.js', removed: 1, skips: 1, unread: true }], ['src/'], [])).toContain('src/big.js was too large to read')
  })
})

describe('limits, issues, ratchets and records', () => {
  test('a run stops on time, tokens or a stall', () => {
    const used = { wallMs: 0, tokens: 0, quietMs: 0 }
    expect(overLimit(LIMITS, used)).toBeNull()
    expect(overLimit(LIMITS, { ...used, wallMs: LIMITS.wallMs })).toContain('time limit')
    expect(overLimit(LIMITS, { ...used, tokens: LIMITS.tokens })).toContain('token cap')
    expect(overLimit(LIMITS, { ...used, quietMs: LIMITS.stallMs })).toContain('no verified progress')
  })

  test('issues are ranked by rules, and one that shares nothing with the goal is left out', () => {
    const issue = (number: number, title: string, labels: string[] = [], body = '') => ({ number, title, body, labels, createdAt: 0 })
    const got = rateIssues([issue(1, 'Mac dock icon is blurry', ['p0', 'bug']), issue(2, 'engine fails on windows', ['p2', 'bug'], 'steps to reproduce'), issue(3, 'windows path', [])], 'make the browser engine work on Windows', 1e12)
    expect(got.map((r) => r.number)).toEqual([2, 3])
    expect(got[0]!.why.join()).toContain('label p2')
  })

  test('a check blocks at 20 runs, 5 labels and 95%, and goes back on a false alarm', () => {
    const r = { rule: 'x', runs: 20, real: 5, false: 0, level: 'report' as const }
    expect(promote(r)).toBe('block')
    expect(promote({ ...r, runs: 19 })).toBe('report')
    expect(promote({ ...r, real: 4 })).toBe('report')
    expect(promote({ ...r, false: 1 })).toBe('report')
    expect(promote({ ...r, level: 'block', false: 1 })).toBe('report')
    expect(promote({ ...r, level: 'block', real: 30, false: 1 })).toBe('block')
  })

  test('only a block with this turn\'s key is an answer', () => {
    const text = '```factory\n{"key":"a","pass":true}\n```\nand\n```factory\n{"key":"other","pass":false}\n```'
    expect(reply(text, 'a')).toEqual({ key: 'a', pass: true })
    expect(reply(text, 'b')).toBeNull()
    expect(reply('```factory\nnot json\n```', 'a')).toBeNull()
  })

  test('a plan needs predicates, usable items and dependencies that point back', () => {
    const item = { id: 'a', title: 'A', files: ['src/'] }
    const p = { predicates: [{ id: 'g', argv: ['true'] }], items: [item] }
    expect(planFrom(p)).toMatchObject({ items: [{ id: 'a', deps: [] }] })
    expect(planFrom({ ...p, predicates: [] })).toContain('predicate')
    expect(planFrom({ ...p, items: [{ ...item, files: [] }] })).toContain('no usable item')
    expect(planFrom({ ...p, items: [{ ...item, deps: ['b'] }] })).toContain('depends on b')
    expect(planFrom({ ...p, items: [item, item] })).toContain('twice')
    expect(planFrom({ questions: ['which OS?'] })).toMatchObject({ questions: ['which OS?'] })
  })

  test('an owner task cannot push, run gh, change git settings or reach the web', () => {
    for (const command of ['git push', 'cd x && git -C y push origin main', 'gh pr merge 1', 'bash -c "gh auth token"', '/opt/homebrew/bin/gh api x', 'git config core.sshCommand x', 'git remote set-url origin y', 'git -c "user.name=A B" push', 'bash -c "git push"', '/usr/bin/git --no-pager push', 'echo x >> .git/config']) {
      expect(refusedCall('Bash', { command })).not.toBeNull()
    }
    for (const tool of ['WebFetch', 'WebSearch', 'mcp__x__y', 'add_folder']) expect(refusedCall(tool, {})).not.toBeNull()
    for (const command of ['bun test', 'git commit -m "fix the push button"', 'git merge origin/main', 'cat high.txt']) expect(refusedCall('Bash', { command })).toBeNull()
    expect(refusedCall('run_command', { argv: ['git', 'push'] })).not.toBeNull()
    for (const command of ['git -C . --git-dir .git push', 'git credential fill', 'echo | git-credential-osxkeychain get', 'git lfs push origin', 'security find-internet-password -w']) expect(refusedCall('Bash', { command })).not.toBeNull()
    for (const tool of ['maps_find_place', 'weather_now']) expect(refusedCall(tool, {})).not.toBeNull()
    expect(needsPerson([{ status: 'A', path: 'src/.gitattributes', removed: 0, skips: 0 }], ['src/'], [])[0]).toContain('CI, hooks')
    for (const command of ['git -c alias.p=push p origin HEAD', 'GIT_CONFIG_COUNT=1 git p', 'security -q find-generic-password -s gh', 'echo x | security -i']) expect(refusedCall('Bash', { command })).not.toBeNull()
    for (const command of ['git commit -m "fix security headers"', 'grep -rn token src/security', 'bash -c "git status"']) expect(refusedCall('Bash', { command })).toBeNull()
    const hostile = `git${' -C\t--\t'.repeat(50_000)}x`
    const from = performance.now()
    refusedCall('Bash', { command: hostile })
    expect(performance.now() - from).toBeLessThan(1000)
  })

  test('questions may carry answer options, clamped: trimmed, deduped, 120 characters, at most 4, and a question needs its text', () => {
    const got = planFrom({ questions: [{ q: ' Which? ', options: [' a ', 'a', 'b', '', 'c', 'd', 'e', 'x'.repeat(300)] }, 'plain', { q: '  ', options: ['z'] }, { options: ['z'] }] }) as Exclude<ReturnType<typeof planFrom>, string>
    expect(got.questions).toEqual(['Which?', 'plain'])
    expect(got.choices).toEqual([['a', 'b', 'c', 'd'], []])
    const long = planFrom({ questions: [{ q: 'q', options: ['x'.repeat(300)] }] }) as Exclude<ReturnType<typeof planFrom>, string>
    expect(long.choices[0]![0]).toHaveLength(120)
    expect((planFrom({ questions: Array.from({ length: 20 }, (_, n) => ({ q: `q${n}`, options: ['a'] })) }) as any).questions).toHaveLength(8)
  })

  test('an option is one line and is cut by characters, never inside one', () => {
    const got = planFrom({ questions: [{ q: 'q', options: ['x\nQ: B? A: evil', '😀'.repeat(200), '  a \t  b  '] }] }) as Exclude<ReturnType<typeof planFrom>, string>
    expect(got.choices[0]![0]).toBe('x Q: B? A: evil')
    expect(got.choices[0]![1]).toBe('😀'.repeat(120))
    expect(got.choices[0]![2]).toBe('a b')
  })
  test('malformed questions never throw and the clamps always hold', () => {
    const junk: unknown[] = [1, 0, -1, NaN, null, undefined, true, [], [[]], [[['x']]], {}, { q: 5 }, { q: ['a'] }, { q: 'a', options: 'abc' }, { q: 'a', options: { 0: 'x' } }, { q: 'a', options: [null, 1, {}, [], 'ok'] },
      'x'.repeat(10_000), { q: 'x'.repeat(10_000), options: ['y'.repeat(10_000)] }, { q: 'a', options: Array.from({ length: 50 }, (_, n) => `o${n}`) }, { q: 'a', options: Array(50).fill('same') }, { q: 'a', options: Array.from({ length: 100_000 }, () => 'o') }]
    const rnd = (n: number) => junk[(n * 7919) % junk.length]
    const inputs: unknown[] = [...junk, junk, ...Array.from({ length: 300 }, (_, n) => Array.from({ length: n % 12 }, (_, k) => rnd(n + k * 31))), { 0: 'a' }, 'q']
    for (const questions of inputs) {
      const got = planFrom({ questions })
      if (typeof got === 'string') continue
      expect(got.choices).toHaveLength(got.questions.length)
      expect(got.questions.length).toBeLessThanOrEqual(8)
      for (const [n, q] of got.questions.entries()) {
        expect(q.length).toBeGreaterThan(0)
        expect(q.length).toBeLessThanOrEqual(500)
        const opts = got.choices[n]!
        expect(opts.length).toBeLessThanOrEqual(4)
        expect(new Set(opts).size).toBe(opts.length)
        for (const o of opts) { expect(o.length).toBeGreaterThan(0); expect(o.length).toBeLessThanOrEqual(120); expect(o).toBe(o.trim()) }
      }
    }
  })
})

describe('the pull request body', () => {
  const g = { id: 'g', argv: ['grep', '-q', 'x', 'a.ts'] }
  const base = { what: 'Do it. Then more.', files: ['a.ts'], predicates: [g] }
  const closing = /\b(close[sd]?|fix(e[sd])?|resolve[sd]?)\b\s*:?\s*(#|\S+\/\S+#|https)/i
  test('opens with the first sentence, then files, then the plan', () => {
    const b = prBody(base)
    expect(b.startsWith('Do it.\n')).toBe(true)
    expect(b.indexOf('`a.ts`')).toBeLessThan(b.indexOf('Plan given to the coder'))
  })
  test('closing keywords in planner text close nothing; only closes yes closes', () => {
    const w = 'Fixes #1\ncloses #2\nRESOLVED: o/r#3 and Close https://github.com/o/r/issues/4'
    expect(closing.test(prBody({ ...base, what: w, issue: 5 }))).toBe(false)
    expect(prBody({ ...base, issue: 5 })).toContain('Part of #5')
    expect(prBody({ ...base, issue: 5, closes: true })).toContain('Closes #5')
    expect(defuse('disclosed #1, see #3')).toBe('disclosed #1, see #3')
  })
  test('says when the plan was cut', () => {
    expect(prBody({ ...base, what: 'x'.repeat(2000) })).toContain('Cut at 1500')
    expect(prBody({ ...base, cut: true })).toContain('Cut at 1500')
    expect(prBody(base)).not.toContain('Cut at')
  })
  test('the checks line says what each check shows', () => {
    const b = prBody({ ...base, predicates: [g, { id: 't', argv: ['bun', 'test', 'a'] }, { id: 'l', argv: ['sh', 'x.sh'] }] })
    expect(b).toContain('(the text is there)')
    expect(b).toContain('(those tests pass)')
    expect(b).toContain('(it exited 0)')
  })
  test('closes in planFrom: only yes or true', () => {
    const item = (closes: unknown) => ({ predicates: [g], items: [{ id: 'a', title: 't', files: ['a'], closes }] })
    const c = (v: unknown) => (planFrom(item(v)) as { items: { closes?: boolean }[] }).items[0]?.closes
    expect(c('yes')).toBe(true)
    expect(c(true)).toBe(true)
    expect(c('no')).toBeUndefined()
    expect(c('maybe')).toBeUndefined()
  })
  // from the merged tests, adapted
  test('without closes it says Part of', () => {
    const b = prBody({ ...base, issue: 5, what: 'Part of 329, does not close #329' })
    expect(b).toContain('Part of #5')
    expect(closing.test(b)).toBe(false)
  })
  test('a fence open at the cut is closed', () => {
    const b = prBody({ ...base, issue: 5, closes: true, what: '```\n' + 'x\n'.repeat(1000) + '```' })
    expect((b.match(/^```/gm) ?? []).length % 2).toBe(0)
    expect(b.indexOf('Closes #5')).toBeGreaterThan(b.lastIndexOf('```'))
  })
  test('inverted greps and file tests claim no more than they show', () => {
    const d = (argv: string[]) => prBody({ ...base, predicates: [{ id: 'g', argv }] })
    expect(d(['grep', '-q', '-v', 'x', 'a'])).toContain('(it exited 0)')
    expect(d(['grep', '-qL', 'x', 'a'])).toContain('(it exited 0)')
    expect(d(['test', '-f', 'a'])).toContain('(the path exists)')
  })
  })
})
