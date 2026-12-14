# ADR-159: The workflow cap goes from 1 to 2

**Status:** Accepted by the owner
**Date:** 2026-12-14
**Amends:** ADR-102 (budgets in budget.json).

## Context

#227 added `.github/workflows/contributor-merged.yml`, which thanks outside contributors when their pull request
merges. It is a thin caller of a shared workflow in flisk-sh/.github: it never checks out or runs pull request code.
With it, `main` has two workflow files against a cap of one, so the budget check in the pre-push hook and in CI fails
on every branch.

## Decision

`workflows` is 2. The other caps do not change. The second workflow stays a separate file: it runs on
`pull_request_target` with write permission on issues and pull requests, which `ci.yml` must not have.

## Consequences

Every push and CI run passes the budget again. A third workflow needs its own ADR.

This pull request is the one place the cap is raised. The budget check reads caps from the base branch (ADR-102), so it
fails here by design; the owner merges it knowingly.
