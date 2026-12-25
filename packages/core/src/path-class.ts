// One list of what a path is (ADR-173): a secret, a file that runs code or steers an agent, a file that decides what the
// checks check, code that guards access, a dependency, or a deploy setting. The file tools, the Git views, Claude Code's
// own rules and Factory's merge gate all read it. Names are matched without case: '.ENV' and '.env' are one file on a Mac.

const DATA = ['json', 'yml', 'yaml', 'toml', 'ini', 'xml', 'csv', 'txt', 'db', 'env', 'conf', 'properties', 'enc', 'bak']
/** File names that hold a secret. A credentials.ts is code, so only data files are named that way. */
export const SECRET_FILES: readonly string[] = [
  '.env*', '*.pem', '*.key', '*.p12', '*.pfx', '*.jks', '*.keystore', 'id_rsa*', 'id_dsa*', 'id_ecdsa*', 'id_ed25519*',
  '.netrc', '.npmrc', '.git-credentials', '.pgpass', '.pypirc', '.htpasswd', '.my.cnf', '.dockercfg', '.s3cfg', '.claude.json', '.vault-token',
  'credentials', 'kubeconfig', '*.kubeconfig', 'token.txt', '*.tfstate', '*.tfstate.*', 'service-account*.json', 'service_account*.json', 'serviceaccount*.json',
  ...DATA.flatMap((x) => [`credentials*.${x}`, `*credentials.${x}`, `secret.${x}`, `secrets.${x}`]),
]
/** Folders whose every file is one. */
export const SECRET_DIRS: readonly string[] = ['.env*', '.ssh', '.aws', '.gnupg', '.kube', '.azure', '.flisk-ai-bridge', '.netrc', '.npmrc', '.git-credentials', '.pgpass']
/** Two path parts that name one together. */
export const SECRET_PAIRS: readonly string[] = ['.docker/config.json', '.claude/.credentials.json', '.config/gh', '.config/gcloud', 'library/keychains']

const glob = (g: string) => g.toLowerCase().replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/\*\*\/?|\*/g, (m) => (m === '*' ? '[^/]*' : '.*'))
const anyOf = (globs: readonly string[]) => globs.map(glob).join('|')
const SECRET = new RegExp(`(?:^|/)(?:(?:${anyOf(SECRET_FILES)})$|(?:${anyOf(SECRET_DIRS)}|${anyOf(SECRET_PAIRS)})(?:/|$))`)
const plain = (p: string) => p.replace(/\\/g, '/').toLowerCase()

/** Whether a path holds a secret by its name. Links must be resolved first. */
export const isSecretName = (p: string): boolean => SECRET.test(plain(p))

// What runs code by itself (a hook, a CI run, a folder opened in an editor) or tells an agent what to do and may use.
const RUNS = /(?:^\.github\/)|(?:(?:^|\/)(?:\.(?:git|claude|husky|githooks|vscode|idea|zed|devcontainer|cursor|codex|gemini|windsurf|circleci|gitlab|buildkite|azure-pipelines|flisk)(?:\/|$)|(?:\.mcp\.json|\.gitmodules|\.gitlab-ci\.ya?ml|\.pre-commit-config\.ya?ml|\.?lefthook(?:-local)?\.(?:ya?ml|toml|json)|jenkinsfile[^/]*|azure-pipelines[^/]*\.ya?ml|bitbucket-pipelines\.ya?ml|\.travis\.ya?ml|\.drone\.ya?ml|cloudbuild\.ya?ml|buildspec\.ya?ml|appveyor\.ya?ml|\.cursorrules|\.windsurfrules)$))/

/** Files the file tools never write, in any mode. The path is relative to the project. */
export const isProtectedPath = (rel: string): boolean => RUNS.test(plain(rel).replace(/^(?:\.?\/)+/, ''))
export const PROTECTED_NOTE = 'files that run code by themselves or steer an agent (.git, CI, hooks, editor and agent settings) are changed by the person only'

const FACTORY: readonly [RegExp, string][] = [
  [/(?:^|\/)(?:\.github\/|(?:\.gitattributes|agents\.md|claude\.md|gemini\.md)$)/, 'CI, hooks or agent settings'],
  [/(?:^|\/)(?:(?:vite|vitest|jest|playwright|cypress|karma|ava|wdio)[^/]*\.config\.[^/]+|vitest\.workspace\.[^/]+|jest\.setup\.[^/]+|\.mocharc[^/]*|\.nycrc[^/]*|\.c8rc[^/]*|pytest\.ini|conftest\.py|tox\.ini|\.coveragerc|\.?codecov\.ya?ml|sonar-project\.properties|phpunit[^/]*\.xml[^/]*|\.rspec|\.simplecov)$/, 'test or coverage settings'],
  [/(?:^|\/)(?:(?:budget|guards)\/|scripts\/(?:check|pre-push)[^/]*)|baseline[^/]*\.json$|(?:^|\/)(?:tsconfig[^/]*\.json|bunfig\.toml|makefile|gel\.json|codeowners|(?:\.?ruff|clippy)\.toml|mypy\.ini|\.flake8|\.golangci\.[^/]+|\.rubocop[^/]*\.yml|\.?(?:eslint|biome|prettier|swiftlint)[^/]*)$/, 'a gate or its configuration'],
  [/(?:^|\/)(?:package\.json|bun\.lockb?|pnpm-lock\.yaml|pnpm-workspace\.yaml|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|\.yarnrc(?:\.yml)?|\.nvmrc|\.node-version|\.tool-versions|\.python-version|\.ruby-version|rust-toolchain(?:\.toml)?|cargo\.(?:lock|toml)|package\.(?:resolved|swift)|go\.(?:mod|sum|work(?:\.sum)?)|requirements[^/]*\.(?:txt|in)|pyproject\.toml|setup\.(?:py|cfg)|poetry\.lock|pipfile(?:\.lock)?|uv\.lock|gemfile(?:\.lock)?|[^/]+\.gemspec|pom\.xml|(?:build|settings)\.gradle(?:\.kts)?|gradle\.properties|composer\.(?:json|lock)|packages\.lock\.json|directory\.packages\.props|[^/]+\.(?:cs|fs|vb)proj)$/, 'a dependency or toolchain file'],
  [/\.(?:tf|tfvars)$|(?:^|\/)(?:dockerfile[^/]*|wrangler\.(?:toml|jsonc?)|render\.yaml|procfile|app\.ya?ml|(?:docker-)?compose[^/]*\.ya?ml|nginx\.conf|vercel\.json|netlify\.toml|fly\.toml|serverless\.ya?ml|(?:values|chart)[^/]*\.ya?ml)$|(?:^|\/)(?:helm|charts?|k8s|kubernetes)\/|(?:^|\/)config\/(?:production|prod|staging)[^/]*$/, 'build or deploy configuration'],
  [/(?:\.(?:sql|prisma)|(?:^|\/)schema\.[^/]+)$/, 'a database schema'],
  [/(?:(?:^|\/)(?:__snapshots__|fixtures|test-?helpers?)\/)|(?:\.snap$)/, 'test fixtures or snapshots'],
]
const ACCESS = new Set(['auth', 'authn', 'authz', 'authentication', 'authorization', 'login', 'oauth', 'oauth2', 'oidc', 'saml', 'sso', 'security', 'crypto', 'rbac', 'acl', 'iam', 'permission', 'permissions', 'session', 'sessions', 'password', 'passwords', 'secret', 'secrets', 'billing', 'payment', 'payments', 'migration', 'migrations', 'migrate', 'deploy', 'deployment'])

/** What Factory calls a change that waits for the person, or ''. `extra` are the project's own globs. */
export function heldAs(path: string, extra: readonly string[] = []): string {
  const p = plain(path)
  if (isProtectedPath(path)) return 'CI, hooks or agent settings'
  // A template of an .env file holds names, not values.
  if (!/(?:^|\/)\.env\.(?:example|sample|template)$/.test(p) && isSecretName(p)) return 'a file that holds secrets'
  const known = FACTORY.find(([re]) => re.test(p))?.[1]
  if (known) return known
  // Whole words of the path: src/authLogin.ts and payment_service.ts count, src/author.ts does not.
  if (path.replace(/([a-z0-9])(?=[A-Z])/g, '$1 ').toLowerCase().split(/[^a-z0-9]+/).some((w) => ACCESS.has(w))) return 'access, secrets, billing, migration or deploy code'
  return extra.some((g) => new RegExp(`^${glob(g)}(?:/|$)`).test(p)) ? 'on the list in .flisk/protected' : ''
}

/** The globs of a .flisk/protected file: one a line, # starts a comment. A name without a slash counts in every folder. */
export const protectedGlobs = (text: string): string[] =>
  text.split('\n').map((l) => l.replace(/#.*/, '').trim().replace(/^\.?\/|\/$/g, '')).filter((l) => l && l !== '*' && l !== '**').slice(0, 200).flatMap((g) => (g.includes('/') ? [g] : [g, `**/${g}`]))
