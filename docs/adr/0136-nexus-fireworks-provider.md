# ADR-136: Nexus (Fireworks) is a keyed provider, like OpenCode Go

**Status:** Accepted
**Date:** 2026-12-08

## Context

The person runs Nexus, which signs Claude Code and other tools in to Fireworks models with one Fireworks API key. Flisk Code knew three providers: flisk-inference, OpenCode Go and the person's own Claude Code. A task asked to "use nexus" had nowhere to switch to, and Claude (this computer) deliberately drops the person's Claude settings (ADR-125), so the Nexus routing there never reached the run.

## Decision

1. `provider-settings.ts` gains a preset `nexus`, label "Nexus (Fireworks)", base URL `https://api.fireworks.ai/inference`, an empty default model, and its key file `nexus-key` — the same pattern as OpenCode Go (ADR-106).
2. The model picker asks any keyed provider's own `/v1/models` for its model ids: Fireworks answers there, so Nexus lists its models because of the person's key, not from the flisk-inference catalog (`buildRows` takes a per-provider map instead of OpenCode's one list).
3. Without a key, the picker shows one "add in Settings" row for Nexus. The key is pasted in the UI like the other keyed providers; nothing is read from Nexus or from the Keychain behind the person's back.
4. A Nexus run is an ordinary OpenAI-compatible chat turn. The approval gate, journal and redaction are unchanged.
5. The composer has one command: `/model` opens the picker, and `/model <provider>` (id or a word of its label) switches to that provider's first listed model without sending a message. The `/` list shows the command above skills, so typing `/model` no longer reads as a skill search.

## Consequences

- No new secret storage, no Nexus binary required at run time, and no change to the Claude-local connector or its settings allow-list.
- Fireworks models that do not support tool calls will fail a tool-using turn; the person picks another model.
- The `nexus` key is a Fireworks key: revoking it in Fireworks or Nexus ends the provider's runs.
- The app still has no build step at run time; the committed bundle is rebuilt with `node scripts/build-astryx.mjs`.
