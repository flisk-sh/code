# Known limits

This page lists what flisk-code does not do yet, compared with Claude Code, and the real gaps found while writing the quickstart. Each gap is also a line starting with `GAP:` in the task report. Nothing here is a promise of a date.

## Gaps that block a first run

### Launch link

The launcher prints a one-time link, `http://127.0.0.1:<port>/index.html#<token>`, to the terminal only. It works once, because the page exchanges the token for an HttpOnly cookie through `POST /session`. The bare `/` URL and `/api/*` routes return `403` without a session, by design. If the link is used or lost, restart the launcher.

### No project directory argument

The launcher uses the working directory as the project root unless you pass one optional `[dir]`. A second word is an error (`unexpected argument`, exit 2), and so is a path that is not a folder (`not a project folder`, exit 2). `cd <project>` first, or pass the folder.

### Smoke script needs a person for the write

`bun bin/smoke.ts --mock` exists. It runs one Co-pilot task against the mock provider on a temp project. The task writes a file, so the run stops at the `write_file` approval card, which the smoke never decides. It fails after 120 seconds with `FAIL agent idle` and exits 1. It is not an unattended green check. The unattended readiness checks are `bun test`, `node scripts/check-budget.mjs`, `bun bin/flisk-code.ts doctor` and `node scripts/m0-gates.mjs`.

### `version` exits 1

`package.json` has no `version` field, so `bun bin/flisk-code.ts version` exits 1 with `no version field`.

### Inference key by environment variable

`FLISK_INFERENCE_KEY` is not read by the app. It only changes the report of `scripts/m0-gates.mjs`. The key is pasted in the UI or stored in `~/.flisk-code/key` (mode 0600).

### Claude (this computer)

Off unless you start with `--ai-login claude`. It is your own Claude Code (2.1.295 or later, signed in with `claude auth login`) working in the project, behind Flisk Code's approval step ([ADR-125](adr/0125-external-agent-behind-our-approvals.md)). Open the approvals page, or a run waits and each card expires after 10 minutes.

- **What it reads goes to Anthropic** under your own account, without Flisk Code's output redaction (ADR-117).
- **An approved command is not sandboxed, and this is wider than `run_command` (ADR-119).** It is a shell string with your `HOME` and `USER`, and it can read anything your account can.
- **Only Edit and Write can be undone.** What a command did is not recorded.
- **Searches over a folder** are kept away from secret files by Claude Code's own deny rules, not by Flisk Code. Treat that as best effort.
- **An approved command can see the run's hook token.** With it, it can raise extra approval cards in that run. It cannot approve them.
- **Your Claude settings do not apply:** no user or project settings, hooks, permissions, MCP servers, skills, `CLAUDE.md` or `AGENTS.md`. Managed settings still apply; if they turn hooks off, the run is refused.
- Only Read, Glob, Grep, Edit, Write and Bash. No web, no subagents, and Claude Code's own background-command option is off.
- **An approved command can leave processes running** after the turn ends or after Stop, for example with a trailing `&`. Flisk Code does not track or stop them. Read the command on the card.
- **Another folder is asked for, per task** ([ADR-135](adr/0135-another-folder-for-one-task.md)). A file tool aimed outside the project raises a card; Autopilot does not answer it. It lasts until Flisk Code restarts, and the Git panel and Changes tab do not show that folder. Other models stay inside the project.
- A project that is your home folder, or contains it, is refused. Writes to `.git`, `.github`, `.claude` and `.mcp.json` are refused, as are writes through a symbolic link and arguments too long for the approval page (100,000 characters).
- A turn can run for 30 minutes and can be stopped. A browser may drop the request before that; the run goes on and the page keeps polling. While it runs, the task takes no second message and no undo.
- Claude Code keeps its own session for the task. Turns made with another provider are not part of it.
- A restart of Flisk Code stops runs. If the server is killed outright, `claude` can outlive it; its hooks then fail, and failing hooks block.
- macOS and Linux only.
- Anthropic's terms for this are not settled (ADR-125). It is for the owner of the computer only.

## Compared with Claude Code

### Streaming UI

Replies are not streamed. The provider call returns the whole reply (`packages/core/src/provider.ts`), with a 60 second timeout and up to 3 attempts. A long answer appears only when it is finished.

### Long context

There is no compaction or summarising. The loop drops the oldest message units to fit a fixed budget (`packages/core/src/loop.ts`). Earlier context can silently leave the model's view. Start a new task for unrelated work.

### Turn length

A turn stops after 6 model steps by default (`app/server/agent-runtime.ts`, `maxSteps`), where each step is one model call that may request tools, and reports `max_steps`. Long, multi-step refactors need several turns.

### Output size

Tool output is truncated to a byte cap. `run_command` keeps up to 1 MB per stream. `web_fetch` defaults to 512 KB.

### Skills, MCP, subagents, hooks

Typing `/name` loads that skill's text from the project's `.claude/skills`, then `~/.claude/skills`, then `flisk-sh/flisk-skills` at one pinned commit (ADR-129). Claude (this computer) starts subagents with its own tool (ADR-130); every other provider can fan out with the `subagents` tool, or with a `workflow` script (ADR-137, ADR-138). Both run read-only agents: up to 16 tasks per `subagents` call, up to 100 agents per workflow, 5 at a time. A workflow script runs in the app, so its call is an approval card. Claude is asked to end commits and pull requests with Flisk Code attribution; this is an instruction, not a check, and not a cryptographic signature. There is no MCP client and no user-facing hook or custom slash-command system. Connectors are deferred to M5 (ADR-108), and the app holds no connector tokens.

### Modes

Two modes. **Co-pilot** (the default) shows an approval card for every change and command. **Autopilot** runs them without asking, after one confirmation on the approvals page per launch ([ADR-126](adr/0126-co-pilot-and-autopilot.md)). There is no read-only mode.

In Autopilot:

- **A shell command is not sandboxed and nobody reads it first.** It can read and send anything your account can: keys, other projects, the network. This holds for Claude's `Bash` above all, and for `run_command`. Text in a file or a web page can talk the model into it.
- **Another folder still asks** (ADR-135). After you allow it, changes there run without asking too.
- **Refusals cover the file tools, not commands.** A command can write outside the project, into `.git` or `.claude`, or read secret files.
- **Build files are not special.** `package.json`, a `Makefile` or a script can be changed, and run later by you.
- **Only file edits can be undone**, and the decision log shows what ran (`auto: true`) only if no command altered the log.
- **A command can reach Flisk Code itself.** It runs as you, so it can read the app's data folder.
- **One confirmation covers the launch.** After it, the main page can switch any task to Autopilot without asking again.
- `web_fetch` still asks.
- **Stop** exists for Claude (this computer). A turn of a hosted model has no Stop button; it ends after 6 steps, and switching to Co-pilot makes its next call ask.

### Model and provider

One hosted provider by default, flisk-inference, with one default model, `flisk-wolf-chat`. There is no silent fallback to another model (ADR-120). Replies may be capped at 8192 output tokens (`MAX_TOKENS_CAP`).

### Undo scope

Undo covers file writes that the journal recorded for a task. It does not reverse shell commands, web fetches, or changes made outside the agent. It refuses with `409` when it cannot restore cleanly.

### Git

The Git panel is read-only. `git_read` is read-only too. `git_write` (commit, branch, checkout) is a write, so it needs approval like any write. Refused flags and repo-config execution keys are refused (ADR-116).

**Changes** ([ADR-134](adr/0134-changes-view-sends-one-files-diff.md)) compares with where your branch left origin's default branch (else `main` or `master`), not with a pull request's base. A rename shows as a delete and an add. Secret and ignored files are not listed, and neither is any file whose name starts with `.env` or `credentials` (`CredentialsForm.tsx` too). The tab says how many were left out for their names, and does not name them; your global gitignore is not read, so extra untracked files can show. A project folder that is not the repository root lists nothing. Binary files, links, very large and minified files show a note instead of text. Only saved keys and known token shapes are masked.

### Parallel execution

What is recorded is which subagents one reply started (Claude's own, or a provider's `subagents` call), and when subagents and commands started and ended. There are no phase names, and no tokens, cost or model per subagent. Stop ends the whole run, not one subagent or command, and a command's output appears when it ends. Threads saved before the times were recorded, and whatever was running when Flisk Code closed, show no duration.

### Platform

`--open` works on macOS and Linux only. Elsewhere the launcher prints the URL.

## Sandboxing and security notes

- **`run_command` is not a sandbox.** It takes an argv array, runs with `shell: false`, a fixed working directory under the project root, an environment allowlist, and a process-group kill on cancel (ADR-114). A validator denies shells, wrapper programs and interpreters by name. The approval card is the control on what runs.
- **Approved commands can read same-user secrets.** Until an OS sandbox exists, an approved command runs as you and can reach files your account can read (ADR-119).
- **Secret-path deny list is best effort.** File access checks the resolved path against the deny list, and output redaction is best effort (ADR-117).
- **Approval residuals.** The second-origin approval and the 0600 key file carry accepted residuals (ADR-105, ADR-106).
- **`web_fetch`** resolves once, denies private and reserved ranges, pins the IP, and re-checks each redirect (ADR-113).
- **Reporting.** [SECURITY.md](../SECURITY.md) asks reporters not to open a public issue. Its private reporting channel is still an owner placeholder.
- **Stop and hosted models.** Stop ends a running command and starts nothing new. A model request already sent is left to end, and its answer is dropped. A `web_fetch` already running ends on its own.
- **Allowed commands** (ADR-132) match the command line, not what it runs. A shell command that fetches from the network does not count as outside content.
