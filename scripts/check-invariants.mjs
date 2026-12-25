// Static checks for places that drifted apart once (session audit): each rule reads the sources and names what broke.
// Run: node scripts/check-invariants.mjs. CI and the pre-push hook run it.
// What a source scan cannot show (Claude ending after its answer, a message stopped before it was sent, duplicate
// prompts in the history, how long a turn waits after its answer, a typed /loop changing its routine) is held by unit tests instead.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const DIRS = ['app/server', 'app/web', 'app/astryx', 'bin', 'packages/core/src']
const SOURCE = /\.(ts|tsx|js)$/
const SKIP = /(?:\.test\.|app\/web\/(?:astryx|approvals|terminal)\.js$)/

const found = (text, re) => [...(text ?? '').matchAll(re)]

/** Every broken rule, in words. `files` maps a path to its text. */
export function violations(files) {
  const out = []
  const read = (path) => files[path] ?? ''
  const code = Object.entries(files).filter(([path]) => !SKIP.test(path))

  // The note a closed app leaves has one spelling: the page finds it by its words.
  const note = /INTERRUPTED = '([^']+)'/.exec(read('packages/core/src/session.ts'))?.[1]
  if (!note) out.push('packages/core/src/session.ts: INTERRUPTED is missing')
  for (const [path, text] of code) {
    if (path === 'packages/core/src/session.ts') continue
    for (const [, words] of found(text, /['"`]((?:Interrupted: )?Flisk Code (?:was )?closed[^'"`]*)/g)) {
      if (path.startsWith('app/web/') && note && words === note) continue
      out.push(`${path}: "${words}" spells the closed-app note itself; use INTERRUPTED (app/web must match it exactly)`)
    }
  }
  if (note && !read('app/web/model.js').includes(`'${note}'`)) out.push('app/web/model.js: wasInterrupted does not match INTERRUPTED')

  // One place changes a task's goal, and it hands it to the session, so what is saved is what is shown.
  const routes = read('app/server/routes-agent.ts')
  if (found(routes, /\.goal = /g).length !== 1 || !/task\.goal = goal\s+task\.session\.setGoal\?\.\(goal\)/.test(routes)) out.push('app/server/routes-agent.ts: change a goal through setGoal() only')

  // A directive in a reply (a title, a schedule) can be in any reply of the turn, not only the last.
  for (const [path, text] of code) if (path.startsWith('app/server/') && /findLast\([^\n]*role === 'assistant'/.test(text)) out.push(`${path}: reads only the last reply; scan every reply of the turn`)

  // What the person typed is what the thread shows: a message request is never rewritten.
  if (/new Request\(\s*req\.url/.test(read('app/server/index.ts'))) out.push('app/server/index.ts: a request is rewritten; pass model-only text through a dep instead')

  // A turn started by Babysit or a routine is judged by how it ended, not by the HTTP status alone.
  const index = read('app/server/index.ts')
  const starts = found(index, /ask\('POST', `\/api\/tasks\/[^`]*\/messages`/g).length
  if (!starts || starts !== found(index, /\.then\(turnEnd\)/g).length) out.push('app/server/index.ts: every turn started by the server must be read with turnEnd (and one must be found)')

  // Every composer command is known to the skill loader, so it is never reported as a missing skill.
  const table = /APP_COMMANDS[^=]*= \{([\s\S]*?)\n\}/.exec(read('app/server/skills.ts'))?.[1] ?? ''
  const commands = /const COMMANDS = \[([\s\S]*?)\]\n/.exec(read('app/astryx/SkillPicker.tsx'))?.[1] ?? ''
  const names = found(commands, /name: '([\w-]+)'/g)
  if (!names.length) out.push('app/astryx/SkillPicker.tsx: no composer command found in COMMANDS, so none is checked')
  for (const [, name] of names) if (!new RegExp(`(^|[\\s,])${name}:`).test(table)) out.push(`app/server/skills.ts: composer command /${name} is not in APP_COMMANDS`)

  // Both producers of command rows cut them the same way, so a branch or a pull request made past the cut is still seen.
  for (const path of ['app/server/agent-runtime.ts', 'packages/core/src/claude-code.ts']) if (!/commandLine\(/.test(read(path).replace(/^import .*$/gm, ''))) out.push(`${path}: command rows must be cut with commandLine()`)

  // The MCP server names a task as the sidebar does, and knows every way a turn can end.
  const mcp = read('bin/flisk-code-mcp.ts')
  if (!/readableTitle\(/.test(mcp)) out.push('bin/flisk-code-mcp.ts: name tasks with readableTitle from app/web/model.js')
  const ends = /ended\?: ([^\n]+)/.exec(routes)?.[1] ?? ''
  const endings = found(ends, /'(\w+)'/g)
  if (!endings.length) out.push("app/server/routes-agent.ts: no 'ended?:' union found, so no ending is checked")
  for (const [, end] of endings) if (end !== 'ok' && !mcp.includes(`ended === '${end}'`)) out.push(`bin/flisk-code-mcp.ts: a turn that ended '${end}' is not reported`)

  // What the person types is stored and sent to a model, so our own secret links are masked on the way in.
  if (!/maskOwnLinks\(msg\.content\)/.test(read('app/server/agent-runtime.ts'))) out.push('app/server/agent-runtime.ts: mask our own links in a typed message with maskOwnLinks(msg.content)')

  // A rate-limit wait is said before it is waited.
  const provider = read('packages/core/src/provider.ts')
  const sleeps = found(provider, /await sleep\(/g).length
  if (!sleeps || sleeps !== found(provider, /onWait\?\.\(/g).length) out.push('packages/core/src/provider.ts: call onWait before every retry sleep (and one must be found)')
  return out
}

const STATUS = /^\*\*Status:\*\* (Proposed|Accepted|Rejected|Superseded by ADR-(\d+))(?=$|[ ,.(])/gm

/** ADRs whose status is missing or another word, or that the index shows otherwise (ADR-181). `adrs` maps a file name to its text. */
export function adrViolations(adrs, index) {
  const out = []
  const rows = new Map(found(index, /^\| \d+ \| .* \| ([^|]+) \| \[([^\]]+)\]\([^)]+\) \|$/gm).map(([, status, file]) => [file, status]))
  const numbers = new Set(Object.keys(adrs).map((name) => Number(name.slice(0, 4))))
  for (const [name, text] of Object.entries(adrs)) {
    const head = text.split('\n## ')[0]
    const said = found(head, STATUS)
    if (said.length !== 1 || found(head, /^\W*Status:/gim).length !== 1) { out.push(`docs/adr/${name}: write one line "**Status:** Proposed", Accepted, Rejected or "Superseded by ADR-N"`); continue }
    if (said[0][2] && !numbers.has(Number(said[0][2]))) out.push(`docs/adr/${name}: ADR-${said[0][2]} does not exist`)
    if (rows.get(name) !== said[0][1]) out.push(`docs/adr/README.md: ${name} is "${rows.get(name) ?? 'missing'}" in the index and "${said[0][1]}" in its file`)
  }
  for (const file of rows.keys()) if (!(file in adrs)) out.push(`docs/adr/README.md: ${file} does not exist`)
  return out
}

export function adrs(root = '.') {
  return Object.fromEntries(readdirSync(`${root}/docs/adr`).filter((f) => /^\d{4}-.*\.md$/.test(f)).map((f) => [f, readFileSync(`${root}/docs/adr/${f}`, 'utf8')]))
}

/** The sources on disk that the rules read. */
export function sources(root = '.') {
  const paths = DIRS.filter((d) => existsSync(`${root}/${d}`)).flatMap((d) => readdirSync(`${root}/${d}`, { recursive: true }).map((f) => `${d}/${f}`)).filter((p) => SOURCE.test(p))
  return Object.fromEntries(paths.map((p) => [p, readFileSync(`${root}/${p}`, 'utf8')]))
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const bad = [...violations(sources()), ...adrViolations(adrs(), readFileSync('docs/adr/README.md', 'utf8'))]
  for (const b of bad) console.log(`FAIL ${b}`)
  console.log(bad.length ? `${bad.length} broken invariant(s)` : 'invariants ok')
  process.exitCode = bad.length ? 1 : 0
}
