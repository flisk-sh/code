# ADR-172: A damaged state file is set aside, never overwritten, and a lock names its owner

**Status:** Accepted by the owner
**Date:** 2026-12-25
**Extends:** ADR-118 (decision log and journal), ADR-131 (threads on disk), ADR-144 (routines)

## Context

Several files in the data folder are read with "on any error, start empty" and then written back. A damaged `routines.json`, `usage.json` or `provider.json` therefore loses its content at the next save (#354, #370, #371). One damaged undo entry stops every file write (#299). A damaged thread disappears from the list without a word (#375). Two windows on one data folder break the decision log's chain and share one `agent-api.json` (#363, #367). `routines.lock` holds only a process id, so after a crash a reused id blocks routines, Babysit and Factory for good (#353).

## Decision

1. One helper reads every JSON state file. When a file exists but cannot be read, it is renamed to `<name>.corrupt-<time>`, one line goes to the log, and the app shows which file was set aside. A file from a newer version is left alone and not written.
2. A missing file still means "start empty". An entry that fails its check is kept in the set-aside copy before the rest is saved.
3. After `provider.json` was set aside, no message is sent until the person has picked a provider. This follows ADR-120: no silent fallback.
4. A lock file holds the process id and that process's start time, as the Factory repository lock already does. When either does not match, the lock is stale and is taken over. The Scheduled page says when another process holds the timer.
5. Appends to the decision log take a lock. A chain that is already broken is reported and a new one starts after it. Nothing is rewritten.
6. Each running server writes its own agent key file, named after its project, and removes only that one. The MCP picks by project folder and says so when it has to choose.

## Alternatives considered

- **A database (SQLite).** It solves locking and damage together, but needs a migration of every file and makes them unreadable by hand.
- **Refuse a second window.** People do work in two projects at once.

## Consequences

- Set-aside files stay until the person deletes them. They hold what the original held and keep mode 0600.
- A program that reads `agent-api.json` by its fixed name keeps working while only one server runs.
