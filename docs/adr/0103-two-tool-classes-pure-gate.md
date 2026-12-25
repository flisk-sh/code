# ADR-103: Two tool classes (R and W) with a pure gate

**Status:** Accepted
**Date:** 2026-12-02

## Context

The agent loop turns each model `tool_use` into an execution. Plan v0.4
(section 6, section 17) needs one place that decides whether a call runs
automatically, needs a user card, or is denied. Without it, each write, run
and fetch tool would carry its own checks, and review findings R1.10 and
R4.14 showed that check-then-open races follow from that.

Tools split into R (read-only: read_file, list_dir, search, git_read; M1)
and W (write, run, fetch: write_file, edit_file, run_command in M2;
git_write, web_fetch in M3). Plan mode exposes only R schemas (ADR-104).

## Decision

1. Every tool is class R (never mutates files, network or child processes)
   or class W (everything else, including run_command).
2. `gate(call, mode, taintState, resolvedPath, denyResult)` in
   `packages/core/src/gate.ts` is pure, does no IO, and returns
   `auto | card | deny`.
3. The loop resolves the path and looks up the deny list before calling
   the gate. The gate never touches the filesystem.
4. The loop opens the file and passes the file descriptor to the tool. The
   tool acts on that descriptor and never re-opens by path (`O_NOFOLLOW`
   on the final component).
5. Mode matrix (section 6) is the only policy: in Plan, W calls are denied
   and logged; in Ask, W calls are carded; execution-sensitive paths are
   carded in all modes; `.git/**` writes are denied.
6. `taintState` follows rules T1 to T5 (ADR-115). The gate reads taint and
   never clears it.

## Consequences

- The gate is testable as a table of inputs, and it anchors the 60-case
  corpus (M1 exit: 100% correct; no W call executes in Plan).
- Policy lives in one reviewed file. Changing the matrix means changing
  this function.
- Residual risk: the guarantee holds only if every tool uses the descriptor
  the loop opened. A tool that re-opens by path reopens R4.14. Mitigation:
  a test that tools accept a descriptor, not a path.
- Residual risk: `O_NOFOLLOW` covers only the final component. The resolver
  must reject symlinked directories inside the root before the gate runs.
- Dependency: M1 (Read-only agent) needs this gate accepted before its exit.
  M2 (Write, run, cards) depends on it for all W calls and for the
  injection suite (ADR-105, ADR-115, ADR-118, ADR-119).

## Open questions

- O-1: does the resolver reject symlinked intermediate directories on both
  macOS and Linux? Needed to close R1.10 fully.
- O-2: is `denyResult` computed on every call, including the app data dir
  (ADR-117), or only for file writes? Plan says the app data dir is denied.
- O-3: Autonomous auto-writes (T3, T4) are an owner decision (section 13).
  This ADR encodes the rule but does not decide whether it ships.

## Alternatives considered

- Per-tool checks: rejected. Duplicates policy and splits the check from
  the open, which is the race being fixed.
- Gate doing IO (stat, realpath, deny reads): rejected. Not a pure table
  test, and it reopens the check-then-open gap.
- More tool classes (separate exec and fetch): rejected for MVP. The
  decision depends on mode and sensitivity, not on finer class names.
- Accept the model's claim that a write was approved: rejected (T5).

## Implementation

Checked 2026-12-02 by reading the tree (no git run).

**Implemented**
- Pure gate: `packages/core/src/gate.ts` (`gate`, `gateCall`). No IO. Unknown classes and any `denyResult` return `deny`. Tainted non-read calls never return `auto`.
- Mode matrix and taint: `packages/core/src/modes.ts` (`decideCall`, `finalDecision`, `afterResult`, `clearTaint`, `canAutoWrite`, which is not wired).
- Path containment and symlink rejection: `packages/core/src/paths.ts` (rejects `..` escapes, symlinks that point out, dangling symlinks, app-data paths and secret paths).
- Tests: `packages/core/src/core.test.ts`, `packages/core/src/matrix.test.ts` (oracle over mode x class x taint x secret path), `packages/core/src/modes.test.ts`, `packages/core/src/paths.test.ts`. These pass.

**Deviation from Decision text**
- The signature is `gateCall(call, mode, taint, denyResult)`, not `gate(call, mode, taintState, resolvedPath, denyResult)`. `gate.ts` takes a boolean taint, while `modes.ts` uses a `TaintState` object. The path is not a gate argument.

**Not yet implemented**
- Rule 3 (loop resolves the path and looks up the deny list before the gate): `packages/core/src/loop.ts` calls `decideCall` with no path and no deny-list lookup.
- Rule 4 (loop opens the file and passes a descriptor; tools never reopen by path, `O_NOFOLLOW`): no tool implementations exist. `packages/core/src/tools/registry.ts` and `modes.ts` only declare schemas.
- Test that tools accept a descriptor, not a path: absent.
- Open item O-1 (symlinked intermediate directories on macOS and Linux): partly covered by `paths.test.ts`, not closed.

**Blocking items:** loop wiring of the resolver and deny list, and the M1/M2 tool implementations that take a descriptor.
