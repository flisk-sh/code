// Babysit PRs (ADR-156): the words and the decisions the UI needs, with no React so they are tested on their own.

export type Watch = { id: string; task: string; url: string; number: number; title?: string; days: number; state: string; why?: string; until: number; plan: number[] }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const SHOWN = 4

export const stateLabel = (state: string): string => state.replace('-', ' ')

const clock = (ms: number): string => {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

// "checks 14:03, 14:06, 14:12, 14:24, then hourly until Dec 19". The server sends the timestamps, this only words them.
export function planText(plan: number[], until: number): string {
  if (plan.length === 0) return 'no checks planned'
  const first = `checks ${plan.slice(0, SHOWN).map(clock).join(', ')}`
  if (plan.length <= SHOWN && until <= plan[plan.length - 1]) return first
  const end = new Date(until)
  return `${first}, then hourly until ${MONTHS[end.getMonth()]} ${end.getDate()}`
}

// The mode chip: Babysit is Autopilot plus a chosen task or a watch that is working on it (not planned, green or done).
const LIVE = ['waiting', 'checking', 'fixing', 'needs-you']
export const chipMode = (mode: string, chosen: boolean, watches: Pick<Watch, 'state'>[]): string =>
  mode === 'autopilot' && (chosen || watches.some((w) => LIVE.includes(w.state))) ? 'babysit' : mode

export const openUrls = (prs: { url?: string; state?: string }[] = []): string[] => prs.filter((p) => p?.state === 'open' && p.url).map((p) => p.url as string)

// Open PRs of the task that no watch holds yet (a finished watch still holds its PR).
export const unwatched = (open: string[], watches: Pick<Watch, 'url'>[]): string[] => open.filter((u) => !watches.some((w) => w.url === u))
