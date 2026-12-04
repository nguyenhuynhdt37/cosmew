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

## Probe cost

The verification probe keeps its 16-token output cap and requests the cheapest recognized effort
in the selected model's resolved list, starting with `none` when available. Unknown or unsupported
controls leave effort unset. For budget-based thinking, the adapter uses the applicable provider and
model minimum from [ADR 0090](0090-anthropic-and-gemini-reasoning-efforts.md) if it fits under the cap.
If the minimum is unknown or leaves no room for output, the probe omits effort.

An `INVALID_INPUT` with effort set triggers one retry with effort unset. The streaming fallback
still handles gateways that require streaming. Fixture tests cover the serialized requests and retry.
For a first-party endpoint (a host-registry provider whose protocol and HTTPS base URL equal a
built-in preset and that is not declared in `config.toml`), a 2xx response plus its first body bytes
proves access: those providers report auth, billing and unknown-model failures as HTTP status codes.
The probe then aborts instead of waiting for the generated text. Other gateways may return errors
inside a 200 body, so their probe still reads the full reply.

Live measurement on 2026-12-04 (`gpt-6.2-sol`, ChatGPT API account, fresh isolated home): before
these changes a cold `exec` verification took 3.7 s median in the benchmark, with 3.8 s and 7.9 s seen
in single runs. After them three traced cold verifications took 2.0, 2.4 and 3.0 s. The probe sent
`reasoning.effort: "low"`. The response headers and the first body chunk arrived about 1.1–1.3 s in, and a
models.dev catalog request took 0.3–0.5 s before it.

On 2026-12-04, first-party probes switched to streaming and abort after the first successful SSE
data frame. HTTP errors and a failure frame received before acceptance use the provider's normal
error mapping. When the model is pinned, the probe uses the model information already available
and runs alongside catalog refresh. Discovery stays sequential when the model must be selected
from the catalog. A stale catalog still fails verification, and cancellation stops pending work.
Five forced live verifications after this change (same account and model, `COSMEW_EXEC_VERIFY_ACCOUNT=always`)
took 2.1, 2.3, 2.3 and 3.1 s, plus 6.6 s for the first run in a fresh home. Forced runs before the change took
3.8–5.8 s. The remaining time is mostly the provider's time to the first SSE frame.
