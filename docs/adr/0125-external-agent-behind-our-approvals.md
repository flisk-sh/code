# ADR-125: The person's own Claude Code runs as the agent, behind Flisk Code's approvals

**Status:** Accepted
**Date:** 2026-12-06

## Context

"Claude (this computer)" was a chat-only provider through the local AI bridge. It could not read a file or run a command. The owner wants real coding with their own Claude Code sign-in. The bridge must not be widened: anyone holding its token could then run code. The login is defined as a connector (`flisk-sh/connectors`, `connectors/claude-local.json`).

## Decision

1. **The unmodified `claude` program is the agent.** It uses its own tools and loop, with the project as its working directory. Flisk Code starts it with `-p` and the prompt on stdin. It never reads Claude's credentials and never runs its sign-in. The provider id stays `claude-local`; the bridge client is removed.
2. **The connector defines the login, Code owns what runs.** Models, protocol, minimum version and the sign-in command come from a copy in `app/connectors/`, pinned by hash in a test. The command line, environment and tool list are in `packages/core/src/claude-code.ts`.
3. **Off by default, owner only.** The model picker always lists it, as off. The person turns it on by picking one of its models and confirming a card on the approval origin (ADR-105), as for Autopilot (ADR-126). The main page can only ask, and Autopilot does not answer that card. The choice is remembered in `~/.flisk-code/ai-login` (mode 0600) and is turned off in Settings, which needs no card. `--ai-login claude` at launch still turns it on (macOS app: `defaults write sh.flisk.code aiLogin claude`). The file tools of every provider refuse the data folder, but commands are not confined: an approved command, or any command in Autopilot, can write that file (or the macOS default) and Claude is then on from the next start, as can any other program running as you. Nothing in the design keeps a secret from such a command, so signing the file would not help. A saved model choice that is turned off fails the turn; it does not fall back to another model (ADR-120). A project that is or contains the home folder is refused.
4. **Every tool call is judged by a PreToolUse HTTP hook** on its own loopback listener, with a random token per run, an exact Host check and no Origin. Reads and searches inside the project are allowed. Edits, writes and commands wait for a card on the approval origin (ADR-105). The listener can ask, never approve. In Autopilot Code answers the card itself (ADR-126). No permission-skipping flag or mode is ever passed; `--permission-prompts none` makes anything Claude would ask about a refusal.
5. **Fail closed.** `--restricted --setting-sources ""`, strict MCP config, no slash commands, an environment allow-list (no `ANTHROPIC_*`), and deny rules for secret files. Claude Code drops invalid settings silently, so each turn first runs the same command line with a prompt the hook blocks. The run is killed if `init` shows another tool, an MCP server, another permission mode or a plugin that is not built in, or if a tool succeeds that the hook did not allow.
6. **Undo.** An approved Edit or Write is journaled before it is allowed (ADR-118) and closed from the output stream. No PostToolUse hook is registered: an approved command can see the run token, and such a hook would let it close entries early.
7. **Stop.** A run can be stopped (SIGTERM, then SIGKILL) and ends after 30 minutes. Stopping the server stops its runs.

## Consequences

- Residuals are in [known limits](../known-limits.md): approved commands, secret search, the token, the terms.
- A new vendor with this protocol is a connector file. Another protocol also needs an adapter here, with a per-call approval route; an agent that cannot ask per call must not be offered.
- The program changes quickly. The minimum version and the checks on `init` turn a change into a refusal, not into an unapproved action.

## Open (owner)

- **Anthropic's terms.** Not legal advice, and not settled: whether a local app driving `claude -p` for its own owner is ordinary use is not stated. Do not ship this to other users or to hosted code.flisk.si without written confirmation. The conditions for running Claude Code inside a product also say authentication methods must not be restricted; this decision strips `ANTHROPIC_*` from the environment, so an API key set there is not used. The transcript shows which sign-in is in use.

## Alternatives considered

- **Claude as a bare model behind Code's text tools.** Rejected: it makes the subscription a model backend for another harness, and is limited by the bridge.
- **Widen the bridge to allow tools.** Rejected: its token would then be enough to run code.
