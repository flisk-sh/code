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

5. Update 2026-12-25 (issues 376, 378, 379, 380, 466, 467):
   - What is typed after the name, up to the next skill, fills `$ARGUMENTS`, `$ARGUMENTS[0]` and `$1`. Claude Code now counts from `$0`; a skill that uses neither `$0` nor `$ARGUMENTS[n]` is read the older way, where `$1` is the first. A placeholder with no argument, `\$1`, and a `$1` inside braces (awk) stay as written. Named arguments (`arguments:` in the frontmatter) are not filled in.
   - The name is found in capitals, quotes and parentheses, and between two separate code blocks. When code fences do not pair up, everything from the first to the last is still code.
   - A skill that is named or present but cannot be used is never silent: the thread gets a "not loaded: reason" row, and the `/` list shows it with the reason. `/plugin:skill` is refused with the reason, since plugins are not read.
   - Command files load too (issue 377): `.claude/commands/ship.md` is `/ship` and `.claude/commands/team/release.md` is `/team:release`, one folder deep. A skill wins over a command of the same name in the same place. A command brings no folder (ADR-140). Its shell lines (`` !`cmd` ``) and `@file` are plain text here: nothing is run or read.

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
