# ADR-109: M5 approval and login model, recording live gaps

**Status:** Proposed
**Date:** 2026-12-02
**Decided further by:** ADR-170 (sign-in for the Flisk key: authorization code with PKCE)

## Context

Plan v0.4 (`docs/plans/code-plan-v0.4.md`) keeps sign-in out of the MVP. Section 12 says the MVP is paste-key only (ADR-106), with no sign-in screen, no device flow and no PKCE. Connectors and any sign-in move to M5, and section 14 and section 17 name ADR-108 (connectors deferred, no app-held connector tokens) and ADR-109 for that work.

ADR-024 was an earlier login decision. v0.2 and v0.3 withdrew it, so no current text may cite it. Section 16 says ADR-107 and section 14 cited the withdrawn ADR-024, and that they were rewritten to point at ADR-109 instead. ADR-109 therefore also records the gaps that remain in the live approval and login surface after that withdrawal (review item R4.12).

The row for ADR-109 in the section 17 table reads: "(M5) Approval and login model; records live gaps: GET pending, approve route". Status is "Proposed, not MVP". The gate is "Connectors and login owners sign off". The plan does not spell out the gaps further. The two named gaps are:

- A GET endpoint that lists pending approvals.
- The approve route that the approval UI calls.

Both sit on the second loopback origin defined in ADR-105. ADR-105 and the minter rule (only the approval route may mint) are the controls that these gaps touch.

## Decision

1. In MVP (M0 to M4) no sign-in, device flow or PKCE exists. The only credential is the paste-key (ADR-106). Nothing in this ADR changes M0 to M4.
2. The M5 login model is decided here as a proposal. Sign-in, if any, uses the provider's own flow. The app holds no connector token in MVP (ADR-108). Any M5 token is stored under the same 0600 and deny-list rules as ADR-106.
3. The live gaps are recorded as open. The GET pending listing and the approve route are not to be treated as complete. Before M5 they must satisfy the ADR-105 tests (a) to (e), and the approve route must keep the nonce POST and the minter-only-in-approval-route rule.
4. Nothing in M0 to M4 may depend on a GET pending or approve route that is not yet specified. If an earlier milestone needs one, that is a re-plan, not a silent addition.
5. ADR-024 must not be cited. References to login must point at ADR-109 or ADR-106.
6. Re-plan (recorded here, not silent). The chat origin serves `GET /api/approvals?task=<id>` from `app/server/routes-agent.ts`, mounted in `app/server/index.ts` behind `guard()`. The agent end-to-end test (`app/server/agent-e2e.test.ts`) polls it to find an approval card. This is the earlier-milestone dependency that Decision 4 requires to be a re-plan. Its spec:
   - Origin: chat (the guarded `127.0.0.1` server), never the approval origin. The approval origin keeps only `POST /approve` and `POST /deny`.
   - Method: GET only. POST returns 405. Other methods return 405.
   - Query: `task` is required. An unknown task returns 404.
   - Row fields, exactly: `id`, `tool`, `args`, `payloadSha256`, `expiresAt`, `status`. `status` is read from the approval port, and the listing never changes approval state.
   - The rows expose the arguments, so the Residual risk 1 check (ADR-105 origin split and ADR-121 cookie exchange) applies to this route. Its tests are pinned in `app/server/routes-agent.test.ts`.
   - The `docs/plans/code-plan-v0.4.md` plan has no matching entry yet. That plan update is still owed and is not made by this ADR.

## Consequences

- Gate: this ADR can be Accepted only when the connectors and login owners sign off (section 17 gate). It is not a milestone gate for M0 to M4.
- M5 depends on it, together with ADR-108 (M5 gate) and ADR-112 (skills, M5 decision). Section 4 does not list ADR-109 in any milestone row, so it is not an exit condition for M1 to M4.
- Residual risk 1: the GET pending listing could expose approval payloads (command argv, cwd, paths) to a same-user process that can reach the loopback origin. Mitigation is the ADR-105 origin split and the cookie exchange in ADR-121. Not yet tested.
- Residual risk 2: the approve route is a state-changing endpoint. A missing or weak nonce would allow replay. ADR-105 test (c) covers replay, but only once that test exists.
- Residual risk 3: with ADR-024 withdrawn, nothing in the record states why the earlier login design was dropped. A later reader could reintroduce it.
- Open question: what exactly the "live gaps" are beyond the two named endpoints. The plan does not list them. Owner and connectors owner to enumerate before M5 planning.
- Open question: whether M5 sign-in uses the provider's device flow or PKCE. Not decided.
- Open question: token storage for M5 connectors. Keychain is excluded by section 11 (no native modules), so the choice is the same file-based model as ADR-106 unless an ADR says otherwise.

## Alternatives considered

- **Keep ADR-024 and fix it.** Rejected. It was withdrawn in v0.2 and v0.3, and reviving a withdrawn number hides its history.
- **Ship sign-in in MVP.** Rejected. The plan has no device flow or PKCE, and section 3 cuts sign-in to M5 to keep the MVP to paste-key.
- **Let the approval UI hold a long-lived token instead of the minter.** Rejected. It would break the minter-only-in-approval-route rule and the ADR-105 origin split.
- **Use an OS keychain for M5 tokens.** Rejected for now. Section 11 forbids native modules. Revisit only with a separate ADR.
- **Drop the GET pending listing.** Not decided. It may be needed for the UI to show pending cards after reload. Listed as an open question for the M5 gate.

## Implementation

Checked 2026-12-02 by reading the tree (no git run).

**Status: not yet implemented (M5). The live gaps are present in code.**

**Live gaps in the approval surface**
- The approve route exists: `POST /approve` and `POST /deny` in `app/server/approval.ts`, with the nonce and origin checks of ADR-105.
- GET pending listing: `approval.ts` has no GET route, and `status(id)` is an internal function there. The GET listing that does exist is on the chat origin, in `app/server/routes-agent.ts`, under the Decision 6 re-plan spec. Any other path on the approval origin returns 404.
- Test (c), replay, covers the approve route (`app/server/approval.test.ts`). The ADR-105 tests (a) to (e) are not all green (test e is missing).

**Not implemented (M5)**
- No sign-in, device flow, PKCE or sign-in screen. Nothing in M0 to M4 depends on them, which matches Decision 1.
- No M5 token storage.
- ADR-024 is not cited anywhere in `packages/` or `app/`.

**Blocking items:** connectors and login owners sign-off (section 17 gate). The gap list is still open (the plan does not enumerate it). The GET pending decision is open: keep it, or drop it.
