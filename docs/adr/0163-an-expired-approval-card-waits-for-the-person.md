# ADR-163: A task whose approval card expired is "waiting for you", and the next message asks that step again

**Status:** Proposed
**Date:** 2026-12-14
**Amends:** ADR-160 (a task's state after a turn), ADR-153 (the agent API).

## Context

An approval card expires after 10 minutes. The command is then not run, the model is told so, and the turn ends. The task
was listed as "idle", like a task that finished, so the step was lost without anyone seeing it.

## Decision

1. **The task keeps what was asked.** When a card expires, the task stores the tool and its command or path (120
   characters, keys redacted) in the thread file, so it is still there after a restart. A card that expired because the
   person pressed Stop is not stored.
2. **It shows as waiting.** `GET /api/tasks` and `/api/tasks/:id` carry `waiting: true` and `asked` while no turn runs.
   The task list, the goal card and `list_tasks` show "waiting for you" with the step. A later turn that fails
   shows as stopped with its reason (ADR-160); the step stays stored.
3. **The next message asks again.** The turn gets a note that the step was not run and should be asked again unless the
   message says otherwise. The note is sent once. A turn that throws keeps the step for the retry.
4. **Expired cards stay dead.** Nothing approves an expired card (it still answers 410). The answer is a message.

## Consequences

- Any new message ends the waiting state, also one sent by a routine or through the agent API.
- One step is kept. If several cards expire in one turn, the last one is shown.
- The note asks the model to ask again; it cannot force it.

## Alternatives considered

- **No expiry.** A card would hold the turn open for hours and keep its process running.
- **Approve an expired card later.** The turn that asked has ended, and the approval would act on a state nobody looked at.
