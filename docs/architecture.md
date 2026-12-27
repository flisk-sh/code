# Architecture: module map and data flow

Status: descriptive. It names the modules that carry the design and how a message flows through them. The decisions are in [`docs/adr/`](adr/README.md), which lists every ADR with its status.

## 1. Layers at a glance

| Layer | Location | Role |
| --- | --- | --- |
| Core logic | `packages/core/src/` | Pure state machines, policy, gate, and I/O adapters for files, git, commands and network |
| Server | `app/server/` | Loopback HTTP surfaces: the main chat server, the approval origin, and the request guard |
| Web | `app/astryx/`, `app/web/` | The React page (ADR-123), built by `scripts/build-astryx.mjs` into committed bundles in `app/web/`, and the pure view-model (`model.js`) |
| Launcher | `bin/` | Argument parsing (`args.ts`) and the CLI entry point (`flisk-code.ts`) |

The app runs as a local web app and CLI bound to 127.0.0.1 (ADR-101). The Mac app (`mac/`) is a window around the same server; there is no Electron or Tauri shell.

## 2. Module map: `packages/core/src`

Modules are grouped by responsibility. Most have a `*.test.ts` beside them.

### 2.1 Pure decision and state modules (no I/O)

- `gate.ts`: the permission gate. Maps a tool class (`read`, `write`, `shell`) to `auto`, `card` or `deny`. The mode (`ask` or `autopilot`, ADR-126) is not an input: it only decides who answers a `card`. Gate is pure (ADR-103).
- `modes.ts`: the tool list and the task taint model T1 to T5 (ADR-115). Provides `schemasFor` (every tool, as the schema list sent to the model), taint state (`CLEAN`, `afterResult`, `clearTaint`) and `decideCall`, which combines the gate with taint to produce the final decision for one call.
- `policy.ts`: provider egress guardrails (ADR-120, ADR-107). Output token clamp, response-model check, base-URL check, per-task token budget (`newBudget`, `charge`, `remaining`). These are client-side guardrails; gateway caps are the real limits.
- `goal.ts`: a pure goal state machine. Each transition returns a new `Goal` and never mutates its input. Invalid transitions throw `GoalError` with a stable code. A verify command is stored as an argv array only.
- `paths.ts`: path containment inside the project root, the secrets path deny list, and best-effort redaction (ADR-117).
- `net.ts`: SSRF guard for `web_fetch` (ADR-113). Pure URL and IP checks, plus a resolve-then-pin helper. Fails closed.
- `claude-code.ts`: the adapter for Claude (this computer): command line, environment allowlist and the verdict on each tool call (ADR-125). `app/server/claude-agent.ts` runs the program and `app/server/agent-hook.ts` takes its hook calls.
- `env.ts`: the child-process environment allowlist (`PATH`, `HOME`, `USER`, `LOGNAME`, `LANG`, `TERM`, `TMPDIR`, `SSH_AUTH_SOCK`, `HTTP_PROXY`, `http_proxy`, `HTTPS_PROXY`, `https_proxy`, `NO_PROXY`, `no_proxy`, `ALL_PROXY`, `all_proxy`, `SSL_CERT_FILE`, `SSL_CERT_DIR`, `NODE_EXTRA_CA_CERTS`, `REQUESTS_CA_BUNDLE`, `JAVA_HOME`, `ANDROID_HOME`, `GOPATH`, `CI`; ADR-139, ADR-175). A login inside a proxy address is removed, and the person can add names in Settings. Other variables, including provider keys and `GH_TOKEN`, are not passed to children.

### 2.2 Session orchestration

- `loop.ts`: the agent loop (`runAgent`) behind every turn of a hosted model. It fits the messages into a token budget, calls the model, decides each tool call with `decideCall`, asks for approval on a `card` and runs the tool. The chat function, the executor and the approval step are injected.
- `session.ts`: the task session. The app uses it for the mode and the transcript of a task. It also holds task-scoped taint (ADR-115), the per-task token ceiling (via `policy.ts`), and a promise-based approval queue (the ADR-105 shape). Tool execution and model calls are injected ports, so this module has no I/O imports. It defines the `Executor` port, `PendingApproval`, `RunResult`, and the errors `ApprovalExpired` and `TokenCeilingExhausted`.

### 2.3 Tools

- `tools/registry.ts`: maps each executable tool name to its `ToolDef` class (from `modes.ts`) and to a runner that parses model-supplied arguments and calls the existing adapter. Gating is not done here. Tools with no runner (for example `git_write`) are absent, and the executor refuses them.
- `tools/executor.ts`: dispatches one emitted call by name through the registry. It reads `decideCall` against the live taint on every call. A `card` decision has already been approved by `Session.run` before the executor is reached. Every failure becomes a result; nothing throws out of the executor.
- Tool adapters, one file each:
  - `read-file.ts`, `list-dir.ts`, `search.ts` (read class, auto)
  - `git-read.ts` (read class, wraps `git.ts`)
  - `write-file.ts`, `edit-file.ts` (write class; card; Autopilot answers it, ADR-126)
  - `run-command.ts` (shell class, carded; argv, `shell:false`, ADR-114)
  - `web-fetch.ts` (carded web class, ADR-113)

### 2.4 Journal and undo

- `journal.ts`: the sole writer of the pre-image journal and of the decision log (ADR-118). Writes are atomic. `journaledWrite` records the pre-image before a write, and `undo` and `recover` restore from it. `UndoRefused` is raised when a file changed after the write. File content is stored once per hash in `journal/blobs`; a task over 200 MB has the older steps of a file merged, and always keeps each file's first content (`compactTask`, ADR-178). Decision lines are appended through `appendDecision` and read through `readDecisions`.
- `undo.ts`: builds the user-facing view of a task's changes (`listChanges`, `lineDiff`, `ChangeSummary`) and runs `undoTask` on top of the journal's undo, for a task, its last turn or one file (`planUndo` says beforehand what happens to each file). `pruneJournal` removes the history of finished tasks after 14 days, or the oldest first above 1 GB. Undo is file-only.

### 2.5 Command, git and provider

- `command.ts`: validates an argv command (`validateCommand`, `CommandDenied`) and runs it (`runCommand`). Argv only, no shell, interpreter `-c` and `-e` denied, cwd fixed to the project root, process-group kill on cancel (ADR-114). The residual for approved commands is recorded in ADR-119.
- `git.ts`: the only read path from the agent to git (ADR-116). A closed argv builder, forced config that stops repo-controlled execution, and a refusal when the repo's own config sets an execution key. Write operations go through the same wrapper and are carded.
- `provider.ts`: OpenAI-compatible chat client for flisk-inference (`chat`; up to 1024 output tokens unless the caller asks for more, 8192 at most, which is what an agent turn asks for). `chatStream` exists, but no part of the app calls it. Sends the paste-key as a Bearer token only from this module (ADR-107, ADR-120). A saved key is never sent back to the UI.
- `keystore.ts`: the paste-key file, mode 0600, atomic write (ADR-106). `loadKey`, `saveKey`, and `redact`. The key is never logged or returned by the server.

## 3. Module map: `app/server`

- `index.ts`: the wiring. Binds to 127.0.0.1, creates the per-launch token and the approval origin, and mounts every route behind `guard`: status, keys, settings, models, usage, git, changes, skills, and the agent routes of `routes-agent.ts`.
- `agent-runtime.ts`: one agent per task. Joins the session, the loop, the tool executor and the approval step, answers a card itself in Autopilot (ADR-126, ADR-148), except the short list in core's `destructive.ts` (ADR-183), runs subagents and workflows (ADR-137, ADR-138) and saves the task.
- `claude-agent.ts`: runs the person's own Claude Code for a turn (ADR-125).
- `threads.ts`: tasks on disk (ADR-131). `worktrees.ts`: a worktree and branch per task (ADR-146).
- `routines.ts`, `babysit.ts`, `factory/`: scheduled tasks (ADR-144), pull request watches (ADR-156) and Factory runs (ADR-158). Both read a pull request through `pull-request-read.ts` (ADR-176).
- `terminal.ts`: the person's own shell, on its own origin (ADR-127). `agent-api.ts`: the key for one outside program (ADR-153).
- `guard.ts`: loopback request guard. Exact Host, exact Origin when present, and the per-launch token (ADR-121).
- `routes-agent.ts`: the route handler factory for `/api/tasks` and what hangs off a task (messages, mode, stop), `/api/autopilot`, `/api/approvals`, `/api/undo` and `/api/diff`. Every dependency is an injected narrow port, so this module does not import the executor. `index.ts` mounts it behind `guard()`. Approval decisions are not made here; they happen on the approval origin (ADR-105).
- `approval.ts`: the approval route on the second loopback origin (ADR-105). It is the only minter of approvals. Each approval has a 128-bit id, is bound to the SHA-256 of the canonical payload, is single-use, and expires after 10 minutes. The approval origin ignores cookies; its only credential is the per-launch secret in `X-Approval-Nonce`. The loop and tool modules must not import it.

Test files `routes.test.ts`, `routes-agent.test.ts`, and `approval.test.ts` sit beside their modules. The guard's unit tests are in `hostile.test.ts`.

## 4. Module map: `app/web`

- `model.js`: the pure UI view-model (backlog 7, part 1). Maps session, approval, change-summary, and goal data into render-ready plain objects. Exports `sidebarTasks`, `transcriptRows`, `argsSummary`, `approvalCards`, `changeSummaryCard`, `undoCard`, `gitPanel`, `goalCard`, plus `truncate`, `plural`, and `PREVIEW_MAX`. It has no DOM access and no HTML strings. Inputs are read, never mutated.
- The page: `/` serves `astryx.html`, built from `app/astryx/`. `index.html` and `app.js` are the older page. `approvals.html` and `terminal.html` are served on their own origins.

## 5. Module map: `bin`

- `args.ts`: pure argument parsing for the launcher. No I/O and no process access. Exports `parseArgs` and `USAGE`. Port `0` asks the OS for a free ephemeral port on each launch. On macOS and Linux the browser opens by default; `--no-open` only prints the link.
- `flisk-code.ts`: the launcher. Calls `start()` from `app/server/index.ts`, prints the one-time launch link and the approvals link to the terminal, and never prints or logs the bearer token.

## 6. Data flow

### 6.1 A user message, end to end

1. The user sends a message from the page. The request passes `guard()` (Host, Origin, session cookie or token) and reaches the agent routes (`routes-agent.ts`).
2. The route hands it to the task's agent (`agent-runtime.ts`), which adds it to the session and starts a turn with `runAgent` (`loop.ts`). With Claude (this computer), `claude-agent.ts` runs the turn instead.
3. The loop asks the provider (`provider.ts`) for the next reply, with the tool schema list from `schemasFor`. A turn stops after 50 replies.
4. For each tool call the model emits, the loop calls `decideCall` (`modes.ts`), which reads the gate (`gate.ts`) against the live taint. In Autopilot the server answers a `card` itself (ADR-126). The result is `auto`, `card`, or `deny`.
   - `deny` returns a refusal result to the model.
   - `auto` runs immediately through the registry (`tools/registry.ts`) to the tool adapter.
   - `card` waits for the approval step (`awaitApproval` in `agent-runtime.ts`). The card shows the exact arguments, for run_command the argv and cwd, and for web_fetch the URL.
5. Approval for a card happens only on the approval origin (`approval.ts`, ADR-105). Each card is a single-use approval bound to the call's payload hash, and only after a yes does the executor run the tool. An expired card means the call is not run, and the next message asks that step again (ADR-167). The loop receives only `approved` or `denied` for each call.
6. The tool adapter does its I/O under the path, net, command, or git guards (`paths.ts`, `net.ts`, `command.ts`, `git.ts`). A write goes through `journal.ts`, which records the pre-image first.
7. Every call returns a result to the loop, never a thrown exception. `afterResult` in `modes.ts` updates task taint (T1 to T5). Taint clears only through an explicit user action, which is logged, or by starting a new task. The model cannot clear it.
8. Decisions are appended to the decision log through `journal.ts` (`appendDecision`), by the main process.
9. The task is saved (`threads.ts`). The page polls the transcript, and `app/web/model.js` maps it into transcript rows, the approval queue cards, the change summary, and the goal card for the UI.

### 6.2 Approval queue

- The task's agent holds its open cards, and the page lists them (`GET /api/approvals`).
- The approval origin (`approval.ts`) is a separate loopback origin with its own secret. The UI for approvals is served there, so approval decisions do not travel through the chat origin. The card is built with Astryx like the rest of the app (`app/astryx/approvals.tsx`, its own bundle `app/web/approvals.js` from `scripts/build-astryx.mjs`); the few run-time style rules Astryx injects pass the approval origin's CSP by hash (`ASTRYX_STYLE_HASHES`), never `unsafe-inline`.
- Entries expire after 10 minutes. Expired entries are reported as `expired`, and the call is not run.

### 6.3 Undo

- The change summary comes from `undo.ts` (`listChanges`, `lineDiff`), which reads the journal.
- `undoTask` restores pre-images through `journal.undo`. It skips a file that changed since the write and says why, refuses when no file is left, and deletes files the agent created. A file whose history was pruned is named, never reported as undone (ADR-178). When the task ran commands, the question and the result name what Git still shows as changed. Undo is file-only; commands and git operations carded as not undoable are marked as such.

### 6.4 Goal

- `goal.ts` holds the goal state machine. Its transitions are pure.
- A verify step stores an argv array. It runs through `command.ts` under the same rules as `run_command`, and its result is recorded with `recordVerify`.
- Goal spend is charged through `policy.ts`.

## 7. Boundaries and invariants

- Pure modules (`gate`, `modes`, `policy`, `goal`, `session` ports, `net` checks, `args`, `model.js`) do no I/O. Their tests run without network or filesystem effects.
- The approval minter is reachable only from `approval.ts`. Import rules forbid `packages/core` loop and tool modules from reaching it. This is a code boundary inside one process; the residual is recorded in ADR-105.
- The provider key is read by `keystore.ts` and sent only by `provider.ts`. It is never logged, returned, or rendered.
- Commands run as argv with `shell:false`, a fixed cwd, and an env allowlist. Approved commands can still reach same-user secrets until an OS sandbox exists (ADR-119).
- Git reads and writes use the single wrapper in `git.ts` (ADR-116).
- Journal writes are atomic and made only by `journal.ts` (ADR-118).
- The server binds to 127.0.0.1 with Host and Origin checks, a per-launch token, and cookie exchange (ADR-121). The one-time launch token is only ever in the URL fragment of the printed link, never in a path or query string.

## 8. Decisions

[docs/adr/README.md](adr/README.md) lists every ADR with its status. A copy of that list used to be here and stopped at ADR-126.

## 9. Runtime

Bun runs the app and its tests (ADR-181, which replaces ADR-111). Node.js is needed only for `scripts/check-budget.mjs`.
