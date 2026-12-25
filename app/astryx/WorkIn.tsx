// @ts-nocheck
// Task worktrees (ADR-146): the "Work in" choice under a new task's composer, and the folder and branch chips of the
// task header. A task with a worktree shows its folder name and its real branch; any other task shows the project's.
import { Badge } from '@astryxdesign/core/Badge'
import { Button } from '@astryxdesign/core/Button'
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu'
import { Icon } from '@astryxdesign/core/Icon'
import { Tooltip } from '@astryxdesign/core/Tooltip'
import { FolderIcon } from '@heroicons/react/24/outline'
import { BranchGlyph } from './Actions'

// Two branches sharing one trunk: a worktree, as opposed to the single branch of a plain checkout.
export const WorktreeGlyph = (props) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" {...props}>
    <circle cx="6" cy="5" r="2" /><circle cx="6" cy="19" r="2" /><circle cx="18" cy="12" r="2" /><path d="M6 7v10M8 5h4a4 4 0 0 1 4 4v1M8 19h4a4 4 0 0 0 4-4v-1" />
  </svg>
)

const SHORT = { worktree: 'Worktree', folder: 'This folder' }
const CHOICES = [['worktree', 'New worktree', 'Its own folder and branch, cut from the default branch. Your checkout is not touched.'], ['folder', 'This folder', 'The project folder and the branch checked out in it.']]

/** Shown on a new task, in a git project only. */
export function WorkIn({ agent }) {
  if (agent.activeId != null || !agent.status.gitRepo) return null
  const now = CHOICES.find((c) => c[0] === agent.workIn) ?? CHOICES[0]
  return (
    <Tooltip content={`Work in: ${now[1]}. ${now[2]}`}>
      <DropdownMenu
        button={{ label: SHORT[now[0]], variant: 'ghost', size: 'sm', className: 'wt-workin', icon: <Icon icon={now[0] === 'worktree' ? WorktreeGlyph : FolderIcon} size="sm" /> }}
        items={CHOICES.map(([value, label, sub]) => ({ label: `${value === now[0] ? '✓ ' : ''}${label}: ${sub}`, onClick: () => agent.setWorkIn(value) }))}
      />
    </Tooltip>
  )
}

const press = (act) => ({ role: 'button', tabIndex: 0, onClick: act, onKeyDown: (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), act()) })

export function FolderChip({ agent, project }) {
  const wt = agent.active?.worktree
  if (!wt) return project ? <Badge label={project} icon={<Icon icon={FolderIcon} size="sm" />} /> : null
  const title = wt.missing ? `${wt.path}\nThis folder is gone. The branch ${wt.branch} is still in the repository.` : `${wt.path}\nThe worktree of this task. Click to open the folder.`
  return <span className={`wt-chip${wt.missing ? ' is-gone' : ''}`} title={title} {...(wt.missing ? {} : press(agent.openFolder))}><Badge label={wt.missing ? `${wt.name} (folder gone)` : wt.name} icon={<Icon icon={WorktreeGlyph} size="sm" />} /></span>
}

export function BranchChip({ agent }) {
  const wt = agent.active?.worktree
  if (wt) return <span className={`s20-branch-chip wt-branch${wt.missing ? ' is-gone' : ''}`} title={wt.missing ? `${wt.path}\nThis folder is gone. The branch ${wt.branch} is still in the repository.` : `${wt.detached ? 'Detached HEAD at' : 'Branch'} ${wt.branch}, read from ${wt.path}. Cut from ${wt.base}.`}><Badge label={wt.missing ? `folder gone: ${wt.branch}` : wt.branch} icon={<Icon icon={WorktreeGlyph} size="sm" />} /></span>
  if (agent.active?.madeBranch) return <span className="s20-branch-chip" title={`${agent.active.madeBranch}: the branch this task last created or pushed. The task has no worktree of its own.`}><Badge label={agent.active.madeBranch} icon={<Icon icon={BranchGlyph} size="sm" />} /></span>
  if (!agent.branch) return null
  // No task yet: say what the next one will get, not the checkout it will not touch.
  if (agent.activeId == null && agent.status.gitRepo && agent.workIn !== 'folder') return <span className="s20-branch-chip" title={`A new task gets its own worktree and branch, cut from the default branch (origin's, else main or master), not from ${agent.branch}. Your checkout is not touched. Change it under Work in.`}><Badge label="new worktree" icon={<Icon icon={BranchGlyph} size="sm" />} /></span>
  return <span className="s20-branch-chip" title={`${agent.branch}: the branch currently checked out in this project's folder. This task has no worktree of its own, so it shares that checkout.`}><Badge label={`checkout: ${agent.branch}`} icon={<Icon icon={BranchGlyph} size="sm" />} /></span>
}
