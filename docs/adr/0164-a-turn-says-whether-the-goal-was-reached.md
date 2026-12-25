# ADR-164: A turn ends with a GOAL line, saved as the task outcome

**Status:** Accepted
**Date:** 2026-12-14
**Amends:** ADR-152 (the default pre-prompt), ADR-153 (what list_tasks and read_task show).

## Context

An audit of about 20 tasks found that the owner cannot tell which reached their goal: every finished one is listed as
"idle". Issue #220 asks for a scorecard per task. This is its smallest useful part: whether the goal was reached.
Most tokens of a task are context re-read at each step, so whatever the model is asked for has to be tiny.

## Decision

1. The default pre-prompt asks, in one sentence, for a last line `GOAL: done|not done|needs owner - <why, one line>`
   at the end of each turn that finishes work.
2. After a turn the server reads the last such line in the turn's replies and saves `outcome: { state, note }` with the
   thread. Each turn that ran replaces it; a turn without the line clears it, so an old "done" never outlives new work.
   A turn cut off by a restart of the app has none.
3. The task summary carries `outcome`. The task list shows "Goal done", "Not done" or "Needs you" (the note is in the
   tooltip), and `list_tasks` and `read_task` show `idle, goal <state>: <note>`. Working, waiting, stopped and halted
   come first.

## Consequences

- No extra model call. The cost is one sentence of instructions and one line of reply.
- The outcome is the model's own claim. Nothing checks it against the transcript or the tests.
- A person who saved their own pre-prompt in Settings is not asked for the line, so their tasks stay "idle".
- A model can forget the line; the task then shows "idle", as before.

## Alternatives considered

- **A second model call to judge the transcript.** Costs a whole context read per task.
- **A tool the model calls.** A tool definition is re-read at every step, and only some backends would have it.
- **Mechanical checks first (#220's scorecard).** Still wanted; they do not say whether the goal was reached.
