# Roadmap: Windows, phone and cloud

Requested by the owner on 2026-12-28. Nothing here is built, and no date is promised. Today Flisk Code runs on macOS and Linux only, on the user's own machine ([known limits](../known-limits.md)).

Why: without Windows the product cannot grow, and competitors already let people talk to their agents from an iPhone or Android phone and run sessions in the cloud.

ICE is impact x confidence x ease, each 1 to 10. The scores are first estimates, for the owner to review.

| Order | Step | I | C | E | ICE |
|---|---|---|---|---|---|
| 1 | Windows through WSL2 | 7 | 7 | 7 | 343 |
| 2 | Phone access from the browser (iOS and Android) | 9 | 6 | 4 | 216 |
| 3 | Cloud sessions | 9 | 5 | 2 | 90 |
| 4 | Native Windows | 9 | 4 | 2 | 72 |
| 5 | iOS and Android apps | 7 | 5 | 2 | 70 |

## 1. Windows through WSL2

Test the Linux version inside WSL2, fix what breaks, and write an install guide. `flisk-cli` also sends Windows users to WSL2 for the parts that do not run natively. Done when a fresh Windows machine can install, open a project and finish a task.

## 2. Phone access from the browser

A page that works on a phone, to start a task, read progress and answer approval cards on the user's own computer. The computer must be on. Needs an ADR first: [ADR-101](../adr/0101-local-web-app-on-loopback.md) keeps the server on this machine only, so reaching it from a phone needs sign-in, device pairing and a relay.

## 3. Cloud sessions

Tasks that keep running with the computer off, started from a computer or a phone. Needs an ADR first: ADR-101 rejected a hosted app. Open decisions are where sessions run, how they are isolated, how code and secrets reach them, and who pays.

## 4. Native Windows

Commands are the hard part. Stopping a command relies on Unix process groups (`packages/core/src/command.ts`, `app/server/claude-agent.ts`, `app/server/factory/host.ts`), the terminal starts a Unix shell (`app/server/terminal.ts`), and command safety rules and file permissions need Windows versions. Also needs an installer, code signing and Windows checks in CI. Start only if WSL2 shows demand.

## 5. iOS and Android apps

Store apps with push notifications, built on the sign-in and relay from step 2. Start once people use the phone page.
