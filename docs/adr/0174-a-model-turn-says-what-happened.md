# ADR-174: The model gets the history its context allows, and a turn never ends without saying why

**Status:** Accepted by the owner
**Date:** 2026-12-25
**Extends:** ADR-107 (inference contract), ADR-120 (no silent fallback), ADR-137 (subagents)

## Context

Every request is cut to about 12,000 estimated tokens, whatever the model can take, so a second mid-size file pushes out the first (#390). The person is not told. An empty or filtered reply ends a turn with nothing on screen (#447). Arguments that do not parse become `{}` and are put on an approval card (#448). A 402, a too long context and other 400s all say "check the model name" (#391, #451). A reply slower than 180 seconds is sent again up to three times, which is paid for each time (#392). Subagent prompts and answers are cut at 4,000 characters, and one that ran out of steps reports success (#396, #397).

## Decision

1. The history budget is 60% of the model's context window when the catalog knows it, else 48,000 tokens, and never above 200,000. One setting (`historyTokens`) can lower it. Free Flisk models keep 12,000: flisk-inference refuses a body over 64 KB. When a provider says a request was too long, it is sent again at half the size, and the task remembers that size.
2. What is dropped goes in this order: old tool output, then old replies. The person's own messages go last. The thread shows one line when something was left out.
3. A reply with no text and no tool call, a filtered reply, and arguments that do not parse are errors with their own sentence. A bad call goes back to the model as a tool error and never reaches a card.
4. The error sentence follows the status and a short list of known error codes. The provider's own text is still never shown. (2026-12-27: many providers refuse a too long request with a 400 and no code, so the text of a 400 is searched for that one cause. It is not shown or kept.)
5. A request that timed out after it was sent is not sent again by itself. The thread offers "Try again".
6. The same call with the same arguments three times in a row gets a note to the model. After five the turn stops and says so.
7. Subagents: 20,000 characters each way, a visible mark where text was cut, and "ran out of steps" as a result of its own.

## Alternatives considered

- **Summarise old messages.** Better for very long tasks, but it costs a model call and can lose an instruction. It can come later on top of this.
- **Streaming with an idle limit.** The right answer to slow replies in the end, but it changes the provider layer and the page. It gets its own ADR.

## Consequences

- Long tasks use more input tokens per step, up to the budget. The token ceilings of ADR-166 still warn and stop.
