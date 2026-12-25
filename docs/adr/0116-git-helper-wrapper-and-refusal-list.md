# ADR-116: Git helper runs through one wrapper with a config refusal list and G4 write denial

**Status:** Accepted
**Date:** 2026-12-02

## Context

The agent reads and, from M3, writes git state through `git_read` and `git_write`. Git itself executes repository-controlled code: `core.fsmonitor` and `core.sshCommand` run commands, `core.hooksPath` runs hooks on commit, `diff.<driver>.textconv` and `diff.<driver>.command` run during diff, and `filter.*` drivers run from `.gitattributes`. A repository the user opens can set any of these. Plan mode (M1) must be read-only, so a plain `git status` or `git diff` must not execute repo-supplied code (risk R4.1, R0.7). `-c` flags on the command line cannot neutralise filter drivers, so the design needs a check on the repository's own config files as well.

Section 10 of code-plan-v0.4.md defines the rules G1 to G6 and the tests (a) to (f). This ADR records them as one decision. Section 17 of the plan lists it as Proposed with the gate "Git tests (a)-(f) on CI matrix".

## Decision

1. **Wrapper (G1).** Every agent git call goes through one wrapper. The wrapper prepends `-c core.fsmonitor=false -c core.hooksPath=/dev/null -c core.pager=cat -c core.untrackedCache=false`. For `diff` and `show` it also adds `--no-ext-diff --no-textconv`. It sets `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_ATTR_NOSYSTEM=1`, `GIT_TERMINAL_PROMPT=0` and `GIT_OPTIONAL_LOCKS=0`, and passes only an allowlisted environment.
2. **Config refusal (G2).** Before any `git_read`, the wrapper reads `.git/config` and `.gitattributes`. It refuses with an error card if either sets `core.fsmonitor`, `core.sshCommand`, `core.hooksPath`, `diff.*.textconv`, `diff.*.command`, any `filter.*` driver, or any `include` or `includeIf`.
3. **Argv schema (G3).** `git_read` arguments are a zod schema with a per-subcommand flag allowlist limited to read-only subcommands. The schema rejects `-c`, `--config-env`, `--git-dir`, `--work-tree`, `--output`, `--ext-diff`, `--textconv`, and any `-` token in a revision position. Revisions follow `--end-of-options`. For `show <rev>:<path>` the path is checked against the secret deny list (ADR-117).
4. **Write denial (G4).** `write_file`, `edit_file`, and any write under `.git/**` are denied in every mode by a gate path rule (ADR-103). `.git/**` is also on the always-carded list for execution-sensitive paths.
5. **Commit (G5).** `git_write commit` (M3) runs with `--no-verify` and `core.hooksPath=/dev/null`. The card says "repo hooks are not run". Commit identity comes from app settings and is passed by the wrapper.
6. **No model-supplied config (G6).** The model never supplies `-c`, environment variables or config. The wrapper builds them.
7. **Tests.** (a) A fixture repo sets `core.fsmonitor` to touch a marker; a Plan-mode `git_read status` must not create it, or must be refused by G2. (b) The same for `diff.<driver>.textconv` on `diff`. (c) After an approved commit, `.git/hooks/pre-commit` must not run (marker absent). (d) `write_file` to `.git/config` is denied in Autonomous. (e) `git diff --output=x` and `-c` in argv are rejected by the schema. (f) The CI matrix asserts the git version and reruns (a) and (b).

## Consequences

- **Milestones.** M1 exit (Read-only agent) depends on this ADR: git tests (a), (b), (e) and (f) must be green on macOS and Ubuntu. Test (c) and test (d) are M3 (Git writes) gates. The ADR is Accepted when M1 exit passes.
- **Panel dependency.** The read-only Git panel and diff viewer (M1) use `git_read` only. The `git_write` cards are M3.
- **Plan-mode guarantee.** Together with ADR-104, the wrapper ensures a Plan-mode git read cannot run repo-controlled code through the flags checked here.
- **Residual risk: version drift.** The flags were checked only with git 2.39.5. Other git versions may treat `-c` keys or `--end-of-options` differently. Test (f) on the CI matrix is the guard.
- **Residual risk: check-then-run race.** G2 reads the config before the call. A process that edits `.git/config` between the read and the git invocation could bypass it. Owner or implementer should confirm whether the read happens under the same lock or whether a re-check is needed. Not addressed in the plan.
- **Residual risk: incomplete config surface.** G2 lists specific keys. Other git keys that run code or load files may exist. The list must be reviewed for each git upgrade.
- **Residual risk: disabled user config.** `GIT_CONFIG_GLOBAL=/dev/null` removes the user's own git settings (aliases, identity, credential helpers). Some read output may differ from the user's terminal.

### Open questions

- Q1 (owner, plan section 13.11): G1 thresholds are not part of this ADR, but the env allowlist contents are not listed in the plan. Working assumption: `PATH`, `HOME`, `LANG`, `LC_*` and `TERM` only; everything else dropped.
- Q2 (implementer): Should G2 run again immediately before each `git_write` in M3, or once per session? Working assumption: once per call.
- Q3 (owner): Is a `.gitattributes` file outside the repo root (for example a global attributes file) read by any path the wrapper uses? Working assumption: no, because `GIT_ATTR_NOSYSTEM=1` and `GIT_CONFIG_GLOBAL=/dev/null` stop the system and global sources.

## Alternatives considered

- **`-c` flags only, no config read.** Rejected: `-c` cannot neutralise `filter.*` drivers, which run from `.gitattributes`. The plan records this in G2.
- **Run git in a sandbox only.** Rejected for M1: the OS sandbox decision is deferred to M3 (ADR-119), and Plan mode must be safe before it lands.
- **Allow a git config allowlist from the repo.** Rejected: any repo-supplied setting is untrusted input in this threat model (R0.7, R1.4).
- **Let the model pass arbitrary git arguments with a deny list.** Rejected in favour of a closed zod schema per subcommand (G3). A deny list misses flags that git adds later.
- **Use libgit2 or a JavaScript git library.** Not evaluated in the plan. Rejected here because it would change the M1 scope and the test matrix; it could be revisited in a later ADR.

## Zachman WHY note

- **Business driver:** the read-only Git panel (M1) and later Git writes (M3) must not let a checked-out repository run its own code just because the user opened it.
- **Risk avoided:** repo-controlled git config (fsmonitor, hooks, textconv, filter drivers) executing during plan-mode reads or commits, which would break the Plan-mode guarantee.
- **Why now:** the M1 exit gate depends on it, and the same wrapper is needed before any git write in M3.
- **Trade-off:** user git settings (aliases, credential helpers) are hidden from the agent, so some output can differ from the user's terminal.
