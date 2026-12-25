# ADR-120: Egress and model routing: no silent fallback, first-run disclosure, backend header

**Status:** Accepted
**Date:** 2026-12-02

## Context

Flisk Code sends the user's prompts, file excerpts and tool results to the flisk-inference gateway. Review of flisk-sh/flisk-inference at main 0c07b84 (code reading, not tests) showed three facts in plan v0.4, section 5:

- `/v1/messages` is served by Workers AI (Mistral Small 3.1 24B). `agentUpstream` falls back to OpenRouter on any exception, not only on quota, and resends the full prompt to third-party models.
- The fallback is silent. The client cannot tell which backend answered, because no response header names it. PR6 (ask I6) adds that header; until it lands, detection is impossible.
- `OPENROUTER_API_KEY` and `OPENAI_API_KEY` are global environment values, not per key. Unsetting them changes behaviour for every user and for chat, not only for Flisk keys.

Review items R0.11 (data egress to third-party routers), R1.12 (egress and routing not disclosed), R3.3 (silent OpenRouter fallback) and R4.5 (silent model change) all point at this gap. Section 13 item 9 leaves the global unsetting to the flisk-inference operator.

## Decision

1. The Flisk Code client assumes no fallback. Code that depends on fallback behaviour is not written.
2. The gateway must stop falling back to third-party routers for Flisk keys. The intended config is to unset `OPENROUTER_API_KEY` and `OPENAI_API_KEY`. This is an operator action, not a code change in this repo.
3. `/v1/messages` must return a response header that names the actual backend (`workers-ai` or `openrouter`). This is PR6. The client reads it and shows the backend in the UI and in the decision log (ADR-118).
4. Before the first run, the app shows a disclosure: prompts, file excerpts and tool results are sent to the Flisk inference gateway, and the model is served by Workers AI. The disclosure names OpenRouter only if fallback is still possible. It is shown again when the model or backend changes.
5. Until PR6 is live, the client treats an unknown backend as "not verified" and says so in the UI.

## Consequences

- Residual risk: the fallback is removed only for the gateway configuration the operator sets. If `OPENROUTER_API_KEY` stays set, the code-level decision is not enforced. The gate is the operator config check, not this ADR alone.
- Residual risk: unsetting the global keys also disables the OpenRouter and OpenAI paths for chat users. Owner must accept that cost.
- Residual risk: a gateway outage now fails the request instead of falling back. Users see errors more often in the dogfood period.
- Dependencies: PR6 (backend header) and the owner decision in section 13 item 9 (operator config and acceptance of PR1 to PR6). The M1 read-only agent exit depends on the disclosure (R0.11, R4.16). M1 exit also requires PR1 and PR2 live (section 5), which this ADR does not replace.
- Milestone gate: ADR-120 moves to Accepted when PR6 is live, the gateway config is verified, and the owner has accepted it.
- Dogfood is limited to 5 named keys, because `AGENT_DAILY_LIMIT` is global.

## Open questions

- Q1 (owner): Is the global unset of `OPENAI_API_KEY` acceptable for chat users? Plan item I5 says the decision is owner-only.
- Q2 (owner): Which fallback model name is used if G1 fails (section 13 item 6)? This ADR does not choose one. The client must not silently switch to it.
- Q3 (unresolved): Exact wording of the first-run disclosure. Plan section 17 says "M1 disclosure" but the text is not written.
- Q4 (unresolved): Whether the disclosure is re-shown on every model change or only on backend change.

## Alternatives considered

- Keep silent fallback and rely on it for availability. Rejected: it sends full prompts to third-party models without the user's knowledge (R3.3, R4.5).
- Per-key fallback control in the gateway. Rejected for now: the plan records that per-key values need code (flisk-inference), so this is not available in MVP.
- Client-side detection by latency or response shape. Rejected: unreliable and not a disclosure. PR6 is the reliable signal.
- Ship with fallback on and disclose it. Rejected: disclosure does not stop prompts reaching third-party routers, and the plan's default is fallback off.

## Zachman WHY note

- **Business driver:** users must know where their prompts and code go, and which model answered. A quiet third-party fallback breaks that trust and the disclosure promise.
- **Risk avoided:** full prompts sent to third-party routers (OpenRouter, OpenAI) without the user's knowledge, and silent model changes.
- **Why now:** M1 exit requires the first-run disclosure, and the gateway fallback behaviour was found by code review of flisk-inference, so the client needs an explicit no-fallback stance now.
- **Cost accepted:** availability drops during gateway outages, and chat users lose the OpenAI and OpenRouter paths once the operator unsets the global keys. The owner accepts that cost.
