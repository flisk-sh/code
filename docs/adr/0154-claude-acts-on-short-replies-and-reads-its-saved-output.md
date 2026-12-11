# ADR-154: Claude acts on short replies and reads its own saved output

**Status:** Accepted for the owner's local app
**Date:** 2026-12-11
**Amends:** ADR-125 (what Claude (this computer) is told and may read).

## Context

Reading the owner's tasks showed two repeated failures. (1) After "fix and merge", "ok so?" or "yes", Claude asked the
same question again and the owner typed the same request up to a dozen times. (2) When a command printed a lot, Claude
Code saved the output in `~/.claude/projects/<project>/<session>/tool-results/` and told the model to read that file;
the read was refused as app settings ("path escapes project root"), twice in one task.

## Decision

1. The system prompt says that a short reply answers what Claude last asked or offered: do the most likely reading, ask
   again only when two readings would publish, delete or send different things, and for "every N minutes" or /loop say
   there is no scheduler and do one round now.
2. `Read`, `Glob` and `Grep` may open the `tool-results` folder of the call's own Claude Code session, found under the
   Claude projects folder. Nothing else in `~/.claude` opens, a different session's folder does not, the secret and
   app-data refusals apply inside it, and `Edit`, `Write` and `Bash` get nothing from it.

## Consequences

- Claude may act on a wrong reading of a short reply. Every change still waits for a card in Co-pilot.
- The saved output of a run is its own text, already seen by the model in part; reading all of it reaches nothing new.
