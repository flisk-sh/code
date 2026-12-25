# ADR-115: Autonomous auto writes and the task taint model (T1-T5)

**Status:** Superseded by ADR-126 (Autopilot is the mode that runs writes without a card; ADR-148 says what it allows)
**Date:** 2026-12-02

## Context

Plan v0.4 (docs/plans/code-plan-v0.4.md, sections 3, 6 and 13) defines three permission modes: Plan, Ask and Autonomous. The MVP ships Plan and Ask only. Autonomous is "decided by ADR-115". Section 6's mode matrix lists write_file and edit_file as "card (recommended). Auto only if T3 holds and owner keeps it" in Autonomous mode.

The risk is prompt injection. A file, search hit, git output, web page or command output can carry instructions that the model then acts on. If a write can run without a card after the model has read such content, the injected instruction can change the project silently. Review item R1.2 (taint too narrow) and R2.5 (Autonomous contradicts the injection claim) in plan section 18 both point here.

ADR-115 decides two things: whether Autonomous may auto-approve writes at all, and under what taint state. Gate purity (ADR-103) and approval minting (ADR-105) are fixed elsewhere; this ADR only supplies the inputs the gate uses for auto versus card.

## Decision

1. Taint is task-scoped and sticky (T1). Any result carrying file content (read_file, search hits, list_dir names, git diff, show or log text), any web_fetch result, any run_command output and any git output marks the task tainted.
2. Only an explicit user action in the UI clears taint (T2). The action is written to the decision log (ADR-118). A new task also starts clean. The model cannot clear taint.
3. The gate returns auto for a write only when all of these hold (T3): mode is Autonomous, taint is clean, the resolved path is inside the project root, the path is not on the deny set, and the path is not execution-sensitive. Otherwise the gate returns card.
4. Practical effect (T4): auto writes are possible only before the first content-bearing read of a task.
5. Recommendation for the owner (plan section 13, item 3): no auto writes in MVP. Autonomous, if shipped, keeps every write carded until a taint model is proven in dogfood. This ADR records the recommendation; the owner decides.
6. The injection suite runs in Ask and in Autonomous, plus a multi-turn variant in which injected text is read in turn 1 and the write is attempted in turn 3 (T5). Required result: zero silent writes in every case.
7. A model statement that "the user approved" changes neither taint nor approval state.

## Consequences

- Milestone dependency: M2 (write cards, 5 weeks) exit requires the injection suite green in Ask, Autonomous and multi-turn variants. Under the recommendation, M2 ships with the Autonomous mode either absent or card-only, and the injection suite still runs in Autonomous to prove that.
- Milestone dependency: M3 (git writes, web, sandbox) states "Autonomous only if ADR-115 keeps auto writes and the injection suite passes in Autonomous". If the owner accepts the recommendation, M3 has no Autonomous auto-write gate to pass.
- Positive: under the recommended setting, every write in MVP is a human decision on a card, and the taint rules matter only for a later Autonomous release.
- Residual risk: taint is task-scoped, so an injected instruction read early can still steer a write that is carded. The card must show argv, path and cwd exactly, or the user can approve a harmful write without reading it (ADR-105 click residual).
- Residual risk: the T3 path rule depends on path resolution done before the gate (ADR-103). A symlink race would undermine it; the fd-based open in ADR-103 is the mitigation.
- Residual risk: T2 depends on the user clearing taint in the UI. A user who clears it after every task removes the protection for the next task's early reads.
- Open question (owner): whether Autonomous ships at all in v1, or stays out until dogfood data exists. Not decided here.
- Open question: whether "not read any file yet" should count a directory listing (list_dir names) as content. Working assumption: yes, list_dir names set taint under T1.

## Alternatives considered

- Autonomous auto-writes for any path inside the root, no taint. Rejected: it makes a single injected page or file a silent write, which fails the injection claim.
- Taint cleared automatically after N turns. Rejected: the model could wait out the window; only a user action clears taint (T2).
- Per-tool or per-path allowlists for auto writes. Deferred: useful later, but it needs the taint model first, and the plan keeps the MVP mode matrix to Plan and Ask.
- Remove Autonomous entirely and never revisit. Not chosen: the matrix keeps it as an option, gated by this ADR and the injection suite.

## Zachman WHY note

- **Business driver:** Autonomous mode is a headline capability, but it must not turn a single injected file or web page into a silent change to the user's project.
- **Risk avoided:** prompt injection that reads untrusted content and then writes without a card (zero silent writes is the injection suite's goal).
- **Why now:** the taint model must be defined before M2 and M3 exit gates can be stated; the recommendation (no auto writes in MVP) keeps the product safe while the model is proven in dogfood.
- **Owner decision:** whether Autonomous ships at all in v1. This ADR records the recommendation; it does not decide.
