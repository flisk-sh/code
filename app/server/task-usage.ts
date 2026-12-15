// What a task spends (ADR-166): the running total, one record per turn, and the two ceilings. A step is one model
// request. The ceilings count from 0, or from where the person last continued a task that had reached the stop.
import type { Tokens } from './usage'

export type TurnUse = Tokens & { at: number; steps: number }
export type Ceilings = { warn: number; stop: number }
export type Allowance = { base: number; stopped?: boolean }

const FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite'] as const
const TURNS_KEPT = 100
const TURNS_SHOWN = 20
export const totalOf = (u: Tokens) => u.input + u.output + u.cacheRead + u.cacheWrite
export const shortTokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n))

export class Meter {
  private readonly spent: Tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  private turns: TurnUse[]
  private turn: TurnUse | undefined
  private base: number
  stopped: boolean

  constructor(private readonly ceilings: () => Ceilings, saved?: { usage?: Tokens; turns?: TurnUse[]; limit?: Allowance }) {
    for (const f of FIELDS) this.spent[f] = saved?.usage?.[f] ?? 0
    this.turns = saved?.turns ?? []
    // A task saved before this is counted from now: its past total would stop it at its first step.
    this.base = saved?.limit?.base ?? totalOf(this.spent)
    this.stopped = saved?.limit?.stopped === true
  }

  /** A new turn. A task at its stop ceiling gets a fresh allowance: the person's message is what continues it. */
  begin(): void {
    this.turn = undefined
    this.stopped = false
    if (this.over()) this.base = totalOf(this.spent)
  }

  add(u: Tokens, steps: number): void {
    if (!this.turn) this.turns = [...this.turns, (this.turn = { at: Date.now(), steps: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })].slice(-TURNS_KEPT)
    this.turn.steps += steps
    for (const f of FIELDS) {
      this.turn[f] += u[f]
      this.spent[f] += u[f]
    }
  }

  private used(): number {
    return totalOf(this.spent) - this.base
  }

  over(): boolean {
    const { stop } = this.ceilings()
    return stop > 0 && this.used() >= stop
  }

  stopNote(): string {
    const stop = shortTokens(this.ceilings().stop)
    return `Stopped at the token limit: this task used ${shortTokens(this.used())} tokens (limit ${stop}). What is above is kept. Send a message to continue with a new allowance of ${stop}. The limit is tokenStop in the settings.`
  }

  saved(): { usage: Tokens; turns: TurnUse[]; limit: Allowance } {
    return { usage: this.spent, turns: this.turns, limit: { base: this.base, ...(this.stopped ? { stopped: true } : {}) } }
  }

  meta(): { usage: Tokens; turns: TurnUse[]; tokenWarning?: string; failure?: string } {
    const { warn, stop } = this.ceilings()
    const warning = warn > 0 && this.used() >= warn ? `This task has used ${shortTokens(this.used())} tokens (warning at ${shortTokens(warn)}${stop > 0 ? `, stop at ${shortTokens(stop)}` : ''}).` : undefined
    return { usage: { ...this.spent }, turns: this.turns.slice(-TURNS_SHOWN), ...(warning ? { tokenWarning: warning } : {}), ...(this.stopped ? { failure: 'token limit' } : {}) }
  }
}
