# ADR-143: The Files tab shows the text of one listed file

**Status:** Accepted
**Date:** 2026-12-09
**Amends:** ADR-134 (what `/api/changes` sends).

## Context

The owner could not open a document the agent had just written. The Files tab drew the tree first and, under it, only
status and the task's diff. A file the task had not changed said so and showed nothing. In a repository with many
changed files the diff was far below the tree. The Document tab shows the latest reply, not a file.

## Decision

1. `GET /api/changes?path=…&view=text` returns the file as it is now. Every rule of ADR-134 applies: only a listed
   file, no secret names, links not followed, saved keys and token shapes masked, the same size and line limits.
2. The Files tab shows either the tree or the one picked file, with a way back.
3. The picked file opens on its content. Markdown is rendered; the page's `img-src 'none'` keeps images in it from
   loading. Other files are shown as code. A file the task changed also has a Changes view.

4. When git cannot compare with the default branch (a partial clone that cannot download), the list is made against
   `HEAD`, so it still opens. Committed work is then not listed.

## Consequences

- Script that got into the chat page could read the whole text of changed and untracked files, not only their diffs.
- A file that matches the default branch, is ignored by git, or sits in another allowed folder (ADR-135) cannot be
  read. The tab says so; the task's diff still shows where there is one.

## Alternatives considered

- **Open any file in the project.** Not needed for this, and widens what the page can read.
- **Open files in the Document tab.** That tab follows the latest reply; a picked file would be replaced by it.
