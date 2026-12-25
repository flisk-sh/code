# ADR-139: run_command keeps HOME, USER and the ssh agent socket

**Status:** Accepted
**Date:** 2026-12-08
**Amends:** ADR-114 point 4 (the child env allowlist), and the env note in ADR-119 (HOME absent).

## Context

The owner typed `/pr-fast-lane` in a Flisk Code task and the skill could not work: `gh auth status` answered "You
are not logged into any GitHub hosts", `git fetch` failed with "could not read Username", and `git config --global
--list` said `fatal: $HOME not set`. The same commands work in the owner's terminal. The cause is the env allowlist
from ADR-114 point 4: only PATH, LANG, TERM and TMPDIR reach the child, so `git` cannot read `~/.gitconfig`,
`gh` cannot find `~/.config/gh` or its keyring entry, and `ssh` cannot read `~/.ssh/config` or ask the agent.

ADR-119 already records why this restriction buys nothing: removing HOME does not stop a child from resolving the
home folder through the OS user database, and an approved command that wants a secret can read the file directly.
The child is the same OS user with the same file rights. The allowlist only decides whether well-behaved tools can
find their own configuration.

## Decision

1. The child env allowlist grows to PATH, HOME, USER, LOGNAME, LANG, TERM, TMPDIR and SSH_AUTH_SOCK.
2. Nothing that carries a secret in a variable is passed: GH_TOKEN, GITHUB_TOKEN, provider keys and FLISK_* stay out,
   unchanged from ADR-106 and ADR-117.
3. Authentication is reached the way the person set it up: `gh` through its own config and keyring, git over SSH
   through `~/.ssh` and the agent, git over HTTPS through whatever credential helper the person configured.
4. The command still runs only from an approval card, still with `shell:false`, a fixed cwd and a process-group kill.
   The env change adds no way to run a program.

## Consequences

- Every skill that drives `gh`, `git` or `ssh` can work. Without this, such a skill is dead on arrival.
- Residual risk is the one ADR-119 owns and this ADR does not remove: an approved command can read same-user
  secrets and its output reaches model context. The card remains the control, and best-effort redaction the net.
- `git` can now see the person's global config inside a command. The Git panel keeps its own isolation
  (`GIT_CONFIG_GLOBAL=/dev/null`), so panel reads and writes do not change.
- Output from a command may now include the user and home path. Redaction already treats them as ordinary text,
  and the skill text already names the skill folder.

## Alternatives considered

- **Point GH_TOKEN into the env when the person is signed in to gh.** Rejected: it puts a credential in a variable the
  model controls the commands for, which ADR-106 and ADR-117 exist to avoid, and it does not help the git-over-SSH path.
- **Keep HOME out and tell the model to use `--config` flags.** Every skill would have to know this, and the flags do
  not cover `gh`, keyrings or ssh.
- **A sandbox that hides the home folder from commands.** That is the real fix, deferred to the M3 OS sandbox decision
  (ADR-119).
