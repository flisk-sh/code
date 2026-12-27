# ADR-182: "Continue with ChatGPT" lets a person use their own ChatGPT plan

**Status:** Proposed
**Date:** 2026-12-26
**Extends:** ADR-106 (keys in 0600 files), ADR-120 (one provider, no silent fallback), ADR-170 (sign-in through the browser)

Albert approved building this on 2026-12-26 (step 4 of flisk-sh/chat ADR 0030). It becomes Accepted when Albert has agreed to OpenAI's Sign in with ChatGPT terms, which bind whoever ships the app, and one real sign-in has worked.

**2026-12-27:** Albert agreed to the terms, but there is no paid ChatGPT plan to test with, and none will be bought. No sign-in has ever been seen working. So the provider is off by default: it is hidden until `"chatgptPlan": true` is in the settings file. The code stays for later. It is turned on for everybody when one real sign-in and one answer have worked.

## Context

Many people already pay for ChatGPT Plus or Pro and expect to use that here. Until now they needed an API key, which is billed separately. OpenAI now lets open-source apps that run on the person's own computer use the person's plan ([rules](https://developers.openai.com/siwc/token-sharing-open-source), read 2026-12-26). Flisk Code is such an app. Flisk Chat is a hosted site and is not.

## Decision

1. "ChatGPT plan" is a provider in Settings. It has a "Continue with ChatGPT" button and no key field. Its address is fixed, so the token only goes to `api.openai.com`.
2. The server runs the sign-in: authorization code with PKCE `S256`, `state` and `nonce`, back to a listener on `127.0.0.1` that closes after one answer (shared with ADR-170). There is no client secret: the app registers itself at the first sign-in, and keeps the client id and a random host id for the next one.
3. The ID token's signature, issuer, audience, end time and nonce are checked. A sign-in without the permission to use the plan connects nothing.
4. The access token, the refresh token and the account data have their own 0600 files. Both tokens are on the redaction list, and no route returns them. The access token lasts an hour and is renewed five minutes before its end, one renewal at a time.
5. The plan is asked through the Responses API (`packages/core/src/responses.ts`) with `store: false`. Only `response.completed` counts as an answer.
6. Before the browser opens, a dialog says that scheduled tasks, Babysit PRs and Auto-Factory also use the plan while the person is away. OpenAI requires that consent.
7. The model button says "ChatGPT plan" while the plan is in use, and Settings links to OpenAI's usage page. A plan that is used up says so at once. Nothing falls back to another provider.
8. "Sign out" deletes both tokens and revokes the connection. If OpenAI does not answer, the app says to disconnect it in ChatGPT too.

## Alternatives considered

- **Reuse the Codex CLI's login.** Its tokens are made for that app, not for ours.
- **Ask for an API key only.** It works already through a custom address, but it is a second bill for a person who has a plan.
- **A Claude plan the same way.** Anthropic does not allow it in other apps. The person's own Claude Code stays the way for that (ADR-125).

## Consequences

- OpenAI decides which models, countries and plans work, and can change it. The app shows its answer.
- Any program running as the same user can read the files. ADR-106 accepts this.
- Tested against a stand-in for OpenAI. A real try on 2026-12-26 reached OpenAI's consent page, but the account had no fitting plan: OpenAI answered `invalid_grant`, and the next time its page allowed only an upgrade. The app now names that reason. A sign-in that works is still untested. It needs a person with ChatGPT Plus or Pro.
