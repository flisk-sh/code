# ADR-160: A turn that failed for the machine is "stopped", not "idle", and a gone worktree folder comes back

**Status:** Accepted
**Date:** 2026-12-14
**Amends:** ADR-146 (a folder that is gone), ADR-135 (reopening the session after an allowed folder).

## Context

The owner reported that no task completes. The log (`flisk-code.log`) showed turns failing for reasons outside the work:
"The worktree folder of this task is gone" (6), "Claude Code did not load the approval hooks" (3), the weekly limit (4),
and a full disk. After each, the task was listed as "idle", exactly like a task that finished, so nobody resumed it. Two
tasks failed every message for hours while their branch still existed.

## Decision

1. **A gone worktree folder is restored.** Before a turn, if the task's worktree folder is missing, `git worktree prune`
   and `git worktree add -- <path> <branch>` bring it back on the same branch, and the thread says so. The branch name
   is checked against the pattern `createWorktree` makes. If the branch is gone too, or git refuses, the turn fails with
   that reason ("its branch is gone too, so there is nothing to restore").
2. **A failed turn is "stopped: <reason>".** The task summary (`GET /api/tasks`, `/api/tasks/:id`) carries
   `failure`, a few words (`disk full`, `worktree folder gone`, `approval hooks not loaded`,
   `Claude limit used up, resets <time>`, else the agent's own sentence or `turn failed`). It is set when a turn throws
   and cleared when the next turn starts. The task list, the goal card and the agent API (`list_tasks`, `read_task`)
   show "Stopped: <reason>" where they showed "idle". It is saved with the thread (`failure`), so a restart of the app still shows the task as stopped. A failed first turn puts the goal back to idle; the task is still stopped, because the page reads `failure`, not the goal's state.
3. **Disk full is said plainly.** An error with code `ENOSPC` answers "The disk is full, so the turn could not run. Free
   some space, then send your message again." (code `disk-full`) instead of the generic retry message.
4. **Hooks not loaded after "Allowed folder".** The round that resumes the session with the new folder could start
   without its hooks. This is the one start that has no preflight of its own, and the owner pointed at it; the log does
   not say which start failed, and the real cause inside Claude Code is not known (the test uses the fake program).
   Claude Code stops that round before the prompt reaches the model, so it is started once more; a second miss fails as before. The
   first run of a turn is not retried.
   Amended 2026-12-27: a tool call that arrives before the prompt's hook has answered is refused. Such a call could get
   there before the output that stops the round, was allowed, and then counted as work done, which switched the retry off.
   Work done before the folder was allowed no longer switches it off either.
5. **The weekly limit needs no change.** Since #185 the limit is remembered per account, no turn starts before it ends,
   and the message says when it resets. Only the "idle" display (2) was wrong.

## Consequences

- A task whose folder was removed (disk cleanup, a manual `git worktree remove`) goes on without a person doing anything.
- A restored folder has no `node_modules` or ignored files, like a new worktree (ADR-146); uncommitted work lost with the
  folder stays lost.
- `failure` is one more optional field of the thread file; older files have none and load as before.

## Alternatives considered

- **Retry every AgentError.** Would repeat a limit or a refusal.
- **Keep `failure` in memory only** (the first version). A restart showed the task as idle again, which is the bug.
