# ADR-162: A worktree is kept until its task is archived and its commits are pushed, and no turn starts on a full disk

**Status:** Accepted
**Date:** 2026-12-14
**Amends:** ADR-146 (lifecycle), ADR-160 (stopped reasons).

## Context

In one day the data volume went down to 122 MB free: commands failed with `ENOSPC`, a push hook failed for no visible
reason and a thread could not be saved. The worktree folders of two tasks that were not archived disappeared, and every
turn of theirs failed.

The deletion of those two folders was not traced to the app. In the code, the app removes a task's worktree in one
place (`removeWorktree`, reached only by deleting the task, which also removes its thread), and both tasks still had
theirs. Factory runs `git worktree remove` only on its own checkouts. No thread or log on that computer names a command
that removed the two folders, so who did it is not known. The delete path still allowed losing work: it removed the
folder of a task that was not archived, and with "Delete anyway" one with commits no remote had.

## Decision

1. **Only an archived task gives up its folder.** Deleting a task that is not archived, and has a worktree folder on
   disk, is refused: "Archive this task first." A folder that is already gone, or that another task still uses, does
   not block the delete.
2. **A worktree with commits on no remote is kept, also with "Delete anyway".** Counted over the folder's `HEAD` and the
   task's branch, against the remote-tracking refs. If git cannot say, the folder is kept. A repository with no remote
   has nowhere to push, so this check does not apply there; the branch stays. Changed by ADR-179: work that is already
   in the default branch does not count, and the person can agree to delete the folder while the branch stays.
3. **Under 500 MB free on the data folder's volume, no turn starts.** The task shows "Stopped: disk almost full,
   N MB free" (ADR-160), and the message route answers with code `disk-full`. When free space cannot be read, the turn
   starts.

## Consequences

- Deleting a task with a worktree takes two steps: archive, then delete.
- A branch whose pull request was squash-merged and deleted on the remote counts as not pushed: that task can only be
  deleted after the branch is pushed again.
- A push to a plain URL does not move a remote-tracking ref, so those commits count as not pushed until a fetch.
- The check is at the start of a turn. A disk that fills during a turn still fails as before.
- The app cannot stop a command an agent or a person runs from removing a folder; ADR-160 restores it.

## Alternatives considered

- **Delete the task but leave its folder.** Folders nobody owns would pile up on the disk.
- **Refuse when the branch has commits outside the default branch.** Would keep every pushed, unmerged branch.
