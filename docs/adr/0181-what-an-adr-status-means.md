# ADR-181: An ADR status says whether the decision is in force, and one rule governs budgets

**Status:** Accepted by the owner
**Date:** 2026-12-25
**Amends:** ADR-102 (budgets)
**Supersedes:** ADR-111 (Node LTS, Vitest, no Bun)

## Context

Most ADRs say "Proposed" although their feature ships, and the format differs between files (#112). Raising a budget is described in three ways (#114): AGENTS.md asks for an ADR, the README for a maintainer, and ADR-102 for a label that does not exist.

## Decision

1. The status is one of: Proposed, Accepted, Superseded by ADR-N, Rejected. It is written as `**Status:** <word>`, and a remark may follow.
2. Accepted means that the owner agreed, and merging the pull request that builds it counts as agreeing. ADRs whose feature is on main become Accepted in one pull request that lists them for the owner.
3. `scripts/check-invariants.mjs` fails when a status line is missing or uses another word, or when the index disagrees with the file.
4. A budget cap rises with an ADR that the owner accepts, in a pull request of its own. CI already reads the caps from the default branch. The label and CODEOWNERS parts of ADR-102 are dropped.
5. ADR-111 (Node LTS, Vitest, no Bun) is replaced by what the app does: Bun runs the app and its tests, and builds the Mac app's server. Node.js is needed only for `scripts/check-budget.mjs`.

## Alternatives considered

- **Build the label gate of ADR-102.** With one maintainer it adds a step and no second pair of eyes.

## Consequences

- About 60 files change by one line. No other decision changes.
- Still Proposed, because the feature is not on main: ADR-109, 110, 122, 124 and 128.
