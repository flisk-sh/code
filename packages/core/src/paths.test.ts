import { heldAs, isProtectedPath, protectedGlobs } from './path-class'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PathError, isSecretPath, linkedRoots, redact, resolveInProject, resolveInRoots } from './paths'
import { redact as unifiedRedact } from './redact'
import { readFileTool } from './tools/read-file'

let base: string
let root: string
let outside: string
let appData: string

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'paths-test-')))
  root = join(base, 'project')
  outside = join(base, 'elsewhere')
  appData = join(root, '.flisk-data')
  mkdirSync(join(root, 'src'), { recursive: true })
  mkdirSync(outside, { recursive: true })
  mkdirSync(appData, { recursive: true })
  writeFileSync(join(root, 'src', 'a.ts'), 'x')
  writeFileSync(join(outside, 'secret.txt'), 'x')
  symlinkSync(outside, join(root, 'link-out'))
  symlinkSync(join(root, 'src', 'a.ts'), join(root, 'link-in'))
  symlinkSync(join(base, 'nowhere'), join(root, 'dangling'))
})

afterAll(() => {
  rmSync(base, { recursive: true, force: true })
})

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn()
  } catch (e) {
    return e instanceof PathError ? e.code : 'other'
  }
  return undefined
}

test('resolves a normal relative path inside the root', () => {
  expect(resolveInProject(root, 'src/a.ts')).toBe(join(realpathSync(root), 'src', 'a.ts'))
})

test('resolves a path that does not exist yet, if its parent is inside', () => {
  expect(resolveInProject(root, 'src/new/file.ts')).toBe(join(realpathSync(root), 'src', 'new', 'file.ts'))
})

test('rejects .. escapes', () => {
  expect(codeOf(() => resolveInProject(root, '../elsewhere/secret.txt'))).toBe('escape')
  expect(codeOf(() => resolveInProject(root, 'src/../../elsewhere/x'))).toBe('escape')
})

test('rejects absolute paths outside the root', () => {
  expect(codeOf(() => resolveInProject(root, join(outside, 'secret.txt')))).toBe('escape')
})

test('rejects a symlink in the root that points outside', () => {
  expect(codeOf(() => resolveInProject(root, 'link-out/secret.txt'))).toBe('escape')
})

test('rejects a dangling symlink in the root', () => {
  expect(codeOf(() => resolveInProject(root, 'dangling'))).toBe('escape')
})

test('accepts a symlink inside the root that stays inside', () => {
  expect(resolveInProject(root, 'link-in')).toBe(join(realpathSync(root), 'src', 'a.ts'))
})

test('rejects paths into the app data dir', () => {
  expect(codeOf(() => resolveInProject(root, '.flisk-data/key.json', appData))).toBe('app-data')
  expect(codeOf(() => resolveInProject(root, '.flisk-data', appData))).toBe('app-data')
})

test('does not confuse a sibling prefix with containment', () => {
  const sibling = join(base, 'project-evil')
  mkdirSync(sibling)
  writeFileSync(join(sibling, 'x.txt'), 'x')
  expect(codeOf(() => resolveInProject(root, join(sibling, 'x.txt')))).toBe('escape')
  expect(codeOf(() => resolveInProject(root, '.flisk-data-old/x', appData))).toBeUndefined()
})

test('rejects secret paths inside the root', () => {
  writeFileSync(join(root, '.env'), 'x')
  writeFileSync(join(root, '.env.local'), 'x')
  expect(codeOf(() => resolveInProject(root, '.env'))).toBe('secret')
  expect(codeOf(() => resolveInProject(root, '.env.local'))).toBe('secret')
})

test('isSecretPath covers the deny list', () => {
  const home = '/Users/someone'
  for (const p of [
    `${home}/.ssh/id_ed25519`,
    `${home}/.aws/credentials`,
    `${home}/.config/gh/hosts.yml`,
    `${home}/.npmrc`,
    `${home}/.netrc`,
    `${home}/Library/Keychains/login.keychain-db`,
    `/repo/keys/server.pem`,
    `/repo/keys/id_rsa`,
    `/repo/keys/id_rsa.pub`,
    '/repo/.env',
    '/repo/.env.production',
  ]) {
    expect(isSecretPath(p)).toBe(true)
  }
})

test('isSecretPath is case-insensitive for the deny list (case-insensitive APFS)', () => {
  const home = '/Users/someone'
  for (const p of [
    '/repo/.ENV',
    '/repo/.Env.Local',
    '/repo/KEY.PEM',
    '/repo/ID_RSA',
    `${home}/.SSH/id_rsa`,
    `${home}/.AWS/credentials`,
    `${home}/.NETRC`,
    `${home}/.NpmRc`,
    `${home}/Library/keychains/login.keychain-db`,
    `${home}/.Config/GH/hosts.yml`,
  ]) {
    expect(isSecretPath(p)).toBe(true)
  }
})

test('isSecretPath allows ordinary files and near-miss names', () => {
  for (const p of [
    '/repo/src/index.ts',
    '/repo/config/gh-notes.md',
    '/repo/.config/other/x.json',
    '/repo/environment/readme.md',
    '/repo/docs/ssh-setup.md',
    '/repo/pem-notes.txt',
  ]) {
    expect(isSecretPath(p)).toBe(false)
  }
})

test('redact masks known key shapes', () => {
  const samples = [
    'ghp_' + 'a'.repeat(36),
    'github_pat_' + 'B'.repeat(40),
    'AKIA' + 'ABCDEFGHIJKLMNOP',
    'fi-' + 'x'.repeat(24),
  ]
  for (const s of samples) {
    const out = redact(`token=${s} end`)
    expect(out).not.toContain(s)
    expect(out).toBe('token=[redacted] end')
  }
})

test('redact masks PEM private key blocks', () => {
  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----'
  expect(redact(`before\n${pem}\nafter`)).toBe('before\n[redacted]\nafter')
})

test('redact masks the exact stored key and leaves other text alone', () => {
  expect(redact('key is sk-local-12345678 ok', 'sk-local-12345678')).toBe('key is [redacted] ok')
  expect(redact('nothing here', null)).toBe('nothing here')
  expect(redact('plain fi-short text')).toBe('plain fi-short text')
})

test('paths redact is the unified redact: masks truncated PEM and Bearer tokens', () => {
  expect(redact('head\n-----BEGIN OPENSSH PRIVATE KEY-----\nabc def')).toBe('head\n[redacted]')
  expect(redact('Authorization: Bearer abcdefgh12345678')).toBe('Authorization: Bearer [redacted]')
  const sample = 'a ghp_' + 'a'.repeat(36) + ' b -----BEGIN RSA PRIVATE KEY-----\nxx'
  expect(redact(sample)).toBe(unifiedRedact(sample))
})

test('isSecretPath covers common credential stores (ADR-117 gap)', () => {
  const home = '/Users/someone'
  for (const p of [
    `${home}/.git-credentials`,
    `${home}/.pgpass`,
    `${home}/.gnupg/private-keys-v1.d/abc.key`,
    `${home}/.kube/config`,
    `${home}/.azure/accessTokens.json`,
    `${home}/.docker/config.json`,
    `${home}/.config/gcloud/credentials.db`,
    `${home}/.GIT-CREDENTIALS`,
    `${home}/.PgPass`,
    `${home}/.GnuPG/pubring.kbx`,
    `${home}/.Kube/Config`,
    `${home}/.Azure/msal_token_cache.json`,
    `${home}/.Docker/CONFIG.json`,
    `${home}/.Config/GCloud/access_tokens.db`,
  ]) {
    expect(isSecretPath(p)).toBe(true)
  }
})

test('isSecretPath keeps near-miss names for the new entries allowed', () => {
  const home = '/Users/someone'
  for (const p of [
    `${home}/.docker/daemon.json`,
    `${home}/.config/other/config.json`,
    `${home}/.config/gcloud-notes.md`,
    `${home}/git-credentials.md`,
    `${home}/project/kube/config.yaml`,
  ]) {
    expect(isSecretPath(p)).toBe(false)
  }
})

test('isSecretPath covers plaintext credential files and key containers', () => {
  const home = '/Users/someone'
  for (const p of [
    `${home}/.pypirc`,
    `${home}/.htpasswd`,
    `${home}/.my.cnf`,
    `${home}/.dockercfg`,
    `${home}/.s3cfg`,
    `/repo/keys/id_dsa`,
    `/repo/keys/id_ecdsa`,
    `/repo/keys/id_ed25519`,
    `/repo/certs/client.key`,
    `/repo/certs/client.p12`,
    `/repo/certs/client.pfx`,
    `/repo/certs/app.jks`,
    `/repo/certs/app.keystore`,
    `/repo/certs/CLIENT.P12`,
  ]) {
    expect(isSecretPath(p)).toBe(true)
  }
})

test('rejects reads under the repo .git directory (credentials live in .git/config)', () => {
  const gitDir = join(root, '.git')
  mkdirSync(gitDir, { recursive: true })
  writeFileSync(join(gitDir, 'config'), '[remote "origin"]\n\turl = https://deploy:Hunter2pass@git.example.com/x.git\n')
  expect(codeOf(() => resolveInProject(root, '.git/config'))).toBe('secret')
  expect(codeOf(() => resolveInProject(root, '.GIT/config'))).toBe('secret')
  expect(codeOf(() => resolveInProject(root, '.git'))).toBe('secret')
  mkdirSync(join(root, 'pkg', '.git'), { recursive: true })
  writeFileSync(join(root, 'pkg', '.git', 'config'), 'x')
  expect(codeOf(() => resolveInProject(root, 'pkg/.git/config'))).toBe('secret')
})

test('a loaded skill folder is a second read root, and the project stays first', () => {
  const skill = join(outside, 'skills', 'fast')
  mkdirSync(skill, { recursive: true })
  writeFileSync(join(skill, 'REF.md'), 'x')
  const got = resolveInRoots(root, join(skill, 'REF.md'), [skill])
  expect(got.real).toBe(join(realpathSync(skill), 'REF.md'))
  expect(got.root).toBe(skill)
  expect(resolveInRoots(root, 'src/a.ts', [skill])).toMatchObject({ root })
})

test('a second read root does not open the rest of the folder it sits in, nor secret files', () => {
  const skill = join(outside, 'skills', 'fast')
  mkdirSync(join(skill, 'references'), { recursive: true })
  writeFileSync(join(skill, 'references', 'ok.md'), 'x')
  writeFileSync(join(skill, '.env'), 'TOKEN=1\n')
  expect(codeOf(() => resolveInRoots(root, join(skill, 'references', 'ok.md'), [skill]))).toBeUndefined()
  expect(codeOf(() => resolveInRoots(root, join(outside, 'secret.txt'), [skill]))).toBe('escape')
  expect(codeOf(() => resolveInRoots(root, join(skill, '.env'), [skill]))).toBe('secret')
})

test('a second read root that is gone is skipped, not thrown', () => {
  expect(codeOf(() => resolveInRoots(root, 'src/a.ts', [join(outside, 'missing-skill')]))).toBeUndefined()
})

test('.git rule is relative to the root, and near-miss names stay readable', () => {
  mkdirSync(join(root, '.github', 'workflows'), { recursive: true })
  writeFileSync(join(root, '.github', 'workflows', 'check.yml'), 'x')
  expect(codeOf(() => resolveInProject(root, '.github/workflows/check.yml'))).toBeUndefined()
  expect(codeOf(() => resolveInProject(root, 'docs/git-notes.md'))).toBeUndefined()
})

test('a path that is nowhere stays an escape outside the allowed roots, and is not found inside them', () => {
  const missing = join(outside, 'nope.md')
  expect(codeOf(() => resolveInRoots(root, missing, []))).toBe('escape')
  expect(codeOf(() => resolveInRoots(root, join(outside, 'secret.txt'), []))).toBe('escape')
  expect(readFileTool(root, missing, { extraRoots: [] })).toMatchObject({ ok: false, code: 'escape' })
  expect(readFileTool(root, 'src/nope.md')).toMatchObject({ ok: false, code: 'not-found' })
})

test('a link in a skill folder opens its target only when that is a skill folder, and never home, settings or secrets', () => {
  const home = join(base, 'home')
  const skill = join(home, '.claude', 'skills', 'fast')
  const shared = join(home, '.local', 'share', 'gh-skills', 'fast')
  const plain = join(home, 'code', 'notes')
  const settings = join(home, '.config', 'app')
  mkdirSync(join(shared, 'references'), { recursive: true })
  mkdirSync(join(settings, 'references'), { recursive: true })
  mkdirSync(join(home, 'Documents'), { recursive: true })
  mkdirSync(join(home, 'secrets', '.ssh'), { recursive: true })
  mkdirSync(plain, { recursive: true })
  mkdirSync(skill, { recursive: true })
  for (const f of [join(shared, 'SKILL.md'), join(shared, 'sibling.md'), join(shared, 'references', 'pre.md'), join(shared, 'references', '.env'), join(settings, 'SKILL.md'), join(plain, 'n.md')]) writeFileSync(f, 'x')
  symlinkSync(shared, join(skill, 'shared'))
  symlinkSync(join(shared, 'references'), join(skill, 'references'))
  symlinkSync(plain, join(skill, 'plain'))
  symlinkSync(settings, join(skill, 'settings'))
  symlinkSync(join(settings, 'references'), join(skill, 'settings-refs'))
  symlinkSync(home, join(skill, 'home'))
  symlinkSync(join(home, 'Documents'), join(skill, 'docs'))
  symlinkSync(join(home, 'secrets', '.ssh'), join(skill, 'ssh'))
  symlinkSync(join(base, 'nowhere'), join(skill, 'dangling'))
  {
    // The skill folder, the shared skill folder, and the references inside it; nothing else.
    expect(linkedRoots([skill], home).sort()).toEqual([skill, shared, join(shared, 'references')].sort())
    const roots = linkedRoots([skill], home)
    expect(resolveInRoots(root, join(skill, 'shared', 'SKILL.md'), roots).real).toBe(join(shared, 'SKILL.md'))
    expect(resolveInRoots(root, join(skill, 'references', 'pre.md'), roots).real).toBe(join(shared, 'references', 'pre.md'))
    expect(codeOf(() => resolveInRoots(root, join(shared, 'references', '.env'), roots))).toBe('secret')
    for (const out of [join(plain, 'n.md'), join(settings, 'SKILL.md'), join(home, 'Documents'), join(home, 'secrets', '.ssh', 'id')]) {
      expect(codeOf(() => resolveInRoots(root, out, roots))).toBe('escape')
    }
    // A sibling of a linked folder that is not itself a skill file stays closed when only the references link is followed.
    expect(codeOf(() => resolveInRoots(root, join(shared, 'sibling.md'), linkedRoots([skill], home).filter((r) => r !== shared)))).toBe('escape')
  }
})

test('one list says what a path is (ADR-173)', () => {
  for (const p of ['credentials.json', 'secrets.yml', 'config/secrets.json', 'service-account.json', 'gcp-credentials.json', 'infra/terraform.tfstate', 'terraform.tfstate.backup', '.envrc', 'kubeconfig', 'token.txt', '.env-local', 'conf/Credentials-prod.json']) expect([p, isSecretPath(p)]).toEqual([p, true])
  for (const p of ['src/credentials.ts', 'CredentialsForm.tsx', 'src/secrets.ts', 'docs/tokens.txt', 'environment.ts', 'src/key.ts']) expect([p, isSecretPath(p)]).toEqual([p, false])

  const runs = ['.git/config', 'sub/.git/HEAD', '.github/workflows/check.yml', '.github\\workflows\\x.yml', '.claude/settings.json', 'sub/.mcp.json', '.husky/pre-commit', '.githooks/pre-push', '.pre-commit-config.yaml', 'lefthook.yml', '.vscode/tasks.json', '.devcontainer/devcontainer.json', '.idea/workspace.xml', '.gitlab-ci.yml', '.circleci/config.yml', 'Jenkinsfile', 'azure-pipelines.yml', '.gitmodules', '.cursor/rules/a.md', '.codex/config.toml', '.gemini/settings.json', '.zed/settings.json', '.flisk/protected']
  for (const p of runs) expect([p, isProtectedPath(p), heldAs(p)]).toEqual([p, true, 'CI, hooks or agent settings'])
  // People ask for these edits every day: they are written with a card, and wait for a click only in Factory.
  for (const p of ['AGENTS.md', 'CLAUDE.md', 'package.json', 'Makefile', 'CODEOWNERS', '.gitattributes']) expect([p, isProtectedPath(p), heldAs(p) !== '']).toEqual([p, false, true])
  for (const p of ['docs/github.md', 'templates/.github/ci.yml', '.gitignore', 'src/husky.ts']) expect([p, isProtectedPath(p)]).toEqual([p, false])

  for (const p of ['vitest.config.ts', 'jest.config.js', 'playwright.config.ts', 'pytest.ini', 'tox.ini', '.coveragerc', 'codecov.yml', 'sonar-project.properties']) expect([p, heldAs(p)]).toEqual([p, 'test or coverage settings'])
  for (const p of ['src/security/policy.ts', 'src/crypto/keys.ts', 'src/permissions.ts', 'src/rbac.ts', 'src/session.ts', 'src/oauth/callback.ts', 'src/db/migrate.ts', 'src/payment_service.ts', 'src/authLogin.ts', 'iam/policy.json', 'db/schema.sql', 'prisma/schema.prisma']) expect([p, heldAs(p) !== '']).toEqual([p, true])
  for (const p of ['src/author.ts', 'src/authors/list.ts', 'src/sessional.ts', 'src/tokens.css', 'docs/schemas.md', '.env.example']) expect([p, heldAs(p)]).toEqual([p, ''])
})

test('a project adds its own names in .flisk/protected (ADR-173)', () => {
  const own = protectedGlobs('# money\nsrc/pricing/\n*.rego  # policies\n/legal\n\n*\n')
  for (const p of ['src/pricing/a.ts', 'src/pricing', 'policy/x.rego', 'x.rego', 'legal/terms.md']) expect([p, heldAs(p, own)]).toEqual([p, 'on the list in .flisk/protected'])
  for (const p of ['src/pricing-page.ts', 'src/a.ts']) expect([p, heldAs(p, own)]).toEqual([p, ''])
})
