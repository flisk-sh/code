# ADR-189: The first messages need no key

**Status:** Accepted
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

## Decision

Albert chose A first, then C in place of B, on 29 December.

1. When "Free with Flisk" is the provider and no key is saved, the server sends the request to the guest route. Mac and browser do the same (ADR-187).
2. The request keeps the task's first message and the newest ones, at most 10 messages and 32 KB. A message that does not fit says so.
3. An answer says that it came from the free trial. When the trial is used up, the app says so.
4. A saved key is always used instead. Other providers and other base URLs are not touched.
5. C follows: the key is made at sign-in. It needs `code` added in flisk-sh/flisk-inference and a key from flisk-sh/secrets. B is dropped.

## Consequences

- A new person can send a first task at once.
- Trial answers are short and come from whichever free model answers, so a large task needs a key.
- The guest route counts by network address and its daily limit can run out.
- With a removed key, "Free with Flisk" falls back to the trial instead of refusing.
