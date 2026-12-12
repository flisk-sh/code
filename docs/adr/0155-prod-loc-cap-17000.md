# ADR-155: The production line cap goes from 16500 to 17000

**Status:** Accepted by the owner
**Date:** 2026-12-12
**Amends:** ADR-102 (budgets in budget.json), ADR-150.

## Context

After #182 the tree measures 16498 of 16500. Six fixes that make Flisk Code safer for agents to drive are open
(flisk-sh/code#183 to #188): background tasks and web tools behind approval cards, an idle turn timer and a usage-limit
lock, symlinked skill folders, a loud worktree fallback, and MCP task status. Squeezing them under the old cap pushed
one of them to collapse security-critical code into dense one-liners, which makes review harder. That is the wrong
trade.

## Decision

`prodLocMax` is 17000, two steps of 250 at once, because six changes land together. The other caps do not change.

## Consequences

About 500 lines of room before those six PRs, and less after them. Code is not compressed to fit the cap. The rule
from ADR-147 stands: the next feature pays for itself with deletions, or comes with its own ADR.
