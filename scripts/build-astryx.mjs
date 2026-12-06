// Bundles the Astryx (React) UI in app/astryx into app/web/astryx.js and app/web/astryx.css.
// The output is committed: the app server serves static files and has no build step at run time.
// Run: bun scripts/build-astryx.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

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
const css = [
  require.resolve('@astryxdesign/core/reset.css'),
  require.resolve('@astryxdesign/core/astryx.css'),
  require.resolve('@astryxdesign/theme-neutral/theme.css'),
  new URL('../app/astryx/shell.css', import.meta.url),
]
writeFileSync('app/web/astryx.css', css.map((f) => readFileSync(f, 'utf8')).join('\n'))
console.log('built app/web/astryx.js and app/web/astryx.css')
