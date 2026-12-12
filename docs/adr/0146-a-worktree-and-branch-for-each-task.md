# ADR-146: A task can work in a git worktree and branch of its own

**Status:** Proposed
**Date:** 2026-12-09
**Amends:** ADR-135 (the project is one folder), the pull-request lookup of the task list.

## Context

Every task shared the project's checkout. The top bar showed the folder name and the branch checked out in it for
every task, which is wrong for a task that has its own work, and the pull-request icons were looked up by that one
branch. Two tasks edited the same files and switched the same branch.

## Decision

1. **Work in: This folder | New worktree**, chosen on a new task in a git project, default New worktree, remembered in
   the page. A folder that is not a git repository root shows no choice and works as before. If the worktree cannot be
   made, the task works in the project folder and its first row says why.
2. **A new worktree** is `git worktree add --no-track -b claude/<slug>-<6hex> <folder> <base>`. The folder is
   `<dataDir>/worktrees/<project hash>/<slug>-<6hex>`, or `<project>/.claude/worktrees/` when the repository already
   has that folder. The base is the default branch (`origin/HEAD`, else `main`, else `master`), else the checkout's
   HEAD; the first row of the task says which. The main checkout's files and branch are not touched.
3. **The folder is the task's root** for every tool: file tools, `run_command`, git tools, the Git panel, Changes, Undo,
   Claude (this computer)'s working folder and hook checks, approvals' path checks and the exact-command key. The
   refusal of paths inside the data folder does not apply to a root inside `<dataDir>/worktrees`; every other refusal
   (secrets, `.git`, links out of the root) does.
4. **The top bar** shows the worktree's folder name (tooltip: full path; click opens it) and the branch read from that
   folder (`git rev-parse --abbrev-ref HEAD`; a detached HEAD shows the short commit), with a worktree icon. A task
   without a worktree keeps the project folder and `checkout: <branch>`.
5. **Pull requests, the Git panel and Changes** use the task's folder (`?task=<id>` on `/api/git` and `/api/changes`).
6. **Lifecycle.** Deleting a task removes its worktree with `git worktree remove` and then `git worktree prune`. A
   worktree with uncommitted files is kept, and the page asks before removing it anyway. The branch always stays, so
   committed work is never lost with the folder. The main checkout is never removed. The worktree is saved in the
   thread and comes back after a restart. A folder that is gone shows "folder gone" and a sentence on the next
   message, and deleting that task only prunes. Archiving keeps the folder.
7. **Security.** A saved path is used only inside the two worktree folders (a thread file can be edited, and its path
   becomes the root of every tool). Branch names are built from `[a-z0-9-]` and checked against a pattern, so no leading
   dash, no `refs/`, no `..`. git always gets a fixed argv, never a shell, with the same forced config as `git_read`
   (hooks off, no fsmonitor, no pager); the repository's own hooks do not run on checkout.

## Amendment 2026-12-11: partial clones

A blobless clone has to fetch the files of the base branch from origin, and the hardened git environment (no global
config, no prompts) has no credentials, so the worktree failed and the task silently worked in the project folder, on
the person's own branch with their unsaved changes. Now: (1) when git fails for that reason, the same command is tried
once more with the person's own `credential.helper` and `credential.<url>.helper` keys from their global git config
(never a repository's config); (2) if the base still cannot be fetched, the worktree is cut from the checkout's HEAD,
which is on disk, and the thread says so. The checkout, its branch and its changes are not touched either way.

## Consequences

- Two tasks no longer touch the same files unless one is a fork: a fork shares its parent's folder and never removes it,
  so deleting the parent can leave the fork with a gone folder.
- Dependencies (`node_modules`) and ignored files are not in a fresh worktree.
- A worktree under the data folder is outside the project's own tooling paths (editors, CI caches); the tooltip gives
  the path and a click opens it.
- Pull requests are found by the task's real branch. A task that switches its branch is followed live.

## Alternatives considered

- **Always `<project>/.claude/worktrees`.** Puts untracked folders in the person's checkout.
- **A branch in the shared checkout.** Still one set of files for every task.
- **Remove the worktree when a task is archived.** Unarchiving would then find no folder.

## Amendment: only what the task itself did is its own (2026-12-12)

A task without a worktree was shown the pull requests of whatever branch the shared checkout was on, and every pull
request link in any command output, so reading a document full of links gave the task those pull requests (and Babysit
could propose to fix them). Now a branch or pull request is a task's own only when it is its worktree's branch, a branch
the task created or pushed, or a link `gh pr create` printed (`packages/core/src/task-git.ts`). The shared checkout's
branch is never looked up. It still shows as `checkout: <branch>` until the task makes a branch.

Given up: a pull request opened another way (a connector tool, or `git push` with no branch name) is not linked.
