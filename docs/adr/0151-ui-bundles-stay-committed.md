# ADR-151: The UI bundles stay committed; each bundle's CSS keeps only the Astryx rules it uses

**Status:** Proposed
**Date:** 2026-12-10

## Context

`scripts/build-astryx.mjs` builds `app/astryx/` into three committed bundles (ADR-123, ADR-105, ADR-127):
`app/web/astryx.{js,css}`, `app/web/approvals.{js,css}` and `app/web/terminal.{js,css}`. The owner finds them too big,
and every UI PR conflicts on `astryx.js`, because it is one minified file that every UI change rewrites.

What the main bundle is made of (Bun.build `metafile`, minified bytes in `astryx.js`, 1.92 MB in all):

| Part | Bytes | Share |
| --- | ---: | ---: |
| `@astryxdesign/core` (motion 111K, Markdown 104K, hooks 100K, theme 100K, gestures 92K, Layer 68K, BottomSheet 56K, Chat 51K, …) | 1,413K | 74% |
| `react-dom` (production client) | 208K | 11% |
| Our code in `app/astryx/` (App.tsx 55K, logos.ts 17K, agent.ts 10K, …) | 149K | 8% |
| Our shared modules in `app/web/` (model.js 18K, api.js 7K, demo.js 6K, …) | 45K | 2% |
| `@heroicons/react` (65 icons) | 35K | 2% |
| `@formatjs/*` and `intl-messageformat` (Astryx i18n) | 34K | 2% |
| `@astryxdesign/theme-neutral`, `lucide-react` (theme icons), `react`, `scheduler`, `@stylexjs/stylex` | 37K | 2% |

What was checked and found already right:

- Tree-shaking works. Every Astryx import is a per-component subpath (`@astryxdesign/core/Button`), the package marks
  only `*.stylex.*` and CSS as side effects, and heroicons are named imports (65 icons, 35K).
- One copy of React and ReactDOM. `process.env.NODE_ENV` is defined as `"production"`, and no dev-only branch is left
  in the output.
- The weight is Astryx components that are in use. They pull each other in: Popover, Selector and DropdownMenu bring
  BottomSheet and the gesture code, Markdown brings Table, Collapsible and AppShell bring the motion engine.

What was tried and rejected:

- **Code splitting** (`splitting: true`). Astryx already uses `import()` for its bottom sheets and swipe layer, but the
  same modules are imported statically elsewhere. The split build has an entry of 1.27 MB that statically imports 12
  shared chunks, so the first page load needs the same 1.9 MB. The truly lazy chunks are 3.5 KB in all. Splitting
  our own rarely opened views (Lightbox about 38K, CommandPalette about 11K) would save under 3%, but it would add a
  generated list of hashed chunk names that `web-files.ts` must import for `bun build --compile`.
- **Bun's CSS minifier** makes `astryx.css` bigger (531K, not 404K). It also reports `@property` as invalid and
  rewrites the reset with `--buncss-*` variables, so it changes behaviour. Stripping indentation saves 2.5%, which
  is not worth it.

The CSS was the part that could shrink. `@astryxdesign/core/astryx.css` (315K) holds the rules of every component.
StyleX class names are string literals in the compiled JS, so a rule whose class names appear nowhere in a bundle
cannot match anything that bundle renders.

## Options for committing the bundles

1. **Keep them committed** (today). A checkout runs with no install and no build, as `README.md` and
   `docs/quickstart.md` promise: `git clone` then `bun bin/flisk-code.ts`. The cost is a conflict on the bundle in
   every pair of UI PRs, resolved by rebuilding, and about 3.6 MB of generated files in the tree.
2. **Stop committing them, and build them at each place that needs them**:
   - CI: one more `bun scripts/build-astryx.mjs` step before `bun test` (`web-files.ts` imports the bundles, so tests
     need them). This fits the one-workflow budget.
   - mac release (`mac/build.sh --release`): it already runs `bun install`, so it can build before `bun build --compile`.
   - mac dev build and a plain checkout (`bun bin/flisk-code.ts`): the launcher would have to run `bun install` (the
     React and Astryx devDependencies) and the build on first start, or when `app/astryx/` is newer than the output.
     That is about 3 s of build plus a network install on the first run. It also makes the launcher write into its
     own checkout, and it fails offline on a fresh clone.
   - `bunx flisk-code` does not exist today: the root `package.json` is `private`, and nothing is published to npm.
     If it is published one day, a `prepack` build puts the bundles in the tarball, and users need no step.
3. **Keep them committed, but out of the way**: mark them as generated in `.gitattributes`, so GitHub folds them in
   PR diffs and `git diff` does not print megabyte lines. Conflicts still happen and are still fixed by rebuilding.

## Decision

Options 1 and 3 for now, with the CSS cut:

- The bundles stay committed. Option 2 would add a first-run install and build step for anyone running from a
  checkout, including the mac dev build. The goal was no new step for the user, so option 2 waits until there is a
  published package whose `prepack` builds the bundles. Then the checkout path can build on start and the package
  path needs nothing.
- `scripts/prune-css.mjs` removes each Astryx CSS rule whose selector classes appear nowhere in that bundle's JS.
  It runs once for `astryx.css` and once for `approvals.css`. It is conservative: it keeps a rule if any class in
  its selector is found, and it keeps every rule with no class, every `@keyframes`, every `@property` and the whole
  reset and theme. A test in `app/server/e2e-ui.test.ts` fails if a committed CSS file lacks the rules its bundle
  uses.
- `.gitattributes` marks the six generated files `linguist-generated -diff`.

| File | Before (raw / gzip) | After (raw / gzip) |
| --- | ---: | ---: |
| `astryx.css` | 404,492 / 65,403 | 344,261 / 56,283 |
| `approvals.css` | 405,790 / 65,743 | 207,597 / 36,976 |
| `astryx.js`, `approvals.js`, `terminal.*` | unchanged | unchanged |

## Consequences

- The committed tree loses about 258 KB, and the approval page loads half the CSS. The JS is byte-identical.
- A class that some code builds at run time, not as a literal, would lose its rule. StyleX never does this. In the
  demo UI (main view, menus, popovers, Settings, Scheduled, Usage, Skills, mobile width) none of the 1,232 classes
  seen on the page was a dropped one.
- After an Astryx upgrade, the same rebuild re-prunes. Nothing needs to be listed by hand.
- Conflicts on `astryx.js` remain. Resolve them with `bun scripts/build-astryx.mjs` and commit the result.
  Revisit option 2 when flisk-code ships as a package.
