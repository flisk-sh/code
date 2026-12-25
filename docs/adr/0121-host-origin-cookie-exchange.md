# ADR-121: Host, Origin and cookie exchange for the local server

**Status:** Accepted
**Date:** 2026-12-02

## Context

flisk-sh/code runs a Node HTTP server on 127.0.0.1 and opens the chat UI in the user's browser. Any web page the user visits can send requests to loopback. Three attacks follow from that: a DNS-rebinding page that makes its own hostname resolve to 127.0.0.1 and so reaches the server as same-origin, a cross-origin page that posts mutating requests to the server, and a local page that reads the launch token from a URL. Review item R0.10 (auth mechanism missing) and R2.7 and R1.14 (per-launch token has no transport) showed that v0.3 had no defined control. Plan v0.4 section 7 sets the baseline. Its M0 gate G2 is a hostile-origin suite in CI on both OS jobs.

## Decision

- **D1, Host check on every route.** The Host header must exactly equal `127.0.0.1:<boundPort>` or `localhost:<boundPort>`. This applies to static assets and SSE as well as the API. A missing Host, a trailing-dot name, any other name or any other port gets 403 with no CORS headers. The Host check is what defeats DNS rebinding, because a rebound page still sends its own hostname. One canonical host name is used per launch. The other one redirects to it, since cookies are scoped per host name.
- **D2, Origin and Fetch-Metadata check on mutations and SSE.** The Origin must exactly equal `http://127.0.0.1:<port>` or `http://localhost:<port>`. A `null` or absent Origin gets 403. `Sec-Fetch-Site` must be `same-origin` or `none`. D2 applies to every mutating request and to the SSE connection.
- **D3, token exchange.** The launch URL carries a per-launch token in its fragment only. The page reads the fragment and POSTs the token to `/session`, with Origin checked. The server sets an `HttpOnly; SameSite=Strict; Path=/` cookie and marks the token consumed. The page clears the fragment with `history.replaceState`. SSE and mutating routes require the cookie. Requests without it get 401. The token never appears in a URL, a query string, a log line or a response body.
- **Approval origin is excluded.** The approval server on the second port follows ADR-105. It ignores all cookies, because cookies are not port-scoped.

## Consequences

- Milestone dependency: M0 (spike and skeleton) depends on this ADR. The M0 exit gate G2 requires the hostile-origin suite to pass on macOS and Linux. The suite covers these cases: Host `evil.test`, `localhost.evil.test`, `127.0.0.1.nip.io`, an absent Host, another port, Origin `null`, Origin `http://evil.test` on POST and on SSE, a static route with a bad Host (403), SSE with no cookie after no token exchange (401), and a missing token (403).
- Every later milestone that adds a route inherits D1 and D2. A new route without the checks is a gate failure, so the route table is the test input.
- Residual risk 1: any process on the same machine can connect to the loopback port. Host and Origin stop browsers, not local clients. A same-user process that can read the launch output can take the token before the browser does. This is accepted for MVP and is the same same-user exposure as ADR-106.
- Residual risk 2: if the browser reloads after the token is consumed, the session is lost. The relaunch behaviour is not defined in v0.4.
- Open question: which host name is canonical per launch, `127.0.0.1` or `localhost`. The plan says one is chosen and the other redirects, but does not say which. Owner to decide before M0 exit.
- Open question: the cookie name is not specified. It must not collide with the `fi_session` cookie of flisk-inference (section 5).
- Open question: the token lifetime after an unused launch. Not stated in v0.4.

## Alternatives considered

- **Token in the launch URL query string.** Rejected. Query strings reach server logs, browser history and referrers. D3 keeps the token in the fragment and then exchanges it.
- **Bearer header from the page on every request.** Rejected for MVP. The browser EventSource API cannot set headers, so SSE would need a second mechanism. A cookie covers both SSE and mutations.
- **Origin check only, with no Host check.** Rejected. A DNS-rebinding page sends a same-origin request with its own Host, so Origin alone does not stop the attack on read routes.
- **Electron or Tauri shell with no HTTP server.** Rejected by ADR-101 for M0 to M4. The browser-based design is the reason this ADR is needed.

## Zachman WHY note

- **Business driver:** the local chat UI must be usable from a browser without becoming a tool any website can drive while the user is logged in to it.
- **Risk avoided:** DNS-rebinding pages reaching the loopback server as same-origin, cross-origin mutating requests, and the launch token leaking through URLs, logs or history.
- **Why now:** M0 is the skeleton; the hostile-origin suite (gate G2) has to pass before any route exists, so later routes inherit the checks.
- **Accepted residual:** a same-user process on the machine is not stopped by Host and Origin checks. This matches the same-user exposure in ADR-106.
