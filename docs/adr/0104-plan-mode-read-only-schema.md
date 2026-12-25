# ADR-104: Plan mode sends the model a read-only tool schema

**Status:** Superseded by ADR-126. Plan mode was removed. The text below is history.
**Date:** 2026-12-02

## Context

Plan mode is the session mode in which the agent may investigate a project but must not change it. Section 6 of the v0.4 plan (code-plan-v0.4.md) defines two tool classes: R (read_file, list_dir, search, git_read; auto in all modes) and W (write_file, edit_file, run_command, git_write, web_fetch). In Plan mode, W tools are "absent from schema", so the model is never offered them.

Absence from the schema is not a control on its own. A model can still emit a call to a tool it was not offered, and a prompt-injected instruction in a file or fetched page can ask for one. The plan therefore needs a second, independent check that does not depend on the schema being respected. The gate (ADR-103) already returns auto, card or deny for each call; ADR-104 fixes what Plan mode does with W calls specifically.

Plan mode ships in M1 (Read-only agent, 4 weeks). M1's exit requires that "no W call executes in Plan" and that the 60-case corpus is 100% correct. ADR-104 is one of the M1 ADRs (103, 104, 116, 117, 120).

## Decision

1. In Plan mode the request sent to the model contains only R-tool schemas. No W schema is serialized into the request.
2. Plan mode is a session value set by the user. The model cannot change it, and no tool result, file content or fetched page can change it.
3. If the model emits a W call while in Plan mode anyway, the gate returns deny for that call before any tool runs. The denial is written to the decision log (ADR-118) and the model receives a denial result that names the mode.
4. A denied W call in Plan mode is not an error that ends the turn. The loop returns the denial as the tool result and continues.
5. The Plan-mode corpus test asserts both properties: the outgoing request body has no W tool names, and a forced W call returns deny with a log entry.

## Consequences

- Two independent layers (schema omission and gate deny) must both fail before a write can run in Plan. Either layer alone is enough to stop a write in the tested cases.
- The gate deny path is exercised in M1 even though no W tool is implemented to run yet. This means the gate's deny branch is tested early, which M2 depends on.
- Milestone dependency: M1 exit ("No W call executes in Plan") depends on this ADR. The ADR is Accepted when the Plan corpus test passes, which is a condition of M1 exit. M2 (Ask mode cards) reuses the same gate and log path.
- Residual risk: the schema is a model-facing list, so a future refactor that builds the schema from a shared registry could leak W tools into Plan. The corpus test is the guard. It is not a process boundary.
- Residual risk: a W call in Plan returns deny, but the model may retry with a different tool name. The deny covers any tool whose class is W, not a name list, so a renamed W tool is still denied. This depends on the tool class being set in code, not in the name.
- Residual risk: deny results are text returned to the model. A model that reads them could reason around the mode. This does not weaken the gate, but it can make the transcript confusing.

### Open questions

- Q1 (owner): Does the 60-case corpus (section 4, M1) include Plan-mode cases, or is the "Plan corpus test" a separate test set? The plan names both and does not give the size of the second set. Working assumption: a separate set of at least 10 forced-W cases, plus the schema assertion.
- Q2 (owner): Should a W denial in Plan end the turn after N repeats, to stop a loop? The plan does not set a limit. Working assumption: no limit in MVP; the turn budget from section 5 applies.
- Q3: Whether the denial text shown to the model should name Plan mode explicitly. Working assumption: yes, so the model does not retry the same call.

## Alternatives considered

- Schema omission only. Rejected: it does not stop an emitted W call from a model that ignores its schema, and the plan requires the gate to be the enforcing point (ADR-103).
- Gate deny only, with the full schema sent. Rejected: the model would see W tools it cannot use, which invites repeated denied calls and wastes context. It also weakens the claim that Plan is read-only by construction.
- Separate Plan binary or process with no W code. Rejected for MVP: it duplicates the tool layer. It can be revisited if the code boundary of ADR-103 proves insufficient.
- Let the user toggle Plan mode per tool. Rejected: section 6 fixes the MVP mode matrix at Plan and Ask, and the mode is not per-tool.

## Implementation

Checked 2026-12-02 by reading the tree (no git run).

**Implemented**
- Schema omission: `packages/core/src/modes.ts` (`schemasFor('plan')` keeps class R only: `read_file`, `list_dir`, `search`, `git_read`). `packages/core/src/loop.ts` sends `schemasFor(o.mode)` on every model request.
- Gate deny for emitted W calls: `loop.ts` calls `decideCall` on each call. A W call in Plan is not executed and returns `denied: "<tool>" is not allowed in plan mode` as the tool result. The loop continues (rule 4).
- Tests (pass): `packages/core/src/loop.test.ts` ("plan sends only read schemas", "plan denies a forced write call without executing it"), `packages/core/src/modes.test.ts` ("plan never exposes or auto-runs a write or shell tool"), `packages/core/src/tools/registry.test.ts` ("plan schema lists only R tools and no W name is serialized"), `packages/core/src/matrix.test.ts`.

**Partial**
- Rule 3 (each Plan denial is written to the decision log, ADR-118): `appendDecision` exists in `packages/core/src/journal.ts`, but nothing outside that file calls it. `loop.ts` does not log denials.
- Q1 separate Plan corpus of at least 10 forced-W cases: not in its own file. Coverage is through the matrix oracle.

**Not yet implemented**
- Q2 and Q3 are owner or working-assumption items; the code follows the working assumptions (no repeat limit, denial text names the mode).

**Blocking item:** wire `appendDecision` into the loop's deny path. Acceptance also needs the owner to answer Q1 and Q2.
