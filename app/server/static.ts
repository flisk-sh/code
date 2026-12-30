// Static UI files from app/web. Served after publicGuard (exact Host and Origin, no token): the files hold no
// secrets, and a page load or <script> tag cannot send a bearer header. The API stays behind guard().
// Only the names in FILES are reachable; nothing is resolved from the request path.
import { publicGuard } from './guard'
import { WEB_FILES } from './web-files'

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
}

// URL path -> file under app/web. '/' is deliberately absent: it stays behind the bearer token (ADR-121, hostile test 5).
export const FILES: ReadonlyMap<string, string> = new Map([
  ['/index.html', 'astryx.html'],
  ['/classic.html', 'index.html'],
  ['/astryx.html', 'astryx.html'],
  ['/astryx.js', 'astryx.js'],
  ['/astryx.css', 'astryx.css'],
  ['/app.js', 'app.js'],
  ['/api.js', 'api.js'],
  ['/dom.js', 'dom.js'],
  ['/model.js', 'model.js'],
  ['/panels.js', 'panels.js'],
  ['/approval-card-view.js', 'approval-card-view.js'],
  ['/backend-badge-mount.js', 'backend-badge-mount.js'],
  ['/backend-badge.js', 'backend-badge.js'],
  ['/demo.js', 'demo.js'],
  ['/effort.js', 'effort.js'],
  ['/git-panel-mount.js', 'git-panel-mount.js'],
  ['/git-panel-view.js', 'git-panel-view.js'],
  ['/key-screen.js', 'key-screen.js'],
  ['/keyboard-wire.js', 'keyboard-wire.js'],
  ['/mode-control.js', 'mode-control.js'],
  ['/mode-state.js', 'mode-state.js'],
  ['/prettify.js', 'prettify.js'],
  ['/routines.js', 'routines.js'],
  ['/shortcuts.js', 'shortcuts.js'],
  ['/step-groups.js', 'step-groups.js'],
  ['/tasks-list.js', 'tasks-list.js'],
  ['/lang-switch.js', 'lang-switch.js'],
  ['/voice-mic.js', 'voice-mic.js'],
  ['/styles.css', 'styles.css'],
  ['/components.css', 'components.css'],
])

// Files the approval origin serves (approval.ts). They hold no secret; the page reads it from the URL fragment.
export const APPROVAL_FILES: ReadonlyMap<string, string> = new Map([
  ['/', 'approvals.html'],
  ['/approvals.html', 'approvals.html'],
  ['/approvals.js', 'approvals.js'],
  ['/approvals.css', 'approvals.css'],
])

// Astryx injects a few small <style> rules at run time (layer slide rules, scroll anchoring). They are allowed by
// hash, so the page stays free of 'unsafe-inline'. Hashes are of the exact rule text; see docs/adr for how to refresh them.
export const ASTRYX_STYLE_HASHES: readonly string[] = [
  'sha256-7RCzpugkJ4JcWivB/25TI7s8Lxo575bXK3fGWOd+B9E=',
  'sha256-S3X78TfYa2X+eJlpah8LnW4Dq9tZQGGwE5PSRFXzGGo=',
  'sha256-nUaxN+Xj32j7E1jjan+ER6spNK/44XZ1+gUEHWFUxwo=', // CodeBlock syntax colours
]

// The microphone of the composer listens in a frame of Flisk Inference (flisk-inference ADR 0010): the page may frame that one origin.
export const VOICE = 'https://inference.flisk.si'

// Reads one whitelisted file. Returns 404 when the file is missing on disk.
export async function serveFile(name: string, headers: Record<string, string>): Promise<Response> {
  const path = WEB_FILES[name]
  const file = path === undefined ? null : Bun.file(path)
  if (file === null || !(await file.exists())) return new Response('not found', { status: 404, headers })
  const type = TYPES[name.slice(name.lastIndexOf('.') + 1)] ?? 'application/octet-stream'
  const out: Record<string, string> = { ...headers, 'content-type': type }
  const csp = out['content-security-policy']
  const style = `style-src 'self' ${ASTRYX_STYLE_HASHES.map((h) => `'${h}'`).join(' ')}`
  if (name === 'astryx.html' && csp) {
    // Screenshots come from this origin (the image route) or from a blob: the page made itself for a composer preview. No data:, no other host (ADR-141).
    const shown = csp.replace("img-src 'none'", "img-src 'self' blob:")
    // One frame-src only, as a browser ignores a second one: the terminal's origin may already be in it.
    const framed = shown.includes('frame-src ') ? shown.replace('frame-src ', `frame-src ${VOICE} `) : `${shown}; frame-src ${VOICE}`
    out['content-security-policy'] = `${framed}; ${style}`
  }
  // The approval card is built with Astryx too (ADR-105): its CSP already names style-src, so the hashes join that one.
  if (name === 'approvals.html' && csp) out['content-security-policy'] = csp.replace("style-src 'self'", style)
  return new Response(file, { headers: out })
}

// Returns null when the path is not a static file, so the caller falls through to the guarded routes.
export async function staticFor(req: Request, pathname: string, port: number, headers: Record<string, string>): Promise<Response | null> {
  const name = FILES.get(pathname)
  if (name === undefined || req.method !== 'GET') return null
  const denied = publicGuard(req, port)
  if (denied) return denied
  return serveFile(name, headers)
}
