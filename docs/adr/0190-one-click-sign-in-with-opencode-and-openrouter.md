# ADR-190: One-click sign-in with OpenCode and OpenRouter

**Status:** Accepted by the owner
**Date:** 2026-12-30
**Extends:** ADR-106 (keys in 0600 files), ADR-120 (one provider, no silent fallback), ADR-170 (sign-in through the browser)

## Context

To use OpenCode Go a person had to make a key on opencode.ai and paste it. OpenRouter needed a key and a base URL typed by hand. The owner asked for one click for both, with OpenRouter's free models, and no key made by hand.

## Decision

1. **OpenCode** uses OAuth's device flow at `opencode.ai/console`: Flisk Code asks for a code, opens the page, and waits for the yes. The person picks the workspace there. Tokens go to 0600 files (`opencode-key`, `opencode-refresh`, `opencode-account`). The access token is renewed five minutes before its end, one renewal at a time. A renewal that is refused removes the sign-in.
2. **OpenRouter** is a new provider. It uses OpenRouter's PKCE sign-in, which comes back to a one-time listener on `127.0.0.1` (shared with ADR-170) and gives a key of the person's own. It starts on `openrouter/free`, and its free models are listed first.
3. Both buttons are in Settings, Providers, next to each provider's models. Nothing new is put on the other screens.
4. The OpenCode token is only sent to `opencode.ai`, also when another base URL was saved. OpenRouter's address is fixed.
5. A finished sign-in makes that provider the active one. Nothing falls back to another provider.
6. A pasted key still works, and takes the sign-in's place.

## Alternatives considered

- **Read OpenCode's own `auth.json`.** It needs OpenCode installed, and reads another program's secrets.
- **Sign in as `opencode-cli`.** That would tell OpenCode that another program is asking. Flisk Code names itself `flisk-code`.

## Consequences

- OpenCode could stop accepting a client it does not know. The pasted key is then the way in.
- "Sign out" revokes the OpenCode sign-in. OpenRouter has no way for an app to revoke its key, so Settings says where to delete it.
- The browser version (code.flisk.si) has the OpenCode button only, because nothing can come back to a cloud machine for OpenRouter.
