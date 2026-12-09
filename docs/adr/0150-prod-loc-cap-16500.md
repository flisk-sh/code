# ADR-150: The production line cap goes from 16250 to 16500

**Status:** Accepted by the owner
**Date:** 2026-12-10
**Amends:** ADR-102 (budgets in budget.json), ADR-147.

## Context

After ADR-149 (Goal follows the thread) the tree measured exactly 16250, the cap. The "New" divider in the thread
needs 13 more lines: a hook that remembers, per browser, how many rows of a task were shown with the window in front,
and the divider itself. ADR-147 said the next feature pays with deletions or comes with its own ADR.

Deletions were looked for. The one export nothing in the app uses is `taskListKey` (3 lines, kept alive only by its
test). That is too little, and deleting it does not belong in a UI change.

## Decision

`prodLocMax` is 16500, the next step of 250, the same as ADR-147. The other caps do not change.

## Consequences

About 235 lines of room are left. The rule from ADR-147 stands: the next feature pays for itself with deletions, or
comes with its own ADR.
