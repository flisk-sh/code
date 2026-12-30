// The person's own shell, on its own loopback origin with its own secret (ADR-127). The agent has no path here:
// nothing in this file is read by the loop, and no byte of the shell is logged or stored.
import { readlinkSync } from 'node:fs'
import { sameSecret } from './guard'
import { serveFile } from './static'

const FILES = new Map([['/', 'terminal.html'], ['/terminal.js', 'terminal.js'], ['/terminal.css', 'terminal.css']])

export interface TerminalOpts {
  secret: string
  cwd: string
  /** The chat server's port: the only origin allowed to frame this one. Read late, once that server listens. */
  chatPort: () => number
  env?: Record<string, string | undefined>
}

// The app's own provider settings do not follow the person into the shell.
const OWN = /^(OPENAI|ANTHROPIC|OPENROUTER|FLISK)_/

export function startTerminal(o: TerminalOpts) {
  const env = Object.fromEntries(Object.entries(o.env ?? process.env).filter(([k, v]) => v !== undefined && !OWN.test(k))) as Record<string, string>
  const parents = () => [`http://127.0.0.1:${o.chatPort()}`, `http://localhost:${o.chatPort()}`]
  const secretOk = (s: unknown) => sameSecret(String(s), o.secret)
  // A command is over when the shell is the terminal's foreground process group again.
  const idle = async (pid: number) => {
    const [pgid, tpgid] = (await new Response(Bun.spawn(['ps', '-o', 'pgid=,tpgid=', '-p', String(pid)]).stdout).text()).trim().split(/\s+/)
    return pgid === tpgid
  }
  // Where the shell is now. Linux says it in /proc; macOS needs lsof. Empty: not known.
  const where = async (pid: number) => {
    try { return readlinkSync(`/proc/${pid}/cwd`) } catch { /* not Linux */ }
    try { return (await new Response(Bun.spawn(['lsof', '-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { stderr: 'ignore' }).stdout).text()).match(/^n(\/.*)$/m)?.[1] ?? '' } catch { return '' }
  }
  type Data = { proc?: ReturnType<typeof Bun.spawn>; watching?: boolean }
  const open = new Set<number>()
  const server = Bun.serve<Data, never>({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req, srv) {
      const own = `127.0.0.1:${srv.port}`
      const headers = {
        // xterm sets inline styles. The page draws shell bytes through xterm only, never as HTML.
        'content-security-policy': `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'none'; connect-src 'self' ws://${own}; form-action 'none'; base-uri 'none'; frame-ancestors ${parents().join(' ')}`,
        'cache-control': 'no-store',
      }
      const no = (status: number) => new Response('refused', { status, headers })
      if (req.headers.get('host') !== own) return no(403)
      const { pathname } = new URL(req.url)
      if (req.method !== 'GET') return no(405)
      if (pathname === '/ws') {
        if (req.headers.get('origin') !== `http://${own}`) return no(403)
        return srv.upgrade(req, { data: {} }) ? undefined : no(400)
      }
      if (pathname === '/config.json') return Response.json({ parents: parents() }, { headers })
      const name = FILES.get(pathname)
      return name ? serveFile(name, headers) : no(404)
    },
    websocket: {
      message(ws, raw) {
        let m: { t?: unknown; secret?: unknown; data?: unknown; cols?: unknown; rows?: unknown }
        try { m = JSON.parse(String(raw)) } catch { return ws.close(1008) }
        const proc = ws.data.proc
        if (!proc) {
          // Nothing is spawned until the first message proves the secret.
          if (m?.t !== 'auth' || !secretOk(m.secret)) return ws.close(1008)
          ws.data.proc = Bun.spawn([env.SHELL || '/bin/sh', '-l'], {
            cwd: o.cwd,
            env: { ...env, TERM: 'xterm-256color' },
            terminal: { cols: 80, rows: 24, data: (_t, bytes) => void ws.send(bytes) },
          })
          const { pid } = ws.data.proc
          open.add(pid)
          void ws.data.proc.exited.then(() => { open.delete(pid); ws.close(1000) })
          return void ws.send('ready')
        }
        if (m.t === 'in' && typeof m.data === 'string') proc.terminal?.write(m.data)
        if (m.t === 'watch' && !ws.data.watching) {
          ws.data.watching = true
          void (async () => {
            do await Bun.sleep(500)
            while (ws.readyState === 1 && !(await idle(proc.pid)))
            ws.data.watching = false
            if (ws.readyState === 1) ws.send('done')
          })()
        }
        // The terminal page asks before it types a line from the chat: is the shell at its prompt, and in which folder.
        if (m.t === 'where') void Promise.all([idle(proc.pid), where(proc.pid)]).then(([atPrompt, cwd]) => { if (ws.readyState === 1) ws.send(JSON.stringify({ idle: atPrompt, cwd })) })
        const size = (n: unknown) => Number.isInteger(n) && (n as number) > 0 && (n as number) < 1000
        if (m.t === 'size' && size(m.cols) && size(m.rows)) proc.terminal?.resize(m.cols as number, m.rows as number)
      },
      close(ws) {
        if (ws.data.proc) open.delete(ws.data.proc.pid)
        ws.data.proc?.terminal?.close()
        ws.data.proc?.kill('SIGHUP')
      },
    },
  })
  const url = `http://127.0.0.1:${server.port}`
  /** A command runs in one of the open shells. */
  const busy = async () => (await Promise.all([...open].map(idle))).includes(false)
  return { server, url, link: `${url}/#${o.secret}`, busy }
}
