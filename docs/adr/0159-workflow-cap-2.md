# ADR-159: The workflow cap goes from 1 to 2

**Status:** Proposed; accepted when the owner merges it
**Date:** 2026-12-14
**Amends:** ADR-102 (budgets in budget.json).

## Context

#227 added `contributor-merged.yml`, a thin caller of the shared thank-you workflow in `flisk-sh/.github`. The cap is
one workflow, so the lint job fails on `main` and on every PR.

It runs on `pull_request_target` (closed) and by hand. Folding it into `ci.yml` would add those triggers to the CI
workflow: every CI job would need a condition to skip them, and a `pull_request_target` run has the base branch as
its ref, so `ci.yml`'s concurrency group would let a closed PR cancel the CI run on `main`.

## Decision

`workflows` is 2: `ci.yml` and `contributor-merged.yml`. The other caps do not change.

## Consequences

No room for a third workflow without another ADR.
