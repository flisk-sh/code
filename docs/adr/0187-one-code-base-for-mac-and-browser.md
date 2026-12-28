# ADR-187: The Mac app and the browser version are one code base

**Status:** Accepted by the owner: one shared code base. How a cloud machine updates itself (point 3) is proposed
**Date:** 2026-12-28
**Builds on:** ADR-101 (local web app), ADR-180 (updates in the Mac app), ADR-186 (browser version)

## Context

The owner asked whether the Mac app and the browser version reuse their code or duplicate it, and to fix it if they do not.

They reuse it. Both start the same server (`app/server`), which serves the same pages (`app/web`, built from `app/astryx`) and uses the same agent code (`packages/core`). Each adds only a thin shell: `mac/FliskCode.swift` is a native window, and `app/hosted` is the sign-in and the door of a cloud machine.

They looked different on 28 December because of the version, not the code. The Mac app updates itself. The cloud machine had an app from early December and nothing to update it.

## Decision

1. **One app, two shells.** Every screen, button, model rule and tool lives in `app/astryx`, `app/server` or `packages/core`. `mac/` and `app/hosted` hold no page, style or agent logic.
2. **A difference is a capability, in one place.** What only one side can do (the native folder chooser, the approvals card in the window, the approvals page on its own address) is checked in `app/astryx/agent.ts`. There is no second copy of a screen.
3. **The cloud machine follows main.** `app/hosted/pod.ts` runs from a clone of main and uses the update check the server already has: when main is newer and no task is working, it pulls, installs and starts the app again. The "Update itself" switch turns it off, as on the Mac.
4. **A test guards it.** `app/hosted/hosted.test.ts` fails when the browser gets other files than the Mac app loads, or when a page appears in one of the shells.

## Alternatives considered

- **A separate web client.** Rejected: every fix would be made twice, and the two would drift apart again.
- **Update the cloud machine only with a public release.** Safer, but the browser version would wait for each Mac release. Worth another look before it opens to everyone.

## Consequences

- One fix in the shared code reaches both. The browser gets it from main; the downloaded Mac app gets it with the next public release, so the browser can be a few days ahead.
- A bad merge to main reaches the browser version without a release step. CI must stay green on main.
- Some things stay different because the computer is different: a cloud machine has its own files and no access to the person's Mac.
- The live machine from early December does not have this. It changes when code.flisk.si moves to a new machine (ADR-186).
