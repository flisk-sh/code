# ADR-185: Higher size caps so contributors can build the roadmap

**Status:** Accepted by the owner
**Date:** 2026-12-28
**Amends:** ADR-102 (budgets in budget.json), ADR-171

## Context

On 2026-12-28 `node scripts/check-budget.mjs` counts 147 of 150 source files, 23,564 of 24,000 production lines and 80 of 80 test files. The roadmap (#744) is open to outside contributors. Under these caps a contributor cannot add a test file, and larger work fails CI for a reason that has nothing to do with its quality.

## Decision

1. `sourceFilesMax` becomes 200, `prodLocMax` 32000 and `testFilesMax` 110. No other cap changes.
2. The raise is a pull request of its own, merged first, because CI reads the caps from the default branch.
3. The room is for fixes and for issues listed in the roadmap (#744). Any other new feature still pays for itself with deletions or brings its own ADR (ADR-147).
4. New packages, workflow files and runtime dependencies are not part of this raise.

## Alternatives considered

- **Keep the caps.** Eight roadmap issues would wait until someone removes old code.
- **Raise the caps for each pull request.** Contributors would wait for an owner decision each time.
- **Remove the caps.** Rejected: they keep the app small enough to read.

## Consequences

- The numbers are estimates: about 8,000 lines, 50 source files and 30 test files for the roadmap work inside `app/` and `packages/`.
- The app can grow by about a third. Reviewers still ask whether code is needed.
- Store code outside `app/` and `packages/` does not count towards source files or lines. Issue #711 still has to say where it lives.
