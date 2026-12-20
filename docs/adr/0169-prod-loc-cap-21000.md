# ADR-169: The production line cap goes from 19500 to 21000

**Status:** Accepted by the owner
**Date:** 2026-12-17
**Amends:** ADR-102 (budgets in budget.json), ADR-157.

## Context

Five open issues about daily use (per-task message drafts, the approval group title, git status with
core.hooksPath, a dead Share menu item, the repeat-as-routine tip) need code that does not fit under the 19500 cap.

## Decision

The owner approved the raise: `prodLocMax` is 21000. The other caps do not change.

## Consequences

Room to fix the open issues. The rule from ADR-147 stands: the next feature pays for itself with deletions, or comes
with its own ADR.
