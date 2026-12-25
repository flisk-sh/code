// The task header keeps its title wide enough to read. When the chat column is too narrow for every control,
// the least needed ones move into the ... menu, in this order: Report a bug, Open in, folder, branch (the branch is the last to go).
// Pure parts, kept apart from React so tests can import them without it.
const STEPS = [660, 620, 580, 540, 500]

export const topbarHidden = (width) => (width ? STEPS.filter((s) => width < s).length : 0)

// What the folder chip says, and what its menu entry says once it is folded away.
// A new task's folder and branch have the same name: one chip says it, and the folder button opens the folder.
export const sameNames = (wt) => !!wt && !wt.missing && wt.branch === `claude/${wt.name}`

export function folderLabel(agent, project) {
  const wt = agent.active?.worktree
  return wt ? (wt.missing ? `${wt.name} (folder gone)` : wt.name) : project
}

// The same for the branch chip, also shown under Environment. Null: no branch is known.
export function branchLabel(agent) {
  const wt = agent.active?.worktree
  if (wt) return wt.missing ? `folder gone: ${wt.branch}` : wt.branch
  if (agent.active?.madeBranch) return agent.active.madeBranch
  if (!agent.branch) return null
  // No task yet: say what the next one will get, not the checkout it will not touch.
  if (agent.activeId == null && agent.status.gitRepo && agent.workIn !== 'folder') return 'new worktree'
  return agent.branch
}

// The menu entries for the controls that are folded away. A folder that can be opened still opens from here.
export function topbarItems(hidden, { report, folder, openFolder, branch }) {
  const rows = [
    ['Report a bug', report], openFolder && ["Open this task's folder", openFolder],
    folder && [`Folder: ${folder}`, openFolder], branch && [`Branch: ${branch}`, null],
  ].slice(0, hidden).filter(Boolean)
  return rows.map(([label, onClick]) => ({ label, onClick, isDisabled: !onClick }))
}
