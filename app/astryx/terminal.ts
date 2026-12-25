// The terminal page (ADR-127). It runs on its own origin; the chat page can only post one line to be typed,
// never an Enter. The secret arrives in the link the launcher printed and stays in this origin's storage.
import { Terminal } from '@xterm/xterm'
import { commandOutput, pasteable } from '../web/model.js'

const KEY = 'flisk-terminal'
const note = document.getElementById('note')!
const form = document.getElementById('link') as HTMLFormElement
const field = form.querySelector('input')!
const say = (text: string) => { note.textContent = text; note.hidden = text === '' }

// The launch link carries the secret as hex (app/server/terminal.ts); anything else in the address is not stored.
const fromLink = /^#([0-9a-f]{16,128})$/i.exec(location.hash)?.[1]
if (location.hash.length > 1) {
  if (fromLink) localStorage.setItem(KEY, fromLink)
  history.replaceState(null, '', location.pathname)
}

const term = new Terminal({ fontSize: 12, cursorBlink: true, theme: { background: '#111111' } })
term.open(document.getElementById('term')!)
let ws: WebSocket | null = null
let ready = false
let settle: ReturnType<typeof setTimeout> | undefined
let parents: string[] = []
// The command the chat pasted, until its result has been handed back.
let pasted = ''
let ran = false
const send = (m: object) => { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)) }
const tellParent = () => { if (window.parent !== window) for (const p of parents) window.parent.postMessage({ type: 'terminal-ready' }, p) }

// What the screen shows between the command and the next prompt.
function report() {
  const buf = term.buffer.active
  let output = ''
  for (let i = Math.max(0, buf.baseY + buf.cursorY - 200); i < buf.baseY + buf.cursorY; i++) {
    const line = buf.getLine(i)!
    output += `${line.isWrapped || !output ? '' : '\n'}${line.translateToString(true)}`
  }
  if (window.parent !== window) for (const p of parents) window.parent.postMessage({ type: 'terminal-result', command: pasted, output: commandOutput(output, pasted).slice(-4000) }, p)
  say('Finished. The result is in the chat box. Press Enter there to send it.')
  pasted = ''
  ran = false
}

// Fits the grid to the window. One cell is measured from what xterm drew.
function fit() {
  const cell = document.querySelector('.xterm-screen')?.getBoundingClientRect()
  if (!cell?.width || !innerWidth) return
  const cols = Math.max(20, Math.floor((innerWidth - 16) / (cell.width / term.cols)))
  const rows = Math.max(5, Math.floor((innerHeight - 16 - note.offsetHeight) / (cell.height / term.rows)))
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
    term.write(new Uint8Array(e.data))
    if (ready) return
    // Paste only once the prompt has stopped drawing, or the shell echoes the line twice.
    clearTimeout(settle)
    settle = setTimeout(() => { ready = true; tellParent() }, 600)
  }
  ws.onclose = (e) => {
    clearTimeout(settle)
    const refused = !ready && e.code === 1008
    ready = false
    ws = null
    if (!refused) return say('Shell closed. Press Enter to start a new one.')
    localStorage.removeItem(KEY)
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
  localStorage.setItem(KEY, secret)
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
})
addEventListener('resize', fit)
addEventListener('storage', (e) => { if (e.key === KEY && !ws) connect() })
addEventListener('message', (e) => {
  if (e.source !== window.parent || !parents.includes(e.origin) || e.data?.type !== 'terminal-paste' || !ready) return
  const line = e.data.text
  if (!pasteable(line)) return say('Not pasted: only one plain line can be sent from the chat.')
  say('Pasted from the chat. Read it before you press Enter.')
  fit()
  pasted = line
  ran = false
  send({ t: 'in', data: line })
  term.focus()
})

void fetch('/config.json').then((r) => r.json()).then((c) => { parents = c.parents; connect() })
