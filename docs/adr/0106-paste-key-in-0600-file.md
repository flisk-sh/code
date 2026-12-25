# ADR-106: Paste-key stored in a 0600 file under the app data dir

**Status:** Proposed
**Date:** 2026-12-02
**Extended by:** ADR-170 (the key can also come from "Sign in with Flisk"; same file, same rules)

## Context

Flisk Code calls the flisk-inference `/v1` API with one paste-key (`fi-...`). The MVP has no sign-in screen, no device flow and no PKCE (plan section 12). The user creates the key in the flisk-inference console with a GitHub session and pastes it into the app. The app shows these steps (plan section 5).

The key is a credential that must not reach the browser UI, logs, HTTP responses, the transcript or model context. The plan's section 6 path deny list already covers the app data dir (paste-key, journal, task JSON, decision log).

Two earlier review items drove the wording. R0.8 found that the key and state location was not on the deny list. R1.6 found that the claim "only the server process holds the key" was false, because any same-user process can read a 0600 file. The plan therefore rewords the claim to "same-user process can read the 0600 file; that exposure is accepted, not 'only holder'" (section 7).

Platform constraints: no keychain and no native modules (section 11). Runtime is Node LTS.

## Decision

- The paste-key is stored in a file with mode 0600 under the app data dir. No keychain, no native secret store.
- Validation on paste: `GET /v1/models` must return 200.
- Only the server process reads the key. The provider module sends it as a `Bearer` token. The UI never receives it.
- The key is never part of a URL, query string, log line, response body or UI state.
- The exact stored value is in the best-effort redaction list (section 6), alongside known key shapes (`fi-`, `ghp_`, `github_pat_`, `AKIA`, PEM blocks).
- The app data dir is on the R-tool path deny list. Tools cannot read the key file.
- Accepted residual: a same-user process can read the 0600 file. The plan does not claim otherwise.

## Consequences

- Gate: M0 gate G3 requires that the key never appears in logs, responses or UI. This ADR is Accepted only when G3 passes and the owner accepts the residual (section 13, item 4).
- M0 depends on this ADR (milestone table, ADR list 101, 102, 106, 107, 110, 111, 121). M1 dogfood uses named keys issued through this path.
- Residual risk 1: `run_command` (M2, ADR-114) can reach same-user secrets. An approved command can read `~/.ssh`, `~/.config/gh` and `~/.npmrc`. The app data dir is not listed there, so a command may read the key file. This is tracked in ADR-119 and is accepted until the M3 OS sandbox decision.
- Residual risk 2: redaction is best-effort (ADR-117). A key printed in a shell output may escape redaction in a shape the filter does not match.
- Residual risk 3: a 0600 file is weaker than a keychain entry against local malware running as the same user. The plan accepts this because it avoids native modules.
- Open question: key rotation and revocation UX are not specified in v0.4. Who deletes the file on sign-out is also unspecified. Owner to decide before M1 exit.
- Open question: whether the app warns the user when the key file is missing or has wrong permissions (not stated in the plan).
- When M5 adds connectors and sign-in (ADR-108, ADR-109), this ADR is superseded for those credentials. It stays for the paste-key.

## Alternatives considered

- **macOS Keychain or another OS secret store.** Rejected for MVP. It needs a native module, which section 11 forbids, and it adds a platform split.
- **Only the server process holds the key, enforced by process isolation.** Rejected as a claim. Same-user processes can read the file, so the plan says so (R1.6).
- **Device flow or PKCE sign-in.** Deferred to M5 (ADR-108, ADR-109). Not needed for a single-user paste-key MVP.
- **Read the key from an environment variable each run.** Rejected. It leaks into child processes unless stripped, and the user would have to set it in every shell.
- **Store the key in browser storage or a cookie.** Rejected. The UI must never receive the key.

## Implementation

Checked 2026-12-02 by reading the tree (no git run).

**Implemented**
- 0600 store: `packages/core/src/keystore.ts`. `saveKey` writes `<path>.tmp` at mode 0600, then renames it. Format check `^[\w.-]{8,200}$`. `loadKey` refuses files with group or other permission bits. `redact` masks the exact key.
- Default path `~/.flisk-code/key` in `app/server/index.ts`.
- `PUT /api/key` returns `{ok:true}` and never echoes the key. `GET /api/status` returns only `hasKey`.
- The key goes only in the `Authorization: Bearer` header, built in `packages/core/src/provider.ts`. `redirect: 'error'` is set, and upstream error bodies are not included in the error message.
- Redaction shapes: `SECRET_SHAPES` in `packages/core/src/paths.ts` (covers `fi-`, `ghp_`, `github_pat_`, `AKIA`, PEM blocks).
- Deny list: `isSecretPath` and the app-data rejection in `packages/core/src/paths.ts`.
- Tests (pass): `packages/core/src/provider.test.ts` ("keystore writes 0600, loads, rejects loose perms and bad format"), `packages/core/src/paths.test.ts` (redaction and app-data tests).

**Not yet implemented / failing**
- G3 is not green. `app/server/sentinel.test.ts` and `app/server/routes.test.ts` fail today: the PUT and POST calls send no `Origin` header, so `guard.ts` returns 403 before the sentinel assertions run. The sentinel test is therefore not proving that the key stays out of responses.
- Validation on paste (`GET /v1/models` must return 200): not in code. `saveKey` checks the format only.
- Key rotation, revocation, and deletion on sign-out: not specified or implemented.
- Warning when the key file is missing or has the wrong permissions: `loadKey` throws, which `index.ts` turns into a generic 400. No user-facing warning.

**Blocking items:** fix the test setup so G3 runs (the guard was not changed); add the `/v1/models` validation; owner acceptance of the same-user residual (plan section 13, item 4).
