# ADR 0145 — Host continuation ledger for compacted requests

**Status** Accepted  
**Date** 2026-12-01  
**Contract** 1.83

A continuation request uses the existing execution journal for accepted user text and typed shell outcomes. Model handoffs remain historical data. The host quotes them when the checkpoint carries an open check and explains that check records take precedence over conflicting claims. Models and tools gain no supersession capability.

Each accepted journal message has a session-local `user:<sequence>` identity and a digest of its redacted text. Undelivered steering awaits delivery. A compacted prefix includes the active requirements in full, ordered by delivery. Later user messages take precedence on conflict. The SDK can record an explicit supersession by passing an earlier and a later delivered journal ID to `supersedeRequirement`. That explicit action changes which historical entries are rendered. Older stores and copied history also have local requirement identities. The current SDK hook accepts journal IDs.

Check records carry the call ID, command, observed time, recorded exit code and outcome, and evidence digest. A confirmed tracked file mutation stales earlier checks. A later success of the same command, working directory and shell resolves earlier failures of that invocation identity. For PTY commands whose result is polled through `write_stdin`, the poll's recorded exit code closes the matching running command. The stored diagnostic excerpt includes head and tail lines plus the area around the first recognized failure. Checks reflect observed operations within the conversation. File changes outside the tracked writer results remain outside this projection.

The checkpoint's optional `ledger {version, eventSeq, detailTokens}` freezes the evidence horizon and the detail budget. Evidence detail uses `floor(usableWindow × 727 × 4 / (8000 × 3))` host tokens, bounded by the remaining room after mandatory requirement text and by a 16,384-token safety ceiling. B0's largest command capture was 727 chars/4 tokens in an 8,000-token window. Multiplying by 4 and dividing by 3 converts that observation to the host's conservative estimate for ASCII data. The limit is shared by the check excerpts in the frame. References use the existing output archive and `tool_output` dispatcher permissions. If archival is unavailable, the host keeps the available diagnostic and checks that it fits. The requirement text has no cap. There is no new user setting.

The final regular request is checked after existing output pruning and clipping. Any missing requirement or open check is restored from the journal. Restorations are appended at their current step boundary, which preserves the earlier request prefix. The host reports `CONTEXT_LIMIT` before the regular adapter call when the required payload cannot fit. Only counts are attached to the local journal. The benchmark captures the serialized Chat request using the scripted provider. Provider cache hits and native provider behavior require live verification.

Version 1 snapshots without the optional cursor still load. Rewind, undo and regular fork copy the message prefix, with typed provenance for matching inherited messages. Only an in-prefix replacement can supersede an inherited requirement. The parent's archive access stays scoped to the parent. Inherited provenance uses the existing SQLite message parts JSON and owns neither a new table nor a new session loop. Existing compaction, permission and tool-output policy remain on their original execution paths.

- Design and measurement at repository revision `4c9ee435`, 2026-12-01. [R05 design](../delivery/r05-r07-r09/design.md) · [B0](../delivery/r05-r07-r09/baseline-b0.md) · [B1](../delivery/r05-r07-r09/baseline-b1.md)
