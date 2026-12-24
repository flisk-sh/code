# Runbook: operating the local app

This runbook covers running Flisk Code on your own machine. The app listens on `127.0.0.1` only. The steps are for a checkout of `main`.

## 1. Start the app

Requirements: Bun (the version in the repo's CI), a checkout of this repo, and `bun install` run once.

```sh
bun install
bun app/server/index.ts            # same as: bun run dev
bun bin/flisk-code.ts start --port 7777 --open
```

- With no port, the launcher picks a free port for each launch.
- On macOS and Linux the launcher opens the link in your browser, which uses it up. With `--no-open`, copy the link printed in the terminal.
- The launch token is one-time and lives in the URL fragment of that link, which is printed to the terminal only. If the page says the link is used or expired, stop the app and start it again.
- The app refuses requests whose Host or Origin is not loopback. Do not put it behind a reverse proxy or bind it to `0.0.0.0`.

To check the setup before starting, run the doctor (section 2).

## 2. Read the doctor output

```sh
bun bin/flisk-code.ts doctor            # default port 0 (per-launch, nothing probed)
bun bin/flisk-code.ts doctor --port 7777
```

The doctor is read-only. It prints one line per check and exits `0` when all checks pass, or `1` when one fails.

| Line | `ok` means | `FAIL` means | What to do |
|---|---|---|---|
| `budget` | `budget/budget.json` parses and has every required numeric cap | The file is missing, does not parse, or a cap is missing or not a number | Restore the file from `main`. Do not edit the caps to make the check pass. Cap changes go through review (ADR-102). |
| `port` | The port is free on `127.0.0.1`, or the port is 0 and a free one is picked per launch | Something else is listening on that port, or the probe itself failed | Pick another port with `--port`, or stop the process using it. |
| `key` | No key file exists yet (first run), or the key file mode is `600` | The key file mode has group or other bits set, or the file could not be inspected | Run `chmod 600 ~/.flisk-code/key`. The app itself refuses to load a key file with wider permissions. |

A `FAIL` on `key` is a security finding, not just a setup issue. Fix the mode first, then check who else can read the directory.

## 3. Where the key file and decision log live

The app data directory is `~/.flisk-code` by default. The launcher and server read the paste-key from `~/.flisk-code/key`.

| Item | Location | Notes |
|---|---|---|
| Paste-key | `~/.flisk-code/key` | Mode `600`, written atomically (ADR-106). The UI never shows it. |
| Decision log | `decisions.jsonl` in the app data directory | Append-only JSON lines, written only by the main process (ADR-118). Records approvals, payload hashes, run_command argv and cwd, web_fetch targets and mode changes. |
| Undo journal | `journal/` in the app data directory | Pre-images for `write_file` and `edit_file`, used by undo. |
| Tasks | `threads/` in the app data directory | One JSON file per task (ADR-131). |
| Server log | `flisk-code.log` in the app data directory | 1 MB, one old file. Saved keys are cut out. |

Notes for operators:

- The decision log and journal are not tamper-evident in this version. An approved `run_command` can rewrite them (ADR-119).
- The log records argv and cwd. A token passed on a command line is written there in plain text. Redaction does not cover the log by default (ADR-118, open question).
- Do not commit the app data directory or copy it into a repository.

## 4. Rotate the paste-key

1. In the flisk-inference console, create a new key. Do not paste it into chat, a terminal history or a commit.
2. In the app, open Settings, Providers and paste the new key over the saved one. The app checks only its format, then replaces the file atomically with mode `600`. Say that it is the same account to keep one usage count.
3. Send a message. The provider refuses a wrong key at that point, not when you save it.
4. If you cannot start the app, remove the old file (`rm ~/.flisk-code/key`) and paste the new key on the next start. Do not write the key into a file by hand with a looser mode.
5. Revoke the old key in the console. Revoking is the step that stops the old key working, even if a copy of it leaked.
6. Run `bun bin/flisk-code.ts doctor` and confirm `key` is `ok`.

If you suspect the key leaked, also check the decision log for the approved commands and the transcripts for the key value before you share either file.

## 5. Stop a running task and stop the app

- **Stop the current task:** press Stop, or Esc outside a text field. It aborts a model request in flight and kills a running command with its process group.
- **Stop the app:** press Ctrl-C in the terminal running the launcher. The launcher sends the server a stop and exits. Send SIGTERM from another shell if the terminal is gone (`kill <pid>`).
- **Stuck process:** find the PID that holds the port (`lsof -iTCP:<port> -sTCP:LISTEN`), then stop it with SIGTERM. Use SIGKILL only if SIGTERM does not work, and then run the doctor to check the port is free.
- After any forced stop, check the last entries of `decisions.jsonl` and run undo on the task if files changed that you did not expect.

## 6. Triage a reported issue

Use this for bugs and for reports sent to the repository, not for the private security channel (see `SECURITY.md`).

1. **Security or ordinary?** If the report could expose the key, a file outside the project, an approval bypass or a non-loopback bind, stop the public discussion, move it to the private channel in `SECURITY.md` and tell the reporter. Do not label it publicly.
2. **Reproduce.** Use the version or commit the reporter gives. Run the doctor first to rule out setup problems (budget, port, key mode).
3. **Classify.** Map it to the area that owns it: server and guard, approval, path and secrets, command and git, provider, journal and undo, launcher and doctor. Check the matching ADR in `docs/adr/` before deciding it is a bug. A behaviour that matches an accepted residual is a documentation item, not a defect.
4. **Record.** Note the reproduction steps, the expected and actual result, and the ADR reference. Attach only redacted logs, with the key and any personal paths removed.
5. **Decide.** Fix it, reject it with the ADR reference, or ask the reporter for the missing information. Do not change budget caps to make a test pass.
6. **Close the loop.** For a fix, add a test that fails before the change and passes after it. For a rejection, reply with the ADR link and the residual it falls under.

## 7. Before you ship a change

Run `bun test` for the packages you touched and `bun run budget` (`node scripts/check-budget.mjs`). Do not edit `.github/workflows` or `budget/budget.json` as part of a feature change.
