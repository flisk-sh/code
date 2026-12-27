# ADR-144: Scheduled routines start a normal task on a timer

**Status:** Accepted
**Date:** 2026-12-09

## Context

People send the same prompt again and again ("summarize the open issues", "check the build"). Nothing in Flisk Code
could run a prompt later or repeatedly, and no scheduling code existed to reuse.

## Decision

1. A routine is a name, a prompt and a schedule (every 5 to 59 minutes, hourly, daily or weekly, with a time), kept in
   `<dataDir>/routines.json` (0600, written atomically) next to the saved threads. At most 50.
2. The timer lives in the app process (`app/server/routines.ts`), checks every 30 seconds, and only runs when the
   launcher keeps threads. Nothing runs while the app is closed. A slot missed meanwhile runs once when the app is
   opened again, not once per missed slot. Turning a routine on, or changing its time, counts the next slot from then.
   Times are the computer's.
3. When a routine fires it makes a normal task through the same routes the page uses (`POST /api/tasks`, then the
   message), titled "<name> (scheduled)". It always starts in Co-pilot, never Autopilot (ADR-126), so every change
   still waits for an approval card on the approval origin. The routine keeps the task id and, if the task could not
   be made, a plain sentence.
4. Routes (behind the usual guard): `GET/POST /api/routines`, `POST/DELETE /api/routines/:id`,
   `POST /api/routines/:id/run`, `POST /api/routines/dismiss`.
5. The page has a Scheduled entry in the side nav, a "Convert to Scheduled" action on a task (row menu and task
   menu), and a repeat hint. The hint is plain text matching in the page, with no model call: first messages are
   lower-cased and stripped of punctuation, and three or more with at least 80% of their words in common count as
   one repeat. It is not shown for prompts under three words, for a group a routine already covers, or for one
   dismissed. "Do not ask again" is saved on the server so it holds across restarts.

6. Amended 2026-12-25. An interval is 5 minutes to 12 hours, counted from the last run. `/loop` also takes hours, `daily`,
   `weekly` and `every monday`, with `at 9:00`; one it cannot hold is refused with the reason. A clock change moves no later slot.
7. Amended 2026-12-25. While the last task has not ended, each due run is counted and shown as skipped, not started later. The page
   says when that task waits for an approval, and opens it. A routine's task has the same 50 steps as a typed message.
8. Amended 2026-12-27 (issue 355). A routine is edited in the form that makes one. It keeps its id, last run and last task. The next run is
   counted from now only when the schedule changed. The form takes the same 5 minutes to 12 hours as `/loop`.

## Consequences

- A routine that needs an approval waits for the person, like any task; it does not make the app unattended.
- A task started by a routine can wait a long time on a card. The next run is skipped while it still works, and a failed send is kept as the last error. A routine runs only in the project it was made in.
- Closing the app skips runs. This is stated on the page.

## Alternatives considered

- The operating system's cron or launchd: runs with the app closed, but needs a second program and its own way to
  reach the approval origin. Rejected for now.
- Counting similar prompts with a model: costs a call per check. Rejected; text matching is enough for a hint.
