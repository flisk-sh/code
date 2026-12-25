# ADR-134: The Changes view gets the diff text of one listed file

**Status:** Accepted
**Date:** 2026-12-07
**Narrows:** the Git panel rule that the repository's diff text is never sent to the page. `/api/git` still keeps it.

## Context

The right panel could say which files changed, not what changed in them. The chat page renders model output (ADR-105),
so what it gets from the repository stays small and named.

## Decision

`GET /api/changes`, behind the same Host, Origin and token guard as `/api/git`, lists what differs from where the
branch left origin's default branch (else `main` or `master`, else `HEAD`), plus untracked files. With `?path=` it
returns the text of one file.

1. **Only a listed file is opened.** The path asked for must equal a listed one. Anything else is 404.
2. **Secret and ignored files are not listed.** The deny list (ADR-117) is applied to tracked and untracked names, and
   so are the two wider patterns of git's own excludes: a name that starts `.env`, a file name that starts
   `credentials`. The list says how many files were left out for their names. To count the tracked ones the server asks
   git for the changed names alone (`--name-only`), outside `git_read`; no text of those files is read.
3. **Links are not followed.** An untracked file is read only when it is a plain file inside the project.
4. **A repository root only.** `git.ts` scans a repository's config only where `.git` is (ADR-116). Nothing is listed
   either when `core.worktree` sends git to another folder.
5. **Masked: saved provider keys and known token shapes.** A value that only has a secret-sounding name is not
   masked, so code is shown as written. When masking would change the number of lines, a note is sent instead.
6. **A note instead of text** for a binary file, a link, a diff over 200,000 characters, any line over 2,000
   characters and an untracked file over 200 KB. At most 500 files are listed. Untracked files are read for their
   line counts up to 5 MB in all.
7. The text goes to the page, not to a model.

For this, `buildArgv` allows `diff --merge-base`, and a `:(literal)` path may hold `*`, `?`, `[` or `\`, because git
globs nothing there. The secret check still applies. Both also hold for the model's `git_read`.

## Consequences

- A secret written into an ordinary file, in a shape Flisk Code does not know, is shown on the page. So is the middle
  of a private key when the changed lines do not include its first line.
- Script that got into the chat page could read changed files through this route.
- The base is the default branch, not a pull request's base. A rename shows as a delete and an add.

## Alternatives considered

- **Names and counts only.** Rejected: the point of the view is to read the change.
- **Mask whatever is assigned to a secret-sounding name**, as for tool output. Rejected: it rewrites ordinary code
  such as `token: string`.
