# Test matrix

For agents: pick unticked boxes you can really run, run them, then tick. Do not tick from reading code.

- `[x]` run for real in the app with that model (add the date)
- `[~]` automated test or stand-in model only
- `[ ]` not tested
- `n/a` not built

## Thread and right panel

| Check | Flisk inference | OpenCode Go | OpenRouter | Nexus (Fireworks) | ChatGPT plan | Claude (this computer) |
|---|---|---|---|---|---|---|
| A reply shows in the thread | `[~]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[x]` owner, 2026-12-06 |
| A pasted screenshot is read, on the same turn and on the next one (ADR-141) | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[x]` real claude 2.1.332 haiku through the composer (file picker; paste was a synthetic ClipboardEvent), 2026-12-09: 1 and 4 images, 3.99 MB image, 5.2 MB refused in the UI, second turn after page reload, server restart and Stop |
| Tool calls fold into one group with a status per row | `[~]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[~]` |
| A command row opens to its output | `[~]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[~]` |
| "Show in terminal tab" jumps to the panel | `[~]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` |
| "Open in Files" selects the file | `[~]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` |
| "Paste into terminal", then Enter runs it | `[~]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[x]` owner, 2026-12-06 |
| The finished command's output lands in the chat box | `[~]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` |
| A write or command waits for an approval card | `[~]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[~]` |
| Finished steps are one summary line; a failed or refused one stays in view | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[~]` |
| Copy, Fork and Pin under a message; a pin is there after a restart | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[~]` |
| "Read aloud" starts and stops | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[~]` |
| The parallel agents card opens Background tasks | n/a | n/a | n/a | n/a | n/a | `[~]` |
| One calm container per turn: the live line says what the model does, and a failed or waiting action shows a mark on the group line and the header without opening anything | n/a | n/a | n/a | n/a | n/a | `[x]` 2026-12-09 browser, 1024px, dark, scripted fake claude; light theme not run |
| A screen reader hears the live phrase at most every 5 seconds, and never the ticking time | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` |
| Keyboard only: Tab to the header, open it, open the group, open a failed command, Escape returns to its row | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` |
| Light theme: secondary text in the container is at least 4.5:1 on its background | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` |
| With the server gone, another thread shows none of the last one's rows | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[~]` |

## Babysit PRs (ADR-156), Claude (this computer)

| Check | Claude (this computer) |
| --- | --- |
| Babysit in the mode picker after Autopilot; the watch-length select shows on hover and when chosen | `[ ]` |
| Choosing Babysit asks the Autopilot confirmation, then lists the task's open PRs as planned checks; nothing runs before Start | `[ ]` |
| First check at opened + 3 min; a failed check starts a fix turn in the PR's own task, which pushes to the PR branch | `[x]` real claude 2.1.332 on flisk-sh/code#198, 2026-12-12, fix turn in Co-pilot with the owner approving each card; CI green, watch "green" |
| An open review comment is fixed or answered and replied to, and resolved only when bots alone wrote it; a merge conflict is merged, not rebased | `[ ]` |
| The same problem on the same commit shows "needs you" instead of a second fix turn | `[ ]` |
| Green, merged or closed ends the watch; nothing is ever merged by Babysit | `[ ]` |
| The Schedules page lists the Babysit watches | `[x]` browser with demo watches, 2026-12-12 |
| The MCP's babysit_add plans but cannot start a watch | `[~]` add, list and status on a live server, 2026-12-12; the refused start is covered by a test only |

## Cabinet of MCP servers (ADR-188)

| Check | Result |
| --- | --- |
| Every server without an account on mcps.flisk.si lists its tools | `[~]` 15 of 17, 2026-12-28; Context7 and Health Vietnam could not be reached from the test machine |
| Add from a link, turn on through the card, show the tools, search | `[x]` browser, 2026-12-28 |
| Claude Code lists and calls a server through the local address, and an unapproved call is refused | `[x]` real claude 2.1.358 with a scripted model, 2026-12-28 |
| Sign in, use, renew and sign out at a server with an account | `[~]` covered by tests against a stand-in; at the real Flisk Connectors only up to its sign-in page, 2026-12-29. The other servers could not be reached from the test machine |
| `flisk-code://cabinet?add=` opens the page in the Mac app | `[ ]` |

## Factory (ADR-158), Claude (this computer)

| Check | Claude (this computer) |
| --- | --- |
| A message sent in Co-Factory or Auto-Factory mode starts a run, its plan appears in the task's Progress list, and one card appears on the approvals page | `[ ]` |
| After the card, the item's task works without further cards; gh, git push and web calls are refused to it | `[ ]` |
| The app pushes and opens the pull request; a verifier task reads it; Co-Factory asks before the merge | `[ ]` |
| A review bot's open thread reaches the owner task; after an accepted fix the app resolves it (Auto) or asks on a card | `[ ]` |
| An item waiting for you is picked up after you merge its pull request or resolve its threads | `[ ]` |
| Stop ends the run and nothing more is written | `[ ]` |
| A restart of the app resumes the run without a second pull request | `[ ]` |
| A run that asks shows a "Factory question" card above the box, with each option as a button | `[ ]` |
| One click on an option of a single question answers it, and the run goes on | `[ ]` |
| Typing your own answer in the box answers it; "or type your own answer below" moves to the box | `[ ]` |
| The planning task's chat shows no raw factory JSON block | `[ ]` |
| With several questions, one click picks only that question; "Answer Factory" sends one message and is off until each has a pick | `[ ]` |
| A chat task whose reply ends with an `ask` block shows a "Question" card above the box, and the raw block is not in the message | `[ ]` |
| One click on an option of a single chat question sends it as your message; with several, "Send answer" sends one message | `[ ]` |
| The chat card is gone once you send any message, and while the task runs a turn | `[ ]` |
| A Factory planning task never shows a "Question" card from its plan block | `[ ]` |
| On a plan card, Ask for changes with a text gives a new card that shows what changed; Do not start stops the run | `[ ]` |
| Pause while a plan waits, then Resume: the card is back | `[ ]` |
| An item that needs you can be dropped (the text names what falls with it) or done again on a new pull request | `[ ]` |
| A goal proposed by another program shows in full above the box in every mode, with Plan it and Dismiss | `[ ]` |
| After a run ends its worktrees are gone from `git worktree list`, and kept branches are named in the Progress list | `[ ]` |

## Terminal, any model

| Check | Chrome | Safari | Mac app |
|---|---|---|---|
| Panel connects (link opened, or pasted in the panel) | `[~]` | `[ ]` | n/a |
| Hiding the panel keeps the shell | `[~]` | `[ ]` | n/a |

## Connectors through the gateway (ADR-128, not built; maps and weather run in the app, ADR-133)

| Connector group | Flisk inference | OpenCode Go | OpenRouter | Nexus (Fireworks) | ChatGPT plan | Claude (this computer) |
|---|---|---|---|---|---|---|
| No sign-in (weather, maps, web-search, ranker, citable, ocr, studio, thor-storefront) | n/a | n/a | n/a | n/a | n/a | n/a |
| Sign-in (github, linear, notion, slack, google-drive, thor) | n/a | n/a | n/a | n/a | n/a | n/a |
| Own key (host, commerce) | n/a | n/a | n/a | n/a | n/a | n/a |
| Flisk's key (fleet-computers, github-app, google-maps, voice) | n/a | n/a | n/a | n/a | n/a | n/a |

## Sign in with Flisk (ADR-170)

| Check | Flisk inference |
| --- | --- |
| The button opens the browser, both sides show the same code, and after Allow a chat answers | `[~]` 2026-12-25 Chromium with the real code of connectors and inference on this computer and a stand-in login |
| Sign out ends the key on inference | `[~]` the same run |
| The same against the live sites | `[ ]` |
| In the Mac app: the page opens in the default browser and the app notices the answer | `[ ]` |

## Continue with ChatGPT (ADR-182)

Off by default (`chatgptPlan` in the settings file), because the second row was never seen working.

| Check | ChatGPT plan |
| --- | --- |
| The button asks first, opens the browser, and after the answer the plan is the active provider and the model button names it | `[~]` 2026-12-26 Chromium with a stand-in for OpenAI |
| The same against OpenAI with a Plus or Pro account, and a chat answers | `[ ]` |
| A task with tools runs to its end, also after the hourly renewal | `[~]` renewal and tool calls against a stand-in, not together |
| Sign out ends the connection in ChatGPT | `[~]` stand-in |
| A plan that is used up says so and links to the usage page | `[~]` stand-in |
