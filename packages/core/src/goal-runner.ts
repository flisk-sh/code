// Goal runner (backlog 6). Joins the goal state machine (goal.ts) to the agent loop (loop.ts): each
// round is one runAgent call. Round 0 plans with read tools only; later rounds have every tool.
// The model ticks checklist items with `DONE: <id>` lines. Verify runs only when the model stops with
// every item ticked. Pure: chat, execute, approve, verify and clock are injected; no IO of its own.
import {
  allChecked,
  checkItem,
  createGoal,
  exhaust,
  GoalError,
  recordVerify,
  requestVerify,
  spend,
  start,
  stop,
  type Goal,
  type GoalInput,
  type GoalState,
  type VerifyResult,
} from './goal'
import { runAgent, type Approve, type ChatFn, type Executor } from './loop'
import { TOOLS } from './modes'
import { textOf, type Msg } from './provider'
import { remaining } from './policy'
import { estimateTokens } from './tools/truncate'

export type VerifyFn = (argv: readonly string[]) => Promise<VerifyResult>

export interface RunGoalDeps {
  readonly input: GoalInput
  readonly chat: ChatFn
  readonly execute: Executor
  readonly approve?: Approve
  readonly verify: VerifyFn
  readonly clock?: () => number
  readonly signal?: AbortSignal
  readonly stepMaxSteps?: number // tool-call rounds inside one goal round (default 8)
  readonly maxRounds?: number // hard cap on goal rounds (default 50)
}

export type RunOutcome = Extract<GoalState, 'done' | 'stopped-budget' | 'stopped-user'>

export interface RoundRecord {
  readonly round: number
  readonly phase: 'plan' | 'act' | 'verify'
  readonly at: number
  readonly tokens: number
  readonly checked: readonly string[]
  readonly verify?: VerifyResult
}

export interface RunGoalResult {
  readonly outcome: RunOutcome
  readonly goal: Goal
  readonly plan: string
  readonly rounds: readonly RoundRecord[]
  readonly messages: readonly Msg[]
}

const DONE_LINE = /^[ \t]*DONE:[ \t]*([A-Za-z0-9_.-]+)[ \t]*$/gm

// Ids named by DONE lines, in order and without repeats. Unknown ids are filtered by the caller.
export function parseDone(text: string): string[] {
  return [...new Set([...text.matchAll(DONE_LINE)].map((m) => m[1]))]
}

function briefing(g: Goal): string {
  const items = g.checklist.map((i) => `- ${i.id}: ${i.label}`).join('\n') || '(none)'
  const verify = g.verify === null ? 'none' : g.verify.join(' ')
  return [
    `Goal: ${g.text}`,
    'Checklist:',
    items,
    `Verify command: ${verify}`,
    'When an item is finished, write a line `DONE: <id>`. Stop calling tools when every item is done.',
  ].join('\n')
}

function pending(g: Goal): string {
  const open = g.checklist.filter((i) => !i.done).map((i) => i.id)
  return open.length === 0 ? 'All checklist items are ticked.' : `Still open: ${open.join(', ')}.`
}

// Steps unit: one unit per round. Tokens unit: the estimated tokens of the round, at least one.
// Throws GoalError budget-exceeded and leaves g unchanged when the ceiling would be passed.
function chargeRound(g: Goal, tokens: number): Goal {
  return spend(g, g.budget.unit === 'steps' ? 1 : Math.max(1, tokens))
}

export async function runGoal(d: RunGoalDeps): Promise<RunGoalResult> {
  const clock = d.clock ?? Date.now
  const maxRounds = d.maxRounds ?? 50
  const stepMaxSteps = d.stepMaxSteps ?? 8
  let g = start(createGoal(d.input))
  let messages: Msg[] = [{ role: 'user', content: briefing(g) }]
  const rounds: RoundRecord[] = []
  let plan = ''
  let note = ''

  const finish = (next: Goal): RunGoalResult => ({
    outcome: next.state as RunOutcome,
    goal: next,
    plan,
    rounds,
    messages,
  })

  for (let round = 0; ; round++) {
    if (d.signal?.aborted) return finish(stop(g))
    if (round >= maxRounds || remaining(g.budget.budget) === 0) return finish(exhaust(g))

    const phase = round === 0 ? 'plan' : 'act'
    const prompt =
      phase === 'plan'
        ? 'Plan the steps for this goal. Do not change anything yet.'
        : `${note || 'Continue the goal.'}\n${pending(g)}`
    messages = [...messages, { role: 'user', content: prompt }]
    const from = messages.length - 1
    const res = await runAgent({
      chat: d.chat,
      ...(phase === 'plan' ? { tools: TOOLS.filter((t) => t.cls === 'read') } : {}),
      execute: d.execute,
      approve: d.approve,
      messages,
      maxSteps: stepMaxSteps,
    })
    messages = [...res.messages]
    const tokens = res.messages.slice(from).reduce((n, m) => n + estimateTokens(textOf(m.content)), 0)
    const at = clock()

    try {
      g = chargeRound(g, tokens)
    } catch (err) {
      if (!(err instanceof GoalError)) throw err
      rounds.push({ round, phase, at, tokens, checked: [] })
      return finish(exhaust(g))
    }

    if (phase === 'plan') {
      plan = res.text
      rounds.push({ round, phase, at, tokens, checked: [] })
      note = 'Continue the goal.'
      continue
    }

    const checked = parseDone(res.text).filter((id) => g.checklist.some((i) => i.id === id && !i.done))
    for (const id of checked) g = checkItem(g, id)
    rounds.push({ round, phase, at, tokens, checked })
    if (d.signal?.aborted) return finish(stop(g))
    if (res.stopReason !== 'done' || !allChecked(g)) {
      note = 'Continue the goal.'
      continue
    }

    g = requestVerify(g)
    if (g.state === 'done') return finish(g)
    const result = await d.verify(g.verify ?? [])
    g = recordVerify(g, result)
    rounds.push({ round, phase: 'verify', at: clock(), tokens: 0, checked: [], verify: result })
    if (g.state === 'done') return finish(g)
    note = `Verify failed${result.detail ? `: ${result.detail}` : ''}. Fix it and continue the goal.`
  }
}
