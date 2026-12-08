# ADR-138: A dynamic workflow tool, with the plan in a script

**Status:** Accepted
**Date:** 2026-12-08

## Context

ADR-137 gave every provider a `subagents` call, but the plan still had to fit in one tool call: asking for 25 agents meant a JSON blob long enough for the model's output limit to cut it in half, and the model then had to re-send the rest in batches. The workflow-authoring skill describes the other shape — a short script with `agent()`, `parallel()`, `pipeline()`, `phase()` and `log()` — where 25 agents are a loop, not 25 literals.

## Decision

1. The tools gain `workflow` with one argument, `script`. It is class `write`, so a person approves the script on an approval card before it runs; Autopilot may answer that card (ADR-126). A task tainted by outside content always asks (ADR-115).
2. `app/server/agent-runtime.ts` compiles the script as an `AsyncFunction` body with exactly these hooks: `agent(prompt, {label})`, `parallel(thunks)`, `pipeline(items, ...stages)`, `phase(title)`, `log(message)`, `args` (undefined) and a read-only `budget` stub (`total: null`). `export` statements from the skill's examples are stripped first.
3. Every `agent()` runs the same nested loop as ADR-137: its own context, read-only tools, `spawn`/`parent`/`done` rows grouped under the workflow call. Limits: 100 agents per workflow, 5 at a time, 6 steps each, 20,000 characters of script, 10 minutes.
4. `parallel` keeps a barrier; `pipeline` runs each item's stages independently, so a slow item does not hold the others. A throwing hook makes that item `null` rather than failing the workflow, as the skill specifies.
5. `subagents` now refuses more than 16 tasks instead of silently dropping the extras, and points at `workflow` for bigger plans.

## Consequences

- The plan survives the model's output limit: a 25-agent sweep is a `map` in a 15-line script.
- The script runs in-process, with the hooks above — it is model-authored JavaScript, which is why the call is carded. It can still reach the JavaScript globals; treat an approved workflow like an approved command.
- No schema option, no `workflow()` nesting, no resume between runs: the parent model reads the result and decides what is next.
- Subagents remain read-only; the workflow itself changes nothing. Writes happen in the parent turn after the answers arrive.
