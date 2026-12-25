# ADR-153: An agent key and an MCP that drive tasks, in Co-pilot only

**Status:** Accepted for the owner's local app
**Date:** 2026-12-11

## Context

The owner wants another agent (Claude Code in another app) to try Flisk Code the way a person does: create a task, send it messages, read what happens. The API took only the in-memory bearer token and the page's cookie, so no outside program could reach it.

## Decision

1. `--agent-api` (Mac: `defaults write sh.flisk.code agentApi -bool true`) writes `~/.flisk-code/agent-api.json` (mode 0600) with the loopback URL and a fresh key. It is removed at shutdown. Off by default. Since ADR-172 every running app also has its own file, `~/.flisk-code/agent-api/<pid>-<port>.json`, with its project folder; the MCP picks the app whose project holds the folder it was started in, and an app removes only its own file.
2. The key reaches only: `GET /api/status`, `/api/models`, `/api/tasks`; `POST /api/tasks`; `GET /api/tasks/<id>` (one task's summary, read-only); `GET` and `POST /api/tasks/<id>/messages`; `POST /api/tasks/<id>/stop`; and, since ADR-156, `GET` and `POST /api/babysit` (read and propose watches; starting, changing or removing one at `/api/babysit/<id>` stays refused). Anything else is refused, and so is any request with an `Origin`, `Sec-Fetch-Site` or cookie header, which a web page would send.
3. A task it creates is always Co-pilot, and it cannot change a task's mode or confirm Autopilot. Approvals stay on the approval origin, which it has no key for, so every write and command still waits for the person's card.
4. `bin/flisk-code-mcp.ts` is a stdio MCP server over that key, with `create_task`, `send_message`, `read_task` (`full: true` shows messages whole), `task_status` (the summary as JSON: working, waiting, folder `dir`, `branch`, `worktree`, `lastStop`, `worktreeError`, pull requests), `wait_task` (polls the one-task route every second and returns when a message, working, waiting or stop changes, or at its timeout), `list_tasks` and `stop_task` (ADR-156 adds `babysit_add`, `babysit_list` and `babysit_status`).
5. Update 2026-12-25 (issues 365, 368, 369): `create_task` waits for an early refusal as `send_message` does, and answers with the reason and the id of the task it made. `read_task` answers with the newest messages, at most about 60,000 characters or `limit` messages, and names the `since` that reads the rest; with `since` it reads forward from there. `wait_task` returns at once when the task waits for the person or is not working.

## Consequences

- Any program running as the owner can read the key file and drive tasks. It cannot change anything in the project without the owner approving it, but it can read the transcript, start turns and spend the model's usage.
- Tasks it makes appear in the app like the person's own.
