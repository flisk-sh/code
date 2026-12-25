# ADR-145: Token usage is counted per provider, account and model

**Status:** Accepted
**Date:** 2026-12-09

## Context

Nothing counted tokens. A person can have several accounts of one provider (two Claude logins on this computer, or
several API keys), so usage per provider alone is not enough.

## Decision

1. Usage is keyed by `provider | account | model`, one bucket per local day, kept in `<dataDir>/usage.json` (0600,
   written atomically, days older than 400 folded into one). Server: `app/server/usage.ts`, route `GET /api/usage?range=today|week|all`
   behind the usual guard. "Week" is the last 7 local days.
2. Account for Claude (this computer): the first 12 hex characters of sha256(email + org id) from `claude auth status --json`,
   which already runs every turn. A different login is a different row; logging back in returns to the first row's totals.
   The label is the email and the plan; they stay in the data folder and are not logged.
   Account for a keyed provider: `key-` plus 8 hex characters of sha256(key). The key itself is never stored or shown.
3. Honesty rules: a call whose provider reported no usage counts as "unreported" and is never estimated (the chars/4 estimate
   in the loop is for fitting context only). No money amount is stored: for a subscription login a cost would be an API-price
   equivalent, not a bill. A failed or stopped Claude run that produced a `result` still counts; a run killed before its
   `result` records nothing.
4. Plan limits (Claude 5-hour and weekly) are shown only from a `rate_limit_event` Claude Code sent for that exact account,
   with the time it was seen. A window that has already reset, or a snapshot older than a day, is dropped. Nothing is shown otherwise.
5. Per-task totals are saved in the thread file and shown in the task's Environment popover.
6. Out of scope: running several Claude logins at the same time (a config directory per account).

## Consequences

Two small source files (`usage.ts`, `Usage.tsx`). Tests live in existing test files. Whether Claude's `modelUsage` includes
subagent tokens is not verified.
