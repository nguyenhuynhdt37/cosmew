# ADR 0163 — Cached account verification for exec

Accepted 2026-12-04. Amends ADR 0086 for `cosmew exec`.

## Context

Exec waits for a small, potentially billable account and model probe before sending the prompt.
The 2026-12-04 live comparison at revision `e1ac05f0`, with working-tree benchmark changes, measured
3.7 s median and 5.0 s mean for the pre-turn account and metadata phase across three runs. Median
time to first decoded output was 7.7 s. Codex and OpenCode sent the turn immediately.
[Benchmark and limits](../delivery/agent-compare-latency-2026-12-04.md)

## Decision

Persist successful generation probes in SQLite schema 16. Each row contains the account ID, auth
generation, provider ID, model ID and verification timestamp in milliseconds. Exec reuses a matching
record younger than 24 hours when the selected model is locally available. A cache miss runs the
existing probe. Use `--verify-account` or `COSMEW_EXEC_VERIFY_ACCOUNT=always` to force the probe.
Interactive sends and ACP retain their existing startup behavior.

Account removal, logout and auth-generation changes delete old records in the settings transaction.
An auth or billing failure during verification or generation deletes the records for that account,
generation and provider. A model failure deletes the matching model record. The generation check on
insert prevents an in-flight probe from restoring an old record after logout or reauthentication.

Exec waits for effort metadata when a saved or explicit effort needs information missing from the
local catalog. With enough information to resolve effort, or when the provider default can be used,
exec skips advisory enrichment on send. The request uses the resolved effort throughout the turn.

## Consequences

A revoked key can fail on the first turn request. The first model request on a cache hit uses the
same JSONL failure payload and exit mapping as the probe. Auth failures exit 1, model failures exit 2
and billing failures exit 3, as before this change. In `--goal` mode every such failure exits 1. Other turn failures continue to use the existing turn error handling.
The timings record includes both account verification marks on a cache hit. Any effort metadata
wait happens after those marks.

Fresh databases and upgrades from schema 13 or the additive schemas 14 and 15 use schema 16.
Contract 1.104 adds opt-in reuse to the SDK account verification method. [SDK and provider contract](../contracts/model-provider.md)
