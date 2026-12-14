# ADR-161: A task whose own background command is still running is not ended after the follow-up window

**Status:** Proposed
**Date:** 2026-12-14
**Builds on:** ADR-160 (a turn that stops for the machine is shown as stopped with a reason).

## Context

After an answer that left a background command or Monitor behind, Flisk Code waited `FOLLOW_UP_MS` (5 minutes) for
output, then ended Claude, with everything it had running. A full test run or a CI wait is silent for longer than that,
so tasks lost their work mid-goal while the command was still running. The limit only looked at Claude's output, never at
the command.

## Decision

1. Before the wait is ended, Flisk Code looks at the processes under Claude Code. Claude Code 2.1.332 starts each Bash
   and Monitor command in a process group of its own, and keeps helpers such as MCP servers in its own group (checked
   with the real program on macOS). A descendant outside that group is a command still running.
2. While there is one, the follow-up window is renewed, and the 30 minute silence limit does not apply either.
3. With none, the window ends the turn as before, with the same message.
4. The 4 hour cap of a turn stays. When it cuts a waiting turn short, the turn is not reported as a success: the thread
   says the command was still running, and the task shows "Stopped: turn time limit reached" (ADR-160). The next message
   resumes the same Claude session. The command itself is ended with the turn.

## Consequences

- A task waiting on its own command keeps working until the command ends, the cap passes, or the person stops it.
- A command that never ends, such as a dev server left in the background, now keeps the task "working" up to the cap.
- A command that detaches from Claude Code's process tree (`nohup ... &` inside a shell that exits) is not seen.
- The check runs `ps`; if that fails, the old behaviour applies.

## Alternatives considered

- **Count the processes in Claude Code's process group.** Misses every command, and counts the MCP servers.
- **A longer fixed window.** Moves the cliff, does not remove it.
- **Read Claude Code's task events.** Their shape is not part of the recorded stream we check against.
