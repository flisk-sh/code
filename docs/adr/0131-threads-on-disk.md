# ADR-131: Threads are kept on disk

**Status:** Accepted
**Date:** 2026-12-07

## Context

Tasks lived only in memory. Restarting the app emptied the sidebar, and a long job was lost from view.

## Decision

Each thread is written to `~/.flisk-code/threads/<id>.json` (folder mode 0700) on every transcript change: goal,
transcript, Claude Code session id. At start the threads come back, and the next message resumes the same session.
Each file records its project folder, and only the threads of the current project come back. A file saved without
one is left on disk and not shown.
A restored thread is always in Co-pilot mode.
There is no lock. If another window on the same data folder wrote a thread's file, this one saves a second copy
under a new name instead of overwriting it. The Undo list stays with the first.

## Consequences

The transcript (what you typed, answers, command output) is on disk, with known keys masked.
What you typed is masked only for known keys and token shapes, so code such as `token: string` stays as written. Pending approval cards
do not survive; a turn that was running says it was cut off. A save that fails is said in the thread. Delete a file to remove a thread.
A failed turn is kept, in the file and in the model's history; only a turn with no saved key is taken back.
After a restart the built-in model is also given one line for each step already taken, not the output.
