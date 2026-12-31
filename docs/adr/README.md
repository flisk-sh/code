# ADR index: ADR-0101 to ADR-0192

Index of the Flisk Code decision records. The status is the word in each ADR file: Proposed, Accepted, Superseded by ADR-N or Rejected ([ADR-181](0181-what-an-adr-status-means.md)). `scripts/check-invariants.mjs` fails when the two differ. Updated 2026-12-28.

| ADR | Title | Status | File |
|---|---|---|---|
| 0101 | Local web app and CLI on 127.0.0.1, no Electron or Tauri | Accepted | [0101-local-web-app-on-loopback.md](0101-local-web-app-on-loopback.md) |
| 0102 | Budgets in budget.json, raised only by an accepted ADR | Accepted | [0102-budgets-in-budget-json.md](0102-budgets-in-budget-json.md) |
| 0103 | Two tool classes (R and W) with a pure gate | Accepted | [0103-two-tool-classes-pure-gate.md](0103-two-tool-classes-pure-gate.md) |
| 0104 | Plan mode sends the model a read-only tool schema | Superseded by ADR-126 | [0104-plan-mode-read-only-schema.md](0104-plan-mode-read-only-schema.md) |
| 0105 | Approval UI on a second loopback origin with its own secret | Accepted | [0105-approval-ui-second-loopback-origin.md](0105-approval-ui-second-loopback-origin.md) |
| 0106 | Paste-key stored in a 0600 file under the app data dir | Accepted | [0106-paste-key-in-0600-file.md](0106-paste-key-in-0600-file.md) |
| 0107 | Inference contract: Workers AI shim, asks PR1-PR6, no prompt caching | Accepted | [0107-inference-contract-workers-ai-shim.md](0107-inference-contract-workers-ai-shim.md) |
| 0108 | Connectors deferred to M5; no app-held connector tokens in MVP | Accepted | [0108-connectors-deferred-no-app-held-tokens.md](0108-connectors-deferred-no-app-held-tokens.md) |
| 0109 | M5 approval and login model, recording live gaps | Proposed | [0109-m5-approval-and-login-model.md](0109-m5-approval-and-login-model.md) |
| 0110 | Repo visibility and distribution: no private-repo copy in the distributed app | Proposed | [0110-repo-visibility-and-distribution.md](0110-repo-visibility-and-distribution.md) |
| 0111 | Node LTS runtime, Vitest test runner, no Bun in the app | Superseded by ADR-181 | [0111-node-lts-vitest-no-bun.md](0111-node-lts-vitest-no-bun.md) |
| 0112 | No skills in MVP | Superseded by ADR-129 | [0112-no-skills-in-mvp.md](0112-no-skills-in-mvp.md) |
| 0113 | web_fetch is a carded W tool with pinned DNS and fixed deny ranges | Accepted | [0113-web-fetch-pinned-dns-and-deny-ranges.md](0113-web-fetch-pinned-dns-and-deny-ranges.md) |
| 0114 | run_command as carded argv execution, no PTY | Accepted | [0114-run-command-argv-no-pty.md](0114-run-command-argv-no-pty.md) |
| 0115 | Autonomous auto writes and the task taint model (T1-T5) | Superseded by ADR-126 | [0115-autonomous-auto-writes-and-taint-model.md](0115-autonomous-auto-writes-and-taint-model.md) |
| 0116 | Git helper runs through one wrapper with a config refusal list and G4 write denial | Accepted | [0116-git-helper-wrapper-and-refusal-list.md](0116-git-helper-wrapper-and-refusal-list.md) |
| 0117 | Secrets: path deny list, best-effort redaction, accepted residual | Accepted | [0117-secrets-path-deny-list-redaction-residual.md](0117-secrets-path-deny-list-redaction-residual.md) |
| 0118 | Decision log and journal: location, sole writer, contents | Accepted | [0118-decision-log-and-journal.md](0118-decision-log-and-journal.md) |
| 0119 | Approved run_command reaches same-user secrets and app data until an OS sandbox | Accepted | [0119-run-command-residual-same-user-secrets.md](0119-run-command-residual-same-user-secrets.md) |
| 0120 | Egress and model routing: no silent fallback, first-run disclosure, backend header | Accepted | [0120-egress-model-routing-no-silent-fallback.md](0120-egress-model-routing-no-silent-fallback.md) |
| 0121 | Host, Origin and cookie exchange for the local server | Accepted | [0121-host-origin-cookie-exchange.md](0121-host-origin-cookie-exchange.md) |
| 0122 | Optional Playwright as a named browser driver for the image-egress test | Rejected | [0122-optional-playwright-egress-browser-driver.md](0122-optional-playwright-egress-browser-driver.md) |
| 0123 | Astryx (React) UI as a pre-built bundle | Accepted | [0123-astryx-react-ui.md](0123-astryx-react-ui.md) |
| 0124 | Hosted code.flisk.si, signed in through login.flisk.si, workspaces on fleet pods | Superseded by ADR-186 | [0124-hosted-code-flisk-si.md](0124-hosted-code-flisk-si.md) |
| 0125 | The person's own Claude Code runs as the agent, behind Flisk Code's approvals | Accepted | [0125-external-agent-behind-our-approvals.md](0125-external-agent-behind-our-approvals.md) |
| 0126 | Two modes, Co-pilot and Autopilot; Plan mode is removed | Accepted | [0126-co-pilot-and-autopilot.md](0126-co-pilot-and-autopilot.md) |
| 0127 | A terminal the person can type in, on its own loopback origin | Accepted | [0127-person-terminal-in-panel.md](0127-person-terminal-in-panel.md) |
| 0128 | Connectors reach every model through one gateway, behind approval cards | Proposed | [0128-connectors-through-one-gateway.md](0128-connectors-through-one-gateway.md) |
| 0129 | A skill the person types by name | Accepted | [0129-skills-by-name.md](0129-skills-by-name.md) |
| 0130 | Claude may start subagents, and the thread shows them | Accepted | [0130-subagents.md](0130-subagents.md) |
| 0131 | Threads are kept on disk | Accepted | [0131-threads-on-disk.md](0131-threads-on-disk.md) |
| 0132 | Deny with a note, and allow one exact command for a task | Accepted | [0132-deny-with-a-note-and-allow-an-exact-command.md](0132-deny-with-a-note-and-allow-an-exact-command.md) |
| 0133 | Keyless read connectors run in the app, behind approval cards | Accepted | [0133-keyless-read-connectors-in-the-app.md](0133-keyless-read-connectors-in-the-app.md) |
| 0134 | The Changes view gets the diff text of one listed file | Accepted | [0134-changes-view-sends-one-files-diff.md](0134-changes-view-sends-one-files-diff.md) |
| 0135 | The person can allow another folder for one task | Accepted | [0135-another-folder-for-one-task.md](0135-another-folder-for-one-task.md) |
| 0136 | Nexus (Fireworks) is a keyed provider, like OpenCode Go | Accepted | [0136-nexus-fireworks-provider.md](0136-nexus-fireworks-provider.md) |
| 0137 | Parallel subagents for every provider | Accepted | [0137-subagents-for-every-provider.md](0137-subagents-for-every-provider.md) |
| 0138 | A dynamic workflow tool, with the plan in a script | Accepted | [0138-dynamic-workflows.md](0138-dynamic-workflows.md) |
| 0139 | run_command keeps HOME, USER and the ssh agent socket | Accepted | [0139-run-command-keeps-home.md](0139-run-command-keeps-home.md) |
| 0140 | A loaded skill's own folder is readable | Accepted | [0140-a-loaded-skills-folder-is-readable.md](0140-a-loaded-skills-folder-is-readable.md) |
| 0141 | A pasted screenshot reaches a vision model as an image | Accepted | [0141-pasted-screenshots-go-to-vision-models.md](0141-pasted-screenshots-go-to-vision-models.md) |
| 0142 | A message sent while a task works waits in a queue in the page | Accepted | [0142-messages-queue-in-the-page.md](0142-messages-queue-in-the-page.md) |
| 0143 | The Files tab shows the text of one listed file | Accepted | [0143-files-tab-reads-one-listed-file.md](0143-files-tab-reads-one-listed-file.md) |
| 0144 | Scheduled routines start a normal task on a timer | Accepted | [0144-scheduled-routines.md](0144-scheduled-routines.md) |
| 0145 | Token usage is counted per provider, account and model | Accepted | [0145-token-usage-per-account.md](0145-token-usage-per-account.md) |
| 0146 | A task can work in a git worktree and branch of its own | Accepted | [0146-a-worktree-and-branch-for-each-task.md](0146-a-worktree-and-branch-for-each-task.md) |
| 0147 | The production line cap goes from 16000 to 16250 | Accepted | [0147-prod-loc-cap-16250.md](0147-prod-loc-cap-16250.md) |
| 0148 | Autopilot allows every call | Accepted | [0148-autopilot-allows-every-call.md](0148-autopilot-allows-every-call.md) |
| 0149 | The Goal card follows the thread | Accepted | [0149-goal-follows-the-thread.md](0149-goal-follows-the-thread.md) |
| 0150 | The production line cap goes from 16250 to 16500 | Accepted | [0150-prod-loc-cap-16500.md](0150-prod-loc-cap-16500.md) |
| 0151 | The UI bundles stay committed; each bundle's CSS keeps only the Astryx rules it uses | Accepted | [0151-ui-bundles-stay-committed.md](0151-ui-bundles-stay-committed.md) |
| 0152 | Every task gets an editable pre-prompt, by default the session-naming rules | Accepted | [0152-editable-pre-prompt.md](0152-editable-pre-prompt.md) |
| 0153 | An agent key and an MCP that drive tasks, in Co-pilot only | Accepted | [0153-agent-api-and-mcp.md](0153-agent-api-and-mcp.md) |
| 0154 | Claude acts on short replies and reads its own saved output | Accepted | [0154-claude-acts-on-short-replies-and-reads-its-saved-output.md](0154-claude-acts-on-short-replies-and-reads-its-saved-output.md) |
| 0155 | The production line cap goes from 16500 to 17000 | Accepted | [0155-prod-loc-cap-17000.md](0155-prod-loc-cap-17000.md) |
| 0156 | Babysit PRs watches a task's own pull requests and starts fix turns until they are green | Accepted | [0156-babysit-prs.md](0156-babysit-prs.md) |
| 0157 | The production line cap goes from 17000 to 17250 | Accepted | [0157-prod-loc-cap-17250.md](0157-prod-loc-cap-17250.md) |
| 0158 | Factory takes a goal to merged pull requests behind gates the app checks, and the line cap goes to 19500 | Accepted | [0158-factory.md](0158-factory.md) |
| 0159 | The workflow cap goes from 1 to 2 | Accepted | [0159-workflow-cap-2.md](0159-workflow-cap-2.md) |
| 0160 | A turn that failed for the machine is "stopped", not "idle", and a gone worktree folder comes back | Accepted | [0160-a-failed-turn-is-stopped-not-idle.md](0160-a-failed-turn-is-stopped-not-idle.md) |
| 0161 | A task whose own background command is still running is not ended after the follow-up window | Accepted | [0161-a-task-with-its-own-background-command-is-not-ended.md](0161-a-task-with-its-own-background-command-is-not-ended.md) |
| 0162 | A worktree is kept until its task is archived and its commits are pushed, and no turn starts on a full disk | Accepted | [0162-a-worktree-is-kept-until-archived-and-pushed-and-no-turn-on-a-full-disk.md](0162-a-worktree-is-kept-until-archived-and-pushed-and-no-turn-on-a-full-disk.md) |
| 0163 | Autopilot and each task's mode survive a restart or crash | Accepted | [0163-autopilot-survives-restart.md](0163-autopilot-survives-restart.md) |
| 0164 | A turn ends with a GOAL line, saved as the task outcome | Accepted | [0164-a-turn-says-whether-the-goal-was-reached.md](0164-a-turn-says-whether-the-goal-was-reached.md) |
| 0165 | A resumed session may report a lost background command before its prompt hook | Accepted | [0165-a-resumed-session-may-report-before-its-hook.md](0165-a-resumed-session-may-report-before-its-hook.md) |
| 0166 | Usage is kept per turn, a task is warned and stopped at token ceilings, and a resumed Claude session is counted once | Accepted | [0166-per-turn-usage-and-token-ceilings.md](0166-per-turn-usage-and-token-ceilings.md) |
| 0167 | A task whose approval card expired is waiting for you, and the next message asks that step again | Accepted | [0167-an-expired-approval-card-waits-for-the-person.md](0167-an-expired-approval-card-waits-for-the-person.md) |
| 0168 | A chat task can ask with options: an `ask` block at the end of a message becomes a card | Accepted | [0168-chat-ask-block-becomes-a-question-card.md](0168-chat-ask-block-becomes-a-question-card.md) |
| 0169 | The production line cap goes from 19500 to 21000 | Accepted | [0169-prod-loc-cap-21000.md](0169-prod-loc-cap-21000.md) |
| 0170 | "Sign in with Flisk" gets the key, so nobody has to paste one | Accepted | [0170-sign-in-with-flisk.md](0170-sign-in-with-flisk.md) |
| 0171 | The production line cap goes from 21000 to 24000 | Accepted | [0171-prod-loc-cap-24000.md](0171-prod-loc-cap-24000.md) |
| 0172 | A damaged state file is set aside, never overwritten, and a lock names its owner | Accepted | [0172-damaged-and-shared-state-files.md](0172-damaged-and-shared-state-files.md) |
| 0173 | One list says which paths are secret, and which run code or guard access | Accepted | [0173-one-list-of-sensitive-paths.md](0173-one-list-of-sensitive-paths.md) |
| 0174 | The model gets the history its context allows, and a turn never ends without saying why | Accepted | [0174-a-model-turn-says-what-happened.md](0174-a-model-turn-says-what-happened.md) |
| 0175 | Commands get a time limit you can see, more of the environment, and file tools that handle large and Windows files | Accepted | [0175-commands-and-file-tools-for-real-projects.md](0175-commands-and-file-tools-for-real-projects.md) |
| 0176 | Babysit and Factory respect reviews, and a stranger's comment is data | Accepted | [0176-reviews-and-strangers-comments.md](0176-reviews-and-strangers-comments.md) |
| 0177 | A Factory run always has a next step that a person can choose | Accepted | [0177-factory-never-gets-stuck.md](0177-factory-never-gets-stuck.md) |
| 0178 | Undo works per turn and per file, has a size limit, and says what it could not bring back | Accepted | [0178-undo-says-what-it-did.md](0178-undo-says-what-it-did.md) |
| 0179 | A task's worktree starts from a fresh default branch and says what it cannot hold | Accepted | [0179-worktrees-follow-the-real-repository.md](0179-worktrees-follow-the-real-repository.md) |
| 0180 | The installed Mac app offers an update and installs it after a click | Accepted | [0180-the-mac-app-updates-itself.md](0180-the-mac-app-updates-itself.md) |
| 0181 | An ADR status says whether the decision is in force, and one rule governs budgets | Accepted | [0181-what-an-adr-status-means.md](0181-what-an-adr-status-means.md) |
| 0182 | "Continue with ChatGPT" lets a person use their own ChatGPT plan | Proposed | [0182-continue-with-chatgpt.md](0182-continue-with-chatgpt.md) |
| 0183 | Autopilot asks before a short list of destructive commands | Accepted | [0183-autopilot-asks-before-destructive-commands.md](0183-autopilot-asks-before-destructive-commands.md) |
| 0184 | The website uses the shared style of the Flisk product sites | Accepted | [0184-website-in-the-shared-style.md](0184-website-in-the-shared-style.md) |
| 0185 | Higher size caps so contributors can build the roadmap | Accepted | [0185-room-for-contributors.md](0185-room-for-contributors.md) |
| 0186 | The browser version runs on Flisk's own tools, with one machine per person | Accepted | [0186-browser-version-on-flisk-tools.md](0186-browser-version-on-flisk-tools.md) |
| 0187 | The Mac app and the browser version are one code base | Accepted | [0187-one-code-base-for-mac-and-browser.md](0187-one-code-base-for-mac-and-browser.md) |
| 0188 | A cabinet of MCP servers, filled from mcps.flisk.si | Accepted | [0188-cabinet-of-mcp-servers.md](0188-cabinet-of-mcp-servers.md) |
| 0189 | The first messages need no key | Accepted | [0189-first-messages-with-no-key.md](0189-first-messages-with-no-key.md) |
| 0190 | AI accounts are connected through Flisk Inference | Accepted | [0190-ai-accounts-through-flisk-inference.md](0190-ai-accounts-through-flisk-inference.md) |
| 0191 | Automatic updates, on or off in Settings | Accepted | [0191-automatic-updates.md](0191-automatic-updates.md) |
| 0192 | The Nexus (Fireworks) key is kept by Flisk Inference | Accepted | [0192-nexus-through-flisk-inference.md](0192-nexus-through-flisk-inference.md) |
