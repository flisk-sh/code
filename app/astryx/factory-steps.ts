// @ts-nocheck
// What a Factory run (ADR-158) looks like in a task: no imports, so it can be tested without a page.
/** The run a task belongs to: its planner, an item's owner or its verifier. */
export const runOfTask = (runs, id) =>
  id == null ? undefined : runs.find((r) => [r.planTask, ...r.items.flatMap((i) => [i.task, i.reviewTask])].some((t) => t && String(t) === String(id)))

const SAYS = { owning: 'working', proving: 'checking', pushing: 'publishing', checking: 'waiting for checks', verifying: 'in review', watching: 'merged, watching', person: 'needs you' }

/** A run's items as plan steps. */
export const stepsOf = (run) =>
  run.items.map((i) => ({
    id: i.id,
    label: [i.title, i.pr && `#${i.pr}`, i.state === 'person' ? `needs you: ${i.why ?? ''}` : SAYS[i.state]].filter(Boolean).join(' · '),
    done: i.state === 'done',
    active: !['ready', 'done', 'person'].includes(i.state),
  }))

/** The one thing a run waits on the person for, or ''. */
export const waitsOn = (run) =>
  run.state === 'approval' ? 'Factory waits for you: approve the plan.'
    : run.state === 'asking' ? 'Factory has a question. Your next message answers it.'
      : run.items.some((i) => i.card) ? 'Factory waits for you on the approvals page.'
        : run.state === 'paused' ? `Factory is paused${run.why ? `: ${run.why}` : ''}.` : ''

/** Where the next message goes. A mode the person just picked wins over a run's waiting question. */
export const routeOf = (chosen, run) => (chosen ? 'goal' : run?.state === 'asking' ? 'answer' : 'chat')

/** The Factory mode the picker names, so it never names one the message will not go to. */
export const modeOf = (chosen, run) => chosen ?? (routeOf(chosen, run) === 'answer' ? run.mode : null)
