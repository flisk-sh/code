# ADR-137: Parallel subagents for every provider

**Status:** Accepted
**Date:** 2026-12-08

## Context

Parallel execution worked only through Claude (this computer): the runtime grew `spawn`/`parent`/`done` rows from Claude's Agent tool (ADR-130), and the panel said "Parallel agents need Claude (this computer)". A person on flisk-inference, Nexus (Fireworks) or OpenCode Go asked for five agents and got one answer; the model itself said the Workflow tool was not available.

## Decision

1. The loop's tools gain `subagents`-style fan-out as `subagents`: `{ tasks: [{ prompt, label? }] }`, class `read`. The model asks for it in an ordinary tool call, so it works with every provider.
2. `app/server/agent-runtime.ts` intercepts that call before the generic executor. Each task runs `runAgent` — the same loop — over the same chat function, at the same time (`Promise.all`, at most 8 tasks, 6 steps each), with the same Stop signal.
3. A subagent's tools are the read-class subset of `TOOLS`: project reads, git reads and the keyless connectors. No writes, no commands, no web_fetch, no nested fan-out, no approval cards of its own.
4. Rows keep the shape the page already draws: a `spawn` row with the prompt and `batch` = the calling tool id, `parent` rows for its steps, and a `done` row with `ok`/`error` and the answer. The parent model gets `{ ok, agents: [{ label, answer }] }`.
5. The answer is outside content like any other tool result, so the task taints (ADR-115).

## Consequences

- "Run 5 agents" works on any model; each gets its own context, so five looks cost about five times one look.
- Subagents cannot change anything, so they cannot collide with each other or skip an approval. A task that needs writes does those itself after the answers arrive.
- The panel's "Parallel agents need Claude (this computer)" line is gone.
- Token budget: each nested loop keeps the default request budget; the parent's context holds only the combined answer (capped at 4000 characters per agent).
- Not a Workflow script runner: control flow stays with the parent model, not in JavaScript. A deterministic script runner remains out of scope.
