// Task session orchestrator: messages, task-scoped taint (ADR-115), per-task token
// ceiling (ADR-107 / policy.ts) and a promise-based approval queue (ADR-105 shape).
// Tool execution, path resolution and model calls are injected ports, so this module does no IO.
import { randomUUID } from 'node:crypto'
import type { Decision, Mode } from './gate'
import { CLEAN, afterResult, clearTaint, decideCall, TOOLS, type TaintState, type ToolDef } from './modes'
import { charge, newBudget, remaining, type Budget } from './policy'
import { isSecretPath } from './paths'
import type { ImagePart } from './provider'

export interface ToolCall {
  readonly id: string
  readonly name: string
  readonly args: Readonly<Record<string, unknown>>
}

export interface ToolOutcome {
  readonly output: string
  // True when the result came from outside the project root (taints even clean-result tools).
  readonly outsideRoot?: boolean
}

// Port: the caller supplies the tool implementation. This module never touches the filesystem.
export type Executor = (call: ToolCall) => Promise<ToolOutcome>

/** The start of the note a turn cut off by closing leaves. The page matches it (wasInterrupted in app/web/model.js). */
export const INTERRUPTED = 'Interrupted: Flisk Code was closed.'

export interface Message {
  readonly role: 'user' | 'assistant' | 'tool'
  readonly content: string
  // Text the model gets in place of `content`. Never a row of its own and never saved.
  readonly model?: string
  // Pasted images (ADR-141). In memory only: the transcript row keeps the text, and a thread on disk keeps no bytes.
  readonly images?: readonly ImagePart[]
  // The same images once saved on disk: only ids, so the thread can show them again (ADR-141, item 7).
  readonly pics?: readonly { id: string; name: string; mediaType: string }[]
  // What a tool call printed, for the person to open in the thread. Never sent to a model.
  readonly detail?: string
  // A shell command's row appears when it starts; `detail` is added to the same row when it ends.
  readonly call?: string
  /** What a command is for, in the model's own plain words. Shown while it runs. */
  readonly about?: string
  // Subagents (ADR-130): `spawn` starts one, `parent` marks its steps, `done` ends it.
  readonly spawn?: string
  readonly parent?: string
  readonly done?: 'ok' | 'error'
  // When it was said: how long a turn, a command or a subagent took.
  readonly at?: number
  // A command's row, once its result lands.
  readonly endedAt?: number
  // A `spawn` row: the id of the Claude reply that started the subagent, so those started together are grouped.
  readonly batch?: string
  /** A line from Flisk Code itself, not a step the model took: a wait for the provider, history left out. */
  readonly notice?: true
  /** How long approval cards waited for the person before this row (ms). */
  readonly waited?: number
  /** When a wait for the provider ends. Gone once it answered. */
  readonly waitUntil?: number
  // The person pinned this message. It sits on the message, so it is saved, restored and forked with the thread.
  readonly pinned?: boolean
}

export interface PendingApproval {
  readonly id: string
  readonly call: ToolCall
  readonly expiresAt: number
}

export type RunResult =
  | { readonly status: 'ran'; readonly output: string }
  | { readonly status: 'denied'; readonly reason: 'gate' | 'user' | 'expired' }

export class ApprovalExpired extends Error {
  constructor(id: string) {
    super(`approval ${id} expired without a decision`)
    this.name = 'ApprovalExpired'
  }
}

export class TokenCeilingExhausted extends Error {
  constructor() {
    super('task token ceiling exhausted; model call refused')
    this.name = 'TokenCeilingExhausted'
  }
}

export interface SessionOptions {
  readonly id: string
  readonly mode: Mode
  readonly tokenCeiling: number
  readonly executor: Executor
  readonly tools?: readonly ToolDef[]
  // True when the executor has a runner for the tool. A tool that returns false is denied before any
  // approval card, so the user is never asked to approve an action that cannot run. Default: all tools.
  readonly canExecute?: (name: string) => boolean
  // Approval expiry. Default 10 minutes (ADR-105).
  readonly approvalTtlMs?: number
  // Port: resolves a call's path to its real path before the gate (the caller owns the fs).
  // It may throw; a throw denies the call. Default: the path is used as given.
  readonly resolvePath?: (path: string) => string
}

interface Entry {
  readonly view: PendingApproval
  readonly timer: ReturnType<typeof setTimeout>
  readonly resolve: (approved: boolean) => void
  readonly reject: (err: Error) => void
}

const DEFAULT_TTL_MS = 10 * 60 * 1000

export class Session {
  readonly id: string
  private _mode: Mode
  private readonly _messages: Message[] = []
  private taint: TaintState = CLEAN
  private budget: Budget
  private readonly queue = new Map<string, Entry>()
  private readonly executor: Executor
  private readonly tools: readonly ToolDef[]
  private readonly canExecute: (name: string) => boolean
  private readonly ttl: number
  private readonly resolvePath: (path: string) => string

  constructor(opts: SessionOptions) {
    this.id = opts.id
    this._mode = opts.mode
    this.budget = newBudget(opts.tokenCeiling)
    this.executor = opts.executor
    this.tools = opts.tools ?? TOOLS
    this.canExecute = opts.canExecute ?? (() => true)
    this.ttl = opts.approvalTtlMs ?? DEFAULT_TTL_MS
    this.resolvePath = opts.resolvePath ?? ((p) => p)
  }

  get mode(): Mode {
    return this._mode
  }

  // Mode is a session value set by the UI; the model has no path to it.
  setMode(mode: Mode): void {
    this._mode = mode
  }

  get messages(): readonly Message[] {
    return this._messages
  }

  append(msg: Message): void {
    this._messages.push(msg)
  }

  // Rolls the transcript back to `length` entries. Used when a turn fails, so the failed message is not shown as sent.
  truncate(length: number): void {
    this._messages.length = Math.max(0, Math.min(length, this._messages.length))
  }

  get tainted(): boolean {
    return this.taint.tainted
  }

  // T2: only 'ui' clears taint. A 'model' request is a no-op.
  clearTaint(by: 'ui' | 'model'): void {
    this.taint = clearTaint(this.taint, by)
  }

  get remainingTokens(): number {
    return remaining(this.budget)
  }

  // Refuses the call when the ceiling is spent. The whole remainder is reserved before the
  // await, so a concurrent call sees no budget and is refused rather than overspending.
  // Afterwards the reservation is refunded down to the reported usage, clamped to the reserve.
  // Unknown or invalid usage, and a thrown call, keep the whole reservation (fail closed).
  async modelCall<T>(call: () => Promise<{ value: T; tokens: number }>): Promise<T> {
    const reserve = remaining(this.budget)
    if (reserve <= 0) throw new TokenCeilingExhausted()
    const reserved = charge(this.budget, reserve)
    if (!reserved.ok) throw new TokenCeilingExhausted()
    this.budget = reserved.value
    const { value, tokens } = await call()
    const take = Number.isFinite(tokens) && tokens >= 0 ? Math.min(Math.floor(tokens), reserve) : reserve
    this.budget = { ceiling: this.budget.ceiling, used: this.budget.used - reserve + take }
    return value
  }

  // Records a pending approval and returns a promise for the decision. Resolves true on
  // approve, false on deny; rejects with ApprovalExpired when the TTL passes first.
  request(call: ToolCall): Promise<boolean> {
    const id = randomUUID()
    return new Promise<boolean>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.queue.delete(id)
        reject(new ApprovalExpired(id))
      }, this.ttl)
      const view: PendingApproval = { id, call, expiresAt: Date.now() + this.ttl }
      this.queue.set(id, { view, timer, resolve, reject })
    })
  }

  // Settles one pending approval. Single use: an unknown or already settled id returns false.
  resolve(id: string, approved: boolean): boolean {
    const entry = this.queue.get(id)
    if (!entry) return false
    clearTimeout(entry.timer)
    this.queue.delete(id)
    entry.resolve(approved)
    return true
  }

  pending(): readonly PendingApproval[] {
    return [...this.queue.values()].map((e) => e.view)
  }

  // Decides via decideCall (gate + taint), asks for approval on 'card', then executes.
  // A tool with no runner is denied before any card. Taint is updated from the result after every executed call.
  async run(call: ToolCall): Promise<RunResult> {
    if (this.gateDecision(call) === 'deny') return { status: 'denied', reason: 'gate' }
    if (this.gateDecision(call) === 'card') {
      let approved: boolean
      try {
        approved = await this.request(call)
      } catch {
        return { status: 'denied', reason: 'expired' }
      }
      if (!approved) return { status: 'denied', reason: 'user' }
      // The taint may have changed while the card was pending: re-gate before executing.
      const recheck = this.gateDecision(call)
      if (recheck !== 'card' && recheck !== 'auto') return { status: 'denied', reason: 'gate' }
    }
    const outcome = await this.executor(call)
    this.taint = afterResult(this.taint, call.name, { outsideRoot: outcome.outsideRoot })
    this.append({ role: 'tool', content: outcome.output })
    return { status: 'ran', output: outcome.output }
  }

  // Current gate verdict for a call: deny list (ADR-103 rules 3 and 5) first, then the taint gate.
  // A tool with no runner is denied here too, so the user is never carded for an action that cannot run.
  private gateDecision(call: ToolCall): Decision {
    const def = this.tools.find((t) => t.name === call.name)
    if (def !== undefined && this.onDenyList(call, def.cls)) return 'deny'
    if (!this.canExecute(call.name)) return 'deny'
    return decideCall(call.name, this.taint, this.tools)
  }

  // True when the call's path (if any) is a secret path or, for a non-read call, under .git.
  // A path that fails to resolve (for example a dangling symlink) is denied: fail closed.
  private onDenyList(call: ToolCall, cls: ToolDef['cls']): boolean {
    const raw = call.args['path']
    if (typeof raw !== 'string') return false
    let real: string
    try {
      real = this.resolvePath(raw)
    } catch {
      return true
    }
    if (isSecretPath(real)) return true
    const segs = real.split(/[\\/]/).map((s) => s.toLowerCase())
    return cls !== 'read' && segs.includes('.git')
  }
}
