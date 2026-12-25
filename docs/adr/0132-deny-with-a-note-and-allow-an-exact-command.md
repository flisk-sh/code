# ADR-132: Deny with a note, and allow one exact command for a task

**Status:** Accepted
**Date:** 2026-12-07
**Narrows:** ADR-105 (one card, one call) for repeats of one command. **Reads ADR-115's taint narrowly** for this rule only.

## Context

A card could only be approved or denied. After a denial the agent did not know why, and a command that runs many
times (a test run) asked every time. The other way out was Autopilot (ADR-126), which stops asking about everything.

## Decision

Both choices are on the approval origin only. The chat page still cannot approve (ADR-105).

1. **Deny and say what to do instead.** The note (at most 2000 characters) goes back to the agent with the refusal.
2. **Allow this exact command for this task.** Offered for `run_command` and Claude's `Bash` only. A later call is
   allowed without a card when the argv (for `Bash`, the command line) and the working folder are the same, in the
   same task. The server refuses the choice for any other card, so `web_fetch` can never be allowed this way.
3. **Memory only.** A restart forgets every allowed command.
4. **Never after outside content.** Once a `web_fetch` result, a result from outside the project or a call to the
   person's MCP server has reached the task, allowed commands ask again. This is kept with the thread.
5. **Logged.** Each call allowed this way is written to the decision log first (`exact-command-allow`). If it cannot
   be written, the command does not run.

Point 4 is narrower than ADR-115 T1, which also counts project files and command output as taint. Under T1 the first
run of the allowed command would taint the task, and the choice could never take effect.

## Consequences

- The command is the same, but what it runs can change: `bun test` runs whatever the project's tests say now. In
  Co-pilot each file change still asks.
- Text injected from a project file or from command output can make the agent repeat an allowed command.
- A shell command can fetch from the network (`curl`). Flisk Code cannot see that, so it does not count as outside
  content.

## Alternatives considered

- **Use ADR-115 taint as it is.** Safe, but the choice would have no effect. The owner can still prefer it, by
  dropping the choice.
- **Match a command prefix or a program name.** Rejected: `git` or `bun` alone covers far more than was read.
- **Keep allowed commands on disk.** Rejected: a standing permission should not outlive the launch.
