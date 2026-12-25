# ADR-118: Decision log and journal: location, sole writer, contents

**Status:** Accepted
**Date:** 2026-12-02

## Context

Flisk Code is a local coding agent that can write files, run commands (M2, ADR-114) and fetch URLs (M3, ADR-113). Each carded action needs an audit trail that shows who decided what, and each file write needs a pre-image so it can be undone (plan v0.4, section 6, "Undo").

Plan v0.4 section 6 (ADR-118) sets the decision log's contents: append-only JSON lines in the app data dir, written only by the main process. It records approval ids, payload hashes, decisions, taint clears, run_command argv and cwd, web_fetch targets, and mode changes. The format is fixed in M0. The gate test is in M2. git_write entries are added in M3 (section 16 notes the log moved from M3 into M2 in v0.4).

The journal is the pre-image store for write_file and edit_file, in the same app data dir. Section 6 denies it to tools by path rule. Review item R1.9 and R4.15 ("no decision audit") and R1.8 ("undo and journal underspecified") are resolved by this ADR together with section 6 undo rules.

The app data dir also holds the paste-key, task JSON and the journal. Section 6 and ADR-117 put that dir on the path deny list.

## Decision

1. **Location.** Both the decision log and the journal live in the app data dir, a per-user directory outside the project root. The dir is on the path deny list for every tool (R and W classes, all modes).
2. **Sole writer.** Only the main process writes the decision log. The agent loop, tools and the approval page do not hold a write handle. Approval results reach the log through the approval route's own call into main, not through model output.
3. **Format.** Append-only JSON lines. Each line has a monotonically increasing sequence number, a timestamp, an event type and a payload. Lines are never rewritten or truncated by the app. Since ADR-172 an append takes `decisions.jsonl.lock`, and after a line that fails verification a `chain-broken` record names that line and starts a new chain.
4. **Contents.** Approval id, SHA-256 of the canonical payload, decision (approved or denied), taint clear (with the user action that caused it), run_command argv and cwd, web_fetch target URL and pinned IP, and mode change. git_write entries are added in M3.
   Amended 2026-12-25: the `type` of a line is one of these. `approval`: one per card at its end (approved, denied, expired or withdrawn) with
   its approval id and payload hash, written before an approval takes effect. `autopilot-tool`, `exact-command-allow` and `claude-tool`: a call
   that ran without a card, or that Claude Code asked about. `web-fetch-hop`: the URL and pinned IP, before each connection. `mode` and
   `autopilot-withdrawn`: a task changed its mode, the confirmation was taken back. `factory`: a run was granted, pushed, opened, merged, stopped
   or went on. Saved keys are taken out of the details. The app has no control that clears taint, so there is no line for it.
5. **Journal.** One pre-image per write_file and edit_file call, keyed by task and call id. Undo is file-only. The journal is not a substitute for the decision log. Its size limits, the 14 days it is kept after a task is archived, and what Undo says about commands are in ADR-178.
6. **Known residual.** An approved run_command can still write into the app data dir (ADR-119). The OS sandbox decision in M3 is the control that closes this. Until then the residual is accepted and listed in section 13.

## Consequences

- The M2 exit gate includes a test that every carded decision produces exactly one log line with the matching payload hash, and that no tool path can open the log or journal for write.
- Undo depends on the journal. The M2 gate requires undo byte-identical on 200 random write and edit cases and refusal when the file changed since the write (content hash against post-image).
- Positive: a reviewer can reconstruct which approval produced which write from the log without trusting model text.
- Residual risk: an approved run_command can rewrite or delete the log or journal. Tamper evidence is not provided in MVP. Mitigation is the M3 sandbox decision (ADR-119).
- Residual risk: the log records argv and cwd, which can contain paths and tokens passed on the command line. Redaction (ADR-117) is best-effort and does not cover the log by default. Open question.
- Residual risk: a single writer in main is a code boundary, not a process boundary (same as ADR-105).
- Milestone dependency: M2 exit (gate test in section 4 table, row M2) and the M3 sandbox decision depend on this ADR. M3 adds git_write entries under the same format.

## Open questions

- Owner: should the log be rotated or size-capped? The plan does not say. Default in this ADR is no rotation before M4.
- Owner: is the decision log exposed in the UI? Not specified. Default is no UI in MVP.
- Owner: does the log need a hash chain for tamper evidence, or is the M3 sandbox enough? Open for the M3 decision.
- Exact field schema and the M0 format test are not written in v0.4. The format owner is the M0 engineer; this ADR is Proposed until the M0 schema is committed.

## Alternatives considered

- **Write the log from the agent loop.** Rejected. The loop is model-driven code and would let an injection path shape the record. Main-only writes keep the record outside model influence.
- **Put the log in the project folder.** Rejected. A project-local log could be read or edited by the agent through R tools and could be committed to git by mistake.
- **Store the journal in a system temp dir.** Rejected. Temp dirs are cleared by the OS and are not per user, so undo could silently fail after reboot.
- **Defer the log to M3.** Rejected. v0.3 did this and was contradicted by the M2 approval gate (section 16). Writes and run_command need an audit trail at M2.
- **Use SQLite instead of JSON lines.** Not chosen for MVP. It adds a native module, which section 11 forbids. JSON lines need no native dependency.

## Zachman WHY note

- **Business driver:** every action the agent takes on the user's machine must be explainable after the fact, and every file write must be undoable.
- **Risk avoided:** an unaccountable agent (no record of who approved what) and undo that silently fails after a reboot or after the file changed.
- **Why now:** approvals and run_command arrive in M2, so the audit trail and journal must arrive with them; v0.3 deferred the log to M3, which the M2 approval gate contradicted.
- **Limit:** a main-process write boundary and append-only lines give a reviewable record, not tamper evidence. Tamper evidence is left to the M3 sandbox decision.
