// Lower case at the same length, so an offset in it is an offset in the text. Only İ grows (to two) in toLowerCase.
const fold = (s: string) => s.replaceAll('İ', 'i').toLowerCase()

// Where `q` starts in `text`, ignoring case; matches do not overlap.
export function matchOffsets(text: string, q: string): number[] {
  const out: number[] = []
  const hay = fold(text)
  const needle = fold(q)
  if (!needle) return out
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) out.push(i)
  return out
}

// What Cmd+F looks through: every row of the thread, and the changed-files card under the last reply.
export const FIND_ROOTS = '[data-call], .fl-changes'

// Ranges of every case-insensitive match of `q` in the text under `root`. Text that is folded away (a collapsed group,
// a closed file) is skipped: a match nobody can see would count and scroll to nothing.
export function findRanges(root: Node, q: string): Range[] {
  const out: Range[] = []
  if (!q) return out
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (n.parentElement?.checkVisibility?.() === false) continue
    for (const i of matchOffsets(n.nodeValue ?? '', q)) {
      const r = new Range()
      r.setStart(n, i)
      r.setEnd(n, i + q.length)
      out.push(r)
    }
  }
  return out
}

// The task list under the search box: the server's answer once it is for this very text; until then (and when the
// server cannot answer) the names, so a pause in typing does not flash an empty list.
export function taskMatches(title: string, id: string, query: string, found: { q: string; ids: string[] | null } | null): boolean {
  const q = query.trim()
  if (!q) return true
  if (found && found.q === q && found.ids) return found.ids.includes(id)
  return title.toLowerCase().includes(q.toLowerCase()) || (found?.ids?.includes(id) ?? false)
}
