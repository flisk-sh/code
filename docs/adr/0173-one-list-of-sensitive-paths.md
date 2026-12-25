# ADR-173: One list says which paths are secret, and which run code or guard access

**Status:** Accepted by the owner
**Date:** 2026-12-25
**Extends:** ADR-117 (secret paths), ADR-114 (run_command), ADR-158 (Factory, point 7)

## Context

Four places keep their own list: `isSecretPath`, `isProtectedPath` and `isExecSensitive` in core, and `PROTECTED` in Factory. They disagree. `credentials.json`, `secrets.yml`, `terraform.tfstate`, `.envrc` and `kubeconfig` can be read without a card (#293). `isExecSensitive` is not used in the write path (#307). Checked on 2026-12-25 with `needsPerson`: Factory holds dependency, `.env` and CI files since #602, but still merges changes to `vitest.config.ts`, `pytest.ini`, `src/rbac.ts`, `src/oauth.ts` and `db/schema.sql` without a click, and holds the harmless `src/author.ts` (#282, #340, #342).

## Decision

1. One module in core sorts a path into: **secret**, **runs code or steers an agent** (hooks, CI of any provider, editor tasks, agent instructions), **decides what the checks check** (test, coverage, lint configuration), **guards access** (auth, permissions, crypto, sessions, schema, migrations), **dependency**, or none. Whole path words are matched, not the start of a name.
2. Secret: file tools, search, skills, the Git panel, the commit draft and read-only commands without a card all refuse it. Links are resolved first, so a link to a secret is a secret (#305, #306).
3. Runs code or steers an agent: file tools refuse to write it in every mode, as `.github` and `.claude` are today. `AGENTS.md`, `CLAUDE.md` and ordinary build files such as `package.json` stay writable outside Factory, because people ask for those edits every day.
4. Factory needs a click for every class except none.
5. A project can add globs in `.flisk/protected`. The file can only add. It is itself protected, and the grant card says how many globs it adds.
6. `redact()` learns the missing token shapes (#294), and `web_fetch` allows only public unicast addresses instead of denying a list (#301).
7. `validateCommand` is described as what it is: it stops obvious mistakes and is not a sandbox. The programs in #295 that run other programs through a flag are refused where that is one simple check. The approval card stays the control.

## Alternatives considered

- **An allow list of commands for Autopilot.** It contradicts ADR-148, and a list that fits every project does not exist.
- **Read CODEOWNERS.** Useful, but its owners differ per repository. `.flisk/protected` says the same with less code.

## Consequences

- Some reads that work today are refused, for example a project's own `credentials.json`. The refusal says why.
- Factory asks more often about security code and less often about files that only sound like it.
