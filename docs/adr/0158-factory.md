# ADR-158: Factory takes a goal to merged pull requests behind gates the app checks, and the line cap goes to 19500

**Status:** Accepted by the owner
**Date:** 2026-12-13
**Builds on:** ADR-119, ADR-126, ADR-144, ADR-148, ADR-153, ADR-156. **Amends:** ADR-102 (budgets), ADR-157.

## Context

Babysit PRs (ADR-156) repairs a pull request a task already opened. It cannot choose work, plan, open a PR, verify,
merge, run for longer than seven days or survive a page load in Autopilot. The owner asked for the next level: give it
a goal, answer what it needs once, and let it work for days.

The name is the owner's. Lauren Tan, whose loop practices this design borrows, has criticised the "software factory"
framing in public. What we take is the practice, not the framing: verification is the limit, a repeated mistake becomes
a constraint, and a loop earns autonomy.

The sources of trust taken from flisk-cli and GEL are deterministic checks, quality that only moves one way, and
"missing evidence is failure". Their merge rules are not taken: they are weaker live than on paper, so Factory enforces
its own in code.

## Decision

1. **One goal, a checkable end.** A run has predicates: an argument list the app runs itself, each giving `pass`,
   `fail` or `inconclusive`. A timeout, a signal, a missing program or a launch error is `inconclusive`, and
   `inconclusive` is never a pass. A duration is not a predicate. A run is done only when every predicate passes on the
   default branch.
2. **Two modes.** **Auto-Factory** asks once and then runs until done, stopped, or blocked on the person.
   **Co-Factory** is the same machine and also waits at the plan, at each merge, at each new check and at each scope
   change.
3. **Ask once, on the approval page.** A planning task reads the repository and returns a plan as data, with any
   questions it cannot answer itself. The person's one approval card (the second origin of ADR-105) then shows the goal,
   the mode, the predicates, the items, the limits, the checks that must pass, the checks that may be skipped, and what
   the run may do. Approving it stores the grant. Cards expire after ten minutes; the app opens a new one while the run
   waits. The plan's hash is part of the grant: a changed predicate or a new item with new paths asks again.
4. **One owner task per item, one item at a time.** Each item gets its own task and worktree. A run fails the item if
   the task did not get a worktree; it never works in the shared checkout. The owner edits and commits. **The app**
   updates a stale branch, pushes the branch, opens the pull request and merges it. One owner turn at a time means no two writers and no merge
   queue; up to five PRs may be open while they wait for checks or for the person. A required check that has not reported
   60 minutes after a push (a running one is waited for, ADR-177) puts that item on the person, and the run goes on with items that do not depend on it.
5. **The plan is data.** `<dataDir>/factory/<run>.json` (written atomically) holds items, dependencies, paths, expected
   result, predicates, status, attempts, evidence, PR, head and verdict. `<run>.journal.jsonl` is append-only: time,
   item, decision, why, result. Each effect (create a task, send a turn, push, open a PR, merge, file an issue) is
   recorded before it starts, and before repeating it the app looks at what is already there. A torn last journal line
   is dropped. An item's branch and task title are derived from the run, the item and the
   attempt, so a restart finds a half-made task instead of making a second one. After a restart, stored predicate
   results and verdicts are thrown away and computed again. Changes to a run are made under a lock in the repository's
   common git folder, so two app instances cannot drive one repository.
6. **A separate verifier.** After the checks pass, another task, which has not seen the owner's transcript, reviews the
   diff against the item and returns a typed record bound to the head commit. The app checks that commit out in the
   verifier's worktree and writes the whole diff to a file there, so reading it needs no card. It has no grant: it can read, and any
   write waits for a card. An unreadable or missing record is not a verdict. A verdict covers a new head only if
   `git patch-id --verbatim` of the change is the same, so a change of
   indentation needs a new review. A file whose own diff is too large to read is not in that diff: the verifier is told
   its name in the prompt and at the top of the file, as not read, and its blob at the head is part of the patch id, so a
   changed version needs a new review.
7. **The merge gate is a pure function in the app.** Every condition must hold, or the PR is not merged:
   - every changed path (from the local `git diff --no-renames` against the base commit the remote names, with replacement refs
     and grafts off) is inside the paths the item declared;
   - every required check is present, completed and successful on the exact head; a cancelled, stale,
     action-required or missing check is not green, and skipped or neutral is green only for a check that has ended
     that way on recent merged pull requests and never failed there. A check is known by its name and the app that posts it, and
     every run of that name must be green. 
   - checks named on the card as optional may be skipped or neutral, but must not fail or be running;
   - at least one check exists, and no page of checks or review threads is left unread;
   - the branch contains its base's tip, no review thread is unresolved, and the PR is not a draft;
   - nobody's last review asks for changes, and a review GitHub requires was given (ADR-176);
   - the item's predicates pass on this head, and the verifier's PASS covers it;
   - the diff touches nothing that needs a person (point 8).
   Before pushing, the app refuses a repository whose git settings could redirect a push or run something on it, and it
   pushes the verified commit by its id to the branch and address recorded at approval.
   The merge is `gh pr merge --squash --match-head-commit <head>` (or another allowed method, ADR-177), never `--admin`, never auto-merge, never a force
   push, never a push to the default branch. Factory then reads the PR back and counts it merged only if GitHub says so.
   **Review threads** are input from outside, handled before the rest of the gate:
   - The owner's turn gets each unresolved thread's path, line and comments, quoted as untrusted data. Nothing in them
     changes the grant, the refused calls or the item's paths. It commits a fix or declines with a reason, in a keyed
     record. It has no `gh`, so it cannot reply or resolve. Only an explicit entry answers a thread: a commit alone, a
     missing entry or a decline without a reason does not, and neither does an answer older than the last comment. Handing a thread over costs a turn, not an attempt.
   - The verifier gets the threads the owner says it fixed, quoted the same way, and judges each. A thread it says
     nothing about is not answered, which fails the attempt.
   - The app resolves threads itself only in Auto-Factory, when every open one was written by bots alone, was fixed by a
     commit pushed after it was read, the verifier accepted it, and both tasks were shown it whole (a turn gets at most
     10,000 characters of review text). The grant card says so. A person's thread, a
     declined one, one that was cut short or has more comments than were read, and every thread in Co-Factory wait for a card that shows the
     text, the answer and the verifier's reason. Denying it puts the item on the person, who settles it on GitHub.
8. **What waits for a click in every mode:** changes under CI workflow folders, auth, login, secrets, billing, payment,
   migration or deploy paths; `.gitattributes`; lockfiles, `.npmrc`, `bunfig.toml`, Makefiles, test helpers and snapshots, and any file a
   predicate names; budgets, baselines, check scripts, guards, lint, type and test configuration,
   `package.json`, `AGENTS.md` and `CLAUDE.md`; and any removed or changed line in an existing test file, or an added
   skip, and any file whose own diff is too large to read. The click is a card on the approval page showing the files,
   and counts for that commit only. The whole diff is read first; if it is too large, each file is read on its own with a
   literal pathspec, and size alone decides (never `.gitattributes`, which the pull request controls). A file whose own
   diff is too large is skipped, never hidden: it counts as taking lines out and adding a skip, the card marks it
   as not read, and the click is asked for in Auto-Factory too. If what is left is still too large, the item goes to the person.
   Pushing passes over `core.hooksPath` alone (a package install sets it); `GUARD` makes git ignore it on that push, and
   every other redirecting setting (`core.fsmonitor`, `core.sshcommand`, url, include, http, credential, pushurl, receivepack, proxy) still stops it. A real-git test proves no hook runs in that push.
9. **Picking issues is deterministic.** Open issues are scored from labels, age, words of the goal, reproduction steps,
   a wanted test and whether they block others, and the score's reasons are shown. Titles and bodies are untrusted
   data: the planner sees them quoted, and no text in them changes the goal, the grant or the gate. Factory may open
   and comment on issues (at most five new per run, deduplicated by a hidden fingerprint, sanitised), and closes only
   an issue that its own merged PR fixes.
10. **Ratchets.** When the same failure class is seen twice, the plan gets an item that proposes the strongest
    enforcement available: types or architecture first, then a lint or CI check, then a test, and prose last. A new
    check's command is shown on a card of its own, in either mode, before the app runs it. It is accepted only if the
   app runs it and sees it fail on the commit with the mistake and pass on the fix. It
    starts in report mode. It may be promoted to blocking at 20 runs, 5 labelled findings and 95% precision, and goes
    back to report on a false alarm that takes precision below that. Factory may add or tighten; removing or loosening
    needs the person (point 8).
    A blocker from outside the change (an open or unanswered review thread, a conflict with the base) is not such a
    class: no check in the repository could prevent it, so it never adds an item.
11. **Workflows are a patch.** Flisk's file tools refuse writes under `.github` and that does not change. A run that
    needs a workflow writes it as a patch file, and the person applies it.
12. **Limits.** Per run: three days of awake time (the sum of tick gaps, each capped at one minute, so hours with the app closed are not charged), 50 million tokens (input, output and cache writes; cache reads are
    not counted), five open PRs, three attempts per item. The run stalls after 24 awake hours without verified
    progress, or the same failure twice on one head. An account limit or a 429 waits and resumes by itself; the wait is
    stored. `FACTORY_PAUSE=1` in the server's environment or a `factory/PAUSE` file starts nothing new. **Stop** is
    written first, to its own file, and every effect reads it again after its last wait, so nothing new is written
    after it; it also stops the run's tasks and predicate processes; a request already sent to GitHub
    cannot be recalled.
    An item that waits for the person and has a pull request is read again every few minutes. A merge closes it;
    resolving its threads, with the head unchanged, sends it back through the gate with fresh attempts. A run that paused
    only because every item left waited for the person goes on by itself, within the run's three days. A run the person
    paused, stopped or that reached a limit does not.
13. **After merge** the merge commit's checks are watched. A red one adds a fix item ahead of everything else. The fix
    goes forward in a new PR; if the default branch is still red after it, the person is asked and no second fix is
    added. Factory does not revert by itself.
14. **Agents can see Factory, not drive it.** The agent key may read runs and propose one. A proposal starts nothing.
    It cannot plan, approve, resume or widen a run.
15. **The line cap is 19500** (from 17250) and the test file cap **80** (from 70). The other caps do not change.

## The security trade-off

A run's owner tasks edit files and run commands **without a card for each one**, after page loads and after restarts,
until the run ends, is stopped or expires. That is what the grant is. It does not use Autopilot, so the page's switch
back to Co-pilot does not stop it; the Stop button in the task's Progress card does.

- The grant covers only turns the app itself started for the run. A message to a run's task from anyone else (the
  page or the agent key) is refused while the run is live, and from the agent key until it is done or stopped, so
  nobody plants instructions that a granted turn would follow. A Babysit fix never runs under the grant.
- Under the grant, web fetch and search, MCP, map and weather tools, adding a folder, and commands that run `gh`,
  push, read git's credentials or the keychain, give git settings on the line, or change remotes or git settings are
  refused without a card.
- **That refusal list is a guardrail, not a sandbox.** A command runs as the person (ADR-119, ADR-139). A prompt-injected
  task could run a script that reaches the person's `gh` login (to merge, or to post a green status), or that edits the
  files in the data folder where the grant and the plan are kept. The file tools refuse the data folder; a shell does
  not. Computing verdicts again after a restart narrows this and does not close it.
- Branch protection on the default branch limits what such a task could merge. Factory reads it at the start and shows
  it on the card; a repository without it is shown as unprotected. It is not required, so the choice stays the owner's.
- Predicates are commands the planner wrote, run by the app on code an agent changed. They run with the app's trimmed
  environment, a time limit and a process-group kill. The card shows them; approving does not pin the scripts they call.

## Attacked before building

A second agent tried to break this design from the code. These holes were closed above: borrowed grants, redirected
pushes, a gate the change can loosen through files no list names, forged check names, stale branches, whitespace in
`patch-id`, two instances, half-made tasks, forged stored evidence and a check that never reports.

## Options considered

Three designs were written independently and scored.

- **The smallest extension of Babysit** (chosen): one item at a time, one state file plus a journal.
- **A journal-first state machine** with a probe per intent. Its recovery idea is taken (look before repeating); its
  "state is only the journal" and eight files are not, because they leave too little room for the screen.
- **Agent skills with a thin server.** Its keyed reply records, persisted backoff and baseline predicate run are taken;
  letting the card expiry fail an attempt is not.
- **Requiring branch protection for Auto-Factory** was rejected: the first repository Factory is used on has none, and
  it would not stop a task from merging a green PR.
- **Reusing Babysit watches for Factory's PRs** was rejected: two loops would fix one branch.

## Consequences

Not built in this version, and said so on the screen where it matters: more than one repository or goal per run,
parallel owner turns, automatic revert, the red-scheduled-job tracker (three red opens an issue, three green closes),
and model-written issue explanations. Nothing runs while the app is closed. Babysit is unchanged except that it no
longer calls a cancelled check green.

No "99%" trust figure is shown: nothing measured supports one. The scorecard shows the share of items merged without a
person, lead time, follow-up fixes and checks added. "99% trust" would mean: of merged items, the share that needed no
follow-up fix or revert within 14 days, over at least 100 items.

## Update: who a task reads

A task is given a review thread only when every comment read in it was written by a bot or by an owner, member or
collaborator of the repository. Anyone can comment on a public repository, and the task runs commands without a card,
so any other thread sends the item to the person and no task reads it. An accepted answer is kept until its thread
changes; "already fixed" needs no new commit, only the verifier and, unless a pushed commit is on record for the
thread, a click. A thread the app resolved and finds open again takes a click.

## Update: reviews (ADR-176)

These review signals hold a merge, on protected and unprotected repositories:

- **Somebody asked for changes**, also with only a review body. The item goes to the person with the reviewer's name and text.
  Resume does not merge over it. Once the reviewer approves or the review is dismissed, the item goes on by itself.
- **A required review is missing.** The item waits ("waiting for an approving review on PR #N") and is read every 3 minutes,
  while the run works on other items. It is not brought up to date with the base meanwhile, and the wait is not a stall.
  After the approval Auto-Factory merges without a click. When GitHub refuses a merge for a review that the pull request
  does not show as required, the merge is tried again when a review comes in, or after 30 minutes.

## Update: no separate screen

Co-Factory and Auto-Factory are the fourth and fifth entries of the composer's mode picker, and the message sent in
one of them is the goal. The run's items are listed in the Progress card of its planner, owner and verifier tasks,
with Pause, Resume, Stop, the check labels and the plan's questions; the next message in such a task answers them.
The Factory screen and its sidebar entry are gone. Not shown anywhere now: the scorecard, the journal, the rated
issues and the goal's checks (they stay in the run's files and in `/api/factory`).

## Update: which failures propose a check

None for an open or unanswered review thread, a conflict with the base, or an item's own predicate: the predicate is
already the check, and failing it means the work is not done. A restart drops unfinished check items of these kinds.

## Update: an item's own new test

A file a predicate runs needs a click only when it existed before the item. A new file inside the item's paths, run by
a predicate of the approved plan, is the item's own test: the verifier judges it with the rest, and Auto-Factory
merges it without a click. Changing an existing test or check still waits for the person.

## Update: a check that cannot run

A script check that does not parse fails before the work, as a good check must, and fails for ever after. A plan with
one is refused and planned again, with the reason. An approved plan found to have one is planned again once no turn or
pull request is in flight; merged items stay, and the new plan takes a new approval. Twice at most.

## Update: a conflict with the base

A task cannot fetch. On a conflict the app fetches the newest base into the item's worktree and tells the next turn the
commit to merge. The item remembers the conflict until GitHub says the pull request can merge, so every turn is
told, also one after a turn without a commit and the first one after Resume.

## Update: an item whose check cannot run

A check that cannot be parsed cannot be met, so its item takes no turns: it waits with the reason, and the plan is made
again once nothing else is in flight. Before, each turn ran the same broken check and failed. Resume also clears the
reason the run was paused for.

## Update: what a dogfood of the first run found

A dogfood of the most likely first flows, each finding replayed by a second agent, led to these rules. When a goal is
sent, Factory checks that the project has a GitHub origin and that gh is logged in, and refuses the goal in plain words
with what to do, so nothing is accepted and then lost. A start-up problem only the person can fix ends the run once and
is never retried; only network-looking failures wait and try again. Only one run of a project may be planning, asking,
waiting for approval or working at a time, and a second goal is refused with a message. A planning turn that fails is
shown as a failure and tried again up to three times before it goes to the person; it is not presented as a question. A
stopped run says that a new run starts from a new task. In a Factory mode the box and the send button say the message
is a goal and show how near the limit it is; the mode list moves with the arrow keys; the side panel starts closed on a
narrow window; an image is judged by its first bytes. A page without a launch key says so instead of saying the app
restarted, a new launch link in an open tab reloads it, and an approval card names the task that asks. The approvals
page still cannot be opened from the main page (ADR-105).

## Update: a run that has no task yet

Between the goal and the planning task there is a gap of up to a minute while Factory reads the repository. The sidebar now
has a row for such a run, with its goal and what Factory is doing, so the goal never looks as if it was not taken.

## Update: questions with answer options

The planner may give each question as a string or as `{"q": "...", "options": ["...", "..."]}`: two to four short likely
answers, the best first. The parsed plan keeps `questions` and gains `choices`, parallel to it: each option is trimmed, at
most 120 characters, deduped and at most four per question, and an object without question text is dropped. The run stores
`choices` beside `questions`, clears them together, and reads an older run without it as none. The planning prompt tells
the planner to give options, never to put a file path or a secret in one, and shows the object form. The halt reason is
now "Factory has N questions for you". Answering is unchanged: one click on an option posts its text through the same
`answer` call as typed text, and options never limit what may be typed.

## Update: the question card

A planning turn that asks the person something used to show the raw plan block in the chat and only a line in the box.
A question may now carry short likely answers (`{"q", "options"}`; a plain string still works); the run keeps them as
`choices`, parallel to `questions`, and an older run without them reads as none. In the task chat, an asking run shows a
"Factory question" card above the box: each question with its options as buttons, and a line that moves to the box to
type your own answer, so a question is never without a way to answer. With one question, a click answers at once; with
several, a click only picks (a second click unpicks) and "Answer Factory" sends one message, `Q: ... A: ...` per picked
question plus any typed text, once every question has a pick or the box has text. The answer goes through the same
`answer` call as before; a refusal is said in the card and stays until the next try. The box says "Pick an answer or type
your own." while the card is shown. The fenced `factory` block whose JSON has a `key` is removed from the task's
messages (nothing is shown in its place; an unclosed fence is left as it is), and in the run's planning task the
trailing `GOAL:` line too. Tests: the option and answer rules, the strip, a no-dead-end check over sample runs, and a
render of the card.

## Update: how the planning turn talks when it cannot plan

A first run was planned in a checkout that did not hold the code the goal was about. The reply listed guesses from the screenshots as findings, and then asked for a checkout or a path, which a run cannot be given. The planning prompt now carries three rules (`PLAN_MANNERS`): say only what was checked and mark the rest "I believe"; when the goal is about another repository, say so in two sentences and write no findings or items; never ask for a checkout, a path or access, and offer "Stop this run", "Plan it here, only what this repository has" and "Something else" instead. A test fails if a rule leaves the prompt or falls behind the fence shape.

## Update: a bug goal needs a named cause

In a real run (PR 256) the goal was a bug report; the planner wrote "could not find a silent drop" and planned a change anyway. The planning prompt now carries a second constant, `PLAN_BUGS`, next to `PLAN_MANNERS` and inside the cut part of the head: when the goal reports a bug and the planner cannot point to the code that causes it, it says so, asks one question with 2 to 4 options, and returns no items (the run ends in `asking`, which `planFrom` already allows); when it can, each item's "what" names the cause (file and line) and the item carries a predicate or test that fails before the change because of that bug, not because a new name is missing. The 19000 limit, the closing block, the issue data marking and the other rules are unchanged, and no budget was raised. The verifier half of this goal is a separate item.

## Update: the verifier sees the goal; an empty pass is no verdict

In the same run (PR 256) the verifier passed the first commit in 22 seconds with an empty "why", although a test assertion sat behind an "if" that could skip it and an error text told the sender to do something they cannot do. The verifier prompt now carries the person's goal (marked as their words and data, cut to 1000 characters) before the closing block, and asks for three checks: the change does what the goal asks, every new assertion always runs (none behind a condition that can skip it), and new user-facing text is true for its reader. A pass whose "why" is empty after trimming counts as no verdict, like an unreadable reply: it is recorded as 'no verdict', and the third one hands the item to the person. The "why" of a real pass is kept in the journal entry 'verdict: pass'. A refusal still needs a demonstrated problem, the closing block is never cut, and no budget was raised.

## Update: the closing block's why is a placeholder; the verifier gets the whole goal

The closing block of the verifier prompt showed `"why":""` for a pass, while an empty "why" counts as no verdict (previous update): a verifier that copied the example gave no verdict three times, and the item went to the person although the change was good. The block now shows `"why":"<what you checked>"` (also for a thread), and a pass whose trimmed "why" is empty or is exactly that placeholder is no verdict. The prompt also cut the goal at 1000 characters while a goal may have 2000, so the end of a long goal, often its limits, never reached the verifier; it now gets the whole goal. The other verifier rules, the cap of three and the closing block that is never cut are unchanged, and no budget was raised.

## Update: a message typed to a live run, and a Claude that does not start

Two dead ends from a real run (ab9c0b7f). The person read the plan, kept a Factory mode picked and typed "ok" in the run's own thread. With a mode picked every message was a new goal, so the app answered "A Factory run is already working on ...". Now a message in the thread of a live run is never a goal: while the run asks, it is the answer whatever mode is picked, and while it plans, waits, works or is paused, the message stays in the box and a note says what the run is doing and what is needed, if anything. When the run waits for a card, the Mac app also opens the approvals page. Typing still approves nothing (ADR-105). Elsewhere a second goal is refused as before, and the refusal now stays until the next send instead of going away at the next poll.

In the same run the first turn of an item failed with "Claude Code 2.1.295 or later is needed (found none)" while 2.1.332 was installed: on a busy computer `claude --version` gave no answer within the 60 second limit, and no answer was read as no version. It also used up one of the item's three attempts. A version or sign-in check without an answer now says that, and a turn that ended because Claude never started (`not-started`) is asked again later like a used-up limit, without costing an attempt.

A third dead end in that run: the person approved two merge cards, and for up to half a minute, until Factory's next pass read the answers, the Progress list still said "Factory waits for you" with an Open approvals button that had nothing to open. `/api/factory` now gives a card only while it is unanswered, and `decided` for one that is answered and not read yet; the page then says the answer is in and shows no button.

## Update: the decision on a long card stays in view

A plan card is taller than its place in the Mac window, so "Start the run" was below the edge with nothing that said so, and Open approvals changed nothing because the card was already on screen. The buttons now stay at the bottom of the card. A long card is still not approved unread: until the end of its text was on screen, the first button says "Read the rest" and goes there (Cmd+Enter does the same), and the wider "for this task" choice is not offered; denying is always possible. Open approvals makes the card's edge flash. The card sits a little higher, so it does not cover the message box when that has a status line; its place still comes only from the window size and the approvals page (ADR-105).

## Plan limits

A plan holds at most 30 items, 12 goal predicates, 30 files and 8 predicates per item, and 10 optional lines. A plan that would lose anything to a limit or to a validator is refused with a message naming each loss, so the planner can fix it. Nothing is cut silently.

## Threat model for checks and file scopes

The plan is written by a model that has read untrusted text, and its checks run unattended as the person. A check may not be a shell, an eval, a wrapper around one (`env`, `command`, `xargs`, `sudo`), a network client (`curl`, `wget`, `nc`, `ssh`), or an inline script of python, ruby, perl or php; `node`/`bun -e` scripts that start a process or reach the network are refused. A file scope must be a relative path inside the repository: no leading `/` or `~`, no `..`, no `.git`. A refused plan goes back to the planner with the reason.

## Update: one list of protected paths (ADR-173)

Point 7's list is now `heldAs` in `packages/core/src/path-class.ts`, shared with the file tools. It also holds test and coverage settings, access and session code, database schemas and data files that hold secrets. Whole words of a path count, so `src/author.ts` merges and `src/authLogin.ts` waits. A project adds globs in `.flisk/protected`; Factory reads it from the base branch, so a pull request cannot shorten the list it is judged by.

## Update: a run always has a next step (ADR-177)

What this changes in the points above. The gate itself is not looser: each path ends in the same checks or in a click.

| State | What the person can do |
| --- | --- |
| proposed | Plan it, or Dismiss: the full goal shows above the message box in every mode |
| planning, asking, approval | Pause, Stop; answer the question; on the plan card Start the run, Ask for changes, or Do not start |
| running | Pause, Stop; Drop or Do it again for an item that needs the person |
| paused | Resume, Stop, Drop, Do it again |
| done, stopped | nothing more to decide |

- **Pause and waiting.** Resume goes back to the state Pause took the run from; a plan card is taken back and opened again. After 24 hours of awake time without an answer the run pauses by itself. A paused run holds up no other goal, and cannot go on while another run works.
- **A changed plan.** Ask for changes needs a text. The planner gets it with its last plan, and the new card shows what was asked and which lines differ. Do not start, without a text, stops the run. A plan with a mistake is written again after 5 seconds with the mistake named; the third failure is said with the planner's last words.
- **Limits.** They are kept on the run and shown on the card: 3 days, 50M tokens. Resume past one opens a `factory-extend` card on the approvals page with the tokens of each item. Yes adds the same amount once, for this run. Without it nothing runs.
- **Waiting is not failing.** A running check has no 60 minute limit any more; one that runs for 7 hours counts as hung and is run again, twice at most. A check that never appeared still goes to the person after an hour. A merge refused with "Base branch was modified" or a network or 5xx error is tried again up to five times, each time through the gate. An item that needs the person is looked at every 3 minutes, and goes on when its checks turned green or its branch moved. A pull request that cannot be read five times in a row is said.
- **Commits of others.** Commits put on top of Factory's own are taken in, checked and verified again, and then need a click, in Auto-Factory too. A rewritten branch, or a worktree with other changes, goes to the person.
- **A busy base.** At most three updates of the branch per pushed commit, none while checks run; then the person is told.
- **Merging.** With the first method the repository allows: squash, merge commit, rebase. With a merge queue the pull request is put in it and followed. A refusal over the method names the repository setting.
- **Pull request text.** The repository's template is filled in, and the title follows the last merged ones when 7 of 10 are conventional ("feat: ...") or start with a ticket. A ticket is only one that the goal names. A red title or description check gets a new title once, never a commit.
- **What a fix turn reads.** The annotations of the failed check and, for GitHub Actions, the last 60 lines up to the error, as untrusted data. A failure that says no more than the name of a check proposes no new check.
- **Files a check names (point 7).** Only a file a check runs waits for a click, and the card names that check. One it only reads (`test -f`, `grep`, `cat`, `diff` and the like) does not. Anything not on that list counts as running it.
- **Hosts.** github.com, `ssh.github.com:443`, an ssh alias of either, and any host `gh auth status --hostname` knows (GitHub Enterprise); every `gh` call then gets that host. A refusal names the host it saw.
- **Finding issues.** Words count in any script. A goal that only says "bugs" or "issues" takes the open ones labelled so, ranked as before.
- **Cleanup.** When a run ends, also one of an earlier version, its worktrees go, and its local branches that are merged or hold nothing of their own. A worktree with files that are not committed, also ignored ones no build brings back (`.env`), and a branch with commits that are not merged stay, and the Progress list names them.
- **The API.** The list holds the live runs and the latest 20 ended ones without a journal (`limit`, `before`, `task`); `GET /api/factory/:id` has everything. Bad JSON, an unknown `do`, an empty answer or one over 2000 characters is a 400 that says so; a 409 names the state and what it takes; a fault of the app is a 500 with a redacted reason, and is logged.

Not done: a retention setting for old runs. The list is bounded instead, the app has no screen that lists old runs, and one run is a few KB on disk. The record of an ended run is also what keeps messages away from its tasks, so moving it out of reach would open them again (looked at once more on 2026-12-26, issue 268). Also not done: grouping a run's tasks under it in the sidebar (they are named "Factory: ...", "Factory plan: ..." and "Factory review: ..." instead of by their marker).
