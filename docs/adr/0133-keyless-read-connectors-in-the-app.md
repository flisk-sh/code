# ADR-133: Keyless read connectors run in the app, behind approval cards

**Status:** Accepted
**Date:** 2026-12-07

## Context

Asked for bistros, a model had only `web_fetch`. The gateway of ADR-128 needs an app token signed with a per-app secret, which a local public app must not hold. Maps and weather need no key and no sign-in.

## Decision

1. The adapters and catalog files for maps and weather are copied from flisk-sh/connectors into `packages/core/src/connectors` by its `code-copy.mjs` (`--write` copies, without it checks). The copies are not edited here.
2. They are tools of Flisk Code's own loop: `maps_find_place`, `maps_directions`, `maps_day_out`, `weather_find_place`, `weather_forecast`.
3. Each call is treated like `web_fetch`: always an approval card showing the arguments and the destination, never answered by Autopilot, and the answer is untrusted outside content (ADR-115).
4. Only https hosts named in the connector's catalog file are fetched, redirects are not followed, and no environment override is passed.

## Consequences

- The card shows the arguments. The adapter adds fixed values (defaults, a result limit, a language), rounds forecast coordinates to two decimals, and for a Cyrillic town name also sends shortened forms of it.
- Unlike `web_fetch`, no DNS pinning: the hosts are fixed and reached over TLS.
- Claude (this computer) does not get these tools: it runs with its own tool list and no MCP server of ours (ADR-125).
- Five more tool descriptions go to the model with every request.
- No accounts, token or secret. ADR-128 still covers connectors that need them.
