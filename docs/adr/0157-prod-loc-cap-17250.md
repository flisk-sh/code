# ADR-157: The production line cap goes from 17000 to 17250

**Status:** Accepted by the owner
**Date:** 2026-12-12
**Amends:** ADR-102 (budgets in budget.json), ADR-155.

## Context

Babysit PRs (ADR-156) and the fix PRs of ADR-155 landed on the same evening. Each passed the 17000 cap alone;
together `main` measures 17091, so its lint job fails.

## Decision

`prodLocMax` is 17250, one step of 250. The other caps do not change.

## Consequences

About 159 lines of room. The rule from ADR-147 stands: the next feature pays for itself with deletions, or comes with
its own ADR.
