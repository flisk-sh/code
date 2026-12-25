# ADR-171: The production line cap goes from 21000 to 24000

**Status:** Accepted by the owner
**Date:** 2026-12-25
**Amends:** ADR-102 (budgets in budget.json), ADR-169

## Context

On 2026-12-25 `node scripts/check-budget.mjs` counts 20,625 production lines of 21,000, so 375 are left. About 160 open bug reports still need code. Most are small, but together they do not fit. The other caps have room or can stay: 139 of 150 source files, and 80 of 80 test files (new tests go into existing files).

## Decision

1. `prodLocMax` becomes 24000. No other cap changes.
2. The raise is a pull request of its own, merged first, because CI reads the caps from the default branch.
3. The room is for the fixes in ADR-172 to ADR-180 and the bug reports that need no decision. A new feature still pays for itself with deletions or brings its own ADR (ADR-147).

## Alternatives considered

- **No raise, only deletions.** The code has no dead part of that size, so most fixes would wait.
- **Many small raises.** Each needs its own review and merge, as ADR-147, 150, 155 and 157 did within days.

## Consequences

- 3,000 lines is an estimate, about 20 per report. Lines left over at the end are given back by lowering the cap to the measured count plus 500.
