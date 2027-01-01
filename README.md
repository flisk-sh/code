<div align="center"><a name="readme-top"></a>

[![flisk-code: you approve, or Autopilot](docs/images/banner.png)](https://code.flisk.si)

# flisk-code

**A lean coding agent that stays in your folder**

[![Mac](https://img.shields.io/badge/Mac-Download-555555?style=for-the-badge&logo=apple&logoColor=white)](https://github.com/flisk-sh/code/releases/latest/download/Flisk-Code-macOS.zip)
[![Linux](https://img.shields.io/badge/Linux-Run_from_source-FCC624?style=for-the-badge&logo=linux&logoColor=black)](https://github.com/flisk-sh/code#readme)

**[⬇ Get the app](#get-the-app)**

**[See it on code.flisk.si](https://code.flisk.si)**

flisk-code runs on your machine and works in the one project folder you start it from.<br/>
It asks before it writes or runs anything. By default it talks to flisk-inference. OpenRouter and OpenCode Go are one press away in Settings, through your Flisk account and with no key to make, and Nexus (Fireworks) is one key away.<br/>
Press the microphone to talk instead of typing: a small frame of inference.flisk.si writes the words, on your computer where it can, and nothing is sent until you press Send.

```sh
git clone https://github.com/flisk-sh/code flisk-code && cd flisk-code && bun bin/flisk-code.ts
```

### Install on macOS

The Mac app is a window around the same local server, with flisk-code compiled in — no Bun and no repo needed once it is built.

**One line in Terminal** (macOS 13+). It downloads the release, checks its checksum, puts the app in Applications and opens it ([what it does](website/public/site/install.sh)):

```sh
curl -fsSL https://code.flisk.si/site/install.sh | sh
```

The installed app updates itself. It looks for a newer version when it opens and once a day, and installs it when nothing is working and you are not using it ([ADR-191](docs/adr/0191-automatic-updates.md)). Settings > Automatic updates turns that off.

**Or download the latest release yourself**: [Flisk-Code-macOS.zip](https://github.com/flisk-sh/code/releases/latest/download/Flisk-Code-macOS.zip). Unzip, drag **Flisk Code.app** to Applications, then run this once to clear the quarantine flag (Apple has not notarized the build):

```sh
xattr -dr com.apple.quarantine "/Applications/Flisk Code.app"
```

**Or build it yourself** (needs Xcode command-line tools and Bun):

```sh
git clone https://github.com/flisk-sh/code flisk-code && cd flisk-code
./mac/build.sh --release          # builds "mac/build/Flisk Code.app" and "mac/build/Flisk-Code-macOS.zip"
open "mac/build/Flisk Code.app"
```

Drag **Flisk Code.app** onto Applications to keep it, or keep `Flisk-Code-macOS.zip` to hand the app to someone else.

To sign and notarize a build you give away, set `FLISK_CODE_SIGN_IDENTITY` for the build and run `mac/notarize.sh` ([details](mac/README.md)).

**English** · [Website](https://code.flisk.si) · [Quickstart](docs/quickstart.md) · [Known limits](docs/known-limits.md) · [Architecture](docs/architecture.md) · [Feedback](https://github.com/flisk-sh/code/issues) · [Discord](https://discord.gg/qMu5Xn8Kaq) · [Sponsor](https://github.com/sponsors/flisk-sh)

<!-- SHIELD GROUP -->

[![Discord](https://img.shields.io/badge/discord-join-5865F2?labelColor=black&logo=discord&logoColor=white&style=flat-square)](https://discord.gg/qMu5Xn8Kaq)
[![Sponsor](https://img.shields.io/badge/sponsor-flisk--sh-ea4aaa?labelColor=black&logo=githubsponsors&logoColor=white&style=flat-square)](https://github.com/sponsors/flisk-sh)
[![CI](https://img.shields.io/github/actions/workflow/status/flisk-sh/code/ci.yml?label=ci&labelColor=black&style=flat-square)](https://github.com/flisk-sh/code/actions/workflows/ci.yml)
[![Last commit](https://img.shields.io/github/last-commit/flisk-sh/code?color=ff7a3d&labelColor=black&style=flat-square)](https://github.com/flisk-sh/code/commits)
[![Stars](https://img.shields.io/github/stars/flisk-sh/code?color=ffcb47&labelColor=black&style=flat-square)](https://github.com/flisk-sh/code/stargazers)
[![Forks](https://img.shields.io/github/forks/flisk-sh/code?color=8ae8ff&labelColor=black&style=flat-square)](https://github.com/flisk-sh/code/network/members)
[![Issues](https://img.shields.io/github/issues/flisk-sh/code?color=ff80eb&labelColor=black&style=flat-square)](https://github.com/flisk-sh/code/issues)

**Share flisk-code**

[![][share-x-shield]][share-x-link]
[![][share-telegram-shield]][share-telegram-link]
[![][share-reddit-shield]][share-reddit-link]
[![][share-linkedin-shield]][share-linkedin-link]

</div>

<details>
<summary><kbd>Table of contents</kbd></summary>

- [👋🏻 Getting Started & Join Our Community](#-getting-started--join-our-community)
  - [Install on macOS](#install-on-macos)
  - [Prerequisites](#prerequisites)
  - [Quick start](#quick-start)
  - [Usage and start flags](#usage-and-start-flags)
  - [Configuration](#configuration)
  - [Examples](#examples)
- [✨ Features](#-features)
  - [`Step 1` Start it in your project folder](#step-1-start-it-in-your-project-folder)
  - [`Step 2` Approve each action, or switch on Autopilot](#step-2-approve-each-action-or-switch-on-autopilot)
  - [`Step 3` Review the change, then undo it](#step-3-review-the-change-then-undo-it)
- [🔐 Security model](#-security-model)
- [🔄 Switching from Claude Code](#-switching-from-claude-code)
- [📖 Documentation](#-documentation)
- [🛠 Troubleshooting](#-troubleshooting)
- [🗺 Roadmap](#-roadmap)
- [🤝 Contributing](#-contributing)
- [❤️ Sponsor](#️-sponsor)
- [📝 License](#-license)

<br/>

</details>

<br/>

## Get the app

| Platform | Download | Notes |
|---|---|---|
| macOS | [.dmg](https://github.com/flisk-sh/code/releases/latest/download/Flisk-Code-macOS.dmg) | Drag Flisk Code into Applications, then follow First run on a Mac below. Or, with no warning: `brew tap flisk-sh/code https://github.com/flisk-sh/code && brew trust flisk-sh/code && brew install --cask flisk-code` or `curl -fsSL https://code.flisk.si/site/install.sh \| sh` |

**First run on a Mac.** The app is not signed by Apple, because we pay no fee, so the Mac stops it the first time. You do this once:

1. Open the `.dmg` and drag **Flisk Code** into **Applications**.
2. Open Flisk Code from Applications. The Mac says it could not verify the app. Press **Done**, not Move to Bin.
3. Open the Apple menu, **System Settings**, **Privacy & Security**, and scroll down. Press **Open Anyway** next to Flisk Code.
4. When the warning comes back, press **Open Anyway** again, and use your password or Touch ID if asked.

No **Open Anyway** button? Open the app once more, then look again. Or skip all of this with one line in Terminal after step 1:

```sh
xattr -dr com.apple.quarantine "/Applications/Flisk Code.app" && open "/Applications/Flisk Code.app"
```

The Homebrew command in the table shows no warning at all.

Only download Flisk Code from this page or GitHub Releases.

## 👋🏻 Getting Started & Join Our Community

### What is flisk-code?

flisk-code is a lean, local coding agent for flisk-sh. It has a task sidebar, a transcript, read, write and command tools behind a permission gate, a read-only Git panel, and a composer with a mode toggle (Co-pilot or Autopilot). The runtime is Bun and TypeScript, with zero runtime dependencies.

**Status:** active development (M0–M4 shipped). The launcher, loopback server, permission gate, undo journal, write/command tools, subagents, workflows, skills, MCP client, scheduled routines, per-task worktrees, Autopilot mode and budget check are shipped; streaming replies, long-context compaction and MCP servers with an account remain open in [docs/known-limits.md](docs/known-limits.md). Feedback on any [issue](https://github.com/flisk-sh/code/issues) you hit is welcome.

### Prerequisites

- **Bun.** To run from a checkout. Contributors should use the Bun version pinned by CI (1.4.5); see the [contributing guide](CONTRIBUTING.md). The macOS app build uses Bun once and the app then needs nothing else.
- **Node.js.** Only for `node scripts/check-budget.mjs`. The launcher itself runs on Bun.
- **macOS or Linux.** The launcher also requests the default Windows browser on Windows and WSL, but full Windows support is still a work in progress. The app build needs macOS with the Xcode command-line tools (`swiftc`).

### Quick start

The full steps are in [docs/quickstart.md](docs/quickstart.md).

```sh
git clone https://github.com/flisk-sh/code flisk-code
cd flisk-code
bun install --frozen-lockfile   # dev dependencies only, needed by the tests
bun test                        # run the test suite (bun:test)
node scripts/check-budget.mjs   # check the budget caps in budget/budget.json
bun bin/flisk-code.ts doctor    # check the budget file, the launch port and the key file permissions
bun bin/flisk-code.ts version   # print the version
bun bin/flisk-code.ts start     # start the local server on 127.0.0.1 (start is the default command)
```

The agent works in the `[dir]` you pass, or the directory you run the launcher from. To work on your own project, start it from that folder:

```sh
cd ~/your-project
bun /path/to/flisk-code/bin/flisk-code.ts
```

The launcher prints a one-time link. On macOS, Linux, Windows and WSL it also opens that link in your default browser, which uses it up; pass `--no-open` to only print it (for a script, a service, an ssh session or another browser). If the opener fails, use the printed link instead:

```text
flisk-code listening on http://127.0.0.1:PORT
project: /home/you/your-project
one-time launch link (works once; printed to this terminal only): http://127.0.0.1:PORT/index.html#TOKEN
approvals: http://127.0.0.1:PORT2/#SECRET  (terminal only; open to approve or deny agent actions)
```

Open the launch link once, then press **Sign in with Flisk** in the app, or paste an inference key.

| [![Discord](https://img.shields.io/badge/discord-join-5865F2?labelColor=black&logo=discord&logoColor=white&style=for-the-badge)](https://discord.gg/qMu5Xn8Kaq) | Join the Flisk Discord to ask a question, get help picking a task, or talk to other people running Flisk. |
| :--- | :--- |
| [![Sponsor](https://img.shields.io/badge/sponsor-flisk--sh-ea4aaa?labelColor=black&logo=githubsponsors&logoColor=white&style=for-the-badge)](https://github.com/sponsors/flisk-sh) | Sponsors pay for the work behind Flisk: releases, the demo that must always run, and answers to your issues. |

> [!IMPORTANT]
>
> **Star us** to get every release as it ships ⭐️

[![Star flisk-code on GitHub](docs/images/star.png)](https://github.com/flisk-sh/code/stargazers)

<details>
  <summary><kbd>Star History</kbd></summary>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=flisk-sh%2Fcode&theme=dark&type=Date">
    <img width="100%" src="https://api.star-history.com/svg?repos=flisk-sh%2Fcode&type=Date">
  </picture>
</details>

### Usage and start flags

- `start` (default), `doctor`, `version`, `help`: subcommands (`flisk-code --help` and `flisk-code help` print the full usage).
- `[dir]`: optional project folder.
- `--port <0-65535>`: listen port.
- `--open` / `--no-open`: open the launch link in a browser, or only print it. The default is to open it on macOS, Linux, Windows and WSL.
- `--base-url <url>`: inference endpoint (https, or http on localhost); env `FLISK_INFERENCE_URL`.
- `--model <id>`: model id to request.
- `--key-file <path>`: inference key file (`~` is expanded; must be mode 600); env `FLISK_KEY_FILE`.
- `--ai-login claude`: start with "Claude (this computer)" on. See below.
- `--terminal`: add your own shell to the Terminal panel.
- `--mcp <name>`: with `--ai-login claude`, forward one https MCP server added with `claude mcp add`.
- `--help`: print the usage message.

`--base-url` and `--model` only set the first-run defaults. Once you save provider settings in the app, `~/.flisk-code/provider.json` wins over these flags, so a later launch with different flags keeps the saved provider. Change it in the app's settings, or delete that file to go back to the flags.

### Configuration

flisk-code calls one provider at a time, flisk-inference by default (`https://inference.flisk.si`, model `flisk-wolf-chat`), and never falls back to another model silently ([ADR-120](docs/adr/0120-egress-model-routing-no-silent-fallback.md)). Save the key on the first-run screen, or write it to `~/.flisk-code/key` with `chmod 600`. Providers, base URL and model can also be changed in the app's settings. OpenCode Go and Nexus (Fireworks) list their own models once you save their key; the Nexus key is the Fireworks API key ([ADR-136](docs/adr/0136-nexus-fireworks-provider.md)). When you are signed in to Flisk, Flisk Inference keeps that key and passes your messages on ([ADR-192](docs/adr/0192-nexus-through-flisk-inference.md)). In Settings, Providers, "Connect OpenRouter" and "Connect OpenCode Go" open your browser, so there is no key to make or paste. Flisk Inference keeps the login and passes your messages on, so the account also works in your other Flisk apps. OpenRouter starts on `openrouter/free`, which picks a free model, and lists its other free models first ([ADR-190](docs/adr/0190-ai-accounts-through-flisk-inference.md)). "Continue with ChatGPT", which uses your own ChatGPT Plus or Pro plan instead of a key, is built but off, because it was never tested with a real plan ([ADR-182](docs/adr/0182-continue-with-chatgpt.md)).

In the message box, `/model` opens the model picker and `/model nexus` switches to a provider by its id or a word of its label (`/model fireworks`, `/model opencode`, `/model flisk`). A command is not a message: nothing is sent.

![Settings, Providers: use for chat, base URL, API key and model](docs/images/app-providers.png)

| Setting | Where | What it changes |
| --- | --- | --- |
| `FLISK_INFERENCE_URL` | env, or `--base-url` | Inference endpoint (https, or http on localhost). |
| `FLISK_KEY_FILE` | env, or `--key-file` | Key file path. Must be mode 600. |
| `--model <id>` | flag | Model id to request. Default `flisk-wolf-chat`. |
| `~/.flisk-code/provider.json` | file, saved from the app | Wins over `--base-url` and `--model` once saved. |
| `~/.flisk-code/key` | file, mode 600 | The inference key. The app writes it when you sign in with Flisk or paste a key. |
| `~/.flisk-code/flisk-login` | file, mode 600 | Only after "Sign in with Flisk": what the app needs to sign out again. |

### Claude (this computer)

"Claude (this computer)" is in the model picker, off until you pick one of its models and confirm on the approvals page (or start with `--ai-login claude`). The choice is remembered; turn it off in Settings. It lets you code with your own Claude Code and its own sign-in (`claude auth login`). It reads and edits files in the project and runs commands; every change and command waits for your approval. What it reads goes to Anthropic under your own account. For the owner of the computer only. Limits: [known limits](docs/known-limits.md#claude-this-computer).

Start with `--terminal` to type in your own shell in the Terminal panel. Open the printed `terminal:` link once. A command in a reply can be pasted there; you press Enter ([ADR-127](docs/adr/0127-person-terminal-in-panel.md)).

Add `--mcp linear-server` to let Claude use that one server you added with `claude mcp add` (sign in once with `/mcp` in `claude`). It works in Co-pilot mode only, and every call asks you first ([ADR-128](docs/adr/0128-connectors-through-one-gateway.md)).

Servers from [mcps.flisk.si](https://mcps.flisk.si) work with every model: Settings, Cabinet, sign in or paste a key where one is needed, then a yes on the approvals page for each one ([ADR-188](docs/adr/0188-cabinet-of-mcp-servers.md)).

### Examples

OpenRouter instead of flisk-inference (run it from your project folder, with the launcher path from the quickstart): `bun /path/to/flisk-code/bin/flisk-code.ts --base-url https://openrouter.ai/api --model anthropic/claude-sonnet-4.5 --key-file ~/.flisk-code/openrouter-key`.

`FLISK_INFERENCE_KEY` is NOT read by the app. Paste the key in the UI, or write it to `~/.flisk-code/key` with mode 600.

## ✨ Features

<div align="center">

### Small enough to read, strict enough to trust

Everything the agent does happens in your folder, and anything that changes it waits for you.

<sub>WHAT IT DOES</sub>

</div>

<table>
  <tr>
    <td width="50%" valign="top">
      <b>📁 One project folder</b><br/>
      Works only in the folder you start it from. It has read, write and command tools behind the permission gate, a task sidebar and a transcript.
    </td>
    <td width="50%" valign="top">
      <b>🛡 Permission gate</b><br/>
      Co-pilot waits for your approval on every write and every shell call. Autopilot runs them without asking, except a short list of destructive commands.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <b>↩️ Undo per task</b><br/>
      File writes are journaled, so a finished task can be rolled back with one request.
    </td>
    <td width="50%" valign="top">
      <b>🔒 Local first</b><br/>
      The server binds to 127.0.0.1 and nothing else. Your key sits in one file with mode 0600.
    </td>
  </tr>
</table>

### `Step 1` Start it in your project folder

Run the launcher from your project. flisk-code listens on a free loopback port and prints a one-time link. Open it and the app loads with your folder and its Git branch in the header.

![Step 1: the flisk-code home screen with the project folder and its Git branch in the header](docs/images/feature-1.png)

<div align="right">

[![][back-to-top]](#readme-top)

</div>

### `Step 2` Approve each action, or switch on Autopilot

The composer has two modes. The default is **Co-pilot**. Read tools are `read_file`, `list_dir`, `search` and `git_read`. The gate lives in `packages/core/src/gate.ts`.

| Mode | Reads | Writes (`write_file`, `edit_file`) | Shell (`run_command`) |
| --- | --- | --- | --- |
| Co-pilot (default) | run automatically | each call waits for an approval card | each call waits for an approval card |
| Autopilot | run automatically | run without asking | run without asking, except a short list of destructive commands |

Autopilot needs one confirmation on the approvals page. It is remembered: after a restart Autopilot is still on for the tasks you left in it, until you switch them to Co-pilot or press **Turn off Autopilot** in Settings, Profile, which deletes `~/.flisk-code/autopilot` ([ADR-163](docs/adr/0163-autopilot-survives-restart.md)). In Autopilot nothing asks, `web_fetch` included, with two exceptions: Claude's own WebFetch and WebSearch ([ADR-148](docs/adr/0148-autopilot-allows-every-call.md)), and a short list of destructive commands such as `rm -rf`, `git push --force` and `terraform destroy` ([ADR-183](docs/adr/0183-autopilot-asks-before-destructive-commands.md)). A project adds commands to that list in `.flisk/ask`. Path and secret refusals hold in both modes, but commands are not sandboxed ([known limits](docs/known-limits.md)).

![Step 2: an approval card for write_file with the exact path and content, and Approve and Deny buttons](docs/images/feature-2.png)

<sub>Screenshots 2 and 3 were taken against the repo's scripted mock provider (`scripts/mock-inference.ts`), so the model name and the reply text are the mock's.</sub>

In Co-pilot each write or shell call stops and shows a card with the exact arguments: the argv and working directory for `run_command`, the file path for writes, and the URL for `web_fetch`. An approval is single-use and expires after 10 minutes. You can deny and say what to do instead, or allow one exact command for the rest of the task ([ADR-132](docs/adr/0132-deny-with-a-note-and-allow-an-exact-command.md)). Decisions are made on a second loopback origin with its own secret ([ADR-105](docs/adr/0105-approval-ui-second-loopback-origin.md)). The launcher prints that approvals link in the terminal only. When Claude (this computer) needs a folder outside the project, a card there asks you to allow it for that task; in Autopilot it is allowed without a card ([ADR-135](docs/adr/0135-another-folder-for-one-task.md)).

<div align="right">

[![][back-to-top]](#readme-top)

</div>

### `Step 3` Review the change, then undo it

When a task finishes, the transcript shows which files changed and by how much, with an **Undo** button. File writes are recorded in a pre-image journal under `~/.flisk-code`. Undo covers the whole task, its last turn, or one file, and the question before it names each file and whether it is restored, removed or left as it is. `GET /api/undo?task=<id>` lists the files a task changed (add `&preview=1` for the plan, with `&turn=1` or `&path=<file>`), and `POST /api/undo` with `{"task": "<id>"}` restores them; `"turn": true` or `"path": "<file>"` narrows it. If nothing can be restored it refuses with `409` and a `reason`. It covers recorded file writes only, not shell commands or web fetches. The journal keeps 200 MB per task and 1 GB in all; an archived task loses its undo history after 14 days, or sooner when space runs out.

![Step 3: a finished task with 1 file changed, +4 -0, and an Undo button](docs/images/feature-3.png)

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## 🔐 Security model

- **Loopback only.** The server binds to 127.0.0.1 and nothing else. The request guard checks the Host header, the Origin header when present, Fetch-Metadata, and a per-launch token. Source: `app/server/guard.ts`. Decisions: [ADR-101](docs/adr/0101-local-web-app-on-loopback.md), [ADR-121](docs/adr/0121-host-origin-cookie-exchange.md).
- **Permission gate.** A pure function maps the tool class (read, write, shell) to `auto`, `card` or `deny`. It never returns `auto` for a write. The mode only decides who answers a card: you, or Code in Autopilot. Source: `packages/core/src/gate.ts`. Decisions: [ADR-103](docs/adr/0103-two-tool-classes-pure-gate.md), [ADR-126](docs/adr/0126-co-pilot-and-autopilot.md).
- **Approval card.** Anything the gate cards waits for an explicit user decision. The card shows the exact arguments (argv and cwd for commands, the URL for web fetches). Approval happens only on a second loopback origin, and each approval is single-use and expires. Source: `packages/core/src/approval-card.ts`, `app/server/approval.ts`. Decision: [ADR-105](docs/adr/0105-approval-ui-second-loopback-origin.md).
- **Secrets deny list.** File access checks every segment of the resolved path against a secret-path deny list, and output is redacted on a best-effort basis. Source: `packages/core/src/paths.ts`, `packages/core/src/redact.ts`. Decision: [ADR-117](docs/adr/0117-secrets-path-deny-list-redaction-residual.md).
- **Key file 0600.** The provider key is stored in one file, written atomically with mode 0600, and refused when its permissions are too open. The key is sent only by the provider client and is never returned by the server or shown in the UI. Source: `packages/core/src/keystore.ts`. Decision: [ADR-106](docs/adr/0106-paste-key-in-0600-file.md).
- **No tokens in logs.** The launcher never prints or logs the bearer token, and the launcher prints the one-time launch link `http://127.0.0.1:PORT/astryx.html#token` to the terminal only. The token sits in the URL fragment and works once. Source: `bin/flisk-code.ts`.
- **Known residual.** Approved commands can still reach same-user secrets until an OS sandbox exists. See [ADR-119](docs/adr/0119-run-command-residual-same-user-secrets.md) and [SECURITY.md](SECURITY.md).

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## 🔄 Switching from Claude Code

Chat works. Tools run through a `<tool>` text protocol fallback, because current flisk-wolf models ignore native `tool_calls`. Co-pilot writes are approved on a separate page whose link the launcher prints in the terminal. See [known limits](docs/known-limits.md).

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## 📖 Documentation

- [Quickstart](docs/quickstart.md): install, launch, key, readiness checks, permission modes, approvals and undo.
- [Known limits](docs/known-limits.md): what is not supported yet compared with Claude Code, and the security residuals.
- [Plan v0.4](docs/plans/code-plan-v0.4.md): scope, budgets, milestones and open owner decisions.
- [Roadmap](docs/plans/roadmap.md): Windows, phone and cloud sessions, in order. Nothing in it is built yet.
- [Architecture](docs/architecture.md): module map, data flow and invariants.
- [ADR index](docs/adr/README.md): status, implementing files and tests for each decision.

<details>
<summary><kbd>Architecture decision records</kbd></summary>

- [ADR-101](docs/adr/0101-local-web-app-on-loopback.md) Local web app and CLI on loopback
- [ADR-102](docs/adr/0102-budgets-in-budget-json.md) Budgets in budget.json
- [ADR-103](docs/adr/0103-two-tool-classes-pure-gate.md) Two tool classes and a pure gate
- [ADR-104](docs/adr/0104-plan-mode-read-only-schema.md) Plan mode read-only schema
- [ADR-105](docs/adr/0105-approval-ui-second-loopback-origin.md) Approval UI on a second origin
- [ADR-106](docs/adr/0106-paste-key-in-0600-file.md) Paste key in a 0600 file
- [ADR-107](docs/adr/0107-inference-contract-workers-ai-shim.md) Inference contract and Workers AI shim
- [ADR-108](docs/adr/0108-connectors-deferred-no-app-held-tokens.md) Connectors deferred, no app-held tokens
- [ADR-109](docs/adr/0109-m5-approval-and-login-model.md) M5 approval and login model
- [ADR-110](docs/adr/0110-repo-visibility-and-distribution.md) Repo visibility and distribution
- [ADR-111](docs/adr/0111-node-lts-vitest-no-bun.md) Node LTS, Vitest, no Bun (replaced: the app runs on Bun, see ADR-181)
- [ADR-112](docs/adr/0112-no-skills-in-mvp.md) No skills in MVP
- [ADR-113](docs/adr/0113-web-fetch-pinned-dns-and-deny-ranges.md) web_fetch with pinned DNS and deny ranges
- [ADR-114](docs/adr/0114-run-command-argv-no-pty.md) run_command as argv, no PTY
- [ADR-115](docs/adr/0115-autonomous-auto-writes-and-taint-model.md) Autonomous auto-writes and taint model
- [ADR-116](docs/adr/0116-git-helper-wrapper-and-refusal-list.md) Git helper wrapper and refusal list
- [ADR-117](docs/adr/0117-secrets-path-deny-list-redaction-residual.md) Secrets path deny list and redaction
- [ADR-118](docs/adr/0118-decision-log-and-journal.md) Decision log and journal
- [ADR-119](docs/adr/0119-run-command-residual-same-user-secrets.md) run_command residual for same-user secrets
- [ADR-120](docs/adr/0120-egress-model-routing-no-silent-fallback.md) Egress and model routing, no silent fallback
- [ADR-121](docs/adr/0121-host-origin-cookie-exchange.md) Host, Origin and cookie exchange
- [ADR-122](docs/adr/0122-optional-playwright-egress-browser-driver.md) Optional Playwright egress driver
- [ADR-123](docs/adr/0123-astryx-react-ui.md) Astryx (React) UI as a pre-built bundle
- [ADR-124](docs/adr/0124-hosted-code-flisk-si.md) Hosted code.flisk.si, signed in through login.flisk.si
- [ADR-125](docs/adr/0125-external-agent-behind-our-approvals.md) The person's own Claude Code as the agent, behind Flisk Code's approvals
- [ADR-126](docs/adr/0126-co-pilot-and-autopilot.md) Two modes, Co-pilot and Autopilot
- [ADR-127](docs/adr/0127-person-terminal-in-panel.md) A terminal the person can type in, on its own loopback origin
- [ADR-128](docs/adr/0128-connectors-through-one-gateway.md) Connectors through one gateway, behind approval cards
- [ADR-129](docs/adr/0129-skills-by-name.md) A skill the person types by name
- [ADR-130](docs/adr/0130-subagents.md) Claude may start subagents, and the thread shows them
- [ADR-137](docs/adr/0137-subagents-for-every-provider.md) Parallel subagents for every provider
- [ADR-138](docs/adr/0138-dynamic-workflows.md) A dynamic workflow tool, with the plan in a script
- [ADR-131](docs/adr/0131-threads-on-disk.md) Threads are kept on disk and come back after a restart
- [ADR-132](docs/adr/0132-deny-with-a-note-and-allow-an-exact-command.md) Deny with a note, and allow one exact command for a task
- [ADR-133](docs/adr/0133-keyless-read-connectors-in-the-app.md) Keyless read connectors (maps, weather) run in the app, behind approval cards
- [ADR-134](docs/adr/0134-changes-view-sends-one-files-diff.md) The Changes view gets the diff text of one listed file
- [ADR-135](docs/adr/0135-another-folder-for-one-task.md) The person can allow another folder for one task
- [ADR-139](docs/adr/0139-run-command-keeps-home.md) run_command keeps HOME, USER and the ssh agent socket, so git, gh and ssh work
- [ADR-140](docs/adr/0140-a-loaded-skills-folder-is-readable.md) A loaded skill's own folder is readable for the task
- [ADR-141](docs/adr/0141-pasted-screenshots-go-to-vision-models.md) A pasted screenshot reaches a vision model as an image
- [ADR-142](docs/adr/0142-messages-queue-in-the-page.md) A message sent while a task works waits in a queue in the page
- [ADR-143](docs/adr/0143-files-tab-reads-one-listed-file.md) The Files tab shows the text of one listed file
- [ADR-144](docs/adr/0144-scheduled-routines.md) Scheduled routines start a normal task on a timer
- [ADR-145](docs/adr/0145-token-usage-per-account.md) Token usage is counted per provider, account and model
- [ADR-146](docs/adr/0146-a-worktree-and-branch-for-each-task.md) A task can work in a git worktree and branch of its own
- [ADR-147](docs/adr/0147-prod-loc-cap-16250.md) The production line cap goes from 16000 to 16250
- [ADR-148](docs/adr/0148-autopilot-allows-every-call.md) Autopilot allows every call, with no taint; its exceptions are in ADR-130 and ADR-183
- [ADR-149](docs/adr/0149-goal-follows-the-thread.md) The Goal card follows the thread: later requests under the goal, "Waiting for you" while steps are open
- [ADR-150](docs/adr/0150-prod-loc-cap-16500.md) The production line cap goes from 16250 to 16500
- [ADR-151](docs/adr/0151-ui-bundles-stay-committed.md) The UI bundles stay committed; each bundle's CSS keeps only the Astryx rules it uses
- [ADR-152](docs/adr/0152-editable-pre-prompt.md) Every task gets an editable pre-prompt, by default the session-naming rules
- [ADR-153](docs/adr/0153-agent-api-and-mcp.md) An agent key and an MCP that drive tasks, in Co-pilot only
- [ADR-154](docs/adr/0154-claude-acts-on-short-replies-and-reads-its-saved-output.md) Claude acts on short replies and reads its own saved output
- [ADR-155](docs/adr/0155-prod-loc-cap-17000.md) The production line cap goes from 16500 to 17000
- [ADR-156](docs/adr/0156-babysit-prs.md) Babysit PRs watches a task's own pull requests and starts fix turns until they are green
- [ADR-157](docs/adr/0157-prod-loc-cap-17250.md) The production line cap goes from 17000 to 17250
- [ADR-158](docs/adr/0158-factory.md) Factory takes a goal to merged pull requests behind gates the app checks; line cap 19500
- [ADR-159](docs/adr/0159-workflow-cap-2.md) The workflow cap goes from 1 to 2
- [ADR-160](docs/adr/0160-a-failed-turn-is-stopped-not-idle.md) A failed turn is stopped, not idle, and a gone worktree folder comes back
- [ADR-161](docs/adr/0161-a-task-with-its-own-background-command-is-not-ended.md) A task whose own background command still runs is not ended after the follow-up window
- [ADR-162](docs/adr/0162-a-worktree-is-kept-until-archived-and-pushed-and-no-turn-on-a-full-disk.md) A worktree is kept until its task is archived and its commits are pushed, and no turn starts on a full disk
- [ADR-163](docs/adr/0163-autopilot-survives-restart.md) Autopilot and each task's mode survive a restart or crash
- [ADR-164](docs/adr/0164-a-turn-says-whether-the-goal-was-reached.md) A turn ends with a GOAL line, saved as the task outcome
- [ADR-165](docs/adr/0165-a-resumed-session-may-report-before-its-hook.md) A resumed session may report a lost background command before its prompt hook
- [ADR-166](docs/adr/0166-per-turn-usage-and-token-ceilings.md) Usage is kept per turn, a task is warned and stopped at token ceilings, and a resumed Claude session is counted once
- [ADR-167](docs/adr/0167-an-expired-approval-card-waits-for-the-person.md) A task whose approval card expired is waiting for you, and the next message asks that step again
- [ADR-168](docs/adr/0168-chat-ask-block-becomes-a-question-card.md) A chat task can ask with options: an `ask` block at the end of a message becomes a card
- [ADR-169](docs/adr/0169-prod-loc-cap-21000.md) The production line cap goes from 19500 to 21000
- [ADR-170](docs/adr/0170-sign-in-with-flisk.md) "Sign in with Flisk" gets the key, so nobody has to paste one
- [ADR-182](docs/adr/0182-continue-with-chatgpt.md) "Continue with ChatGPT" lets a person use their own ChatGPT plan
- [ADR-183](docs/adr/0183-autopilot-asks-before-destructive-commands.md) Autopilot asks before a short list of destructive commands
- [ADR-184](docs/adr/0184-website-in-the-shared-style.md) The website uses the shared style of the Flisk product sites
- [ADR-185](docs/adr/0185-room-for-contributors.md) Higher size caps so contributors can build the roadmap
- [ADR-186](docs/adr/0186-browser-version-on-flisk-tools.md) The browser version runs on Flisk's own tools, with one machine per person
- [ADR-187](docs/adr/0187-one-code-base-for-mac-and-browser.md) The Mac app and the browser version are one code base
- [ADR-188](docs/adr/0188-cabinet-of-mcp-servers.md) A cabinet of MCP servers, filled from mcps.flisk.si
- [ADR-189](docs/adr/0189-first-messages-with-no-key.md) The first messages need no key
- [ADR-190](docs/adr/0190-ai-accounts-through-flisk-inference.md) AI accounts are connected through Flisk Inference
- [ADR-191](docs/adr/0191-automatic-updates.md) Automatic updates, on or off in Settings
- [ADR-192](docs/adr/0192-nexus-through-flisk-inference.md) The Nexus (Fireworks) key is kept by Flisk Inference
- [ADR-171](docs/adr/0171-prod-loc-cap-24000.md) The production line cap goes from 21000 to 24000
- [ADR-172](docs/adr/0172-damaged-and-shared-state-files.md) A damaged state file is set aside, never overwritten, and a lock names its owner
- [ADR-173](docs/adr/0173-one-list-of-sensitive-paths.md) One list says which paths are secret, and which run code or guard access
- [ADR-174](docs/adr/0174-a-model-turn-says-what-happened.md) The model gets the history its context allows, and a turn never ends without saying why
- [ADR-175](docs/adr/0175-commands-and-file-tools-for-real-projects.md) Commands get a time limit you can see, more of the environment, and file tools that handle large and Windows files
- [ADR-176](docs/adr/0176-reviews-and-strangers-comments.md) Babysit and Factory respect reviews, and a stranger's comment is data
- [ADR-177](docs/adr/0177-factory-never-gets-stuck.md) A Factory run always has a next step that a person can choose
- [ADR-178](docs/adr/0178-undo-says-what-it-did.md) Undo works per turn and per file, has a size limit, and says what it could not bring back
- [ADR-179](docs/adr/0179-worktrees-follow-the-real-repository.md) A task's worktree starts from a fresh default branch and says what it cannot hold
- [ADR-180](docs/adr/0180-the-mac-app-updates-itself.md) The installed Mac app offers an update and installs it after a click
- [ADR-181](docs/adr/0181-what-an-adr-status-means.md) An ADR status says whether the decision is in force, and one rule governs budgets

</details>

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## 🛠 Troubleshooting

| What you see | Why, and what to do |
| --- | --- |
| The launch link opens a `403` page | The link works once, and the bare `http://127.0.0.1:<port>/` URL returns `403` by design. Restart the launcher to get a new link. |
| `unexpected argument` or `not a project folder` (exit 2) | The launcher takes at most one optional `[dir]`, and it must be a folder. `cd` into the project first, or pass the folder. |
| `doctor` reports a FAIL for the key file | The key file mode is too wide. Run `chmod 600 ~/.flisk-code/key`. |
| `bun bin/smoke.ts --mock` fails | Check that `scripts/mock-inference.ts` loads and no port is blocked; run `bun test` and `doctor` as well. |

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## 🗺 Roadmap

The scope, budgets and milestones are in [Plan v0.4](docs/plans/code-plan-v0.4.md). What is still missing compared with Claude Code (streaming replies and long-context compaction) is listed in [known limits](docs/known-limits.md). Nothing there is a promise of a date.

## 🤝 Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the complete guide, from claiming an issue and setting up a fresh checkout to running CI checks and opening a pull request.

Budgets are capped in `budget/budget.json` and enforced by `scripts/check-budget.mjs`. A cap rises only with an ADR that the owner accepts, in a pull request of its own ([ADR-102](docs/adr/0102-budgets-in-budget-json.md)): CI reads the caps from the default branch. Keep `bun test` green before you open a change.

Run `bun install --frozen-lockfile` and `bun run typecheck` to check the production TypeScript in `packages/core/src`, as CI does.
`bun test` runs the application and test suite.

<a href="https://github.com/flisk-sh/code/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=flisk-sh/code">
</a>

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## ❤️ Sponsor

Sponsors pay for the work behind Flisk: releases, the demo that must always run, and answers to your issues. Sponsoring goes to the flisk-sh organization, and this repository shows the same Sponsor button on GitHub.

[![Sponsor flisk-sh on GitHub](https://img.shields.io/badge/sponsor-flisk--sh%20on%20GitHub-ea4aaa?labelColor=black&logo=githubsponsors&logoColor=white&style=for-the-badge)](https://github.com/sponsors/flisk-sh) [![Join the Flisk Discord](https://img.shields.io/badge/discord-join-5865F2?labelColor=black&logo=discord&logoColor=white&style=for-the-badge)](https://discord.gg/qMu5Xn8Kaq)

<div align="right">

[![][back-to-top]](#readme-top)

</div>

## 📝 License

[MIT](LICENSE). Third-party notices are in [NOTICE.md](NOTICE.md). Report security problems privately, as described in [SECURITY.md](SECURITY.md).

<!-- LINK GROUP -->

[back-to-top]: https://img.shields.io/badge/-BACK_TO_TOP-151515?style=flat-square
[share-linkedin-link]: https://linkedin.com/feed?shareActive=true&text=flisk-code%3A%20a%20lean%20local%20coding%20agent%20https%3A%2F%2Fcode.flisk.si
[share-linkedin-shield]: https://img.shields.io/badge/-share%20on%20linkedin-black?labelColor=black&logo=linkedin&logoColor=white&style=flat-square
[share-reddit-link]: https://www.reddit.com/submit?title=flisk-code%3A%20a%20lean%20local%20coding%20agent&url=https%3A%2F%2Fcode.flisk.si
[share-reddit-shield]: https://img.shields.io/badge/-share%20on%20reddit-black?labelColor=black&logo=reddit&logoColor=white&style=flat-square
[share-telegram-link]: https://t.me/share/url?text=flisk-code%3A%20a%20lean%20local%20coding%20agent&url=https%3A%2F%2Fcode.flisk.si
[share-telegram-shield]: https://img.shields.io/badge/-share%20on%20telegram-black?labelColor=black&logo=telegram&logoColor=white&style=flat-square
[share-x-link]: https://x.com/intent/tweet?text=flisk-code%3A%20a%20lean%20local%20coding%20agent&url=https%3A%2F%2Fcode.flisk.si
[share-x-shield]: https://img.shields.io/badge/-share%20on%20x-black?labelColor=black&logo=x&logoColor=white&style=flat-square
