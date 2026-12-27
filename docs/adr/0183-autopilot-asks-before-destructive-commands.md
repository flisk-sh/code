# ADR-183: Autopilot asks before a short list of destructive commands

**Status:** Accepted by the owner
**Date:** 2026-12-27
**Amends:** ADR-148 (Autopilot allows every call)

## Context

ADR-148 let Autopilot answer every call, because constant cards made it useless. That includes `rm -rf`, a force push and `terraform destroy`: one wrong call from the model, or one instruction hidden in a file, and work or production is gone without a pause (#296). The owner chose on 2026-12-27: a short list asks, everything else still runs without asking.

## Decision

1. In Autopilot these commands bring the ordinary approval card. The list is in `packages/core/src/destructive.ts`:
   - **Deleting folders:** `rm` with `-r`, `find -delete`, and `find -exec` or `xargs` with such an `rm`. Not when every target is a folder a build makes again (`node_modules`, `dist`, `build`, caches) or lies inside `/tmp`.
   - **Git:** a force push (`--force`, `--force-with-lease`, `-f`, `--mirror`, `+branch`), `git reset --hard`, and `git clean -f`.
   - **Infrastructure and hosted services:** `destroy` of terraform, tofu, terragrunt and pulumi; `delete` of kubectl, oc, gcloud, az, wrangler, doctl and fly; `helm uninstall`; `aws s3 rm --recursive`, `aws s3 rb` and the `delete-` and `terminate-` calls of aws; deleting a GitHub repository.
   - **Databases and disks:** dropping or truncating a table or database on the command line, `dropdb`, `mkfs`, `diskutil erase` and `dd` onto a device.
2. The line is read as a shell reads it: after `cd x &&`, behind `sudo`, `env`, `xargs` or `ssh`, inside `bash -c` and `$(...)`. Quoted text, a commit message and a here-document written to a file are text and do not ask. A line nested too deep to read asks.
3. The card says why it asks. "Allow this exact command for this task" works as in Co-pilot (ADR-132). A card nobody answers expires, nothing runs, and the task waits (ADR-167).
4. A project adds commands in `.flisk/ask`: how the command starts, one a line, `#` for a comment. It can only add. The file tools do not write there (ADR-173).
5. The card that turns Autopilot on names examples of what runs unasked and of what still asks.
6. Unchanged: Co-pilot asks for every command, and Claude's WebFetch and WebSearch still ask. A Factory run has its own grant and refusals (ADR-158); this list does not apply there.

## Alternatives considered

- **Ask for more:** deleting a remote branch, `git checkout -- .`, `docker run -v /:/h`, publishing a package, writes outside the project. Each is common or cannot be told from the command line, and cards that come often get approved unread. A project that wants them uses `.flisk/ask`.
- **An allow list.** Rejected in ADR-173: no list fits every project.
- **Refuse instead of ask.** The person often does want the force push.

## Consequences

- This is a seat belt against a slip, not a sandbox. A script, a git alias, a here-document piped into a shell, a program that deletes by itself or a line built to hide its command runs without a card (docs/known-limits.md).
- An unattended task (Babysit, a routine) in Autopilot stops at such a command until someone answers.
