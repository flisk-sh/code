# ADR-147: The production line cap goes from 16000 to 16250

**Status:** Accepted
**Date:** 2026-12-09
**Amends:** ADR-102 (budgets in budget.json).

## Context

`prodLocMax` was 16000 and `claude/code-final` stood at 15898. Four features landed together and were merged into one
branch: per-task git worktrees (ADR-146), the plan limits ring, popover and banner, the attribution getter, and
screenshots reaching Claude Code with images kept on disk per task (ADR-141). The merged tree measures 16106.

## Decision

`prodLocMax` is 16250 (106 lines over the old cap, rounded up to the next 250). The other caps, and the test file count
of 70, do not change; the new tests live in existing files.

Before raising it the merge was checked for duplication. Nothing was written twice: the two sides touched different
parts of the same files (the worktree root against the image bytes). One duplicate was removed, the list of image
types, which `session-store.ts` now imports from `claude-code.ts`.

## Consequences

About 145 lines of room are left. The next feature has to pay for itself with deletions, or come with its own ADR.
