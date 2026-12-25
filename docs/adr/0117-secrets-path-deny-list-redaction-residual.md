# ADR-117: Secrets: path deny list, best-effort redaction, accepted residual

**Status:** Accepted
**Date:** 2026-12-02

## Context

Flisk Code reads a user's repository and runs tools on it. Repositories and home directories hold credentials: `.env` files, cloud and GitHub CLI config, `.npmrc` tokens, SSH keys. The model also sees every tool result, so a secret that a read tool returns ends up in model context, the transcript and the decision log. Review item R0.12 (secrets in ordinary files) and R4.16 (data-flow disclosure missing, secret scan dropped) showed that v0.3 had no defined secret control.

Plan v0.4 (section 6, "Secret handling") answers this with three parts: a path deny list, best-effort redaction and a stated residual. The plan does not claim that these parts are a complete control. The paste-key itself is covered by ADR-106.

## Decision

- **Path deny list, enforced by the gate.** Read tools (R class, ADR-103), `git_read` (ADR-116, `show <rev>:<path>`) and `search` / `list_dir` results refuse these paths: `.ssh`, `.aws`, `.config/gh`, `.npmrc`, `.netrc`, `.env`, keychain paths, and the app data dir (paste-key, journal, task JSON, decision log).
- **Best-effort redaction of results.** Before a tool result enters model context or the transcript, the app masks known key shapes (`fi-`, `ghp_`, `github_pat_`, `AKIA`, PEM blocks) and the exact stored paste-key value.
- **Redaction is not a control.** It is documented as best-effort. No claim of completeness is made in the UI, the README or the first-run disclosure.
- **Residual accepted by the owner.** A secret in a file outside the deny list, or in a shape the filter does not match, can reach model context. Approved `run_command` children are outside this ADR and are covered by ADR-119.
- **Gate.** This ADR is Accepted only when the owner signs off on the residual. The M1 deny-list tests and redaction tests must pass as part of the M1 exit.

## Consequences

- Milestone dependency: M1 (read-only agent) depends on this ADR. Its exit requires the deny list in the R tools and in `git_read`, and the M1 dogfood ("no secret in transcripts" over 3 days on 2 repos) is the practical check.
- M0 gate G3 (key never in logs, responses or UI) covers the paste-key; this ADR covers the wider secret set in tool results.
- Residual risk 1: redaction misses a key in an unknown shape. The residual is stated here and in ADR-106.
- Residual risk 2: a secret in an allowed file (for example a token pasted into a source file or a README) is returned to the model. The deny list is by path, so it cannot see it.
- Residual risk 3: `run_command` (M2, ADR-114) can read `~/.ssh`, `~/.config/gh` and `~/.npmrc` directly, because the deny list does not apply to child processes. This is tracked in ADR-119 and stays until the M3 OS sandbox decision.
- Data-flow disclosure: the M1 first-run disclosure (ADR-120) must say that file content, including unredacted secrets in allowed files, is sent to the model provider.
- Open question: whether the deny list also covers `web_fetch` results and `.git/config` content. The plan does not say. Owner to decide before M1 exit.
- Open question: the "no-send mode" that would keep file content local is deferred (R4.16). Nothing in MVP depends on it.
- Open question: the list of key shapes will need review as providers change their formats. No owner is named in v0.4.

## Alternatives considered

- **Full secret scanning (entropy and pattern scan of every file before reading).** Rejected for MVP. It is costly on large repos, produces false positives that block normal work, and still cannot promise completeness, so the plan keeps it out of the claim.
- **Block all reads of files that look like secrets by content.** Rejected for the same reasons as above. The path rule is cheap, predictable and testable.
- **No deny list; rely on the user's own `.gitignore`.** Rejected. `.gitignore` does not stop the agent reading `~/.ssh` or `~/.config/gh`, which are outside the repo.
- **Claim the control is complete and block the feature on that.** Rejected. The plan states the residual so the owner accepts it knowingly (R0.12 resolution).

## Zachman WHY note

- **Business driver:** users trust the agent with their repositories and home directories; a secret read into model context is a data-flow disclosure the product cannot take back.
- **Risk avoided:** credentials in `.env`, cloud and GitHub CLI config, `.npmrc`, SSH keys and the app's own paste-key reaching the provider, the transcript or the decision log.
- **Why now:** M1 (read-only agent) is the first milestone that reads files, so the deny list and redaction must exist at M1 exit.
- **Honest claim:** the control is best-effort, not complete. The owner signs off on the residual, and no UI or README says otherwise.
