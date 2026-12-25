// Bundles the Astryx (React) UI in app/astryx into app/web/astryx.js and app/web/astryx.css.
// The output is committed: the app server serves static files and has no build step at run time (ADR-123, ADR-151).
// Run: bun scripts/build-astryx.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pruneCss } from './prune-css.mjs'

const require = createRequire(new URL('../app/package.json', import.meta.url))
const result = await Bun.build({
  entrypoints: ['app/astryx/main.tsx'],
  outdir: 'app/web',
  naming: 'astryx.js',
  target: 'browser',
  minify: true,
  define: { 'process.env.NODE_ENV': '"production"' },
})
if (!result.success) {
  for (const log of result.logs) console.error(log)
  process.exit(1)
}
// The Astryx CSS holds every component's rules; each bundle keeps only the rules its classes can match (ADR-151).
const coreCss = readFileSync(require.resolve('@astryxdesign/core/astryx.css'), 'utf8')
const cssFor = (bundle, extra = []) =>
  [
    readFileSync(require.resolve('@astryxdesign/core/reset.css'), 'utf8'),
    pruneCss(coreCss, readFileSync(bundle, 'utf8')).css,
    ...[require.resolve('@astryxdesign/theme-neutral/theme.css'), new URL('../app/astryx/shell.css', import.meta.url), ...extra].map((f) => readFileSync(f, 'utf8')),
  ].join('\n')
writeFileSync('app/web/astryx.css', cssFor('app/web/astryx.js'))
console.log('built app/web/astryx.js and app/web/astryx.css')

// The terminal page is its own small bundle on its own origin (ADR-127).
const term = await Bun.build({ entrypoints: ['app/astryx/terminal.ts'], outdir: 'app/web', naming: 'terminal.js', target: 'browser', minify: true })
if (!term.success) {
  for (const log of term.logs) console.error(log)
  process.exit(1)
}
const pageCss = 'html, body { margin: 0; height: 100%; background: #111; color: #ddd; font: 12px system-ui; } body { padding: 8px; box-sizing: border-box; } #note { padding: 0 0 6px; color: #e0b050; } #go { display: block; max-width: 100%; margin: 0 0 6px; overflow-wrap: anywhere; text-align: left; } #go[hidden] { display: none; } #link { display: flex; gap: 6px; padding-bottom: 8px; } #link[hidden] { display: none; } #link input { flex: 1; min-width: 0; } #link input, #link button, #go { font: inherit; color: #eee; background: #222; border: 1px solid #444; border-radius: 6px; padding: 5px 8px; }'
// xterm writes `double underline`; SonarCloud (css:S4654) wants the line before the style.
const xtermCss = readFileSync(require.resolve('@xterm/xterm/css/xterm.css'), 'utf8').replace(/\b(double|wavy|dotted|dashed) underline;/g, 'underline $1;')
writeFileSync('app/web/terminal.css', `${xtermCss}\n${pageCss}\n`)
console.log('built app/web/terminal.js and app/web/terminal.css')

// The approval card is its own small bundle on the approval origin (ADR-105): the same theme and shell, its own entry.
const approvals = await Bun.build({ entrypoints: ['app/astryx/approvals.tsx'], outdir: 'app/web', naming: 'approvals.js', target: 'browser', minify: true, define: { 'process.env.NODE_ENV': '"production"', 'process.env.APPROVALS_PAGE': '"1"' } })
if (!approvals.success) {
  for (const log of approvals.logs) console.error(log)
  process.exit(1)
}
writeFileSync('app/web/approvals.css', cssFor('app/web/approvals.js', [new URL('../app/astryx/approvals.css', import.meta.url)]))
console.log('built app/web/approvals.js and app/web/approvals.css')
