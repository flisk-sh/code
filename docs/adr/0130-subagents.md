# ADR-130: Claude may start subagents, and the thread shows them

**Status:** Proposed
**Date:** 2026-12-07
**Amends:** ADR-125

## Context

"Claude (this computer)" was started with six tools and no way to run subagents, so skills that fan work out could not, and the thread had nothing to show.

## Decision

1. The `Agent` tool is added. Starting a subagent needs no card. Every tool a subagent calls goes through the same hook, rules and approval cards.
2. No background subagents and no worktree isolation. Subagents in one message run in parallel and the turn waits for them.
3. The thread shows one row per subagent: state, step count, latest step, and on opening, its steps and answer.

## Consequences

- Subagents use more of the person's own Claude plan.
- Dynamic workflows (the `Workflow` tool) are offered since 2026-12-11, inline scripts only (no `scriptPath` or saved workflow). `claude -p` waits for the workflow, and every tool its agents call is judged like any other.
- An approval card does not yet say which subagent asked.
