# ADR-112: No skills in MVP

**Status:** Superseded by ADR-129 (a person may name a skill)
**Date:** 2026-12-02

## Context

Flisk Code is a lean local coding agent (plan v0.4, section 0). Its MVP scope is a task sidebar, transcript, read tools, a read-only Git panel, a Goal panel, and a composer with permission mode, model display and effort selector. The ZCode parity review (plan section 14) lists "Skills" as a feature to be deferred to M5, citing this ADR.

Section 3 places skills out of MVP next to connectors (ADR-108) and terminal/PTY (ADR-114). Section 15 records that the `flisk-skills` install script is not reused. No skill format, loader, install path, or trust model is defined anywhere in v0.4.

Skills would load instructions or tool bundles from outside the core app. That adds a new source of model-visible content and possibly new executable behavior. The MVP's permission model (section 6), taint rules T1-T5 (ADR-115), approval cards (ADR-105, ADR-114), and decision log (ADR-118) are designed around the current tool set and do not yet cover skill-supplied content.

Milestone M0-M4 exit gates do not depend on skills. The owner has not chosen a skills scope.

## Decision

- Flisk Code MVP (M0 through M4) ships without a skills feature. No skill loader, skill install command, skill directory scan, or skill UI is built.
- Skills are deferred to M5. The M5 decision reopens this ADR. It must define the skill format, where skills come from, and how they are trusted before any code is written.
- No code path may read a file as a skill by convention in MVP. Files named like skills (for example `SKILL.md`) are ordinary project files under the normal R-tool rules.
- Until an accepted ADR says otherwise, the feature is absent from the UI and the plan's section 14 row stays "Deferred to M5".

## Consequences

- MVP scope shrinks. No engineering time in M0-M4 goes to skills, and no skill-related tests gate M1-M4 exit.
- No milestone gate depends on this ADR for MVP. M5 gate (connectors and login, ADR-108 and ADR-109) is the milestone where a skills decision is due. If skills are wanted with connectors, the M5 decision must also cover taint (ADR-115) and the decision log (ADR-118) for skill-supplied content.
- Residual risk: users who expect skills from the parity comparison will find none in MVP. Documentation must say so.
- Residual risk: if the M5 decision picks "load third-party skills", it introduces a new injection and code-supply surface that the current injection suite does not cover. That must be a separate, reviewed ADR, not a default.
- Residual risk: deferring skills does not remove the need for a clear rule that R-tool file reads do not gain instruction status. Without it, a repo file could be treated as an instruction source later.

## Open questions

- Owner: what does "skills" mean for this product: reusable prompt snippets, project-local instruction files, or installable tool bundles? The plan does not say. Marked open; the M5 decision must answer it.
- Owner: is any skill content allowed to come from the network or from a shared registry? Default in this ADR is no. Open for the M5 decision.
- Owner: does `flisk-skills` (not reused in MVP) become a source at M5, or is it replaced? Open.

## Alternatives considered

- **Ship a minimal project-local skill loader in M1.** Rejected. It adds model-visible content before the taint and approval model covers it, and it is not needed for any M0-M4 exit gate.
- **Reuse the `flisk-skills` install script in MVP.** Rejected. Section 15 already excludes it, and its trust model is not reviewed for a local agent with write and run tools.
- **Drop skills permanently.** Rejected for now. The parity table defers rather than drops, so the owner keeps the M5 option.
- **Treat repo instruction files as skills by convention.** Rejected. It would let any checked-out repository inject instructions into the agent without an approval step.

## Zachman WHY note

- **Business driver:** keep the MVP (M0-M4) small so the lean local agent ships its core loop (task sidebar, transcript, read tools, Git panel, Goal panel, composer) without a new trust surface.
- **Risk avoided:** skills would add model-visible instructions and possibly executable content from outside the app, before taint (ADR-115), approvals (ADR-105) and the decision log (ADR-118) cover them.
- **Why now:** no skill format or trust model exists in plan v0.4, so any build now would be guesswork. The M5 decision is the point where the owner defines what skills mean.
- **Cost if ignored:** unreviewed third-party or repo-supplied instructions reach the model, and parity expectations go unmet, which the docs must state plainly.
