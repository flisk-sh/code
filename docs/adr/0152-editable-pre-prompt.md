# ADR-152: Every task gets an editable pre-prompt, by default the session-naming rules

**Status:** Proposed
**Date:** 2026-12-10

## Context

The owner names every agent session by one convention (emoji, scope, verb, object; a short code; a branch name) and wants Flisk Code to give it to the model by default. Other people will want different text, or none.

Until now the only text Flisk Code added to a task's instructions was fixed: attribution, folders and the plan line for Claude Code (`claude-code.ts`), and nothing at all for the other providers.

## Decision

1. The default text lives in `app/server/pre-prompt.txt`, loaded as text when the server starts. It is the owner's session-naming rules. Its first paragraph is adapted: Flisk Code gives the model no rename tool (a task is renamed only by the person, through `PATCH /api/tasks/:id`), so it tells the model there is no `set_session_title` here and to suggest the title in its reply, instead of calling a tool that does not exist.
2. The person's choice is one field, `prePrompt`, in the existing settings file (`provider.json` in the app data folder, next to `attribution`). `null` or missing means the default; any text, up to 8000 characters, replaces it; an empty string sends nothing. A bad value in the file falls back to the default and keeps the other settings.
3. Settings → Profile has a "Pre-prompt" text box with Save and "Reset to default" (which saves `null`). `GET /api/status` returns the text in use and whether it is the default; `PUT /api/settings` takes `prePrompt`.
4. It reaches every model, read at each turn so a change applies to the next one:
   - Claude Code: appended after the fixed lines in `--append-system-prompt`. Subagents do not get it.
   - Other providers: sent as the first message, with role `system`, of every request in the turn. It is not stored in the task's history or transcript, so editing it never leaves an old copy behind.

## Consequences

- A new default in a later version reaches everyone who never edited it; a person who edited it keeps their own text until they reset it.
- The text costs input tokens on every request for the other providers (about 500 tokens for the default). Clearing it removes the cost.
- The model is told to suggest a title rather than set one. If Flisk Code later gives the agent a rename tool, the first paragraph of the default should name it.
