# ADR-184: The website uses the shared style of the Flisk product sites

**Status:** Accepted by the owner
**Date:** 2026-12-27

## Context

The owner wants Fleet, Host, Inference, Code and Run My Agents to look and move like one family: a paper-like page with frame lines, one word in pixel letters, and a first screen where lines run from a solid object to what the product does. They approved the style on a mock of Inference on 2026-12-27, asked for each site to get its own ADR, and asked to keep the shared Flisk footer. Each site is built on its own.

The old page of code.flisk.si was dark only. It also said two things that were no longer true: that Autopilot is never saved (ADR-163 saves it) and that it asks before it opens a web page (ADR-148 lets it).

## Decision

1. **One idea carries the first screen: it asks first.** A task goes through the person's folder into the tile, and out to one of seven things the agent can do. Reading runs at once. An edit, a command or a web page stops at the tile, and the brackets of the logo close, until there is a yes.
2. **Real pictures stay.** The approval that a visitor can approve, deny and undo is still made of screenshots of the real app (docs/DESIGN.md in flisk-sh/.github). It moves from the first screen to the second.
3. **The accent is Code's blue.** Layout, type sizes and spacing are the shared ones. The page follows the system's light or dark setting.
4. **The header and the footer are the shared scripts** `bar.js` and `footer.js` from flisk.si. The page has no footer of its own; the sentence about the typeface moves to the last section.
5. **Nothing new comes from a third party.** three.js, the pixel typeface Handjet and the logos are served from `/site/`, so the content security policy gains only `font-src 'self'`.
6. **The text is in the HTML.** Without JavaScript every mode and every way to install is on the page. The 3D library (600 KB, about 150 KB on the wire) loads after the page; before that, and without WebGL, the icon stands in its place.
7. **Motion can be stopped.** There is a Pause button, and with `prefers-reduced-motion` nothing moves.
8. **The page is held to the code.** `website/site.test.ts` compares the approval time, the number of helpers, which tools ask, and the commands that always ask with the app's own sources.

## Alternatives considered

- **Keep the page dark only.** Rejected: the other sites follow the system, and the owner approved a style with both.
- **Draw the object as a picture or a video.** Lighter, but it could not close its brackets when a step asks, and it would need a version for each theme.
- **A shared package for the five sites.** Later, if the sites start to drift. Today each has its own build, and copying a stylesheet once is less work than a release process.

## Consequences

- The site grows by about 650 KB of files, most of them loaded after the first view.
- A change to the shared style has to be made on each site.
- When a claim on the page stops being true, the test fails in the pull request that changes the app.
