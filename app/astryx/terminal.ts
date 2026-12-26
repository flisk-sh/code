// The terminal page (ADR-127). It runs on its own origin; the chat page can only post one line to be typed,
// never an Enter. The secret arrives in the link the launcher printed and stays in this origin's storage.
import { Terminal, type IMarker } from '@xterm/xterm'
import { argvLine, commandOutput, keepEnds, pasteable } from '../web/model.js'

const KEY = 'flisk-terminal'
const note = document.getElementById('note')!
const form = document.getElementById('link') as HTMLFormElement
const field = form.querySelector('input')!
const say = (text: string) => { note.textContent = text; note.hidden = text === '' }
// Keep the terminal secret in memory only (not persisted at rest).
let storedSecret = ''
// The open task's folder, and the button that offers to go there. Like a paste, it types and leaves Enter to the person.
const go = document.getElementById('go') as HTMLButtonElement
let folder = ''

// The launch link carries the secret as hex (app/server/terminal.ts); anything else in the address is not stored.
const fromLink = /^#([0-9a-f]{16,128})$/i.exec(location.hash)?.[1]
if (location.hash.length > 1) {
  if (fromLink) storedSecret = fromLink
  history.replaceState(null, '', location.pathname)
}

const term = new Terminal({ fontSize: 12, cursorBlink: true, scrollback: 10_000, theme: { background: '#111111' } })
term.open(document.getElementById('term')!)
let ws: WebSocket | null = null
let ready = false
let settle: ReturnType<typeof setTimeout> | undefined
let parents: string[] = []
// The command the chat pasted, until its result has been handed back: to the draft it came from (`from`). `top` is the
// screen line it was typed on.
let pasted = ''
let from: unknown
let top: IMarker | undefined
// A paste waits for the server to say that the shell is at its prompt, and where.
let waiting: { text: string; folder?: string; from: unknown } | null = null
let ran = false
const send = (m: object) => { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)) }
const tellParent = () => { if (window.parent !== window) for (const p of parents) window.parent.postMessage({ type: 'terminal-ready' }, p) }

// What the screen shows between the command and the next prompt.
function report() {
  const buf = term.buffer.active
  let output = ''
  // -1: the line has scrolled out of what the terminal keeps.
  const start = top?.line ?? -1
  // The prompt the cursor is on now may be longer than one row.
  let end = buf.baseY + buf.cursorY
  while (end > 0 && buf.getLine(end)?.isWrapped) end--
  for (let i = Math.max(0, start); i < end; i++) {
    const line = buf.getLine(i)!
    output += `${line.isWrapped || !output ? '' : '\n'}${line.translateToString(true)}`
  }
  if (window.parent !== window) for (const p of parents) window.parent.postMessage({ type: 'terminal-result', command: pasted, output: (start < 0 ? '[... the start is no longer in the terminal ...]\n' : '') + keepEnds(commandOutput(output, pasted), 4000), from }, p)
  say('Finished. The result is in the chat box. Press Enter there to send it.')
  pasted = ''
  ran = false
}

const inside = (cwd: string, dir: string) => cwd === dir || cwd.startsWith(`${dir}/`)

function located(at: { idle: boolean; cwd: string }) {
  go.hidden = !folder || !at.cwd || inside(at.cwd, folder)
  go.textContent = `This shell is in ${at.cwd}. Go to the open task's folder: ${folder}`
  fit()
  const paste = waiting
  waiting = null
  if (!paste) return
  if (!at.idle) return say('Not pasted: a program is running in this shell and would read the line. Paste it again when the program has ended.')
  // A command of a task that works elsewhere goes there first, so it cannot run in the wrong checkout.
  const move = paste.folder && !inside(at.cwd, paste.folder) ? `cd ${argvLine([paste.folder])} && ` : ''
  say(`Pasted from the chat${move ? ", with a step into the task's folder" : ''}. Read it before you press Enter.`)
  fit()
  // The folder step is the page's own: it has no result for the chat.
  pasted = paste.from === null ? '' : paste.text
  from = paste.from
  ran = false
  top?.dispose()
  top = term.registerMarker(0)
  send({ t: 'in', data: move + paste.text })
  term.focus()
}

// Fits the grid to the window. One cell is measured from what xterm drew.
function fit() {
  const cell = document.querySelector('.xterm-screen')?.getBoundingClientRect()
  if (!cell?.width || !innerWidth) return
  const cols = Math.max(20, Math.floor((innerWidth - 16) / (cell.width / term.cols)))
  const rows = Math.max(5, Math.floor((innerHeight - 16 - note.offsetHeight - go.offsetHeight) / (cell.height / term.rows)))
  term.resize(cols, rows)
  send({ t: 'size', cols, rows })
}

function connect() {
  const secret = localStorage.getItem(KEY)
  form.hidden = !!secret
  if (!secret) return say('Connect this panel once: paste the "terminal:" link that flisk-code printed.')
  ws = new WebSocket(`ws://${location.host}/ws`)
  ws.binaryType = 'arraybuffer'
  ws.onopen = () => send({ t: 'auth', secret })
  ws.onmessage = (e) => {
    // A short wait lets the last output and the new prompt draw.
    if (e.data === 'done') return void setTimeout(report, 300)
    if (e.data === 'ready') {
      say('')
      return fit()
    }
    if (typeof e.data === 'string') return located(JSON.parse(e.data))
    term.write(new Uint8Array(e.data))
    if (ready) return
    // Paste only once the prompt has stopped drawing, or the shell echoes the line twice.
    clearTimeout(settle)
    settle = setTimeout(() => { ready = true; tellParent(); send({ t: 'where' }) }, 600)
  }
  ws.onclose = (e) => {
    clearTimeout(settle)
    const refused = !ready && e.code === 1008
    ready = false
    ws = null
    if (!refused) return say('Shell closed. Press Enter to start a new one.')
    storedSecret = ''
    connect()
    say('That link was refused. Paste the "terminal:" link that the running flisk-code printed.')
  }
}

// The link, or just the part after #. Typed into this origin only, so the chat page never sees it.
form.addEventListener('submit', (e) => {
  e.preventDefault()
  const secret = field.value.trim().split('#').pop()!
  field.value = ''
  if (!secret) return
  storedSecret = secret
  connect()
  // The first answer means the link was accepted: the form is gone, so typing goes to the shell.
  ws!.addEventListener('message', () => term.focus(), { once: true })
})
term.onData((data) => {
  if (!ws) {
    if (data === '\r') { term.reset(); connect() }
    return
  }
  // Any other key may change the line: only the pasted line, unchanged, is reported.
  if (data !== '\r' && !ran) pasted = ''
  const enter = data === '\r' && pasted !== '' && !ran
  if (enter) ran = true
  send({ t: 'in', data })
  if (enter) send({ t: 'watch' })
  // A cd changes what the folder button says.
  if (data === '\r' && folder) setTimeout(() => send({ t: 'where' }), 700)
})
addEventListener('resize', fit)
addEventListener('storage', () => { if (storedSecret && !ws) connect() })
addEventListener('message', (e) => {
  if (e.source !== window.parent || !parents.includes(e.origin) || !ready) return
  const { type, text, from } = e.data ?? {}
  if (type !== 'terminal-paste' && type !== 'terminal-folder') return
  // The folder is typed into the shell too, so it passes the same check as the line.
  const dir = pasteable(e.data.folder) && e.data.folder.startsWith('/') ? e.data.folder : undefined
  folder = dir ?? ''
  if (type === 'terminal-paste') {
    if (!pasteable(text)) return say('Not pasted: only one plain line can be sent from the chat.')
    waiting = { text, folder: dir, from }
  }
  send({ t: 'where' })
})
go.addEventListener('click', () => {
  waiting = { text: `cd ${argvLine([folder])}`, from: null }
  send({ t: 'where' })
})

void fetch('/config.json').then((r) => r.json()).then((c) => { parents = c.parents; connect() })
