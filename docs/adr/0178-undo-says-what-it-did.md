# ADR-178: Undo works per turn and per file, has a size limit, and says what it could not bring back

**Status:** Accepted by the owner
**Date:** 2026-12-25
**Amends:** ADR-118 (journal)

## Context

Undo says "Changes undone" when files changed by a command stay changed (#362) and when older entries were already pruned (#361). It is all or nothing (#364) and does not name the files first (#406). The journal keeps a full copy per edit: 267 MB for a 2 MB file edited 100 times (#297). Each write reads the whole journal, so writes get slower (#298).

## Decision

1. The question before Undo lists the files. It can undo the last turn, one file, or the whole task.
2. When the task ran commands, the question and the result say that changes made by commands are not undone, with the files Git still shows as changed.
3. File content is stored once per hash. The limit is 200 MB per task and 1 GB in all. The oldest finished tasks go first.
4. A file's history is removed whole or not at all, and never while its task is open. When it is gone, Undo says so for that file.
5. The next sequence number is kept in memory after one read at the start.

## Alternatives considered

- **A Git snapshot per turn.** It would cover commands too, but writes into the person's repository and fails outside Git.

## Consequences

- Entries in the old format stay readable until their task is deleted.
