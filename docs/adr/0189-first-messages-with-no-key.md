# ADR-189: The first messages need no key

**Status:** Proposed
**Date:** 2026-12-29
**Extends:** ADR-106 (paste-key), ADR-170 (Sign in with Flisk), ADR-186 (browser version), ADR-187 (one code base)

## Context

A new person in the browser lands in Settings and cannot send anything until they make a key, copy it and paste it. The app stops with `no-key` before it sends. "Sign in with Flisk" (ADR-170) answers to an address on the person's computer, which a cloud machine does not have. Albert, 29 December: Flisk Chat lets people use free AI, so why not Flisk Code?

Flisk Inference has a route with no key, `POST /v1/guest/messages`, "for Flisk apps". Flisk Code does not use it. Its limits, from the public OpenAPI file:

- Text only, at most 10 messages and 32 KB.
- An answer stops at 700 tokens.
- The model cannot be chosen: a free model answers under the name `flisk-wolf-agent`.
- A daily limit, which starts again at 00:00 UTC. Web pages cannot call it, so the app's server must.

Flisk Code already calls tools as text for models with no tool support (`text-tools.ts`), so a small task can work within these limits. A large one cannot.

## Options, ICE scored (Impact × Confidence × Ease, each 1 to 10)

| Option | I | C | E | ICE |
| --- | --- | --- | --- | --- |
| A. With no key, "Free with Flisk" uses the guest route | 6 | 6 | 7 | 252 |
| B. One click "Sign in with Flisk" in the browser: the person's own key, no paste | 9 | 5 | 5 | 225 |
| C. Inference gives the signed-in person a key by itself, no click | 10 | 4 | 3 | 120 |

The scores are estimates. B depends on connectors.flisk.si accepting a web address to answer to, which is not checked yet. C needs a change in flisk-inference.

## Decision (proposed)

Do A first, then B.

1. When the active provider is "Free with Flisk" and no key is saved, the server sends the request to the guest route. Mac and browser do the same (ADR-187).
2. The task shows that this is a free trial answer, that a free model was used, and how to get the full one.
3. Requests are trimmed to the route's limits. A task that does not fit says so and asks for a key.
4. A saved key is always used instead. Other providers are not touched.

## Not decided here

Raising the guest limits for Flisk Code is a change in flisk-inference.

## Consequences

- A new person can send a first task at once.
- Trial answers are shorter and can come from a weaker model, so the first impression can be worse than with a key.
- The free daily limit is shared with other users of the route, and can run out.
