# ADR-123: Astryx (React) UI as a pre-built bundle

**Status:** Accepted

## Context

The UI was vanilla ES modules with hand-written CSS. The product direction is the Astryx design system
(`@astryxdesign/core`, React 19 + StyleX). A CSS imitation of Astryx was rejected: the components must be the real ones.

## Decision

- The agent UI lives in `app/astryx/` (TSX) and is built by `bun scripts/build-astryx.mjs` into
  `app/web/astryx.js` and `app/web/astryx.css`. Both outputs are committed, so the app still has no build step at run time.
- React, ReactDOM, `@astryxdesign/core`, `@astryxdesign/theme-neutral`, `@stylexjs/stylex` and `@heroicons/react` are
  **devDependencies** of `app/`. `runtimeDepsMax` (12) is not affected: nothing is installed at run time.
- `app/astryx/agent.ts` reuses the existing `api.js`, `model.js`, `step-groups.js`, `git-panel-view.js` and `demo.js`, so
  the API contract, view models and `?demo=1` fixtures are shared with the classic UI.
- The new UI is the default (`/` and the printed launch link). The classic UI stays at `/index.html`.
- CSP: Astryx injects two small `<style>` rules at run time. Only `astryx.html` gets
  `style-src 'self' 'sha256-…'` for those exact rules (`ASTRYX_STYLE_HASHES` in `app/server/static.ts`). No `unsafe-inline`.
  After an Astryx upgrade, open the page with the console open and replace any hash the browser reports as blocked.
- The markup-sink test scans our own React sources instead of the generated bundle (React contains `innerHTML`
  internally). Astryx `Markdown` and `CodeBlock` contain no `innerHTML` or `dangerouslySetInnerHTML` (checked at 0.7.17).

## Consequences

- A large generated bundle (about 1.5 MB JS, 0.36 MB CSS) is committed. Rebuild it when `app/astryx/` or Astryx changes.
- `prodLoc` counts the minified bundle lines only.
