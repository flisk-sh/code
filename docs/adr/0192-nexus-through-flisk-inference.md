# ADR-192: The Nexus (Fireworks) key is kept by Flisk Inference

**Status:** Accepted by the owner
**Date:** 2026-12-31
**Extends:** ADR-136 (Nexus), ADR-190 (AI accounts)

## Context

The owner's rule is that everything that is AI goes through Flisk Inference. Nexus still sent a pasted Fireworks key from this computer straight to Fireworks. Fireworks has no sign-in for apps.

```
saved or pasted key --PUT /v1/ai-accounts/fireworks--> Inference (encrypted)
                     then: local file deleted, calls go to /providers/fireworks/v1
```

## Decision

1. With a Flisk sign-in, a Nexus key is handed to Inference: a saved one at start or when Settings opens, a new one when it is pasted. The owner chose that a saved key moves by itself.
2. The local file is deleted only after Inference took the key.
3. Without a Flisk sign-in, or with another address for Nexus, nothing changes.
4. Removing the key in Settings removes it at Inference.

## Consequences

- When Inference is down, Nexus does not answer.
- A person who is signed in to Flisk and has a Nexus key finds it at Inference after this update, without having pressed anything.
