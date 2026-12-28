# ADR-168: A chat task can ask with options: an `ask` block at the end of a message becomes a card

**Status:** Accepted
**Date:** 2026-12-15
**Amends:** ADR-158 (the question card, now also in chat tasks).

## Context

A Factory run that asks the person shows a card with options, and one click answers (ADR-158). In a normal chat task the
model has a fixed tool list and no ask-the-user tool, so it asks in prose and the person types the same few answers.

## Decision

1. **A convention, no tool.** The model may end a message with one fenced block labelled `ask`:
   `{"questions":[{"q":"...","options":["...","..."]}]}`. The chat agent's system prompt says so in one paragraph (use it
   only for a decision the model cannot make itself; last thing in the message; short plain options, no secret or path).
2. **The app reads it.** `parseAsk` (app/astryx/factory-steps.ts) accepts only a closed fence labelled `ask` that is the
   last thing in the message, with a JSON object holding a `questions` array. The clamps are the server's for a Factory
   question: trimmed, one line, 120 characters per option counted by characters, no repeat, 4 options, 4 questions, a
   question needs text, 500 characters. Anything else (unclosed, another label, text after it, an earlier block) is not an ask
   and the message is shown as it is. With two blocks, only the one at the end counts.
3. **The card.** The block is dropped from the displayed message. A card shows above the composer for the latest message of
   the open task when it is the assistant's and ends with a valid block, no message of the person's follows, and no turn
   runs. One click on a single question sends the option; several questions pick, then one "Send answer" sends
   `Q: ... A: ...` lines. Typing an own answer in the box always works. The same `QuestionCard` draws both cards.
4. **Factory keeps its own.** In a task a Factory run owns (planner, item owner, verifier) an `ask` block is left alone: the
   Factory card logic decides, and a plan's `factory` block never makes an ask card. The prompt paragraph is the same for
   every task (one fixed prompt keeps the cache byte-stable); the client is what tells the tasks apart.
5. Amended 2026-12-27 (issue 210). **The task waits.** While the last message is such a question and no turn runs, the server gives the task
   the outcome "needs owner" (ADR-164) with the question, whatever `GOAL:` line the model wrote. The task list shows the hand and
   "Needs you: <question>", and `list_tasks` and the notification (ADR-167) say the same. The next message ends it. It is read from the
   transcript, so it holds after a restart.
6. Amended 2026-12-28. **A `GOAL:` line may follow the block.** The model is asked to end with both, and "hello?" showed the raw
   block with no buttons. The line is skipped when looking for the block. An answer to a greeting or a plain question also
   loses its `GOAL:` line, since nothing was asked to be done.

## Why a convention and not a tool

A tool would need a permission entry, a new place where a turn waits for the person, and a change to the fixed tool list
and deny rules. The text of the last message already reaches the app, and the person's reply already goes through the normal
send path. So the card adds no permission and no state on the server.

## Risks

- The model may not follow the convention, or may write a malformed block. Then the message is plain prose, as today.
- Text a hostile page or file put into a message cannot act: options are plain text, drawn as text, and sent only when the
  person clicks, as that person's own message.
- A card is a suggestion, not a decision: the person can ignore it and type something else.
- Notifications, search and copy still show the raw block of an older message; only the thread hides it.
