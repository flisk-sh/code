// The child env is an allowlist (ADR-114, ADR-139). It carries what a program needs to find the configuration and
// credentials the person already set up: the home folder for git, gh and ssh, the user for author lines, and the
// agent socket so a passphrase-protected key can sign. Secrets carried in variables (GH_TOKEN, provider keys) are
// still never passed.
const PROXY = ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY'].flatMap((k) => [k, k.toLowerCase()])
export const ALLOW = [
  'PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'TERM', 'TMPDIR', 'SSH_AUTH_SOCK',
  // What a build needs behind a company proxy or a private certificate, and to find its tools (ADR-175).
  ...PROXY, 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS', 'REQUESTS_CA_BUNDLE', 'JAVA_HOME', 'ANDROID_HOME', 'GOPATH', 'CI',
]

/** A user name and password in a proxy address stay out of the child. */
const withoutLogin = (v: string): string => v.replace(/^([a-z][a-z\d+.-]*:\/\/)?[^/]*@/i, '$1')

/** Why a variable name may not be passed to commands, or null. A name that says it holds a secret never is. */
export function envNameRefusal(name: string): string | null {
  if (!/^[A-Za-z_]\w{0,63}$/.test(name)) return `${name.slice(0, 64)} is not a variable name`
  if (/token|key|secret|passw|pwd|credential|auth|cookie|session/i.test(name)) return `${name} looks like it holds a secret, so it is not passed to commands`
  // These make a program load other code, or change what Flisk Code itself sets for a command.
  if (/^(?:LD_|DYLD_|GIT_|GH_|SSH_|GCM_|BASH_ENV$|ENV$|PAGER$|(?:NODE|BUN|PYTHON|PERL5?|RUBY|JAVA_TOOL)_?(?:OPTIONS|OPT|PATH|STARTUP|LIB)$)/i.test(name)) return `${name} changes how programs run, so it is not passed to commands`
  return null
}

/** `more`: names the person added in Settings. */
export function childEnv(src: Record<string, string | undefined>, more: readonly string[] = []): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of [...ALLOW, ...more.filter((n) => envNameRefusal(n) === null)]) if (src[k] !== undefined) out[k] = PROXY.includes(k) ? withoutLogin(src[k]) : src[k]
  return out
}
