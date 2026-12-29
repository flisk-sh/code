# Known limits

This page lists what flisk-code does not do yet, compared with Claude Code, and the real gaps found while writing the quickstart. Each gap is also a line starting with `GAP:` in the task report. Nothing here is a promise of a date.

## Gaps that block a first run

### Launch link

The launcher prints a one-time link, `http://127.0.0.1:<port>/index.html#<token>`, to the terminal only. It works once, because the page exchanges the token for an HttpOnly cookie through `POST /session`. The bare `/` URL and `/api/*` routes return `403` without a session, by design. If the link is used or lost, restart the launcher.

### Project directory argument

The launcher uses the working directory as the project root unless you pass one optional `[dir]`. A path-like word (starting with `.` or `~`, or containing `/` or `\`) or an existing directory name that is not a built-in command dispatches to `start` (`bin/subcommands.ts`); a bare unknown word is rejected as `unknown command` (exit 2). `flisk-code doctor` runs the doctor command even when a folder named `doctor` exists, while `flisk-code ./doctor` opens that folder as the project. A second word is an error (`unexpected argument`, exit 2), and so is a path that is not a folder (`not a project folder`, exit 2). `cd <project>` first, or pass the folder.

### Smoke script

`bun bin/smoke.ts --mock` runs one Co-pilot task against `scripts/mock-inference.ts` on a temp project, approves the `write_file` card on the approval origin, checks `NOTES.md`, and verifies undo. The full unattended readiness checks are `bun test`, `bun bin/smoke.ts --mock`, `node scripts/check-budget.mjs`, `bun bin/flisk-code.ts doctor` and `node scripts/m0-gates.mjs`.

### Inference key by environment variable

`FLISK_INFERENCE_KEY` is not read by the app. It only changes the report of `scripts/m0-gates.mjs`. The key is pasted in the UI or stored in `~/.flisk-code/key` (mode 0600).

### Claude (this computer)

Off until you pick one of its models in the model picker and confirm on the approvals page, or start with `--ai-login claude`. It is your own Claude Code (2.1.295 or later, signed in with `claude auth login`) working in the project, behind Flisk Code's approval step ([ADR-125](adr/0125-external-agent-behind-our-approvals.md)). Open the approvals page, or a run waits and each card expires after 10 minutes.

- **What it reads goes to Anthropic** under your own account, without Flisk Code's output redaction (ADR-117).
- **An approved command is not sandboxed, and this is wider than `run_command` (ADR-119).** It is a shell string with your `HOME` and `USER`, and it can read anything your account can.
- **The remembered "on" can be forged.** It is a file, `~/.flisk-code/ai-login`. A command (approved, or run in Autopilot) or another program of yours can write it, and Claude is on from the next start.
- **Only Edit and Write can be undone.** What a command did is not recorded.
- **Searches over a folder** are kept away from secret files by Claude Code's own deny rules, not by Flisk Code. Treat that as best effort.
- **An approved command can see the run's hook token.** With it, it can raise extra approval cards in that run. It cannot approve them.
- **Your Claude settings do not apply:** no user or project settings, hooks, permissions, skills, `CLAUDE.md` or `AGENTS.md`. Only the servers of the cabinet (ADR-188) and one MCP server passed explicitly via `--mcp <name>` reach Claude; user/project `.mcp.json` files are ignored. Managed settings still apply; if they turn hooks off, the run is refused.
- Tools: Read, Glob, Grep, Edit, Write, Bash, Agent, TodoWrite, Workflow, Monitor, TaskStop, WebFetch and WebSearch. Background commands (`run_in_background`, Monitor) and background subagents are allowed, and each command or tool call they make is judged as in the foreground: the same card, or the same read-only path. Starting a subagent, TodoWrite and TaskStop need no card.
- **WebFetch and WebSearch always ask, also in Autopilot.** An address or query can carry what Claude read out of the machine, and a web page can talk it into that. Long text, and domain lists over 50 entries or the card size, are refused. This and the short list of ADR-183 are the exceptions to Autopilot allowing every call (ADR-148).
- **A Workflow can run from `scriptPath`**: a plain file inside the project or an allowed skill folder, after the real path is resolved (a link out, a secret file and `.git` are refused). A relative path counts from the folder Claude Code runs in; without that folder it is refused. Saved workflows (`name`) are refused.
- **Still not allowed:** isolation (worktrees) for subagents, other tools, and any argument not listed. A background command or subagent can outlive the turn; Stop ends the run, but Flisk Code does not track processes left behind.
- **An approved command can leave processes running** after the turn ends or after Stop, for example with a trailing `&`. Flisk Code does not track or stop them. Read the command on the card.
- **Another folder is asked for, per task** ([ADR-135](adr/0135-another-folder-for-one-task.md)). In Co-pilot a file tool aimed outside the project raises a card; Autopilot answers it (ADR-148). It lasts until Flisk Code restarts, and the Git panel and Changes tab do not show that folder. Other models stay inside the project.
- A project that is your home folder, or contains it, is refused. Writes to files that run code by themselves or steer an agent are refused: `.git`, `.github`, `.claude`, `.mcp.json`, hooks, CI files of any provider, editor and agent settings (the list is `packages/core/src/path-class.ts`, ADR-173). A shell command can still change them; the approval card is the control. A project adds paths that Factory never merges without a click in `.flisk/protected`, one glob a line. Writes through a symbolic link are refused, as are arguments too long for the approval page (100,000 characters).
- A turn can run for 30 minutes and can be stopped. A browser may drop the request before that; the run goes on and the page keeps polling. While it runs, the task takes no second message and no undo.
- Claude Code keeps its own session for the task. Turns made with another provider are not part of it.
- A restart of Flisk Code stops runs. If the server is killed outright, `claude` can outlive it; its hooks then fail, and failing hooks block.
- macOS and Linux only.
- Anthropic's terms for this are not settled (ADR-125). It is for the owner of the computer only.

## Compared with Claude Code

### Streaming UI

Replies are not streamed. The provider call returns the whole reply (`packages/core/src/provider.ts`), with a 180 second timeout and up to 3 attempts (5 when the provider says to slow down). A long answer appears only when it is finished.

### Long context

There is no compaction or summarising. The loop drops the oldest message units to fit a fixed budget (`packages/core/src/loop.ts`). Earlier context can silently leave the model's view. Start a new task for unrelated work.

### Attachments

Text files are pasted into the message as text, under the 20,000-character message limit. A screenshot can be attached only for a vision model: up to 4 images per message, each up to 4 MB, png/jpeg/webp/gif (ADR-141). The image goes to a direct provider request as a data URL; flisk-inference refuses bodies over 64 KB, so its models cannot take an image. Sent images are saved apart from the thread (data folder, owner-only, 50 MB per task, 500 MB in all, oldest first, deleted with the task) and shown again in the thread (thumbnails you can enlarge) after a reload or restart; an image the server no longer has shows as "not kept"; a cap can drop an old one. Claude (this computer) receives the pixels: they go to Claude Code on stdin as image blocks on the turn they are sent, and Claude Code keeps them in its own session for later turns. Flisk Code holds the pixels in memory only to send them once more when a first turn was stopped before Claude answered (so its session never kept them); after a restart, or after another model had the task, Claude no longer has the old pixels and only the words remain. A Claude Code older than 2.1.332 gets the words and a line saying the image was not passed.

### Turn length

A turn stops after 50 model steps by default (`app/server/agent-runtime.ts`, `MAX_STEPS`), where each step is one model call that may request tools, and reports `max_steps`. Long, multi-step refactors need several turns.

### Output size

Tool output is truncated to a byte cap. `run_command` gives the model 64 KB per stream: the start, and most of the end. It stops after 120 seconds, or after the `timeout_seconds` on its card (at most 30 minutes), with the whole process group, and git, gh and ssh get no terminal prompt, so a missing sign-in fails at once instead of hanging. `web_fetch` reads up to 2 MB of a page and returns its text, 60,000 characters at a time. `read_file` returns up to 256 KB at a time from files up to 32 MB. `search` reads up to 5,000 files and 32 MB, leaves out what Git ignores, and says when it stopped early.

### Skills, MCP, subagents, hooks

Typing `/name` loads that skill's or command's text from the project's `.claude/skills` and `.claude/commands`, then the same folders in `~/.claude`, then `flisk-sh/flisk-skills` at one pinned commit (ADR-129). A local skill's own folder is readable for the rest of the task, so its `references/` and `scripts/` can be used; the rest of the home folder is not (ADR-140). A remote skill and a command have no folder, and the shell lines and `@file` of a command are not run or read. Claude (this computer) starts subagents with its own tool (ADR-130); every other provider can fan out with the `subagents` tool, or with a `workflow` script (ADR-137, ADR-138). Both run read-only agents: up to 16 tasks per `subagents` call, up to 100 agents per workflow, 5 at a time. A workflow script runs in a Worker thread (a never-ending loop is terminated at the 10-minute limit or on Stop, and its sub-agents are aborted with it), and its call is an approval card in Co-pilot; Autopilot runs it without asking (ADR-148). The Worker keeps the app responsive; it is not a security sandbox, which is why a person approves every script in Co-pilot. In Autopilot nobody reads it first. Claude is asked to end commits, pull requests, issues and their comments with a Flisk Code line and link (Settings, "Say Flisk Code made it", on by default); this is an instruction, not a check. Hosted-model providers have no commit or issue tool of their own and get no such line, and not a cryptographic signature. MCP: Settings, Cabinet holds servers from mcps.flisk.si for every model ([ADR-188](adr/0188-cabinet-of-mcp-servers.md)); see below. One more can be forwarded to Claude via `--mcp <name>` (Co-pilot only, behind approval cards). There is no user-facing hook system, and `/name` commands only load file text rather than running shell lines or reading `@file` references. Connectors are deferred to M5 (ADR-108); the only tokens of other services the app holds are those of the cabinet.

The cabinet:

- **Servers over https (Streamable HTTP).** Not planned: programs on your computer. Only tools are used, not a server's prompts, resources or questions back to you.
- **At most 40 tools are on at once.** Subagents, workflows and Factory runs do not get them.
- **A server's text is someone else's.** The tool descriptions go to the model with every request and the answers come back into the task, and either can try to steer it. The turn-on card shows the start of each description. In Autopilot calls to a server without an account run without asking, so what a task read can leave the computer that way.
- **A server is looked at again at most every 10 minutes.** When its tools or its address changed it is turned off, and it is left out of a turn while it does not answer. What a tool does behind the same description cannot be checked.
- **A server with your account can do there what you can.** Every call asks first, in Autopilot too. Its sign-in or key is in files only you can read (`~/.flisk-code/mcp-*`), as other keys are, not in the keychain. A command you allow can read them.
- **Some servers let in only apps they know**, and refuse Flisk Code's sign-in. The page then says so; a key works where the server takes one as a bearer token. A key that belongs in another header or in the address does not work.
- **More rights are not asked for later.** When a server says that a sign-in lacks a right, the call fails; sign in again. Signing out ends the sign-in at the server only when the server has a way for it. A key you pasted is only deleted here.
- **A command can write `~/.flisk-code/cabinet.json`** and so turn on a server without a card, as with `ai-login`.
- The link from the website and the sign-in work in the Mac app and on your own computer, not in the browser version. There a key can be pasted.

### Modes

Two modes. **Co-pilot** (the default) shows an approval card for every change and command. **Autopilot** runs them without asking, except a short list of destructive commands ([ADR-183](adr/0183-autopilot-asks-before-destructive-commands.md)), after one confirmation on the approvals page, which is remembered across restarts ([ADR-126](adr/0126-co-pilot-and-autopilot.md), [ADR-163](adr/0163-autopilot-survives-restart.md)). There is no read-only mode.

In Autopilot:

- **A shell command is not sandboxed, and apart from the short list below nobody reads it first.** It can read and send anything your account can: keys, other projects, the network. This holds for Claude's `Bash` above all, and for `run_command`. Text in a file or a web page can talk the model into it.
- **Nothing else asks** ([ADR-148](adr/0148-autopilot-allows-every-call.md)): not another folder, a web page, a connector, your MCP server or a loaded skill. Text from any of them can lead to a command without a card. Use Co-pilot when reading content you do not trust.
- **Refusals cover the file tools, not commands.** A command can write outside the project, into `.git` or `.claude`, or read secret files.
- **Build files are not special.** `package.json`, a `Makefile` or a script can be changed, and run later by you.
- **Only file edits can be undone**, and the decision log shows what ran (`auto: true`) only if no command altered the log.
- **A command can reach Flisk Code itself.** It runs as you, so it can read the app's data folder.
- **One confirmation covers every launch after it** (ADR-163). It is a file, `~/.flisk-code/autopilot`, which a command or another program of yours can write, like `ai-login`. The first screen says that it is on and since when, and Settings, Profile turns it off for every task. Tasks come back in the mode they were left in, so after a crash Autopilot tasks go on without asking. The main page can switch any task to Autopilot without asking again.
- **Claude's own WebFetch and WebSearch still ask.** `web_fetch`, the tool of every other model, does not.
- **Destructive commands ask, when they are written out** ([ADR-183](adr/0183-autopilot-asks-before-destructive-commands.md)): deleting a folder, a force push, `git reset --hard`, destroying infrastructure and a few more. This is a seat belt against a slip, not a wall. A script, a git alias, a program that deletes by itself, or text built to hide the command runs without a card.
- **Stop** works for every model. For a hosted model it aborts the request in flight and kills a running command; another tool call already running, such as `web_fetch`, ends on its own. **Esc** also stops, but not while the cursor is in a text field, and a run that already changed files asks first. Undo waits until the turn has stopped.

### Model and provider

One hosted provider by default, flisk-inference, with one default model, `flisk-wolf-chat`. There is no silent fallback to another model (ADR-120). Replies may be capped at 8192 output tokens (`MAX_TOKENS_CAP`).

A task keeps the provider and model it had at its first message; switching the active provider only affects new tasks. The provider's saved key and base URL are still read live, so removing a key stops its running tasks (there is no fallback). A task made before this change is pinned at its next message. Pasting a new key over a saved one asks whether it is the same account: yes keeps the usage account, no starts a new one. Older rotations are not merged afterwards. A usage account can be removed from the Usage page unless a saved key still counts into it.

### Undo scope

Undo covers file writes that the journal recorded for a task. It does not reverse shell commands, web fetches, or changes made outside the agent. A file edited by hand since the write is skipped and listed with the reason, and the other files are still restored (`partial`, HTTP 200). When no file can be restored it refuses with `409` and the same list.

Undo history has limits (ADR-178): 200 MB per task and 1 GB in all. A task over its limit has older steps of a file merged, so that turn can no longer be undone on its own, but the whole file can. The first content of every file and the history of tasks that are not archived are always kept, so many large files can go over these limits. The history of an archived task goes after 14 days, or sooner above 1 GB, and Undo then names the files it cannot bring back.

### Git

The Git panel is read-only. `git_read` is read-only too. Commits, branches and checkouts go through `run_command`, which has a card. Refused flags and repo-config execution keys are refused (ADR-116).

**Changes** ([ADR-134](adr/0134-changes-view-sends-one-files-diff.md)) compares with where your branch left origin's default branch (else `main` or `master`), not with a pull request's base. A rename shows as a delete and an add. Secret and ignored files are not listed, and neither is any file whose name starts with `.env` or `credentials` (`CredentialsForm.tsx` too). The tab says how many were left out for their names, and does not name them; your global gitignore is not read, so extra untracked files can show. A project folder that is not the repository root lists nothing. Binary files, links, very large and minified files show a note instead of text. Only saved keys and known token shapes are masked.

### Task worktrees

A task in a git project can work in its own worktree and branch (ADR-146), made with `git worktree add` under `~/.flisk-code/worktrees/<project>/<task>` (or the repository's own `.claude/worktrees`), from `origin/HEAD`, else `main` or `master`, else HEAD. Only a repository root gets the choice; any other folder works as before, and a worktree that cannot be made falls back to the project folder with a note in the task. A fresh worktree has no `node_modules` or other ignored files. Deleting a task removes its worktree folder, but not its branch; a folder with uncommitted files is kept until the person agrees. Archiving keeps the folder. A fork shares its parent's folder and never removes it, so deleting the parent leaves the fork's folder gone (the page says so). Git hooks of the repository do not run when the worktree is made. A folder moved or deleted by hand shows "folder gone"; `git worktree add <folder> <branch>` brings it back at the same path. The Git panel and Changes of a task with a worktree read that folder; the terminal tab and routines still use the project folder. Opening the folder from the top bar uses `open` (macOS) or `xdg-open`.

### Parallel execution

What is recorded is which subagents one reply started (Claude's own, or a provider's `subagents` call), and when subagents and commands started and ended. There are no phase names, and no tokens, cost or model per subagent. Stop ends the whole run, not one subagent or command, and a command's output appears when it ends. Threads saved before the times were recorded, and whatever was running when Flisk Code closed, show no duration.

### Platform

`--open` works on macOS and Linux only. Elsewhere the launcher prints the URL.

## Sandboxing and security notes

- **`run_command` is not a sandbox.** It takes an argv array, runs with `shell: false`, a fixed working directory under the project root, an environment allowlist (PATH, HOME, USER, LOGNAME, LANG, TERM, TMPDIR, SSH_AUTH_SOCK, proxy, certificate and build variables, and names added in Settings; never GH_TOKEN or provider keys), and a process-group kill on cancel (ADR-114, ADR-139). A validator denies shells, wrapper programs and interpreters by name. The approval card is the control on what runs.
- **Approved commands can read same-user secrets.** Until an OS sandbox exists, an approved command runs as you and can reach files your account can read (ADR-119).
- **Secret-path deny list is best effort.** File access checks the resolved path against the deny list, and output redaction is best effort (ADR-117).
- **Approval residuals.** The second-origin approval and the 0600 key file carry accepted residuals (ADR-105, ADR-106).
- **`web_fetch`** resolves once, denies private and reserved ranges, pins the IP, and re-checks each redirect (ADR-113).
- **Reporting.** [SECURITY.md](../SECURITY.md) asks reporters not to open a public issue. It names GitHub's private vulnerability reporting, which the owner has to turn on in the repository settings.
- **Stop and hosted models.** Stop ends a running command, aborts a model request in flight and starts nothing new. A `web_fetch` already running ends on its own.
- **Allowed commands** (ADR-132) match the command line, not what it runs. A shell command that fetches from the network does not count as outside content.
- **Read-only commands without a card** (docs/known-limits.md): a fixed list (`cat ls head tail grep cut sort uniq wc`; `ps` still asks because process lists show other programs' arguments, filters after `|`) on paths in the project only. `~`, `~/Library/Logs`, the app data folder and everything else still ask. The path is checked when Claude Code asks, not when the command runs, and the person's own shell aliases are not seen. Flisk Code's own `run_command` (other models) still asks for every command.

**Pull request icons** come from `gh pr list --head` for the branch of the folder the task works in (not on `main` or `master`) and from pull request links the task printed, read with `gh pr view`. A task without a worktree has no branch of its own, so it shows the checkout's current branch's pull requests; a task with a worktree shows those of its own branch. Answers are cached for a minute and filled in the background, so an icon can take a few seconds to appear. Without `gh`, or logged out, printed links show with no state and nothing else is said.
- **Incremental transcript poll.** The page asks only for messages after its second-to-last one. If the server truncates the transcript and it regrows past the held length between two polls, the page keeps its old copy of the overlapping tail until the next full fetch.

### Screen readers and logs

The Astryx page announces a running turn, a finished turn, errors and waiting approvals through hidden live regions; this was not tried with VoiceOver. Prettify exists only in the older page (app/web), not in Astryx. The server writes `~/.flisk-code/flisk-code.log` (1 MB, one old file, keys cut out); the Mac app also keeps stdout and stderr in `~/.flisk-code/server.log` (last run in `.1`, link lines left out). The Mac change was only syntax-checked, not run.
