# ADR-165: A resumed session may report a lost background command before its prompt hook

**Status:** Proposed
**Date:** 2026-12-14
**Amends:** ADR-125 (when a run counts as having no hooks), ADR-160 (decision 4).

## Context

Tasks kept stopping with "Claude Code did not load the approval hooks" on a computer with no managed settings and no
`disableAllHooks`. In every failure looked at, the run before had ended with a command, monitor or workflow still in the
background: Flisk Code had reopened the session for an allowed folder, stopped waiting for a follow-up, or run out of time.

Claude Code 2.1.332 (probed with `--resume` after ending a run with background commands) reports those first, as a turn
of its own with no model call, before the prompt hook of the new prompt:

    system/task_notification
    system/init
    result (success, num_turns 0, empty)
    UserPromptSubmit hook    <- the new prompt
    system/init
    assistant ...

Flisk Code stopped the run at the first `system/init`, because no hook had called yet. The hooks were there.

## Decision

1. In a resumed run, after a `system/task_notification` and before the hook, one `system/init` (still checked for tools,
   MCP servers, mode and plugins) and one `result` with `num_turns: 0` are passed over, in that order. An answer, a
   tool call, a second `init` or a `result` with turns before the hook stops the run, as does an `init` with no notice
   before it. Other `system` events carry nothing and are ignored. The preflight
   is a new session and stays as strict as before.
2. A preflight that ends or goes silent before it reports its tools or answers says nothing about hooks. It is started
   once more (nothing was sent to the model), and a second miss says "ended before it started" with the exit code, or
   "went silent before it started".
3. The message names managed settings only when a managed settings file exists on this computer, and gives its path.

The one retry of ADR-160 for the round after "Allowed folder" stays. That round was failing for the reason above.

## Consequences

- The order above is Claude Code's, not a documented contract. If a later version calls the hook first, the new path is
  not used. If it sends something else before the hook, the run stops as before.
- The wait for a `system/init` with a hook is bounded by the run's own silence timeout.

## Alternatives considered

- **Retry every run that fails this way.** Hides the cause, and fails again for each further lost command.
- **Check for the hook only at the first answer.** A session without hooks would get the prompt to the model first.
