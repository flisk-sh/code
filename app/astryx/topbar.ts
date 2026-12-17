// The task header keeps its title wide enough to read. When the chat column is too narrow for every control,
// the least needed ones move into the ... menu, in this order: Report a bug, Open in, folder, branch (the branch is the last to go).
// Pure parts, kept apart from React so tests can import them without it.
const STEPS = [1000, 920, 840, 760, 680]

export const topbarHidden = (width) => (width ? STEPS.filter((s) => width < s).length : 0)

// The menu entries for the controls that are folded away.
export function topbarItems(hidden, { report, folder, branch }) {
  const rows = [
    ['Report a bug', report], ['Open in Finder / Terminal', null],
    folder && [`Folder: ${folder}`, null], branch && [`Branch: ${branch}`, null],
  ].filter(Boolean).slice(0, hidden)
  return rows.map(([label, onClick]) => ({ label, onClick, isDisabled: !onClick }))
}
