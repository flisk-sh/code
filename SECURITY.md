# Security policy

Flisk Code is a local coding agent. It runs a web app on `127.0.0.1`, reads a user's repository, and can write files and run commands after the user approves them. Security reports matter, and we ask that you handle them privately.

## Reporting a vulnerability

**Do not open a public GitHub issue, pull request or discussion for a security problem.**

Report it through the private channel below:

- Private channel: [Report a vulnerability](https://github.com/flisk-sh/code/security/advisories/new) on this repository's Security tab. Only you and the maintainers can read it.
- If that page does not open for you, open an issue that says only that you have a security report, with no details, and a maintainer will give you a private place for it.
- Expected first response: there is no fixed time yet. One maintainer reads the reports.

When you report, include:

1. What you found, and which part of the app it affects (server, approval UI, path checks, redaction, command runner, git helper, key file, launcher).
2. Steps to reproduce, with the smallest input that triggers the issue.
3. The version or commit you tested, your OS and the Bun version.
4. The impact you expect, and whether you have already shared the details with anyone else.

Do not include a real paste-key, a real provider token or private repository content in the report. Use a test key or a redacted placeholder.

We will acknowledge the report, confirm whether we can reproduce it, and agree a disclosure date with you before anything is made public.

## Supported versions

| Version | Supported |
|---|---|
| `main` branch | Yes, security fixes land here |
| The [latest release](https://github.com/flisk-sh/code/releases/latest) of the Mac app | Fixes come with the next release |
| Older releases | No |

## In scope

- The loopback server: Host and Origin checks, DNS rebinding, cross-origin requests, cookie exchange, and the launch token.
- The approval flow: a way to make a write or a command run without a card the user saw, or to change the card text so the user approves something other than what runs.
- The path containment and secret-path deny list (ADR-117): a way for an agent tool to read or write a path it should not reach, including through symlinks.
- Redaction of known key shapes and the stored paste-key in tool results, logs and the UI.
- The paste-key file: a way for the key to appear in a response, a log line, a URL, the UI or model context, or a way for the app to write it with permissions wider than 0600.
- The undo journal and decision log: a way for the app to skip writing a log line for a carded decision, or to undo a write that was not journaled.
- The web fetch guard: DNS pinning and deny ranges (ADR-113).
- The git helper: a way for repository config to run code through the git wrapper (ADR-116).
- The launcher and the doctor command, when they can be made to leak the key or to bind a non-loopback address.

## Out of scope

- Any process running as the same OS user that reads the 0600 key file or the app data directory. This exposure is accepted and recorded in ADR-106.
- Secrets reached through an approved `run_command` (for example `cat ~/.npmrc`) and writes to the app data directory by an approved command. These are accepted residuals in ADR-119 until the sandbox decision is recorded.
- Secrets reached through an approved command of Claude (this computer), which runs with your home folder (ADR-125, off by default). A way to run one without an approved card is in scope.
- Secrets in files that the path deny list does not cover, such as a token pasted into a source file or README, or a key shape that redaction does not match (ADR-117, residuals 1 and 2).
- Output quality, model mistakes and prompt-injection results that a user approved after reading the card. Report them as ordinary bugs unless the approval card itself misstated the action.
- Vulnerabilities in the upstream provider (flisk-inference), in Bun, or in the operating system.
- Denial of service that needs local access and only slows the local app.
- Findings from automated scanners with no working proof of impact.

## Known residual risks

These are known and accepted in the design. A report that only restates one of them without a new bypass is out of scope, but a new way to exceed one is in scope.

- Secrets outside the deny list can reach model context, and redaction is best-effort, not a control. See `docs/adr/0117-secrets-path-deny-list-redaction-residual.md`.
- Approved `run_command` children can reach same-user secrets and the app data directory until an OS sandbox is chosen or the residual is accepted in writing. See `docs/adr/0119-run-command-residual-same-user-secrets.md`.

The owner must sign off on both residuals before the related ADRs move from Proposed to Accepted. This policy does not state that they are closed.

## Safe harbor

We will not pursue action against good-faith research that follows this policy, stays on your own machine or test accounts, avoids reading data that is not yours, and gives us a reasonable time to fix the issue before disclosure.
