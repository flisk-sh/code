# ADR-127: A terminal the person can type in, on its own loopback origin

**Status:** Accepted (the owner accepted the paste button on 2026-12-06; built behind `--terminal`)
**Date:** 2026-12-06

## Context

The Terminal panel only lists commands the agent ran. The owner wants to type in it, and to send a command from a reply to it. [ADR-114](0114-run-command-argv-no-pty.md) says no PTY: `node-pty` is a native module, and it defers a PTY without native code to a new ADR. This is that ADR.

Bun now has a PTY built in (`Bun.spawn` with `terminal`). Checked with Bun 1.4.5 on macOS: a spawned shell reports a real tty. No native module is needed.

The risk is plain: whatever can type into this terminal can run anything as the person. The chat page renders model Markdown, so the chat page must not be able to type into it.

## Decision

1. **The terminal belongs to the person.** The agent has no tool that writes to it or reads from it. Nothing it prints reaches model context or the transcript unless the person sends it: after a command pasted from the chat finishes, its output is put in the chat box as a draft. The decision log gets none of it. `run_command` stays as ADR-114 describes it.
2. **Own origin and own secret**, as for approvals ([ADR-105](0105-approval-ui-second-loopback-origin.md)): a third loopback port. The secret comes only from a link printed by the launcher: the launcher opens it in the browser, or the person pastes it into the terminal page. The terminal page keeps it in its own origin storage. The chat origin never receives it.
3. **Shown in the right panel as an iframe** of that origin. The terminal page allows framing by the chat origin only (`frame-ancestors`), and the chat page gets `frame-src` for the terminal origin only.
4. **WebSocket checks:** exact Host, exact Origin (the terminal origin), and the secret in the first message. No cookies.
5. **From a reply to the terminal: paste, never run.** A button on a command block posts the text to the iframe. The terminal accepts one line only, rejects every control character (so no Enter and no escape sequence), types it at the prompt and leaves it there. The person presses Enter. Before it types, the terminal page asks its own server whether the shell is at its prompt and in which folder. A paste while a program runs is refused. A command of a task that works in another folder gets `cd <folder> && ` in front, and a button in the terminal offers to go to the open task's folder; it also only types. The folder of the shell is never sent to the chat page. The result goes back to the draft of the task that pasted the command.
6. **Shell:** the person's `$SHELL`, started in the project root, with their `HOME` and without the app's provider keys.
7. **Off by default.** It starts only with `--terminal`. It is not offered by the hosted product (ADR-124). macOS and Linux only.
8. The terminal emulator in the page is `@xterm/xterm`, a dev dependency bundled like the rest of the UI (ADR-123).

**Note, 2026-12-26: why the secret stays in `localStorage`.** A code scanner reports it as clear-text storage of a secret. It is kept on purpose. The secret is stored under the terminal's own origin, which the chat page cannot read. It opens a shell only on this computer and only while the app runs. A process that can read the browser's profile already runs as the person, so it can start a shell itself. Without the stored copy the panel asks for the link again after every reload. A change that removes the write but keeps the read breaks the panel (pull request 668, closed).

## Consequences

- Interactive programs work for the person: `claude mcp add`, `/mcp` sign-in, `gh auth login`.
- This ADR replaces point 8 of ADR-114 for the person's terminal only.
- Residual: a script injected into the chat page could post a harmful one-line command to the prompt. It cannot press Enter. A person who presses Enter without reading runs it. The terminal shows a note above each pasted line.
- Residual: if a program in the shell is waiting for a single key (a pager, a y/N read without Enter), pasted text is read by it at once.
- The terminal page allows inline styles, which xterm needs. Its scripts stay `'self'`.
- Reloading the page ends the shell.
- The chat page receives the output of a pasted command. It may hold a secret or text aimed at the model, so it is a draft the person reads first.
- Residual: a script in the chat page could draw over the iframe to mislead a click or a keypress.
- Residual: any process running as the same user can reach the port if it gets the secret. Shared with ADR-105 and ADR-119.
- New code and one more port to guard. The line budget stays under its cap (9279 of 10000 after the build).

## Tests required before it ships

- The chat origin and a third localhost port cannot open the WebSocket.
- A wrong or missing secret is refused.
- A pasted string with `\r`, `\n`, escape or any other control character is refused.
- No terminal bytes appear in the transcript, the model request or the decision log.
- Without `--terminal` the port is not opened.

## Open questions

1. How does the Mac app deliver the link? Not built: the Mac app does not pass `--terminal`.
2. Safari: the framed page reading the storage of its top-level visit is not verified.

## Alternatives considered

- **Terminal on the chat origin.** Rejected: an injection in rendered model output would get a shell.
- **A Run button that executes.** Rejected: it lets the chat page run commands.
- **`node-pty`.** Rejected: native code (ADR-114).
- **A separate tab only.** Safer against drawing over it, but the owner wants it beside the thread. It is the fallback if the Safari check fails.
