# ADR-149: The Goal card follows the thread

**Status:** Accepted
**Date:** 2026-12-10

## Context

The Goal card showed only the first message of a task. The person often adds requests mid-task ("also fix this spinner"). The agent puts them in its plan, but the Goal card never shows them, so the goal reads as if they were ignored.

The card also said "Idle" whenever the task was not running, even with 4 of 5 steps still open. That read as "nothing left to do". In fact the turn had ended mid-work, usually to ask the person something.

## Options

1. Store the follow-ups in the goal on the server (`goal.followUps`) when a message is posted to a running task.
2. Rewrite `goal.text` from each new message (or ask the model for a new summary).
3. Derive the follow-ups on the page from the thread: every message the person sent after the first.

## Decision

Option 3.

- The goal stays the first request. Its text is never rewritten.
- The card lists the person's later messages in this task under the goal, newest last, with the earlier ones folded into "+N earlier".
- Status: a goal that is still running, on a task that is idle, says **Waiting for you** while any plan step is open, and **Idle** only when none is.

## Consequences

- No new stored field and no migration. A thread reloaded after a restart shows the same follow-ups, because they come from its messages.
- Every later message counts as a request, including short replies such as "go" or "A". They are shown as the person wrote them. The plan is still where the agent says what it will do about them.
- A follow-up the agent never puts in its plan is still visible on the card, so the person can see it was not picked up.

## Amendment, 2026-12-26 (issue 204)

- A task with plan steps never says "Not started". A turn that failed puts the goal back so it can start again, but the steps it did are kept, so the card says **Waiting for you**, or **Working** while a turn runs.
- When a turn has ended and no step is marked as done, the Progress card says so, and says that the last reply may be newer than the list. Steps are still never ticked for the agent.
- Web addresses on the card are shortened to `repo#12` or the host name. The full text shows on hover.
