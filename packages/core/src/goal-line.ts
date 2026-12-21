/** A turn's outcome line, "GOAL: done|not done|needs owner - why" (ADR-164), read without a pattern that backtracks. */
export function goalLine(line: string): { state: string; note: string } | null {
  const hit = /^[ \t>*_-]*GOAL:[ \t*_]*(done|not done|needs owner)(.*)$/i.exec(line)
  if (!hit) return null
  const rest = hit[2]!.replace(/^[ \t*_.]+/, '')
  if (rest === '') return { state: hit[1]!.toLowerCase(), note: '' }
  if (!/^[-–—:]/.test(rest)) return null
  return { state: hit[1]!.toLowerCase(), note: rest.replace(/^[-–—:]+[ \t*_]*/, '') }
}
