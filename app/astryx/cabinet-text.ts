// @ts-nocheck
// What the Cabinet page reads and says (ADR-188), apart from the page so that a test can load it.

/** The ids of a link, as the website writes them. Anything else in it is dropped. */
export const linkIds = (raw) => (typeof raw === 'string' ? [...new Set(raw.split(',').filter((id) => /^[a-z0-9][a-z0-9-]{0,39}$/.test(id)))].slice(0, 50) : [])

/** The servers to offer: all words of the search in the name or the text. */
export const matching = (more, text) => {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  return more.filter((s) => words.every((w) => `${s.name} ${s.text} ${s.group}`.toLowerCase().includes(w)))
}

/** The small line under a server. */
export const about = (s, now = Date.now()) => {
  const days = s.used ? Math.floor((now - s.used) / 86_400_000) : -1
  const n = s.tools.length
  return [
    s.state === 'pending' ? 'Say yes on the approval card to turn it on.' : '',
    s.opening ? 'Reading its tools…' : '',
    n ? `${n} ${n === 1 ? 'tool' : 'tools'}` : '',
    days < 0 ? '' : days === 0 ? 'Last used today' : days === 1 ? 'Last used yesterday' : `Last used ${days} days ago`,
    s.cannot ? '' : s.access === 'open' ? 'No account needed' : s.account ? (s.account === 'key' ? 'Uses your key' : 'Signed in') : 'Needs your account',
  ].filter(Boolean).join(' · ')
}
