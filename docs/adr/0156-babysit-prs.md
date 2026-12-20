# ADR-156: Babysit PRs watches a task's own pull requests and starts fix turns until they are green

**Status:** Accepted for the owner's local app
**Date:** 2026-12-12
**Builds on:** ADR-126 (Co-pilot and Autopilot), ADR-144 (routines), ADR-148 (Autopilot allows every call), ADR-153 (agent key and MCP)

## Context

A task opens a pull request and the turn ends. About three minutes later the review comments have arrived, a check has failed, or the base branch has moved and the PR has a merge conflict. Nobody is told, and the task sits idle until the owner looks.

`flisk-sh/failedci2claude` (backtogreen) solves part of this as a Claude Code Stop hook: when a turn ends it makes one `gh pr list` call, finds failed checks and merge conflicts on the session's own PRs, and answers the turn with what to fix. Each (PR, commit, problem) is reported once, so it cannot loop. Its limits: it runs only when a turn ends, so an idle session is never woken; it does not read review comments; and it checks once, not again after CI has had time to run.

The owner asked for a mode after Autopilot that does this from a timer, like routines.

## Decision

1. **A third mode, Babysit PRs.** In the composer's mode picker it comes after Autopilot. Choosing it for a task sets the task to Autopilot (the same one confirmation per launch, ADR-126) and proposes the task's open pull requests for watching. A watch length setting (1, 3 or 7 days, default 7) sits next to it, shown when Babysit is chosen or the picker is hovered.
2. **Only the task's own PRs, and the owner confirms the plan.** A watch is proposed only for a PR the task shows (its worktree branch, a branch it made or pushed, or a link `gh pr create` printed for it, as `app/server/pull-requests.ts` finds them). Each proposal shows its planned checks as a schedule: the first at opened + 3 minutes, then the backoff below, until the time limit. Nothing is checked until the owner presses Start on it. A PR the task opens later is proposed the same way. The agent key (ADR-153) can propose and read watches, never confirm them.
3. **Trust level: Autopilot rules for the fix turn, never more than the task's own mode.** A fix turn is a normal message to the PR's own task, sent like a routine's (ADR-144). Babysit never changes the task's mode: choosing Babysit puts the task in Autopilot once, and the fix turn runs in whatever mode the task is in when it starts. In Autopilot it may, without a card, edit, commit, push to the PR's own head branch, merge the base branch in, rerun a failed job, reply to review threads and resolve them. After a restart (tasks start in Co-pilot, ADR-148) or when the owner switched the task back, the same turn runs in Co-pilot and every change waits for a card. Everything ADR-148 point 2 keeps stays: path confinement, refused writes to `.git`, `.github`, `.claude`, the undo journal, Stop, the decision log.
4. **Timer.** Times are counted from the PR's `createdAt`. The first check is at `max(createdAt + 3 min, confirm time)`. With nothing to act on and checks still running, the next check is 3, 6, 12, 24, 48 minutes later, then every 60 minutes. After a fix turn ends, the count restarts: the next check is 3 minutes later. The timer shares the routines process lock (one process per data folder) and checks at most 3 PRs per 30-second tick.
5. **One check is one `gh api graphql` call** for the PR: state, head commit, mergeable, the last commit's check runs and status contexts, and unresolved review threads with their first comment. It reads; it never writes.
6. **What a check decides.**
   - merged or closed: the watch ends ("merged", "closed");
   - a failed check (`FAILURE`, `TIMED_OUT`, `STARTUP_FAILURE`, `ERROR`, `CANCELLED` is not counted), a merge conflict, or an unresolved and not outdated review thread: a fix turn, unless that same problem on that same head commit was already handed to a fix turn, which makes it "needs you" (the watch keeps checking, so a new push can be fixed again);
   - checks still running, `mergeable` still `UNKNOWN`, more checks or threads than one page holds, or no checks yet on a PR younger than 10 minutes, and nothing to act on: wait (backoff);
   - every check passed (or there are none), no conflict, no open thread: "green". Green does not end the watch: the base branch moves and checks rerun, so a green PR is checked again every 60 minutes (one gh call) until it is merged, closed or past the time limit, and a problem found then gets a fix turn like any other;
   - after 5 fix turns on one watch: "needs you", and no more fix turns (it still ends on merged or closed);
   - past the time limit, counted from when the watch started: the watch ends ("time limit");
   - the task is gone: the watch ends ("task gone").
   A message the task refuses because it is busy is tried again 3 minutes later and is not counted as a fix turn.
7. **States shown per PR:** planned (proposed), waiting, checking, fixing, green, needs you, done (with why).
8. **The fix message** names the PR, its branch and each problem (failed check names, the base branch of a conflict, each open thread's file, line, author and the start of its text), then says how: read the failing job (`gh run view <id> --log-failed`), tell whose failure it is (this PR, the base branch, or a transient GitHub error: then `gh run rerun <id> --failed`); merge the base branch in, never rebase or force-push; fix or answer each review comment, reply on its thread and resolve it; run the checks for the files touched; commit and push to this PR's branch only; never merge.

## Limits

- No paid service and no hosted part: it runs inside Flisk Code while it is open, like routines. Nothing on Cloudflare or anywhere else beyond what is free. Nothing runs while the app is closed; a missed check happens once on the next start.
- No polling storm: one gh call per check, backoff to hourly, at most 3 checks per tick, at most 30 live watches, at most 5 fix turns per watch.
- CI minutes: a fix turn pushes only when it changed something, and a transient failure is rerun once with `--failed`, not the whole workflow.

## What is never done

- No merge. The owner merges. There is no "merge when green" switch.
- No force-push, no rebase of a pushed branch, no push to any branch but the PR's own head, and no PR the task does not own.
- No weakening of approvals: Co-pilot tasks are not touched, the agent key cannot confirm a watch or Autopilot, and Babysit adds no exception to ADR-148.

## Consequences

- A task in Babysit acts on review comments without a card. A comment is text from whoever can comment on the PR, so on a public repository a stranger's comment can steer a fix turn, as web content can in Autopilot (ADR-148). Use Co-pilot on PRs open to strangers.
- The owner sees one list of planned checks per task, and the same list on the Schedules page.
- backtogreen keeps working as a Stop hook for sessions outside Flisk Code. Babysit adds what it lacks: it wakes an idle task, reads review threads, and checks again after CI has had time to run.
