# ADR-105: Approval UI on a second loopback origin with its own secret

**Status:** Accepted
**Date:** 2026-12-02

## Context

The agent can request write and command actions (write_file, edit_file, run_command, from M2). Each carded call needs a human approval. If the approval UI shares the chat origin, the model's own rendered output and any injected page content run in the same origin as the approve control. Plan v0.3 treated the approval as a function call inside one origin; review items R0.1 and R1.0 (plan section 18) showed this is not a real boundary.

Plan v0.4 (section 6, "Approvals (ADR-105)") and section 7 define the fix:

- The approval UI is served from a second loopback origin, 127.0.0.1:<port2>, with its own per-launch secret.
- The secret reaches the approval page only through the launch URL fragment. The page reads it and clears it with history.replaceState. It is never in a cookie, model input or the chat origin.
- Cookies are not port-scoped, so the approval server ignores all cookies.
- Approve and deny are POST application/json with header X-Approval-Nonce and body {approvalId, payloadSha256, nonce}. Stale payloadSha256 is rejected. Approvals are single use. No Access-Control-Allow-Origin is sent, so cross-origin pages fail preflight. Form and text/plain posts are rejected.
- The approval page renders card text from the server record only, never from model Markdown.
- Minting is done only by the approval route. Approval ids are 128-bit, bound to SHA-256 of the canonical payload, single use, expiring after 10 minutes.
- The loop receives only approved or denied per call.

Gate purity (ADR-103) and taint rules T1-T5 (ADR-115) decide whether a call is auto, card or deny. ADR-105 decides who can turn a card into an approval.

## Decision

Approvals are minted only by the approval route on 127.0.0.1:<port2>, under the origin and secret rules above. The loop and the tool modules (packages/core loop and tools) must not import the minter. This is enforced by a dependency-cruiser rule and a static test (test d).

This is a code boundary inside one process, not a process boundary. The residual is accepted by the owner (plan section 13, item 4) and is recorded here.

## Consequences

- Positive: a page on another localhost port cannot approve a call. It gets no CORS grant and its preflight fails (test a). Replays and stale payloads are rejected (tests b, c). The served CSP is exact (test e).
- Positive: the approval path shares no origin, cookie or DOM with the chat, so model Markdown cannot script the approve control.
- Residual (code boundary): the minter is in the same process as the loop. Code that is compromised inside the process can reach it. Only the import rule and test (d) stop accidental or model-directed use; they do not stop a deliberate in-process attack.
- Residual (click): a human click is the only control. A user who approves a card they did not read, or a card whose server-rendered text omits a risk, approves it. Card text must show the argv, cwd and path exactly.
- Residual (same-user process): any process running as the same OS user can call the approval port if it reads the fragment or the process memory. This is shared with ADR-106 and ADR-119.
- Gate dependency: M2 exit requires approval tests (a) to (e) green, the injection suite with zero silent writes, and the 200-case undo test. Writes and run_command cannot ship without this ADR's tests. Owner acceptance of the code-boundary residual is required before the ADR moves from Proposed to Accepted.
- Open question: whether the minter should move to a separate OS process. The plan does not decide this. It is deferred to the M3 OS sandbox decision (ADR-119). Until then, the code boundary is the stated control.
- Open question: the exact value of port2 selection (fixed range or random per launch) is not specified in v0.4. The plan requires only that the origin differs and that the secret is per launch.

## Alternatives considered

- Approval inside the chat origin as a normal function result. Rejected: the model's rendered output and page content share the origin with the approve control. This is the R1.0 finding.
- Approval by a typed phrase in the chat. Rejected: the model can type the phrase and taint state would not change (rule T5 forbids a model-written "the user approved" from counting).
- Separate OS process for the approval UI and minter now. Deferred, not rejected. It is the stronger boundary, but it adds IPC and packaging work before M2, and the plan's M3 sandbox decision (ADR-119) is the natural place to choose it.
- Cookie-based approval on the second origin. Rejected: cookies are not port-scoped, so the approval server must ignore all cookies; a nonce header with a fragment secret is used instead.
- Permitting CORS for the approval origin. Rejected: any cross-origin page could then approve.

## Implementation

Checked 2026-12-02 by reading the tree (no git run).

**Implemented**
- Second origin with its own secret: `app/server/approval.ts` (`startApprovalServer`, `hostname: '127.0.0.1'`, separate port, per-launch `secret`).
- Only minter: `mint()` in `approval.ts`. 128-bit ids (`randomBytes(16)`), SHA-256 over canonical JSON, 10-minute TTL (`APPROVAL_TTL_MS`), single use.
- Routes: only `POST /approve` and `POST /deny`. Other methods get 405, other paths 404. Checks: exact Host, exact Origin, Fetch-Metadata, `application/json` (415 otherwise), nonce header and body nonce (timing-safe), 404 unknown, 410 expired, 409 replay, 409 stale payload. No CORS header is sent. Cookies are ignored.
- Static boundary (test d): `packages/core/src/minter.test.ts` (only `approval.ts` references the minter; `packages/core` never imports `app/`; negative fixture). This is a regex scanner. There is no dependency-cruiser config.
- Tests (pass): `app/server/approval.test.ts`. Mapping: (a) "a page on another localhost port cannot approve"; (b) "stale payloadSha256 is rejected"; (c) "replay of a decided id is rejected". Test (d) is in `minter.test.ts`.

**Not yet implemented**
- Test (e), the exact served CSP on the approval origin: no test in `approval.test.ts` checks the `content-security-policy` header. The header exists in `approval.ts`.
- The approval UI page: no page reads the fragment secret, calls `history.replaceState`, or renders card text from server records.
- Wiring: `packages/core/src/loop.ts` takes an injected `approve` callback. Nothing connects it to `startApprovalServer`.
- Cookie exchange (ADR-121 D3) exists as `cookieExchange` in `approval.ts`, but the chat server (`app/server/index.ts`) does not use it; it uses a bearer token.

**Blocking items:** approval UI, loop-to-approval wiring, test (e), owner acceptance of the code-boundary residual (plan section 13, item 4). M2 exit needs (a) to (e) green.
