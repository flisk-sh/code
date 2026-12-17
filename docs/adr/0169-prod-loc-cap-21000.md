# ADR-169: The production line cap goes from 19500 to 21000

**Status:** Accepted by the owner
**Date:** 2026-12-17
**Amends:** ADR-102 (budgets in budget.json), ADR-157.

## Context

Open issues (the message draft shared by all tasks, the approval group title, git status refused for `core.hooksPath`,
the Share item, the repeat tip) need code in the app, and `main` is close to the 19500 cap. The owner approved raising it.

## Decision

`prodLocMax` is 21000. The other caps do not change.

## Consequences

About 1500 lines of room, for fixing those issues. The rule from ADR-147 stands: the next feature pays for itself with
deletions, or comes with its own ADR.
