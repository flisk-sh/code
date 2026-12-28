# ADR-186: The browser version runs on Flisk's own tools, with one machine per person

**Status:** Accepted by the owner: the rule in point 1, the current app in place of the old one, and invited people only for now. On 28 December the owner also approved Fleet taking calls from Flisk Code, and one machine per invited person (points 3 and 4)
**Date:** 2026-12-28
**Supersedes:** ADR-124, which was rejected while its first version was already running

## Context

code.flisk.si has had a browser version since 4 December. Its Worker was deployed by hand and its source was never pushed, so nothing updated it: on 28 December it still ran an app from early December, and a coding task there failed. Everyone who is let in shares one machine and can see the same files.

The owner decided on 28 December: replace the old app with the current one, make the browser version ready for everyone, and keep it for invited people until then. Machines are started only through Flisk's own tools, never at a provider such as E2B directly.

## Decision

1. **Only Flisk's own tools.** Machines come from [Fleet](https://fleet.flisk.si) or [Host](https://host.flisk.si), models from [Inference](https://inference.flisk.si), sign-in from login.flisk.si. No provider's API, command-line tool, key or sign-in is used by this repository or by an agent that works on it. If a Flisk tool lacks something, it is added there.
2. **The source lives here.** `app/hosted` holds the Worker (`worker.ts`, `gateway.ts` and the sign-in parts) and `pod.ts`, the one door of a machine. The app itself still listens on loopback only (ADR-101, ADR-121). The door answers only requests with the pod secret, which the Worker adds after sign-in. The approvals page stays on its own origin, code-approve.flisk.si (ADR-105).
3. **One machine per person.** The Worker asks Fleet for a machine for the signed-in person with a signed service token, as Chat and Ship do. Nobody shares files, tasks or a model key. `machines.ts` keeps which machine is whose in a Durable Object for each person, without any secret (the account has no D1 database left). A machine that has ended is never replaced silently: the page says that its files are gone. `/__hosted/machine` signs out and deletes.
4. **On the person's own account.** Fleet's accepted rule holds here too: each person connects a provider account once, and Flisk pays for no machine ([own accounts](https://github.com/flisk-sh/fleet/blob/main/docs/adr/own-accounts.md)).
5. **Invited people until it is safe.** `FLISK_HOSTED_LOGINS` stays until point 3 works, a person can sign out and delete their machine, and a second account has been tried and cannot reach the first one's machine.

## Alternatives considered

- **Start machines at a provider directly.** Rejected by the owner. It would also need a second place that holds provider keys.
- **Keep one shared machine and invite more people.** Rejected: they would see each other's code.
- **Flisk pays for the machines.** Rejected in Fleet's own decision, because the budget is $0.

## Consequences

- Fleet has to accept `code` as a calling service. That is a change in flisk-sh/fleet, and its key comes from flisk-sh/secrets.
- A new person has one more step before the first task: connecting a provider account.
- An agent's own Fleet access ends each machine after 30 minutes. It is enough to test a machine, not to run the site.
- For now a person pastes a model key once. "Sign in with Flisk" (ADR-170) answers to an address on the person's computer, which a cloud machine does not have.
- Taking out the `MACHINES` binding and deploying goes back to the old shared machine.
