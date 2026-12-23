// The front page of code.flisk.si uses Flisk Sans, from the shared stylesheet. This guards the link, the CSP and the old font stack.
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(new URL(`./public/${p}`, import.meta.url), 'utf8')
const FONT_CSS = '<link rel="stylesheet" href="https://flisk.si/assets/fonts/flisk-sans.css?v=1">'

test('index.html links the Flisk Sans stylesheet before the site stylesheet', () => {
  const html = read('index.html')
  expect(html).toContain(FONT_CSS)
  expect(html.indexOf(FONT_CSS)).toBeLessThan(html.indexOf('/site/site.css'))
})

test('the CSP lets the stylesheet and the font files load, and nothing else for fonts', () => {
  const csp = read('_headers').match(/content-security-policy: (.*)/)?.[1] ?? ''
  const dir = (name: string) => csp.split(';').map((d) => d.trim()).find((d) => d.startsWith(`${name} `)) ?? ''
  expect(dir('style-src')).toContain('https://flisk.si')
  expect(dir('font-src')).toBe('font-src https://raw.githubusercontent.com')
  expect(csp).not.toContain('fonts.googleapis.com')
  expect(csp).not.toContain('fonts.gstatic.com')
})

test('the old system font stack is gone and the page says where the font comes from', () => {
  const css = read('site/site.css')
  expect(css).toContain('"Flisk Sans"')
  expect(css).not.toMatch(/-apple-system|Segoe UI|Mona Sans|Inter|Geist/)
  expect(read('index.html')).toContain('raw.githubusercontent.com')
})
