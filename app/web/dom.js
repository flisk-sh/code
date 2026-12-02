// Small DOM helpers. Text always goes in as a text node or through textContent, never inner HTML.
import { truncate } from './model.js'

const SVG_NS = 'http://www.w3.org/2000/svg'

export const $ = (id) => document.getElementById(id)

// Builds an element from attributes and children. Strings become text nodes; nulls and false are skipped.
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue
    if (key === 'class') node.className = value
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
    else node.setAttribute(key, value === true ? '' : String(value))
  }
  for (const child of children.flat()) {
    if (child === undefined || child === null || child === false) continue
    node.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
  return node
}

// Short names used by the renderers map to the sprite symbols in index.html (ids are i-<symbol>).
const SPRITE_ALIAS = {
  branch: 'git-branch',
  chevron: 'chevron-down',
  check: 'check-circle',
  dots: 'more',
  back: 'arrow-left',
  forward: 'arrow-right',
}

// Inline SVG icon that points at a symbol in the page sprite: icon('branch') uses #i-git-branch.
// Built in the SVG namespace and hidden from assistive tech, since every icon is decorative.
export function icon(name, cls = 'icon') {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('class', cls)
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')
  const use = document.createElementNS(SVG_NS, 'use')
  use.setAttribute('href', `#i-${SPRITE_ALIAS[name] ?? name}`)
  svg.append(use)
  return svg
}

export function setStatus(id, text) {
  $(id).textContent = text ?? ''
}

export function describeError(err) {
  return truncate(err?.message || 'Something went wrong', 200)
}
