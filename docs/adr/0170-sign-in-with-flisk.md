# ADR-170: "Sign in with Flisk" gets the key

**Status:** Proposed
**Date:** 2026-12-25
**Extends:** ADR-106 (paste-key in a 0600 file), ADR-109 (login model)

## Context

A new person has to open inference.flisk.si, sign in, make a key, copy it and paste it here. Chat now recommends Flisk Code for big work, so more people meet this step first. An app on the person's own computer can already sign in on connectors.flisk.si (flisk-sh/connectors ADR 0128, 0131 and 0153). Connectors ADR 0156 adds a key for Flisk AI to that sign-in.

## Decision

1. Settings, Providers, Flisk has a "Sign in with Flisk" button. Pasting a key stays.
2. The server, not the page, runs the sign-in: authorization code with PKCE `S256` and a random `state`. The answer comes to a separate listener on `127.0.0.1` with a free port. It takes one answer with the right `state`, then closes; it also closes after 10 minutes or on Cancel. The app's own port and its guard (ADR-121) do not change.
3. The app shows the code that the browser page shows. The person compares them.
4. The key goes to the same 0600 file as a pasted key, and the refresh token to `flisk-login` next to it, only to sign out later. Both are on the redaction list and in the folder the file tools refuse. No route returns either.
5. "Sign out" deletes both files and ends the connection on the server, which revokes the key. If the server does not answer, the app says so and names account.flisk.si. A new sign-in or a pasted key ends the old connection.
6. The button shows only while the base URL is `https://inference.flisk.si`, so a key made there is never sent to another address.

## Alternatives considered

- **Come back to the app's own port.** One listener less, but the guard would need an exception for a request from another site.
- **Return the key through the page.** It would put the key in browser memory. ADR-106 forbids it.
- **A device code typed by hand.** RFC 10027, section 5, says not to use it when the app and the browser are on one computer.

## Consequences

- The key has no end date, like a pasted one. It works until the person signs out or disconnects the app.
- Any program running as the same user can read both files. ADR-106 accepts this.
- Needs connectors ADR 0156 live. Before that the button says that signing in is not available and to paste a key.
