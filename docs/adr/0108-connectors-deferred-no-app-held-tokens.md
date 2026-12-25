# ADR-108: Connectors deferred to M5; no app-held connector tokens in MVP

**Status:** Accepted
**Date:** 2026-12-02

## Context

Flisk Code (plan v0.4) is a local web app and CLI bound to 127.0.0.1 (ADR-101). Its MVP covers an agent loop with read, write, carded `run_command`, git helpers and paste-key auth only (plan sections 3 and 12). Section 3 lists "Connectors and gateway" as out of MVP and points to ADR-108 for M5.

Connectors would let the agent call third-party services, which means the app would hold service credentials (OAuth tokens or API keys) for those services. Plan section 6 and section 7 already treat the app data dir as a secret location, and ADR-106 accepts that a same-user process can read a 0600 file. Adding connector tokens would add a second and wider credential store on that same exposure, with no M0 to M4 gate that tests it.

Plan section 2 reserves "Workspace 3" for a future connectors area and says it needs its own ADR. It states that there are no connectors, broker, git or tokens folders in the MVP tree.

Plan section 12 says connectors and any sign-in come in M5, with ADR-108 (connector tokens) and ADR-109 (approval and login model) as the two parts.

The v0.3 ADR-108 is replaced by the section 17 row in v0.4 (section 17 closing note), so this ADR is the only record of the connector deferral.

## Decision

- MVP ships no connectors, no gateway, and no broker code. No folder for them exists in the tree.
- The app holds no connector tokens in MVP. Model credentials remain the single paste-key (ADR-106). Git and gh run only as carded `run_command` or the git wrapper (ADR-116, ADR-114), and the app never reads gh tokens (plan section 11).
- Connectors are a M5 deliverable. Before any connector code lands, a follow-up ADR must define where connector tokens are stored, who can read them, and how they are excluded from the deny list, redaction and model context.
- Connector sign-in and the approval and login model are split into ADR-109 and are not part of this ADR.
- Any connector that is added must go through the approval route and the R-tool or W-tool gate (ADR-103); no connector call bypasses the gate.

## Consequences

- MVP has a single credential surface (the 0600 paste-key file, ADR-106), which keeps the G3 gate (key never in logs, responses or UI) testable at M0.
- Users who need third-party tools in M1 to M4 must use carded `run_command` instead. This is a product gap, recorded in the ZCode parity table (section 14) as deferred.
- Residual risk: when M5 adds connector tokens, a same-user process can read them the same way it reads the paste-key (ADR-106). The M5 ADR must state that residual or propose a stronger store.
- Residual risk: `run_command` can reach same-user secrets until the OS sandbox decision (ADR-119). Any connector token file placed in the app data dir inherits that residual.
- Gate: this ADR is accepted at the M5 gate. No milestone in M0 to M4 depends on it, so it does not block M0 exit or the G1 to G4 gates.
- Dependency: ADR-109 (login model) and ADR-112 (skills, also M5) should be decided together with it. ADR-112 is also deferred.

## Alternatives considered

- Ship connectors in M1 with tokens in the app data dir. Rejected: it adds a second secret store before the redaction and deny-list tests (G3, section 6) exist for it, and it widens the ADR-119 residual.
- Store connector tokens in the OS keychain. Rejected for MVP: plan section 11 forbids native modules, and ADR-106 already rejected a keychain for the paste-key.
- Proxy connectors through flisk-inference so the app holds no tokens. Not chosen for MVP: it depends on the owner's billing and hosted-vs-BYO decision (section 13, item 5) and on flisk-inference endpoints that do not exist yet.
- Drop connectors entirely. Not chosen: the plan keeps them as a named M5 item, so this ADR defers them rather than dropping them.

## Open questions

- Owner (section 13): is a flisk-inference-side connector proxy in scope for M5, or do connectors hold tokens in the app? This decides the M5 storage model.
- The plan refers to an "M5" milestone in sections 3, 12 and 14, but section 4 lists only M0 to M4. The M5 scope, exit gate and week count are undefined and need to be added before this ADR can be accepted.
- The exact M5 gate condition is not written in the plan; the status column says only "M5 gate". The gate must name the tests that prove no connector token reaches the UI, logs or model context.

## Implementation

Checked 2026-12-02 by reading the tree (no git run).

**Status: not yet implemented, by design (deferred to M5).**
- Verified absent: no connector, gateway or broker code, and no connectors folder in the tree. `app/server/index.ts` holds only the paste-key path. `packages/core` holds no connector tokens.
- The MVP holds one credential (the paste-key, ADR-106), so this ADR's "no app-held connector tokens" rule holds today.

**Blocking items (for M5)**
- The plan lists only M0 to M4 in section 4. The M5 scope, exit gate and week count are undefined.
- A follow-up ADR must define connector token storage before any connector code is written.
- Owner decision: a flisk-inference-side connector proxy, or tokens held by the app (plan section 13, item 5).
