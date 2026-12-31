# Quickstart

This page takes you from a clone to a running agent on your machine. Read [known limits](known-limits.md) too: the browser UI has a launch gap that you will hit on the first run.

## 1. Requirements

- **Bun.** The repo does not pin a Bun version. Check yours with `bun --version`. Bun 1.4.4 passes the full suite. Run `bun test` for the current pass count.
- **Node.js.** Only for `node scripts/check-budget.mjs` and `node scripts/m0-gates.mjs`. The launcher itself runs on Bun.
- macOS or Linux. The launcher also requests the default Windows browser on Windows and WSL; full Windows support is still a work in progress.

## 2. Install

There is no install step to run flisk-code: it has zero runtime dependencies. The test suite does need the dev dependencies of the `app` workspace (the Astryx design package), so install them once before `bun test`. Clone the repository and work from its root:

```sh
cd /path/to/flisk-code
bun install --frozen-lockfile
bun test
```

`bun test` runs the suite with Bun's built-in runner. After the install it should report 0 failures. Without the install, the tests that read the Astryx package fail with `run bun install --frozen-lockfile first`. The full suite takes several minutes, depending on the machine.

## 3. Check the budget and the repo

```sh
node scripts/check-budget.mjs   # counts source, test and lockfile metrics against budget/budget.json
bun bin/flisk-code.ts doctor    # budget file, launch port (0 means a free port per launch), key file mode
```

`doctor` exits 0 when all three checks pass and 1 otherwise. It reads only; it never starts a server or sends a request to the provider.

## 4. Launch

The agent works in the folder you run the launcher from, so start it inside your project:

```sh
cd /path/to/your/project
bun /path/to/flisk-code/bin/flisk-code.ts          # same as ... start
```

The launcher listens on `127.0.0.1` on a free port chosen at launch. Use `--port <0-65535>` to pick a port, and `--no-open` to only print the link. On macOS, Linux, Windows and WSL the launcher opens the one-time link in your browser by default, which uses the link up, so a second browser needs a restart with `--no-open`. If the opener fails, open the printed link. Stop it with Ctrl-C.

The launcher takes at most one optional project directory (`[dir]`, default: the current directory). A second word is an error (`unexpected argument`, exit 2), and so is a path that is not a folder (`not a project folder`). Either `cd` first or pass the folder.

The launcher prints a one-time link of the form `http://127.0.0.1:<port>/index.html#<token>` to the terminal. Open that link. It works once: the page exchanges the token for a session cookie. Do not share it or paste it into logs. The bare `http://127.0.0.1:<port>/` URL returns `403` by design.

## 5. Get an inference key and save it

flisk-code calls one provider, flisk-inference (`https://inference.flisk.si`, model `flisk-wolf-chat`). You need a key of your own for it. Get and save it in one of these ways:

- **Sign in with Flisk.** Press the button on the first screen. Your browser opens connectors.flisk.si: check that it shows the same code as the app, tick "Flisk AI" and press Allow. The app saves the key by itself. "Sign out" in Settings, or disconnecting the app on account.flisk.si, ends the key (ADR-170).
- **Continue with ChatGPT (off).** Not tested with a real plan yet, so it is hidden. To try it, quit Flisk Code, add `"chatgptPlan": true` to `~/.flisk-code/provider.json` and start it again. For ChatGPT Plus and Pro: Settings, Providers, ChatGPT plan. Your browser opens OpenAI, where you allow Flisk Code to use your plan. "Manage usage" shows what is left of it, and "Sign out" ends it (ADR-182).
- **Key screen.** On first run the UI shows a paste screen. Paste the key and save. The server writes it to `~/.flisk-code/key` with mode 0600 and never returns it.
- **File.** Write the key to `~/.flisk-code/key` yourself, with `chmod 600`. `doctor` reports a FAIL for a file with wider permissions, and the server refuses to read it.

- **Another file or provider.** Pass `--key-file <path>` (or set `FLISK_KEY_FILE`); the file must be mode 0600 and `~` is expanded. For OpenRouter:

```sh
chmod 600 ~/.flisk-code/openrouter-key
bun /path/to/flisk-code/bin/flisk-code.ts --base-url https://openrouter.ai/api --model anthropic/claude-sonnet-4.5 --key-file ~/.flisk-code/openrouter-key
```

Key rules: 8 to 4,096 printable characters without spaces. A `Bearer ` in front and quotes around it are taken off. Anything else is refused as an invalid key.

**There is no environment variable.** `FLISK_INFERENCE_KEY` is not read by the app. It only changes the report text of `scripts/m0-gates.mjs`.

Check the key file with:

```sh
bun bin/flisk-code.ts doctor   # key: "no key file stored yet", or "key file mode is 600"
```

## 6. Readiness checks

Run these in order. Each one is a real command in this repo.

| Check | Command | What a green result means |
|---|---|---|
| Unit and integration tests | `bun test` | 0 failures. Skips are reported as `todo`. |
| Budget caps | `node scripts/check-budget.mjs` | Every metric is `ok`. Exit 0. |
| Launcher doctor | `bun bin/flisk-code.ts doctor` | Budget, port and key file checks are `ok`. Exit 0. |
| M0 gates report | `node scripts/m0-gates.mjs` | Shows `T` (tests), `G2`, `G3`, `G4` as PASS. `G1` is BLOCKED without `FLISK_INFERENCE_KEY`, and with it set `G1` reports FAIL because the spike runner is not wired in. `G5` (owner decisions) is always BLOCKED. A FAIL exits 1. |

`bun bin/smoke.ts --mock` runs an unattended mock smoke (Co-pilot task, approval card on the approval origin, file write, and undo). Use the table above for the full check list.

## 7. Permission modes

The composer has two modes. The default is **Co-pilot**.

| Mode | Reads | Writes (`write_file`, `edit_file`) | Shell (`run_command`) |
|---|---|---|---|
| Co-pilot (default) | run automatically | each call waits for an approval card | each call waits for an approval card |
| Autopilot | run automatically | run without asking | run without asking, except a short list of destructive commands |

Read tools are `read_file`, `list_dir`, `search` and `git_read`. The gate lives in `packages/core/src/gate.ts`. The first time you pick **Autopilot**, confirm it on the approvals page (the `approvals:` link in your terminal; in the macOS app, Shift-Command-A). The confirmation is remembered across restarts. Read the [Autopilot limits](known-limits.md#modes) first.

## 8. Approvals

In Co-pilot, each write or shell call stops and shows a card. The card shows the exact arguments: the argv and working directory for `run_command`, the file path for writes, and the URL for `web_fetch`.

- An approval is single-use and expires after 10 minutes.
- Decisions are made on a second loopback origin with its own secret (ADR-105). The UI only lists pending cards.
- The launcher prints the approvals link (`approvals: <url>#<secret>`) to the terminal only, next to the launch link. The UI shows only "N actions waiting - open the approvals link printed in your terminal".

## 9. Undo

File writes made by a task are recorded in a pre-image journal under the app data directory (`~/.flisk-code`). Undo works per task:

- `GET /api/undo?task=<id>` lists the files a task changed, with added and removed line counts.
- `POST /api/undo` with `{"task": "<id>"}` restores the files to their state before the task.

If a file was edited by hand since the write, undo skips it, restores the others and lists each skipped file with its reason (`partial`). If no file can be restored it returns `409` with a `reason` and the `skipped` list. Undo covers recorded file writes only, not shell commands or web fetches.

## 10. Stop

Press Ctrl-C in the launcher terminal. It stops the server and exits 0.

## Next steps

- [Known limits](known-limits.md): what flisk-code does not do yet compared with Claude Code.
- [Architecture](architecture.md) and [runbook](runbook.md) for operators.
- [SECURITY.md](../SECURITY.md) for the reporting process and the residual risks.
