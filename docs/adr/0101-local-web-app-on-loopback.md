# ADR-101: Local web app and CLI on 127.0.0.1, no Electron or Tauri

**Status:** Accepted
**Date:** 2026-12-02

## Context

flisk-sh/code is a lean local coding agent: a task sidebar, a transcript, read tools, a read-only Git panel, a Goal panel and a composer. It runs on the user's own machine and works on repos the user owns. Plan v0.4 (`docs/plans/code-plan-v0.4.md`, section 2) fixes the shape as two workspaces: `packages/core` (loop, gate, tools, journal, provider) and `app/` (CLI, server, approval page, React UI). The app is started from a CLI (`bin/flisk-code.ts`), which binds a chat server on `127.0.0.1:<port>`, a separate approval server on `127.0.0.1:<port2>`, and opens the browser.

A desktop shell (Electron or Tauri) was the obvious alternative for a coding tool. Section 0 lists "exact-pinned Electron" as an anti-goal, and section 3 places "Electron or Tauri" outside MVP. Section 1 budgets dependencies and install size, and section 6 and section 7 depend on controlling the HTTP surface directly (Host and Origin checks, cookie exchange, a second origin for approvals, a fixed CSP). Those controls are the security baseline for M0 (ADR-121, ADR-105).

## Decision

For M0 through M4, the product is a local web app served from Node over loopback, started by a CLI:

- The server binds only to `127.0.0.1`. The canonical host name is `127.0.0.1` or `localhost`, one per launch.
- Two loopback origins are used: the chat origin and the approval origin (ADR-105). Each has its own launch secret.
- The UI is a React (Vite) bundle served by the same Node process. No Electron, no Tauri, no native module, no PTY.
- Distribution is a Node SEA binary (ADR-110, M4). A desktop shell is not built.

## Consequences

- The security baseline in section 7 is implementable in one place: Host, Origin, and cookie checks (ADR-121) run in the Node server, and the hostile-origin suite runs in CI on both OS jobs.
- Install size and dependency count stay inside the budget in `budget/budget.json` (ADR-102). A shell would add a second runtime and a large dependency tree.
- Two engineers can ship M0 to M4 in 16 weeks without learning a shell's packaging and update model. Auto-update is out of MVP (section 3).
- Dependency on the browser: the UI runs in the user's browser, so tab-close and sleep behavior are the browser's. Long runs depend on the CLI process staying alive.
- Residual risk: any same-user process can connect to the loopback ports. The Host and Origin checks stop browser-driven attacks (DNS rebinding and cross-origin pages), not local processes. The same-user key exposure is accepted in ADR-106.
- Residual risk: DNS rebinding is handled by D1 and D2 and by the rebinding test (section 7, ADR-121), not by the network layer. A regression there is a security regression.
- Gate: G2 (hostile-origin suite green, section 7) is the condition for this ADR to be accepted. It is checked at M0 exit (section 4). The owner must also accept the decision (section 17).
- Dependent milestones: M0 (server skeleton, G2), M1 (Markdown rendering rules in section 7 also live in the app, see Open questions), M4 (Node SEA packaging, ADR-110, owner items 2 and 8 in section 13).
- If a desktop shell is later wanted, it is a new ADR. It would need its own review of the approval boundary, because the chat and approval origins would have to be re-derived from the shell's scheme.

## Alternatives considered

- **Electron.** Rejected for MVP. It brings a pinned Chromium runtime, native-module rebuilds and a larger update surface. It is also listed as an anti-goal (section 0).
- **Tauri.** Rejected for MVP. It needs a Rust toolchain and a second language in the build. Its custom-scheme origin model would replace the loopback Host and Origin checks, which are already specified and tested.
- **Terminal-only UI.** Rejected. The Goal panel, the diff viewer and the approval cards need rich layout. The user-facing scope in section 0 needs a visual UI.
- **Hosted web app.** Rejected. The agent reads and writes local files and runs commands, and the plan explicitly drops remote dev (section 14). Hosting would move the file access off the user's machine.

## Open questions

- **Markdown rule label.** Section 7 labels the Markdown rules (react-markdown, no rehype-raw, image override) as "ADR-101", but ADR-101 in the table is this loopback decision. The Markdown rules have no ADR of their own in section 17. Owner to decide whether they move to a new ADR or stay in section 7. This draft does not decide it.
- **Approval origin on Windows.** Windows is deferred (section 3). Loopback origin behavior on Windows is not tested and is not covered by this decision.
- **Desktop wrapper after M4.** Not decided. Would need a new ADR and an owner decision.

## Implementation

Checked 2026-12-02 by reading the tree (no git run).

**Implemented**
- Loopback-only bind: `app/server/index.ts` (`hostname: '127.0.0.1'`) and `app/server/approval.ts` (`startApprovalServer`, `hostname: '127.0.0.1'`).
- Host and Origin checks: `app/server/guard.ts`, and `checkHost` / `checkOrigin` in `app/server/approval.ts`.
- No Electron, Tauri, native module or PTY in the tree.
- Tests: `app/server/guard.test.ts`, `app/server/hostile.test.ts` (passes), `app/server/approval.test.ts`.

**Partial**
- Corrected 2026-12-25: `bin/flisk-code.ts` starts the chat and approval servers together and opens the browser, and the React UI is a pre-built bundle (ADR-123). The runtime is Bun (ADR-181).

**Not yet implemented**
- Node SEA packaging (M4, see ADR-110).

**Blocking item:** none.
