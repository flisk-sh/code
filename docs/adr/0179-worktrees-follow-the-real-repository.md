# ADR-179: A task's worktree starts from a fresh default branch and says what it cannot hold

**Status:** Accepted by the owner
**Date:** 2026-12-25
**Amends:** ADR-116 (git refusals), ADR-146 (worktrees), ADR-162 (when a worktree is kept)

## Context

A new worktree is cut from the local copy of `origin/main`, which can be weeks old (#358). Submodules are empty (#359) and Git LFS files are pointers (#360), both without a word. A repository with LFS set up loses the Changes view (#428). After a squash merge a finished task can never be deleted (#357). A default branch named `develop` or `trunk` (#398), GitHub Enterprise (#399) and a package inside a monorepo (#400) are not understood. MCP tasks edit the person's own checkout (#366).

## Decision

1. Before cutting, the default branch is fetched with a limit of 15 seconds. When that fails, the task says how old the base is.
2. The default branch is what `origin/HEAD` says, else what `git ls-remote --symref origin HEAD` answers, else the names tried today.
3. Submodules and LFS files are not fetched by themselves, because both can run programs or need credentials. The task says that they are missing and gives the command.
4. A filter section that is exactly the standard Git LFS one does not block reading status and changes. The filter is still never run. Any other filter is refused as today.
5. A branch counts as delivered when its pull request was merged at that commit, or when its changes are already in the default branch. Otherwise the person can confirm "Delete the folder, keep the branch".
6. The GitHub host is read from the remote, compared as a whole name, and accepted when `gh auth status` knows it.
7. A project folder inside a repository shows the changes under that folder. The configuration of the enclosing repository is checked in the same way.
8. Tasks made over MCP get a worktree by default, as in the page.

## Alternatives considered

- **Run `git submodule update` and LFS by default.** Convenient, but a cloned repository could then run code before the first approval.

## Consequences

- Starting a task can take up to 15 seconds longer when the network is slow.
