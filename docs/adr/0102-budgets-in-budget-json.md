# ADR-102: Budgets in budget.json, raised only by an accepted ADR

**Status:** Accepted
**Date:** 2026-12-02

## Context

flisk-sh/code is meant to stay lean. Plan v0.4 (section 0) sets hard budgets: at most 3 workspaces, 0 patches, and no native modules. Earlier review rounds showed that a budget that only counts items, or that the same PR can edit, is easy to game. R0.0 asked for weight, not count. R0.3 found that an author-applied label and a budget file editable in the same PR defeat the check. R2.9 found that patch and runtime budgets could be gamed.

Section 1 of the plan defines the caps in `budget/budget.json`, checked by `scripts/check-budget.mjs`. The metrics include package.json count, direct runtime dependencies, runtime and dev lockfile closures, duplicate versions, install scripts, patch count, native-code markers, production source files and LOC, test files, the test-to-production LOC ratio, generated files, core LOC over an explicit glob list, web bundle gzip size, and workflow file count.

Caps are provisional. M0 exit (gate G4) calibrates them against measured values, and rule 23 applies a ratchet after that.

## Decision

1. Every budgeted metric is a numeric cap in `budget/budget.json`. The check is read-only and is a step inside the `lint` job of `ci.yml`.
2. The caps are read from the base branch, using `git show origin/main:budget/budget.json` and `origin/main:scripts/check-budget.mjs`. A PR cannot loosen its own caps.
3. The files that define or enforce the budget are `budget/`, `scripts/check-budget.mjs`, `bun.lock`, `package.json`, `.github/workflows/` and `patches/`. The owner reads a change to them before it is merged.
4. A cap rises with an ADR that the owner accepts, in a pull request of its own that changes nothing else. Because CI reads the caps from the default branch, the work that needs the room fails until that pull request is merged. (Amended 2026-12-25 by ADR-181. It was a `budget-increase` label and CODEOWNERS, which were never built: with one maintainer they add a step and no second pair of eyes.)
5. After M0 exit, each cap is set to the measured value plus a stated headroom.
6. Patch count is a hard zero (rule 7). Native code markers are capped at 2: mac/FliskCode.swift and mac/icon/render-icon.swift, approved by the owner for the macOS app (rule 8 otherwise holds). Generated files are a hard zero (rule 15).

## Consequences

- Gate G4 (budget green, caps calibrated) is an M0 exit criterion. ADR-102 is in the M0 row of section 4 and is accepted when the budget is green on the skeleton and the caps are calibrated.
- Every later milestone (M1 to M5) runs this check in CI. Any growth in dependencies, files or LOC must stay under the caps, or raise one by rule 4.
- Residual risk: nothing but the owner's review stops a pull request that raises a cap from being merged.
- Residual risk: the check trusts the base branch. A force-push or a bad merge to main changes the caps. Branch protection is outside this ADR.
- Residual risk: the "150 at M1" source-file cap and the 1.5 test ratio are guesses until M0 and M1 measurement. They may need to move at calibration.
- Residual risk: the file-count metric counts, not weight. It is supplemented by LOC and closure metrics, but it does not measure runtime cost directly. Idle RSS is report-only until M2 (rule 19).
- Open question: the web bundle cap (350 KB total, 300 KB entry) is marked "set at M0". The value is not final.

## Alternatives considered

- **Counts in the PR description or a comment, no machine check.** Rejected. A human reviewer can miss a dependency or LOC increase, and R0.0 showed that counts alone do not cover weight.
- **Caps in the same PR as the change, editable by the author.** Rejected. This is the R0.3 problem: a PR could raise its own limit.
- **A `budget-increase` label checked in CI, with CODEOWNERS.** Decided first, dropped by ADR-181.
- **A separate workflow with `pull_request_target`.** Rejected by plan rule 18. This is a privilege risk, and the plan bans it.
- **No budget, rely on review.** Rejected. Lean goals in section 0 need a number that CI can test.
- **Fixed caps with no M0 calibration.** Rejected. R0.19 found that caps set before measurement are arbitrary. Provisional caps are calibrated at M0 exit.

## Implementation

Checked 2026-12-02 by reading the tree (no git run).

**Implemented**
- Caps file: `budget/budget.json` holds caps for package.json count, patches (0), native markers (0), workflows, runtime deps, lockfile packages, source files, prod LOC, test files and the test-to-prod LOC ratio.
- Checker: `scripts/check-budget.mjs`. With `--base <ref>` it reads caps only from `<ref>:budget/budget.json` and refuses the PR copy (rule 2). Tests: `scripts/check-budget.test.mjs`.
- Current run without `--base`: all 10 metrics ok (sourceFiles 19/150, prodLoc 1165/10000, testFiles 22/60, testLocRatio 1.98/2).
- CI step: the `lint` job of `.github/workflows/ci.yml` runs `node scripts/check-budget.mjs --base origin/<default branch>`, so rule 2 holds (checked 2026-12-25).

**Partial / gaps**
- Metrics missing from the checker and caps: core LOC glob, web bundle gzip size, generated files (zero), duplicate versions, install scripts, closure size (only lockfile package count), idle RSS.

**Not yet implemented**
- Rule 5: caps are not calibrated at M0 exit (G4 not done).

**Blocking items:** none for rules 1 to 4.
