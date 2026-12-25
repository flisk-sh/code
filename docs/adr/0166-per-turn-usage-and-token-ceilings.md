# ADR-166: Usage is kept per turn, a task is warned and then stopped at token ceilings, and a resumed Claude session is counted once

**Status:** Accepted
**Date:** 2026-12-14
**Amends:** ADR-145 (how Claude's tokens are counted), ADR-160 (a new reason a task is stopped).

## Context

An audit found tasks recorded at 370 to 625 million tokens in a day. Only a running total per task was saved, so
nothing showed which turn spent it, and nothing stopped a task that kept going.

Reading those tasks' Claude Code transcripts showed the totals were also wrong. With `--resume`, the `modelUsage` of a
result is the running total of the whole session (checked with three tiny runs of 2.1.332: cache reads 11,837, then
26,966, then 46,581). Flisk Code added that total after every turn. The five biggest tasks were recorded at 1,786
million tokens; their transcripts add up to about 96 million.

## Decision

1. **Per turn.** A task keeps one record per turn: model requests (steps) and input, output, cache read and cache write
   tokens. The last 100 are saved in the thread; the last 20 are in the task summary, so the page and `read_task` show
   them.
2. **Claude is counted as it goes, and once.** Each reply in the stream adds its usage and one step, once per reply id.
   The result then adds what is missing from it: for a resumed session, the new total minus the one kept from the run
   before (a session saved before this keeps none, so its first run uses the result's own `usage`). The Usage page gets
   the same per-run numbers.
3. **Two ceilings per task**, all four kinds of token added: a warning (default 25 million) and a stop (default 75
   million). Settings has both (`tokenWarn`, `tokenStop` in `provider.json`); 0 turns one off.
4. **The stop** is asked before each further model request, so a reply that finishes the work is kept. It ends the turn
   as Stop does, the thread says why and how to continue, and the task is "Stopped: token limit", saved with the
   thread like the other reasons of ADR-160.
5. **Continuing** is sending a message. A task that starts a turn at or past the stop counts from there again.
6. **A task saved before this** counts from its saved total, so it is not stopped for its past.

## Consequences

- Totals and usage rows already saved stay inflated; nothing rewrites them.
- A message sent by the app itself (a Babysit fix turn, say) also gives a new allowance to a task that had reached the
  stop. Babysit marks a stopped fix turn "needs you" and does not send the same problem again, but a new problem on the
  pull request would start another turn.
- The warning and the stop are about tokens a provider reports. A provider that reports none is never warned.
- One Claude request already under way finishes, so a task can end a little past the ceiling.

## Alternatives considered

- **A ceiling per turn.** A runaway is often many turns, each of them modest.
- **Count steps only.** The cost of a step grows with the context, which is what the audit saw.
