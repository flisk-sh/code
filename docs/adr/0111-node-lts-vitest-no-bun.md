# ADR-111: Node LTS runtime, Vitest test runner, no Bun in the app

**Status:** Superseded (Bun is used as the app runtime and `bun test` as the test runner; Node.js is used only for `scripts/check-budget.mjs`)
**Date:** 2026-12-02

## Context

Flisk Code is a local coding agent that runs on the user's machine as a Node http server with a React web UI on 127.0.0.1 (plan sections 0 and 1, ADR-101). The plan limits dependencies tightly: at most 12 direct runtime deps, zero install scripts, zero native code markers, and no native modules such as node-pty or keychain bindings (plan section 1 and section 11). The plan's anti-goals list names Bun and a second test runner as things to avoid.

Two choices are open in the plan's stack. The runtime could be Node LTS or Bun, which would be faster to start and has a built-in test runner. The test runner could be Vitest or a second runner such as Bun test or Jest. Plan section 11 states the decision as "No Bun (ADR-111). Runtime is Node LTS." Plan section 7 states "Vitest only" with the rule that any other runner needs ADR-122. The M0 milestone row lists ADR-111 as a dependency, and M4 packages the app with Node SEA, the only named packaging method (milestone table, M4 row).

## Decision

- The app runtime is Node LTS. Bun is not used to run, bundle or package the app.
- The test runner is Vitest only. Vitest runs in CI from M0 day one. It covers the 60-case corpus, the hostile-origin suite, the Markdown and CSP tests, the approval tests and the git tests (plan sections 7 and 9).
- A second test runner requires a separate ADR (ADR-122 is the named slot). Adding one without it fails review.
- Packaging for M4 uses Node SEA (plan section 13 item 8). A Bun-based build would need its own ADR and is not planned.
- The repo may use Bun-free dev tooling only where Node LTS already runs it. No dev dependency may depend on Bun at runtime.

## Consequences

- Positive: one runtime to test, sandbox and package. Node SEA is the single packaging path for M4, and the native-code budget (rule 8) stays at zero.
- Positive: Vitest gives one runner for unit, jsdom and corpus tests, and matches the budget rules that count test files and lockfile closure.
- Cost: Node startup and install time are slower than Bun, and there is no built-in runner. These costs are accepted, since the app is not latency-bound at startup.
- Gate: ADR-111 moves to Accepted when CI is green on the M0 skeleton on macOS and Ubuntu (plan section 17, gate "CI green"). It is a dependency of the M0 exit gate (milestone table, M0 row).
- Residual risk: the pinned Node LTS major is not named in the plan. Open question: which LTS line is pinned and when it is bumped. Until the owner names it, CI may drift across LTS lines.
- Residual risk: Vitest and Node SEA versions must stay compatible. Open question: whether the M4 SEA build is tested on the same Node major as CI.
- Residual risk: a future contributor may add Bun for speed. The rule is enforced by review and the budget checks, not by a tool. Open question: whether the budget script should fail on a `bun` lockfile or `bunfig.toml`.

## Alternatives considered

- Bun as runtime and test runner. Rejected: it adds a second runtime to test and package, complicates Node SEA packaging for M4, and is listed as an anti-goal in plan section 0.
- Bun runtime with Node for packaging. Rejected: it runs two runtimes in one product, and the plan does not budget for that.
- Jest or Bun test as a second runner next to Vitest. Rejected: rule 14 allows one runner, and a second one needs ADR-122 with owner acceptance.
- Node built-in test runner (`node --test`). Not chosen by the plan. It would avoid a dev dependency, but the plan already fixes Vitest for jsdom and corpus tests, so changing it would reopen rule 14.

## Current deviation (2026-12-02)
The M0 skeleton runs on Bun (`bun test`, `Bun.serve`) because the local pnpm/Node shim was broken and CI uses `oven-sh/setup-bun`. This contradicts the Decision above. Before M0 exit, either migrate server and tests to Node LTS plus Vitest, or supersede this ADR and record Bun as the runtime. Tracked as an open item; the budget check allows one test runner either way.

## Implementation

Checked 2026-12-02 by reading the tree (no git run).

**Status: not implemented as decided. The tree runs on Bun, which this ADR rejects.** The "Current deviation" note above records this.

**What the tree does instead**
- Root `package.json`: `"test": "bun test"` and `"dev": "bun app/server/index.ts"`.
- Server: `app/server/index.ts` and `app/server/approval.ts` call `Bun.serve`.
- Tests: every test file imports `bun:test`. No Vitest config or dependency exists.
- CI: `.github/workflows/ci.yml` runs on ubuntu and macOS with `oven-sh/setup-bun@v2` and `bun test`.
- No Node LTS version is pinned anywhere in the tree.

**Not yet implemented**
- Node LTS runtime and Vitest runner (the Decision).
- Node SEA packaging (M4).
- The ADR-122 slot for a second runner: not created.
- A budget check that fails on a `bun` lockfile or `bunfig.toml`: not present.

**Blocking item:** owner chooses either to migrate the server and tests to Node LTS plus Vitest, or to supersede this ADR and record Bun as the runtime. The M0 exit depends on that choice.
