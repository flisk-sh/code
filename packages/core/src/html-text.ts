// The readable text of an HTML page, for web_fetch (ADR-175). One pass over the source with indexOf, no backtracking,
// so a hostile page cannot make it slow. It is a reader, not a sanitizer: the result is only ever text.
const SKIP = new Set(['script', 'style', 'svg', 'template', 'iframe', 'object'])
const BLOCK = new Set(['p', 'div', 'section', 'article', 'header', 'footer', 'main', 'aside', 'nav', 'ul', 'ol', 'table', 'tr', 'pre', 'blockquote', 'form', 'dl', 'dt', 'dd', 'figure', 'hr', 'br', 'title', 'option', 'details', 'summary'])
// Keep the original names case-insensitive for compatibility.
const CASE_INSENSITIVE: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', hellip: '…', mdash: '\u2014', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', middot: '·', times: '×', euro: '€' }

const NAMED: Record<string, string> = {
  larr: '←', uarr: '↑', rarr: '→', darr: '↓', harr: '↔', lArr: '⇐', uArr: '⇑', rArr: '⇒', dArr: '⇓', hArr: '⇔',
  trade: '™', TRADE: '™', deg: '°', cent: '¢', pound: '£', yen: '¥', curren: '¤',
  laquo: '«', raquo: '»', lsaquo: '‹', rsaquo: '›', sbquo: '‚', bdquo: '„',
  Agrave: 'À', Aacute: 'Á', Acirc: 'Â', Atilde: 'Ã', Auml: 'Ä', Aring: 'Å', AElig: 'Æ', Ccedil: 'Ç',
  agrave: 'à', aacute: 'á', acirc: 'â', atilde: 'ã', auml: 'ä', aring: 'å', aelig: 'æ', ccedil: 'ç',
  Egrave: 'È', Eacute: 'É', Ecirc: 'Ê', Euml: 'Ë', Igrave: 'Ì', Iacute: 'Í', Icirc: 'Î', Iuml: 'Ï',
  egrave: 'è', eacute: 'é', ecirc: 'ê', euml: 'ë', igrave: 'ì', iacute: 'í', icirc: 'î', iuml: 'ï',
  Ntilde: 'Ñ', Ograve: 'Ò', Oacute: 'Ó', Ocirc: 'Ô', Otilde: 'Õ', Ouml: 'Ö', Oslash: 'Ø', OElig: 'Œ',
  ntilde: 'ñ', ograve: 'ò', oacute: 'ó', ocirc: 'ô', otilde: 'õ', ouml: 'ö', oslash: 'ø', oelig: 'œ',
  Ugrave: 'Ù', Uacute: 'Ú', Ucirc: 'Û', Uuml: 'Ü', Yacute: 'Ý', Yuml: 'Ÿ', szlig: 'ß',
  ugrave: 'ù', uacute: 'ú', ucirc: 'û', uuml: 'ü', yacute: 'ý', yuml: 'ÿ',
}

const decode = (s: string): string =>
  s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (all, name: string) => {
    if (name[0] !== '#') return NAMED[name] ?? CASE_INSENSITIVE[name.toLowerCase()] ?? all
    const code = name[1]!.toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1))
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all
  })

export const isHtml = (contentType: string | null | undefined, body: string): boolean =>
  /\b(?:text\/html|application\/xhtml\+xml)\b/i.test(contentType ?? '') || (!contentType && /^\s*<(?:!doctype html|html)\b/i.test(body.slice(0, 500)))

function imageAlt(attributes: string): string {
  // Match consecutive attributes so a quoted value is consumed before looking for the next name.
  const attr = /\s+([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/y
  for (let match = attr.exec(attributes); match; match = attr.exec(attributes)) {
    const [, name, double, single, bare] = match
    if (name.toLowerCase() === 'alt') return decode(double ?? single ?? bare ?? '').trim().replace(/\s+/g, ' ')
  }
  return ''
}

export function htmlText(html: string): string {
  const lower = html.toLowerCase()
  let out = ''
  let pre = 0
  const links: string[] = []
  const say = (raw: string) => { out += pre > 0 ? decode(raw) : decode(raw.replace(/\s+/g, ' ')) }
  for (let i = 0; i < html.length;) {
    const open = html.indexOf('<', i)
    if (open < 0) { say(html.slice(i)); break }
    if (open > i) say(html.slice(i, open))
    if (html.startsWith('<!--', open)) {
      const end = html.indexOf('-->', open + 4)
      i = end < 0 ? html.length : end + 3
      continue
    }
    const tag = /^<(\/?)([a-z][a-z0-9]*)/.exec(lower.slice(open, open + 24))
    if (!tag && !/[!?/]/.test(html[open + 1] ?? '')) { out += '<'; i = open + 1; continue } // a bare "<" in the text
    const close = html.indexOf('>', open)
    if (close < 0) break
    i = close + 1
    if (!tag) continue
    const [, slash, name] = tag as unknown as [string, string, string]
    if (SKIP.has(name) && !slash) {
      const end = html[close - 1] === '/' ? close : lower.indexOf(`</${name}`, i)
      if (end < 0) break
      if (end !== close) i = (html.indexOf('>', end) + 1) || html.length
      continue
    }
    if (name === 'pre') pre = Math.max(0, pre + (slash ? -1 : 1))
    if (name === 'a') {
      if (slash) { const to = links.pop(); if (to) out += ` (${to})` }
      else {
        const href = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(html.slice(open, Math.min(close, open + 2000)))
        const to = decode(href?.[1] ?? href?.[2] ?? href?.[3] ?? '')
        links.push(/^(?:https?:|\/|\.)/i.test(to) ? to : '')
      }
    } else if (name === 'img' && !slash) {
      const text = imageAlt(html.slice(open + tag[0].length, Math.min(close, open + 2000)))
      if (text) out += `[image: ${text}]`
    } else if (/^h[1-6]$/.test(name)) out += slash ? '\n' : `\n\n${'#'.repeat(Number(name[1]))} `
    else if (name === 'li') out += slash ? '' : '\n- '
    else if (name === 'td' || name === 'th') out += slash ? ' | ' : ''
    else if (BLOCK.has(name)) out += '\n'
  }
  return out.split('\n').map((l) => l.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim()
}
