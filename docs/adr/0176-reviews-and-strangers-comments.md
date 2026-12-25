# ADR-176: Babysit and Factory respect reviews, and a stranger's comment is data

**Status:** Accepted by the owner
**Date:** 2026-12-25
**Amends:** ADR-156 (Babysit), ADR-158 (Factory, point 7)

## Context

Babysit puts the text of every open review thread, from anyone, into the fix message next to its own instructions, and tells the task to resolve them (#348). It shows green on a pull request with "Changes requested", a missing review, or a draft (#349). It waits without a reason on more than 50 threads and on cancelled checks (#350, #351). Factory does not read review decisions, so it can merge over "Request changes" where the branch is not protected (#322), and stops for good when a merge waits for a review (#323).

## Decision

1. Both read `reviewDecision`, the latest reviews, the draft state and all pages of threads.
2. "Changes requested" by a person never counts as green and is never merged over. A missing review shows as "waiting for review". It is checked again and is not a failure.
3. Only comments by an owner, member, collaborator or a known review bot reach a fix turn, fenced as data like Factory does today. A comment by anyone else shows as "needs you" with a link.
4. A person's thread gets a reply and stays open. Only a bot's thread is resolved by the app.
5. A cancelled, stale or `action_required` check is named as the reason for waiting.
6. A fix turn counts only when the head commit moved. A turn that ended on an unanswered card counts as waiting for the person.

## Alternatives considered

- **Fence strangers' text and use it anyway.** In Autopilot nobody reads the command it could lead to (ADR-148), and a fence is a request to the model, not a barrier.

## Consequences

- On a public repository, an outside contributor's review comment waits for the person.
- ADR-156's warning to use Co-pilot on pull requests open to strangers no longer rests on the person alone.
