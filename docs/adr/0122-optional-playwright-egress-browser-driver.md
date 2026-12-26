# ADR-122: Optional Playwright as a named browser driver for the image-egress test

**Status:** Rejected (2026-12-26). The app keeps one test runner
**Date:** 2026-12-02

## Context

Plan v0.4 fixes the test runner to Vitest only. Section 9 of the plan and budget rule 14 cap the set of test runners at one, and say that any other runner needs ADR-122 (section 1, row "Test runners"; section 16, "Test runner: Playwright would be a second runner").

The only place a second runner is discussed is the image-egress test in section 7, test (a). That test proves that Markdown image syntax from model output never produces a network request. Section 2 states the planned approach: a Vitest jsdom DOM assertion that no `img` element is rendered, plus a CSP header assertion that the chat route serves `img-src 'none'`. Section 2 adds: "Playwright is not used unless the owner accepts ADR-122."

jsdom does not load images and does not enforce CSP. The planned test therefore checks markup and the header string. It does not observe the browser refusing a request. A real browser test would close that gap, at the cost of a second test runner and a browser binary in CI.

ADR-122 is listed in section 17 as "Optional: Playwright as named browser driver for egress test", status Proposed, optional. Section 13 item 12 (test costing and test budget for dogfood) is the owner decision that bears on the cost.

## Decision

Vitest remains the only test runner by default. The image-egress test is implemented with Vitest jsdom and the CSP header assertion, as section 7 specifies. Playwright is not adopted in MVP unless the owner accepts this ADR.

If the owner accepts the optional path, the change is bounded:

- Playwright is limited to one named browser test: load the chat route, render the section 7 hostile image string, and assert that no request leaves for `attacker.test`. Nothing else uses Playwright.
- Budget rule 14 is updated from "Vitest only" to "Vitest, plus Playwright for the single egress test", and the count of runners is stated explicitly.
- The test runs inside the existing `test` job of `ci.yml` (section 9). The job count stays at four. No new workflow is added (rule 18).
- The browser binary is pinned and installed only in the `test` job, not in `lint` or `build`.

## Consequences

- Without ADR-122 (the default), the egress guarantee in section 7 is proven at the markup and header level only. Residual risk: a future change that bypasses the `img` override, or a CSP header that is set on a route the test does not cover, is caught only if the header test covers that route. Residual is low but not zero.
- With ADR-122 accepted, the browser test confirms enforcement of `img-src 'none'`, which is the property the plan's zero-click exfiltration resolutions (R0.9, R1.1, R4.4) depend on. Cost: a second runner, a browser download in CI, and slower `test` job runs on macOS and Ubuntu.
- Gate: the Markdown image test belongs to the M1 read-only agent milestone (section 4, M1 scope "Markdown per section 7"). The decision must be recorded before the M1 exit gate. It is not on the M0 exit path. The M0 CI set-up (ADR-111, Vitest in CI from day one) does not depend on this ADR.
- Budget effect: rule 14 changes from a hard cap of one runner to a stated exception. Changing a budget cap needs a maintainer label and CODEOWNERS approval (ADR-102).

Open questions (not resolved in the plan):

1. Does the owner accept the Playwright exception, or keep Vitest only? Owner item 12 (section 13) should be decided together with this.
2. If accepted, which browser (Chromium only, or also WebKit for macOS parity) runs the test?
3. Should the browser test also run in the release workflow, or only in CI?

## Alternatives considered

- **Vitest jsdom plus CSP header assertion only (chosen default).** No second runner. Proves markup and the header string, not browser enforcement. Matches section 2 as written.
- **Playwright as the only test driver for all web tests.** Rejected. It widens the second runner to the whole UI test suite and slows every run. Anti-goal in section 0 names "a second test runner" directly.
- **A manual browser check at each release.** Rejected as the only control. It is not repeatable in CI and would not run on pull requests.
- **Puppeteer or a raw headless Chrome script.** Not evaluated in the plan. It is also a second driver, so it would need its own ADR under rule 14. It is no cheaper than the chosen Playwright option.

## Zachman WHY note

- **Business driver:** prove the zero-click exfiltration claim (no image requests from model output) in a real browser, not only in markup, so the trust claim is backed by evidence.
- **Risk avoided:** a CSP or `img` override regression that jsdom tests cannot see.
- **Why not by default:** a second test runner breaks the one-runner budget (rule 14) and adds a browser download to CI. The default is cheaper and matches plan section 2.
- **Why still open:** the M1 exit needs this decided. The owner chooses between the markup-level proof and the browser proof, and that choice is the owner's call.
