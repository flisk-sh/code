# ADR-135: The person can allow another folder for one task

**Status:** Accepted
**Date:** 2026-12-07
**Amends:** ADR-125 point 4 (reads and writes inside the project only) and ADR-126 point 3 (path confinement).

## Context

The project was one repository and the owner asked for work in the one next to it. Claude (this computer) was refused
with `path escapes project root`, nothing asked the person, and "yes do it" had nothing to act on. The model told the
owner to run `claude` in a terminal. Nothing was built.

## Decision

1. **A file tool aimed outside raises a card**, not a refusal. It names one folder: the repository that holds the path,
   else the folder it is in. Claude (this computer) only.
2. **Only the person answers it, on the approval origin** (ADR-105). Autopilot does not (ADR-126), and it cannot be
   allowed as an exact command (ADR-132).
3. **Never offered:** a secret path, anything inside `.git`, the home folder or above it, `/System` (macOS mounts the home
   folder a second time under it), a hidden folder or `Library`
   directly in the home folder, a folder that holds or sits in the Flisk Code data folder, and a `.claude` or `.github`
   folder that is not a repository.
4. **For that task, until Flisk Code restarts.** Held in memory: a command could write the thread file, so a saved grant
   would let a command give the next launch more access.
5. **The same session carries on.** Claude Code takes its folders from the command line only. With 2.1.332, a hook
   "allow" does not open a folder outside the working folder under `--restricted`; `--add-dir` does. So after a grant the
   run is ended and its session resumed with `--add-dir`, with a note that the folder is open.
6. **Inside an allowed folder every rule of the project applies:** secret and `.git` refusals, protected folders,
   refused writes through links, a card for each change in Co-pilot, and the undo journal. Claude Code's deny rules
   for secret files also cover added folders (checked with 2.1.332). It loads no `CLAUDE.md`, settings, hooks, skills
   or MCP servers from them.
7. **It counts as outside content** (ADR-132 point 4): allowed exact commands ask again in that task.
8. **Claude is told** to ask by trying, not to send the person to a terminal, and not to use the shell instead.
   `--system-prompt-snapshot off` makes this reach a session begun earlier.

## Consequences

- A repository's text can ask for another folder. The card is the only thing between that and the access, so it names
  the folder and the call that asked.
- The run is ended in the middle: a subagent or call running beside the one that asked is stopped and may be repeated.
- The Git panel and the Changes tab still show the project only. Undo covers the other folder.
- Commands were never confined to the project (ADR-119); this does not change that.
- The built-in models stay limited to the project.

## Alternatives considered

- **Switch the project folder** (the Mac app's Choose Project Folder). The person has to know it, restarts, and starts a
  new task.
- **A launch flag for extra folders.** Does not help when the need appears during a task.
- **Open sibling repositories by default.** Widens access without a decision.
