# ADR-142: A message sent while a task works waits in a queue in the page

**Status:** Accepted
**Date:** 2026-12-08

## Context

A message sent to a working task was refused with "This task is still working. Wait for it, or press Stop." The
person had to keep the text somewhere and come back. The server rule stays: one turn at a time per task.

## Decision

1. The page keeps a queue per task (`app/astryx/queue.ts`), in memory. Submitting while the task works, a turn waiting
   for approval included, adds the message with its attachments, images and effort. The send button then shows a queue
   icon and is named "Queue message". `/model` runs at once, as before.
2. When a turn ends well, the oldest message is sent, one per turn, for every task and not only the one on screen.
3. The task list says how the last turn ended (`ended: ok | halted`). The page cannot tell this from the request: a
   stopped turn answers 201, and a browser can give up on a long one. `halted` is Stop, a failure, the step limit, a cut
   reply, or Claude stopping part way.
4. After `halted`, Stop, a failed send or archiving, the queue pauses until the person presses "Send next". A message
   typed while a paused task is idle goes straight out. The pause outlasts that turn, also when it ends well: a message
   typed while it works joins the paused queue, and the composer says so.
5. A 409 `busy` answer puts the message in the queue instead of showing an error, ahead of anything typed after it.

## Consequences

- Reloading or closing the page, or restarting Flisk Code, drops the queue. The browser asks before the page is left.
  The Mac app's web view shows no such prompt, so the app asks before Reload, Restart, another folder, new provider
  settings or Quit.
- A hidden tab is polled while a queue waits; the browser may slow that down.
- A queued message runs in the mode the task has when it is sent.
- If the connection fails with a queued message on its way, it returns to the paused queue, although the server may
  have taken it. The thread shows whether it did; nothing is resent without the person.

## Alternatives considered

- **Queue on the server.** Survives a reload, but needs pending messages and image bytes in the thread store, and new
  routes to list and remove them.
