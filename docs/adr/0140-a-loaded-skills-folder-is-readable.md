# ADR-140: A loaded skill's own folder is readable

**Status:** Proposed
**Date:** 2026-12-08
**Amends:** ADR-129 (the consequence that files beside SKILL.md may not be readable).

## Context

ADR-129 loads a skill's text by name, and the text names its own folder (`## Skill /pr-fast-lane (folder …)`).
Skills routinely keep their instructions' detail in `references/` and their steps in `scripts/`. In the owner's
`/pr-fast-lane` run, every read of a file beside `SKILL.md` was refused with "argument names a path outside the
project root", so the model had the skill's headline but none of the material the skill points at. A skill loaded
from `~/.claude/skills` is outside the project root by construction, and for built-in models the ADR-135 card does
not apply.

Reading those files is the same trust the person already gave by typing the skill's name: its text, which the person
chose to load, is already in the model's context. Opening one bounded folder adds no reach the skill's text did not
already describe.

## Decision

1. When `loadSkills` reads a local skill, it returns that skill's folder. The task keeps these folders in memory for
   the rest of the task (never saved), like the ADR-135 grants.
2. `read_file`, `list_dir` and the path check on a `run_command` argument resolve against the project root first, then
   those folders. Each folder is its own containment boundary: a path in `~/.claude/skills/pr-fast-lane` is allowed,
   a path in `~/.claude/skills` or anywhere else is not.
3. Every existing rule still applies inside a skill folder: the secret deny list (a `.env` beside `SKILL.md` is
   refused), the app data dir, `.git`, symlinks that point out, and the file-size caps.
4. Claude (this computer) gets the same, 2026-12-11: the skill folders go to its run as read-only `readRoots`, so `Read`, `Glob`
   and `Grep` may look in them (also when the skill is a link into a hidden folder such as `~/.local/share/...`), and
   they are added with `--add-dir`. `Edit`, `Write` and `Bash` get nothing from them. Secrets and the app data
   refusals still apply.
5. Read-only. `write_file` and `edit_file` stay confined to the project root. A remote skill (ADR-129 point 4) brings
   no folder and grants nothing.
6. The model is told nothing new: the skill text already names the folder.

## Consequences

- A local skill can hand the model its references and let it run a script in its own folder (still as an ordinary
  carded `run_command`).
- The trust boundary moves from "the skill's text" to "the skill's folder". A person who installs a skill from
  somewhere untrustworthy grants its folder's contents, not the rest of their home folder. `search` still walks the
  project only.
- A thread restored after a restart does not re-load skill text, so its folders are gone; the model can ask for the
  file again only after the person names the skill again. This matches how the text itself behaves.

## Alternatives considered

- **Inline every reference file into the prompt.** Unbounded in size, stale, and scripts still need to run.
- **Raise an ADR-135 card for the skill folder.** The person already made that call by naming the skill; a second card
  per read is friction without a new decision.
- **Give skills full home access.** No: the point is one folder, not the home directory.
