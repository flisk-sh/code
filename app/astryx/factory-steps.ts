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
  run.state === 'stopped' || run.state === 'done' ? ''
    : run.state === 'approval' ? 'Factory waits for you: approve the plan.'
    : run.state === 'asking' ? 'Factory has a question. Your next message answers it.'
      : run.items.some((i) => i.card) ? 'Factory waits for you on the approvals page.'
        : run.state === 'paused' ? `Factory is paused${run.why ? `: ${run.why}` : ''}.` : ''

/** Where the next message goes. A mode the person just picked wins over a run's waiting question. */
export const routeOf = (chosen, run) => (chosen ? 'goal' : run?.state === 'asking' ? 'answer' : 'chat')

/** The Factory mode the picker names, so it never names one the message will not go to. */
export const modeOf = (chosen, run) => chosen ?? (routeOf(chosen, run) === 'answer' ? run.mode : null)

/** What the server takes as a goal or an answer. */
export const TEXT_LIMIT = 2000

/** Only Babysit keeps watching for a length the person picks; Factory's runs have their own fixed limit. */
export const daysShown = (mode) => mode === 'babysit'

/** Why Factory cannot take this message whole, or ''. Nothing is dropped or cut without saying so. Images go with it. */
export const cannotTake = (route, message) =>
  route === 'chat' ? ''
    : message.length > TEXT_LIMIT ? `A Factory goal or answer is at most ${TEXT_LIMIT} characters. This one has ${message.length}.`
        : ''

/** The run that is still waiting for its plan to begin. Read from the list, so it survives a reload. */
export const pendingOf = (runs) => runs.find((r) => r.state === 'planning' && !r.planTask)
