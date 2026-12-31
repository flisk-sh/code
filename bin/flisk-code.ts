// flisk-code launcher: starts the chat server on 127.0.0.1 with a per-launch port.
// The bearer token from start() is never printed or logged. The one-time launch link is printed to this terminal
// and opened in the browser unless --no-open is passed (default on macOS, Linux, Windows and WSL).
// Subcommands: start (the default), doctor, version. See bin/subcommands.ts.
import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { start } from '../app/server/index'
import { homedir } from 'node:os'
import { bin } from '../packages/core/src/bin'
import { browserCommand, desktopPlatform } from '../packages/core/src/desktop-open'
import { USAGE, expandHome, openNotice, parseLaunchArgs } from './args'
import { EXIT, dispatch, readVersion } from './subcommands'
// Embedded at build time so `version` also works in the compiled Mac app, which has no package.json on disk.
import pkgText from '../package.json' with { type: 'text' }
import { exitCodeFor, formatReport, parseDoctorArgs, realDoctorDeps, runDoctor } from './doctor'
import { bootRestore, bootSummary, defaultAppDataDir } from '../packages/core/src/session-boot'

function openBrowser(url: string): boolean {
  const cmd = browserCommand(desktopPlatform(), url, process.env.SystemRoot)
  if (cmd === null) {
    console.log(`open ${url} in a browser`)
    return false
  }
  const failed = () => console.log(`could not open a browser; open ${url} yourself`)
  try {
    const child = Bun.spawn([bin(cmd[0]!), ...cmd.slice(1)], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
    void child.exited.then((code) => { if (code !== 0) failed() }, failed)
    return true
  } catch {
    failed()
    return false
  }
}

function launch(argv: string[]): void {
  const parsed = parseLaunchArgs(argv, {
    defaultOpen: desktopPlatform() !== 'unknown',
    env: { FLISK_INFERENCE_URL: process.env.FLISK_INFERENCE_URL, FLISK_KEY_FILE: process.env.FLISK_KEY_FILE },
  })
  if (!parsed.ok) {
    console.error(parsed.error)
    console.error(USAGE)
    process.exit(EXIT.usage)
  }
  const opts = parsed.args
  if (opts.help) {
    console.log(USAGE)
    return
  }
  const projectRoot = resolve(opts.dir ?? process.cwd())
  if (!statSync(projectRoot, { throwIfNoEntry: false })?.isDirectory()) {
    console.error(`not a project folder: ${opts.dir ?? projectRoot}`)
    console.error(USAGE)
    process.exit(EXIT.usage)
  }
  // Restore saved sessions before the server starts. Logs counts only; corrupt files are quarantined.
  // A second copy for trying a newer version keeps its own tasks, keys and runs here.
  const dataDir = process.env.FLISK_CODE_DATA_DIR ? resolve(process.env.FLISK_CODE_DATA_DIR) : undefined
  console.log(bootSummary(bootRestore(dataDir ?? defaultAppDataDir())))
  // start() returns { server, token, url, session }. The bearer token stays in memory. The launch link carries
  // the one-time session token in its fragment, the only place the server expects it.
  const s = start(opts.port, {
    projectRoot,
    dataDir,
    baseUrl: opts.baseUrl ?? undefined,
    model: opts.model ?? undefined,
    keyPath: opts.keyFile === null ? undefined : resolve(expandHome(opts.keyFile, homedir())),
    aiLogins: opts.aiLogin === null ? [] : [opts.aiLogin],
    terminal: opts.terminal,
    agentApi: opts.agentApi,
    keepThreads: true,
    mcp: opts.mcp ?? undefined,
  })
  const url = s.url
  const link = `${url}/index.html#${s.session.launchToken ?? ''}`
  console.log(`flisk-code listening on ${url}`)
  console.log(`project: ${projectRoot}`)
  console.log(`one-time launch link (works once; printed to this terminal only): ${link}`)
  console.log(`approvals: ${s.approval.link}  (terminal only; open to approve or deny agent actions)`)
  if (s.agentApi) console.log(`agent api: key in ${s.agentApi}  (any program of yours that reads it can drive tasks; you still approve every change)`)
  if (s.terminal) console.log(`terminal: ${s.terminal.link}  (open once; anyone with this link can run commands as you)`)
  // Opened first, so the chat tab ends up in front and the Terminal panel is already connected (ADR-127).
  if (opts.open && s.terminal) openBrowser(s.terminal.link)
  console.log(openNotice(opts.open && openBrowser(link)))
  // A claude process runs in its own process group, so it must be stopped here: no signal reaches it on its own.
  let stopping = false
  const stop = () => {
    if (stopping) return
    stopping = true
    s.server.stop(true)
    void s.shutdown().finally(() => process.exit(0))
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  process.once('SIGHUP', stop)
  // The Mac app owns our stdin pipe. When it is force-quit or crashes the pipe closes, and we stop instead of being orphaned.
  if (process.env.FLISK_EXIT_ON_STDIN_EOF === '1') {
    process.stdin.on('end', stop).on('close', stop).resume()
  }
}

function main(argv: string[]): void {
  const cmd = dispatch(argv, (w) => { try { return statSync(w).isDirectory() } catch { return false } })
  switch (cmd.kind) {
    case 'help':
      console.log(USAGE)
      return
    case 'usage':
      console.error(cmd.error)
      console.error(USAGE)
      process.exit(EXIT.usage)
      return
    case 'version': {
      const v = readVersion(() => pkgText, 'package.json')
      if (!v.ok) {
        console.error(v.error)
        process.exit(EXIT.fail)
      }
      console.log(`flisk-code ${v.version}`)
      return
    }
    case 'doctor': {
      const p = parseDoctorArgs(cmd.argv)
      if (!p.ok) {
        console.error(p.error)
        console.error(USAGE)
        process.exit(EXIT.usage)
      }
      void runDoctor(realDoctorDeps(p.port)).then((checks) => {
        console.log(formatReport(checks))
        process.exit(exitCodeFor(checks))
      })
      return
    }
    case 'start':
      launch(cmd.argv)
      return
  }
}

if (import.meta.main) main(Bun.argv.slice(2))
