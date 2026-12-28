# ADR-177: A Factory run always has a next step that a person can choose

**Status:** Accepted by the owner
**Date:** 2026-12-25
**Amends:** ADR-158 (Factory)

## Context

Many Factory reports are the same problem: the run stops in a state where the only button is Stop, and it blocks every new goal in the project. Denying a plan ends the run and ignores the note (#289, #337). After a limit, Resume pauses again at once (#285). An item that is stuck, or whose pull request was closed, cannot be dropped or redone (#334, #336). A temporary merge error, a check over 60 minutes and a reviewer's own commit are treated as final (#324 to #326). A busy main branch causes updates without limit (#333). Nothing is cleaned up afterwards (#319).

## Decision

1. The plan card has three answers: approve, ask for changes with a text, and do not start. A changed plan opens a new card that shows what changed.
2. Limits are stored on the run and shown on the card. After a limit, Resume opens a card to extend it. Without a yes nothing runs.
3. A waiting item offers "Drop" and "Redo on a new pull request". Items that depend on it are shown first. The summary names what was dropped.
4. Pause works in every live state. A run that waits for the person for 24 hours of awake time pauses, and a paused run does not block a new goal.
5. Waiting is not failing: a running check has no 60 minute limit, a temporary merge error is tried again up to five times, and a stuck item is read again on every slow tick.
6. A commit that someone else added on top is taken in, checked and verified, and then needs the person's click. A branch that was rewritten goes to the person with the reason.
7. At most three updates of a branch from main per item, and none while checks run. After that the person is told.
8. The merge method is one the repository allows, squash first. The pull request template and title style are followed. A failing title check is fixed by editing the title.
9. When a run ends, its worktrees and merged local branches are removed. A branch with commits that are not pushed stays and is listed.
10. Amended 2026-12-27 (issue 316). The token cap is the person's. The plan card has a field for it (0.1 to 1000 million), and only the
    approvals page can send it. A run that starts its own plan has no card, so Settings holds the cap a new run begins with; the default stays 50 million.
    At 80% the person is told once, in the journal and by a notification. An extension adds the run's own cap, not 50 million. The run shows
    "41.0M of 50M tokens used". Money is still not shown (ADR-145).
11. Amended 2026-12-28. Typing always gets an answer. A greeting or a plain question typed in a Factory mode is a chat message, not a goal.
    A run that only waits for the person (a question, a plan, a step that failed) gives way to the next goal they send: it is paused, and Resume
    brings its question or plan back. A run that works keeps the new goal in the queue. A goal another program proposes moves nothing.
    A model's rate limit does not count towards the eight failed steps that hand a run to the person.

## Alternatives considered

- **Several runs per project at once.** It removes the blocking, but two runs can edit the same files. The queue from #582 stays.

## Consequences

- The engine grows by a few hundred lines. The gate itself does not get looser: every new path ends in the same checks or in a click.
