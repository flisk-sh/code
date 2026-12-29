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

What reading the code of the other services showed (29 December, not tested): Flisk Chat's server has a key of its own, so its visitors need none. Inference already makes a key for a signed-in person when another Flisk service asks with a signed request. The hosted Worker signs such requests for Fleet. A free key allows 20 requests a day for each GitHub account, out of a free part shared by everyone (100 requests a day, then up to 100 on backup models).

## Options, ICE scored (Impact × Confidence × Ease, each 1 to 10)

| Option | I | C | E | ICE |
| --- | --- | --- | --- | --- |
| C. Sign in, and the key is made for the person: no click, no paste | 10 | 7 | 5 | 350 |
| A. With no key, "Free with Flisk" uses the guest route | 6 | 5 | 7 | 210 |
| B. One click "Sign in with Flisk" in the browser | 9 | 4 | 5 | 180 |

The scores are estimates. A fits coding badly, and it counts by network address, so people whose machines share an address would share one limit. B depends on connectors.flisk.si accepting a web address to answer to, which is not checked.

## Decision (proposed)

Do C for the browser.

1. Inference lets `code` ask for a key for a person, and holds its public key.
2. The hosted sign-in keeps the person's GitHub id.
3. The Worker saves the key on the person's machine, and ends it when the machine is deleted.
4. A key the person saves themselves is used instead.
5. When the free requests run out, the app says so and offers to add their own key.

## Not decided here

The Mac app, where "Sign in with Flisk" (ADR-170) already works. The guest route may still help there.

## Consequences

- A new person in the browser can send a first task at once.
- One coding message can use several requests, because each step the model takes is one. A small task should usually fit in 20, with no promise.
- It needs a change in flisk-sh/flisk-inference and a key from flisk-sh/secrets.
