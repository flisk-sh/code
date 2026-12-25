# ADR-113: web_fetch is a carded W tool with pinned DNS and fixed deny ranges

**Status:** Accepted
**Date:** 2026-12-02

## Context

Flisk Code lets the model fetch web pages with a `web_fetch` tool. Plan v0.4 (section 8, section 3 tool table, section 13 cut lines) puts `web_fetch` in milestone M3 and classes it as a write-class tool (W) that always shows a card. Without a target policy, a model that is steered by injected page content could reach loopback services, the cloud metadata address 169.254.169.254, or private LAN hosts. The v0.3 review item R1.7 ("web_fetch has no target deny list") was marked resolved by section 8 and this ADR.

Three facts shape the decision. First, a hostname can resolve to a public address on one lookup and to 127.0.0.1 on the next (DNS rebinding), so checking the resolved IP and then connecting by name is not enough. Second, a redirect can move a fetch from a public host to a denied one. Third, GET query strings are outbound data: a model can put file content or secrets into a URL, so the query is egress, not just a lookup key. Taint rule T1 (ADR-115) marks every web_fetch result as tainted for the task.

## Decision

- `web_fetch` is class W. Every call shows a card with the full URL (including the query string) and the resolved pinned IP. It is never auto-approved in Ask or Plan. Autonomous use depends on ADR-115.
- DNS is resolved once per hop. The connection goes to that pinned IP with the original Host header and the original hostname for TLS SNI and certificate checks. There is no second lookup on the same request.
- Denied targets, checked against the pinned IP before any connection: loopback (127/8, ::1), link-local (169.254.0.0/16, fe80::/10), RFC1918 (10/8, 172.16/12, 192.168/16), CGNAT (100.64.0.0/10), ULA (fc00::/7), multicast (224/4, ff00::/8), and 0.0.0.0. A denied target is never fetched and no request is sent.
- Redirects: every hop is resolved, pinned and checked again. At most 5 hops. A hop that lands on a denied range fails the whole fetch.
- The card and the decision log (ADR-118) record each target, each pinned IP and each redirect hop.
- Results are tainted (T1) and carry no authority: the content is treated as data.

## Consequences

- Positive: a rebinding attack that changes the answer between lookups cannot change the connection target, because the IP is fixed at resolve time.
- Positive: the card gives the owner the exact URL, query and IP before any bytes leave the machine.
- Cost: a fixed deny list blocks some legitimate private-network use, such as a local dev server the user wants to read. That use is out of MVP scope and needs a new ADR.
- Gate: ADR-113 moves to Accepted when the M3 egress and SSRF corpus passes in CI on macOS and Ubuntu. The corpus must include the rebinding simulation (resolver returns a public IP first, then 127.0.0.1; exactly one lookup; denied or pinned) and a redirect to 169.254.169.254 that is denied. M3 exit depends on it. If M3 is cut, web_fetch moves past M4 (plan section 13, cut line 3).
- Residual risk: a public host can still receive a GET query containing data the model read. The card shows it and the user can refuse, but a user who approves without reading the query leaks it. Accepted residual.
- Residual risk: the deny list is static. Ranges not listed, such as IPv6 documentation or IPv4-mapped IPv6 forms like ::ffff:127.0.0.1, must be covered by the corpus. Open question: whether IPv4-mapped IPv6 addresses are normalised to IPv4 before the check.
- Residual risk: an environment proxy (HTTP_PROXY, HTTPS_PROXY) would route the request outside the pinned connection. Open question: whether web_fetch ignores proxy variables entirely or the card names the proxy as a target.
- Open question: whether web_fetch is allowed in Autonomous at all. ADR-115 and the owner decide this, and the plan recommends no auto writes until the taint model is proven (T4).

## Alternatives considered

- Check the hostname with a deny list and let the OS resolve it. Rejected: this does not stop rebinding, since the second lookup can return a different address.
- Resolve once, check, then connect by IP with no Host header. Rejected: it breaks virtual hosting and TLS certificate validation.
- Allow private ranges and rely on the card alone. Rejected: a steered model could read the metadata service or LAN hosts, and the user may approve without noticing the address.
- Use a headless browser (Playwright) to fetch pages. Not chosen: it would add a second test driver and a large dependency, and ADR-122 would need owner acceptance. The plan keeps Vitest only.
- Drop web_fetch from the MVP entirely. Kept as the cut line instead (plan section 13, cut line 3), so the decision stays reversible at M3.

## Zachman WHY note

- **Business driver:** let the agent read web pages for research without turning the user's machine into a probe target for injected pages.
- **Risk avoided:** server-side request forgery and DNS rebinding that would reach loopback, cloud metadata (169.254.169.254) or LAN hosts, and exfiltration through GET query strings.
- **Why now:** web_fetch lands in M3; the v0.3 review item R1.7 (no target deny list) had to be closed before the tool exists.
- **Trade-off the owner accepts:** legitimate local-network reads are blocked; the cut line (plan section 13, cut line 3) keeps the feature reversible at M3.
