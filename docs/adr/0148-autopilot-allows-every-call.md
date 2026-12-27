# ADR-148: Autopilot allows every call

**Status:** Accepted for the owner's local app
**Date:** 2026-12-09
**Supersedes:** the exceptions in ADR-126 point 4, and ADR-113, ADR-128, ADR-133 and ADR-135 for tasks in Autopilot.

**Amended (2026-12-12):** Claude's `WebFetch` and `WebSearch` are the one exception to point 1: they always get a card, because an address or query can carry data out. See ADR-130.

**Amended (2026-12-27):** A short list of destructive commands is the second exception: they get a card in Autopilot too. See ADR-183.

## Context

The owner switched a task to Autopilot and was still asked for approval, again and again. Autopilot is meant to mean "do not ask". The cards came from exceptions: `web_fetch`, a workflow script, connector calls, the person's own MCP server, another folder, and a task that had loaded a remote skill or touched web content or another folder (it stayed on asking for the rest of the task).

## Decision

1. In Autopilot, after the one confirmation per launch, every call is answered with allow. There are no exceptions by tool and no "tainted" state that brings the cards back.
2. What does not change: path confinement for file tools, secret path refusals, refused writes to `.git`, `.github`, `.claude` and `.mcp.json`, argument checks, the undo journal, Stop, the decision log (`auto: true`, and a call does not run if its entry cannot be written), the confirmation on the approval origin, and Co-pilot as the default for every new task and after every restart.
3. Co-pilot keeps every card and every exception.

## Consequences

- Injected text from a web page, a skill or a connector can lead to a command or a request in Autopilot without a card. The owner chose this. Use Co-pilot when reading content you do not trust.
- The "outside" mark on a task still turns off "allow this exact command" grants.
