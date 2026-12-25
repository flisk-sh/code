# ADR-163: Autopilot and each task's mode survive a restart or crash

**Status:** Accepted by the owner
**Date:** 2026-12-14
**Amends:** ADR-126 (decision 6).

## Context

ADR-126 forgot the Autopilot confirmation and every task's mode at each launch, and a loaded page set every Autopilot task back to Co-pilot. After a crash or restart the person's choice was lost and the picker showed Co-pilot again. The owner asked for the choice to be kept.

## Decision

1. The confirmation is saved in `<dataDir>/autopilot` (0600, in the folder the file tools refuse), the same way as `ai-login` (ADR-125). It is written only when the approval is made on the approval origin. A new launch starts with Autopilot on if the file says so.
2. Each task's mode is saved with the task and restored with it. The page no longer resets modes when it loads.
3. Unchanged: Co-pilot is still the default for a new task and a new task is not carried into Autopilot (picked per task); the main origin can still only ask; `403 autopilot-not-confirmed` applies when the file is absent; the mode is read live; web_fetch still asks.

## Consequences

- A process or page that can write the file can turn Autopilot on at the next start (see known-limits). Deleting the file turns the confirmation off again.
- A task left in Autopilot runs without asking after a restart, including a turn that goes on.
- Amended 2026-12-25: Settings, Profile has **Turn off Autopilot**. It deletes the file and moves every task to Co-pilot at once, also one that is working. It needs no card, because it only makes the app ask more. When an earlier launch left Autopilot on, the first screen says so, with the date and the same button.
