# ADR-119: Approved run_command reaches same-user secrets and app data until an OS sandbox

**Status:** Accepted
**Date:** 2026-12-02

## Context

`run_command` (M2, ADR-114) runs an approved argv array with `shell:false`, a fixed cwd at the project root, an env allowlist (PATH, LANG, TERM, TMPDIR), no HOME, and no GH_TOKEN or provider keys. Path rules in the gate (ADR-117) deny the agent's own file tools access to `.ssh`, `.aws`, `.config/gh`, `.npmrc`, `.netrc`, `.env`, keychain paths and the app data dir (paste-key, journal, task JSON, decision log). None of those rules bind a child process. Once a user approves a command, the process runs as the same OS user and can read those files directly, and anything it prints returns to model context, where best-effort redaction (ADR-117) only matches known key shapes.

The same gap affects the undo journal (ADR-118 location). An approved command can write into the app data dir, so file-only undo (section 6) is not a complete guarantee for the journal itself.

Plan section 6 and section 14 record this as residual risk R1.5, R4.2 and R1.8. Plan section 13 item 4 lists ADR-119 among the residual acceptances the owner must sign. The plan defers the containment decision to M3, where an OS sandbox (sandbox-exec on macOS or bubblewrap on Linux) is to be chosen or the residual accepted.

## Decision

1. `run_command` ships in M2 with the residual stated, not fixed. An approved argv can read `~/.ssh`, `~/.config/gh`, `~/.npmrc` and the app data dir, and its output returns to model context.
2. The card for every `run_command` shows the full argv and cwd, so the user sees what is being approved (ADR-114). This is the only control on the residual in M2.
3. The residual stays Accepted-pending until the M3 sandbox decision. At M3 exit one of two outcomes must be recorded: (a) an OS sandbox that denies reads of the listed paths and writes to the app data dir, with a test that a child process cannot open them; or (b) a written acceptance of the residual by the owner, with the expected exposure stated.
4. The M2 gate does not depend on this ADR being closed. The M3 gate ("Sandbox decision recorded") does.
5. Until (a) or (b) is recorded, the dogfood limit (5 named keys, read-only dogfood in M1) does not change, and no `run_command` use is marketed as safe for repositories holding untrusted code.

## Consequences

- **Milestones.** M2 exit (Write, run, cards; gate row lists ADR-119) needs this ADR recorded as a residual, not a fix. M3 exit (Git writes, web, sandbox) is blocked until the sandbox decision is recorded. M4 (Release) inherits the open residual in the signed build.
- **Residual risk: same-user secrets.** A command such as `cat ~/.npmrc` or `gh auth token` reads credentials that the rest of the design keeps out of the agent. Env allowlisting does not help, because files are read directly.
- **Residual risk: journal integrity.** A command can overwrite pre-images in the app data dir, so undo may restore wrong content. Undo refusal on hash mismatch (section 6) limits but does not remove this.
- **Residual risk: incomplete redaction.** Redaction matches known key shapes (fi-, ghp_, github_pat_, AKIA, PEM blocks) and the stored paste-key value. Other secret formats pass through.
- **Residual risk: getpwuid.** Removing HOME from the env does not stop a child from resolving the home directory through the OS user database. Do not count it as a control.
- **Open question (owner).** Has the owner accepted this residual in writing (plan section 13 item 4)? Not recorded in the plan.
- **Open question (implementer).** sandbox-exec is deprecated on recent macOS versions. Whether bubblewrap on Ubuntu is available on the CI and user matrix is not verified. Both need a spike before the M3 decision.
- **Open question.** Does the M3 sandbox also cover `git_write` hooks and `web_fetch`, or only `run_command`? The plan names only `run_command`.

## Alternatives considered

- **Strip more from the env and rely on argv only.** Rejected: env allowlisting does not stop file reads, so it does not close the gap.
- **Add `~/.ssh` and similar paths to a deny list enforced by the shell wrapper.** Rejected: the command is not run through a shell (ADR-114), and a child can read any path it can open. Denying argv patterns is not a boundary.
- **Refuse all `run_command` until M3.** Rejected for the plan's sequencing: the agent cannot run the project's test command before M3 under this cut (plan section 13 cut lines). Accepting the residual for an approved, visible command was judged the lesser cost.
- **Full access mode with no approval.** Dropped in the plan (not before a sandbox ADR). Not an option for M2.
- **Record the residual without a deadline.** Rejected: it would let M3 pass without a recorded decision. The sandbox decision is a named M3 gate.

## Zachman WHY note

- **Business driver:** the agent must run the user's commands, but the product must not quietly expose the user's credentials and app data to model context while doing so.
- **Risk avoided:** an approved command reading `~/.ssh`, `~/.config/gh`, `~/.npmrc` or the app data dir, and rewriting the decision log or journal.
- **Why now:** M2 needs `run_command` to be useful, and a sandbox cannot land in time for M2. This ADR makes the gap explicit rather than hidden.
- **Decision the owner must make:** at M3 exit, either fund an OS sandbox (sandbox-exec or bubblewrap) or record a written acceptance of the exposure. Silence is not an option, and no run_command use is marketed as safe for untrusted repositories until then.

**Update 2026-12-08 (ADR-139):** HOME, USER, LOGNAME and SSH_AUTH_SOCK now reach the child, because without them git,
gh and ssh cannot find their own configuration. This removes no control: as this ADR already records, removing HOME
never stopped a child from finding the home folder. The residual above is unchanged.
