# ADR-190: AI accounts are connected through Flisk Inference

**Status:** Accepted by the owner
**Date:** 2026-12-30
**Extends:** ADR-106 (keys in 0600 files), ADR-120 (one provider, no silent fallback), ADR-170 (sign-in with Flisk)
**See also:** flisk-inference ADR 0011 (one list of AI accounts)

## Context

To use OpenCode Go a person had to make a key on opencode.ai and paste it. OpenRouter needed a key and a base URL typed by hand. The owner asked for one click for both, with OpenRouter's free models, and no key made by hand. The owner's rule is that everything that is AI goes through Flisk Inference, so that one Flisk account carries the logins to every Flisk app.

```
Flisk Code, Settings > Providers
   | 1. Connect (Flisk key; "Sign in with Flisk" comes first when there is none)
   v
inference.flisk.si/connect/<provider>  --2. sign-in-->  OpenRouter, OpenCode
   | 3. keeps the login, encrypted
   v
inference.flisk.si/providers/<provider>/v1  <--4. chat, with the Flisk key--  Flisk Code
```

## Decision

1. **Inference owns the list.** Flisk Code asks `GET /v1/ai-accounts` which providers there are and which are connected. A provider that is new there shows up in Settings with no new release of this app.
2. **Inference owns the logins.** Flisk Code opens the provider's `connect` page in the browser, and asks the list until it says connected. No key or token of a provider reaches this computer. `ai-accounts.json` in the data folder holds names and states only.
3. **One key.** Calls go to `/providers/<provider>/v1` with the Flisk key. That key is sent to `inference.flisk.si` only, and an account address belongs to its own provider only.
4. **One press, also without a Flisk key.** The browser signs in with Flisk first, and goes on to the provider in the same tab.
5. **OpenRouter** exists only as an account. It starts on `openrouter/free`, and its free models are listed first. **OpenCode Go** also still takes a pasted key, which goes straight to opencode.ai. Connecting replaces that way, and pasting a key brings it back.
6. A finished sign-in makes that provider the active one. Nothing falls back to another provider. When Inference cannot be reached, the message says that it is Inference that is down.

**Exceptions.** Claude on this computer runs the person's own program, and the ChatGPT plan (ADR-182) is only for apps on the person's computer. Both stay local. Nexus (Fireworks) still uses a pasted key here, and moved to Inference in [ADR-192](0192-nexus-through-flisk-inference.md).

## Alternatives considered

- **Sign in from this app and keep the tokens here.** Built first, and dropped. Every Flisk app would need the same logins again, and the tokens would sit on every computer.
- **Read OpenCode's own `auth.json`.** It needs OpenCode installed, and reads another program's secrets.

## Consequences

- Inference stands between the person and their account. When it is down, connected accounts do not answer. A pasted OpenCode key and Claude on this computer still do.
- Disconnecting here disconnects the account for all Flisk apps, and Settings says so.
- OpenRouter has no way for an app to end its key, so Settings links to the page where the person can delete it.
