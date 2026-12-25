// Drops the style rules of the pre-compiled Astryx CSS that no class in a bundle uses.
// @astryxdesign/core ships one astryx.css for every component; StyleX class names are literals in the compiled JS,
// so a rule whose class names appear nowhere in the bundle cannot match an element the bundle renders.
// Conservative: a rule stays if any class in its selector appears in the bundle text, or if it has no class at all.
// At-rules other than @media/@layer/@supports/@container (@keyframes, @property, @font-face) are kept whole.
// Used by scripts/build-astryx.mjs (ADR-151).

// Index of the quote that closes the string opened at text[k].
function stringEnd(text, k) {
  const q = text[k]
  while (++k < text.length && text[k] !== q) if (text[k] === '\\') k++
  return k
}

// Index just past the block that opens at text[open] ('{'), skipping strings and comments.
function blockEnd(text, open) {
  let depth = 0
  let k = open
  while (k < text.length) {
    const c = text[k]
    if (c === '/' && text[k + 1] === '*') k = text.indexOf('*/', k + 2) + 1
    else if (c === '"' || c === "'") k = stringEnd(text, k)
    else if (c === '{') depth++
    else if (c === '}' && --depth === 0) return k + 1
    k++
  }
  return text.length
}

// Index of the next '{' at this level, or of a ';' that ends a statement, skipping strings and comments.
function nextStop(text, from) {
  let k = from
  while (k < text.length) {
    const c = text[k]
    if (c === '/' && text[k + 1] === '*') k = text.indexOf('*/', k + 2) + 1
    else if (c === '"' || c === "'") k = stringEnd(text, k)
    else if (c === '{' || c === ';') return k
    k++
  }
  return text.length
}

const GROUPING = /^@(media|layer|supports|container)\b/
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').trim()

/** @returns {{ css: string, kept: number, dropped: string[] }} dropped = selectors of the removed rules */
export function pruneCss(css, used) {
  const dropped = []
  let kept = 0
  const walk = (text) => {
    let out = ''
    let i = 0
    while (i < text.length) {
      const stop = nextStop(text, i)
      if (stop >= text.length || text[stop] === ';') {
        out += text.slice(i, stop + 1)
        i = stop + 1
        continue
      }
      const end = blockEnd(text, stop)
      const prelude = text.slice(i, stop)
      const p = stripComments(prelude)
      if (GROUPING.test(p)) {
        const inner = walk(text.slice(stop + 1, end - 1))
        if (stripComments(inner) !== '') out += `${prelude}{${inner}}`
      } else if (p.startsWith('@')) {
        out += text.slice(i, end)
      } else {
        // One selector of a list is enough: ":root, .x1kvdh9l" sets the tokens on :root even if nothing has that class.
        const canMatch = (sel) => {
          const classes = [...sel.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1])
          return classes.length === 0 || classes.some((c) => used.includes(c))
        }
        if (!p.split(',').some(canMatch)) dropped.push(p)
        else {
          kept++
          out += text.slice(i, end)
        }
      }
      i = end
    }
    return out
  }
  return { css: walk(css), kept, dropped }
}
