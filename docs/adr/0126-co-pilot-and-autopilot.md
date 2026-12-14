# ADR-126: Two modes, Co-pilot and Autopilot; Plan mode is removed

**Status:** Accepted for the owner's local app
**Date:** 2026-12-06
**Supersedes:** ADR-104 (Plan mode). Overrides ADR-115's recommendation of no auto writes. Narrows ADR-105 for calls made in Autopilot.

## Context

The owner asked for no Plan mode, and for the toggle to offer two ways to work: asking before each action, or not asking. ADR-105 keeps approvals off the main origin because that page renders model output. A toggle on that page alone would let the page grant itself every approval.

## Decision

1. **Co-pilot** (`ask`, the default) shows a card for every change and command. **Autopilot** (`autopilot`) does not. Plan mode, its read-only tool list and its Claude arguments are gone. A client that still sends `plan` gets `ask`.
2. **Autopilot is Code answering its own approval step with allow**, for every provider. The mode is not an input to the gate, the loop, the executor or the Claude adapter, so refusals cannot differ between the modes. The `claude` command line and the PreToolUse hook are the same in both; no permission-skipping flag or mode of any vendor is used.
3. **Still in force:** project path confinement for file tools, secret path refusals, refused writes to `.git`, `.github`, `.claude` and `.mcp.json` (the built-in tools now refuse the last two as well, in both modes), argument checks, the undo journal and Stop. Each call allowed this way is written to the decision log with `auto: true`; if that entry cannot be written, the call does not run.
4. **`web_fetch` still asks** (ADR-113). It is neither a change to the project nor a command.
5. **One confirmation per launch, on the approval origin.** The main origin can only ask (`POST /api/autopilot`), which creates one card there. Until it is approved the server answers `403 autopilot-not-confirmed` to any request that sets or sends `autopilot`. The approval lives in memory only.
6. **(Amended by ADR-161: confirmation and task modes are now saved.)** **Never the default, never saved.** A new task starts in Co-pilot. A restart forgets the confirmation and every mode. A newly loaded page puts every task back in Co-pilot, a running one included: it goes on and asks before its next change.
7. **Switching back is immediate.** `POST /api/tasks/:id/mode` is read live, so the next call of a running turn shows a card.
8. **Reaching the confirmation.** In the macOS app the approvals page shows as a card in a separate native view at the bottom centre of the window; the page can ask for it (also Shift-Command-A) but never learns the link and has no say in where it is drawn. In a browser it is the `approvals:` link in the terminal.

## Consequences

- After the confirmation, the main page can switch any task to Autopilot until the restart. A script running in that page could then run commands. The confirmation protects the launch, not each task.
- Taint (ADR-115) no longer stands between injected text and a write in Autopilot.
- The residuals are in [known limits](../known-limits.md).
- The copy of the connector file in `app/connectors/` still says Claude asks before every change and command. That is true of Co-pilot only; the wording belongs to `flisk-sh/connectors`.

## Alternatives considered

- **Pass the vendor's skip-permissions mode to `claude`.** Rejected: it removes the enforcement point, and the refusals and journal with it.
- **A confirmation dialog on the main page.** Rejected: the page could answer it (ADR-105).
- **Confirm every time a task is switched.** Rejected: the owner wants a toggle.
