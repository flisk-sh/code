# ADR-114: run_command as carded argv execution, no PTY

**Status:** Accepted
**Date:** 2026-12-02

## Context

Flisk Code is a local coding agent on 127.0.0.1 (plan sections 0 and 1, ADR-101). The agent needs to run the project's own test command and similar tools, or it cannot verify its own edits. The plan (v0.4, section 4 M2 row) puts `run_command` in M2 and makes it carded, so the user approves each run. Section 6 defines its contract: argv array, `shell:false`, no `sh -c` and no `eval`, interpreter `-c` and `-e` denied, cwd fixed to the project root, env allowlist (PATH, LANG, TERM, TMPDIR), HOME absent, GH_TOKEN and provider keys never passed, process-group kill on cancel.

A terminal panel (PTY) was considered as a ZCode parity feature. Section 14 drops it. Section 1 names no native modules, and `node-pty` is excluded by the budget rules. Section 3 places "Terminal and PTY" out of MVP and points here: none until a separate pure-JS ADR.

Section 6 also records the residual. An approved command can read `~/.ssh`, `~/.config/gh` and `~/.npmrc`, and its output returns to model context. That residual is owned by ADR-119. This ADR does not remove it.

## Decision

1. `run_command` takes an argv array and runs with `shell:false`. No shell string is ever parsed, and no `sh -c` or `eval` path exists.
2. Interpreter flags `-c` and `-e` are denied for known interpreters (for example `node`, `python`, `sh`, `bash`, `ruby`, `perl`). The denial is checked on the argv, not on the model's intent.
3. cwd is fixed to the project root. The model cannot pass a different cwd.
4. The child env is an allowlist: PATH, LANG, TERM, TMPDIR. HOME is absent. GH_TOKEN and provider keys are never passed (ADR-106, ADR-117).
5. Cancel kills the whole process group.
6. The approval card shows the exact argv and cwd. The run is recorded in the decision log with argv and cwd (ADR-118).
7. Output is passed through best-effort redaction (known key shapes plus the exact stored paste-key value; ADR-117). Redaction is not a complete control.
8. No PTY, no terminal emulator, no `node-pty`. Interactive programs are not supported in MVP.
9. `run_command` output is tainted (plan section 6, T1). `run_command` entries are marked "not undoable".
10. `gh` runs only as a carded `run_command` from M2 (plan section 11).

## Consequences

- The agent can run the project's own test command under a card, which is the M2 exit criterion ("end to end on 2 repos", plan section 4 M2 row). The M2 gate also needs the approval tests (a) to (e) green (ADR-105) and the injection suite green in Ask, Autonomous and multi-turn variants.
- Residual risks, accepted until the M3 OS sandbox decision (ADR-119):
  - An approved command can read same-user secrets (`~/.ssh`, `~/.config/gh`, `~/.npmrc`) and returns the output into model context.
  - An approved command can write into the app data dir, including the decision log and pre-image journal, because the path deny rule does not bind child processes (ADR-118, ADR-119).
  - Any binary on PATH can execute arbitrary code (for example `make`, `npm test`, a repo script). The interpreter denial list does not cover these. The card is the only control for them.
- The M3 gate "OS sandbox decision recorded" (sandbox-exec or bubblewrap) depends on this ADR's residuals. Full access mode stays dropped until that decision lands.
- Dropping the PTY loses interactive commands and some ZCode parity (section 14, "Terminal panel: Dropped").

### Open questions

- The exact interpreter denial list is not final. Owner must confirm it before M2 starts.
- Whether `npm` and `npx` lifecycle scripts run under the card, or are blocked with `--ignore-scripts`, is not decided.
- Linux process-group behaviour for setsid-escaping children is not verified.

## Alternatives considered

- **Shell string with `sh -c`.** Rejected. Argument quoting becomes model-controlled, and it turns a card into a shell-injection surface.
- **Allow interactive PTY via `node-pty`.** Rejected. It is a native module, which section 1 forbids, and it adds an unbounded surface for MVP.
- **Pure-JS pseudo-terminal.** Deferred. Needs its own ADR if the owner wants interactive commands back.
- **Autonomous `run_command` with no card.** Rejected for MVP. It would make the injection suite's zero-silent-write goal unreachable for shell children.
- **Defer `run_command` to M3 with the sandbox.** Rejected. The agent could not run tests before M3, which the plan's cut line 5 notes as the cost, and M2 needs it.

## Zachman WHY note

- **Business driver:** the agent must run the project's own tests to verify its edits (M2 exit: end-to-end on 2 repos). Without it the product cannot close the edit-verify loop.
- **Risk avoided:** shell-string injection (no `sh -c`), interactive PTY surface and native module dependency (`node-pty`), and secret leakage through the provider environment variables.
- **Why now:** M2 is the first milestone with writes, so execution has to be carded and argv-bound from the start.
- **Cost accepted:** no interactive programs in MVP, and a same-user residual that ADR-119 tracks until the M3 sandbox decision.

**Update 2026-12-08 (ADR-139):** point 4's allowlist now also carries HOME, USER, LOGNAME and SSH_AUTH_SOCK, so git, gh
and ssh can find the configuration the person already set up. GH_TOKEN and provider keys are still never passed.
