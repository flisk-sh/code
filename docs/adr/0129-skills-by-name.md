# ADR-129: A skill the person types by name

**Status:** Proposed
**Date:** 2026-12-07
**Amends:** ADR-112 (no skills in MVP)

## Context

The owner typed `/pr-fast-lane` in Flisk Code and nothing found it. Claude Code is started with no settings, skills or slash commands (ADR-125), so that permissions and hooks from outside cannot skip an approval.

## Decision

1. Each `/name` standing as its own word, anywhere in a message, loads `<project>/.claude/skills/name/SKILL.md`, else `~/.claude/skills/name/SKILL.md`, and sends its text to the model with that turn, at most 8 a message. It works for every model. Claude Code's built-in skills are not files on disk and cannot be loaded.
2. The project's folder first, then the person's own, else `flisk-sh/flisk-skills` at one commit pinned in `app/server/skills.ts`. A project skill wins a shared name (update 2026-12-08: project skills are read too, so the project sees the skills it ships).
3. Only the text. Frontmatter is dropped, nothing is run, and the launch flags do not change.
4. A remote skill is outside content (ADR-115): after one is loaded, the task allows no command by itself, neither an exact command allowed earlier nor Autopilot. The thread row names the repository and commit. Each file is capped at 20,000 bytes; the index and texts are read once and kept in memory.

5. Update 2026-12-25: a skill is found, or refused aloud.
   - Command files load too: `.claude/commands/ship.md` is `/ship`, `.claude/commands/team/release.md` is `/team:release`. A skill wins over a command of the same name. A command brings no folder (ADR-140). Shell lines (`` !`cmd` ``) and `@file` in it are plain text here: nothing is run or read. A Claude Code plugin's skill is refused with the reason.
   - Arguments are filled in as Claude Code does: `$ARGUMENTS` is all text after the name, up to the next named skill. `$0` or `$ARGUMENTS[0]` is the first word or quoted phrase, `$1` the second. A number with no argument stays, `\$1` is a literal `$1`. The `arguments:` names of the frontmatter are not filled in.
   - Capitals count. A name in quotes or brackets loads when there is such a skill, and is otherwise text. Text between two code blocks is read; when the fences do not pair up, everything from the first to the last is output.
   - The list shows a skill that is there but cannot be used (too large, a name with a space, a link to another file), with the reason.

Ranker ranks repositories and `flisk-sh/flisk-tools` is a catalog of links to other people's repositories; neither holds skills of its own, so neither is a source.

## Consequences

- The app calls raw.githubusercontent.com when the skill list opens, or a message names a skill the person does not have. Offline, only their own skills load.
- Newer remote skills arrive only when the pin is moved.

- Every tool call a skill leads to is asked about as before.
- A skill that needs tools Flisk Code does not give (subagents, workflows) can only be followed in part.
- Files beside `SKILL.md` are outside the project. A local skill's own folder is readable for the rest of the task
  (ADR-140); a remote one brings no folder.
- Typing `/` in the message box lists the skills and completes the word at the caret.
- A pasted text with `/name` in it loads that skill too; the thread shows each one loaded.
