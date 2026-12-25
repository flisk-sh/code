// What Factory needs from the machine and the app: commands with the trimmed environment, tasks through the same routes
// the page uses, and a macOS notification.
import { spawn } from 'node:child_process'
import { childEnv } from '../../../packages/core/src/env'
import type { FactoryDeps, Ran } from './engine'

const CAP = 2_000_000

/** One program, no shell, in its own process group so a time limit takes its children with it. */
export const exec = (argv: string[], opts: { cwd: string; timeoutMs?: number; input?: string; signal?: AbortSignal; env?: Record<string, string> }): Promise<Ran> =>
  new Promise((done) => {
    let out = '', err = '', over = false, cut = false
    const child = spawn(argv[0]!, argv.slice(1), { cwd: opts.cwd, env: { ...childEnv(process.env), GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_GRAFT_FILE: '/dev/null', ...opts.env }, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] })
    const kill = () => { try { process.kill(-child.pid!, 'SIGKILL') } catch { child.kill('SIGKILL') } }
    const timer = setTimeout(() => { over = true; kill() }, opts.timeoutMs ?? 60_000)
    if (opts.signal?.aborted) kill()
    opts.signal?.addEventListener('abort', () => { over = true; kill() }, { once: true })
    child.stdout.on('data', (d) => { if (out.length < CAP) out += d; else cut = true })
    child.stderr.on('data', (d) => { if (err.length < CAP) err += d })
    child.stdin.on('error', () => {})
    child.stdin.end(opts.input ?? '')
    child.on('error', (e) => { clearTimeout(timer); done({ code: null, out, err: e.message }) })
    child.on('close', (code) => { clearTimeout(timer); done({ code: over ? null : code, out, err, ...(cut ? { cut } : {}) }) })
  })

type Ask = (method: string, path: string, body?: unknown) => Promise<{ ok: boolean; body: any }>

/** Tasks as Factory sees them. `send` is index.ts's own, so the turn is read with turnEnd there. */
export function factoryTasks(ask: Ask, send: FactoryDeps['tasks']['send']): FactoryDeps['tasks'] {
  const list = async () => ((await ask('GET', '/api/tasks')).body.tasks ?? []) as { id: string; goal?: { text?: string }; worktree?: { path: string; branch: string } }[]
  return {
    send,
    async create(goal, title) {
      const made = await ask('POST', '/api/tasks', { goal: { text: goal, budget: { unit: 'steps', ceiling: 50 } }, mode: 'ask', workIn: 'worktree' })
      if (!made.ok) return { error: made.body.error ?? 'the task could not be created' }
      const { id, worktree, worktreeError } = made.body
      // Never the shared checkout: an unattended task works in its own folder or not at all.
      if (!worktree || worktreeError) {
        await ask('DELETE', `/api/tasks/${id}`)
        return { error: `no worktree could be made: ${worktreeError ?? 'the project is not a git repository'}` }
      }
      await ask('POST', `/api/tasks/${id}`, { title: (title ?? goal).slice(0, 200) })
      return { id, dir: worktree.path, branch: worktree.branch }
    },
    async find(marker) {
      const t = (await list()).find((x) => x.goal?.text?.startsWith(marker) && x.worktree)
      return t ? { id: t.id, dir: t.worktree!.path, branch: t.worktree!.branch } : null
    },
    async read(id) {
      const task = await ask('GET', `/api/tasks/${id}`)
      if (!task.ok) return null
      const all = ((await ask('GET', `/api/tasks/${id}/messages`)).body.messages ?? []) as { role: string; content: string }[]
      // Every reply since the last message sent to it: a record can be in any of them.
      const text = all.slice(all.map((m) => m.role).lastIndexOf('user') + 1).filter((m) => m.role === 'assistant').map((m) => m.content).join('\n')
      const u = task.body.usage ?? {}
      return { text, tokens: (u.input ?? 0) + (u.output ?? 0) + (u.cacheWrite ?? 0), busy: !!task.body.canStop }
    },
    stop: (id) => ask('POST', `/api/tasks/${id}/stop`, {}),
  }
}

export function notify(text: string): void {
  if (process.platform !== 'darwin') return
  void exec(['osascript', '-e', 'on run argv', '-e', 'display notification (item 1 of argv) with title "Flisk Code"', '-e', 'end run', text.slice(0, 240)], { cwd: '/', timeoutMs: 10_000 })
}
