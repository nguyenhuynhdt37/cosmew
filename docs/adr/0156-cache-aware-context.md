# ADR 0156 - Cache-aware context and verification schemas

Date 2026-12-03. Status accepted. Follows ADR 0155 and the F02, F04, F05 and F06 findings in
[P01_TOKEN_RUNTIME_AUDIT.md](../audits/P01_TOKEN_RUNTIME_AUDIT.md).

## Adaptive pruning

`COSMEW_OPT_CACHE_PRUNE` switches to provider-aware pruning after a sample supplies cache economics
for the same session key, account and model. The turn first plans the replacement of older tool
results while keeping the two most recent tool rounds. It applies the deep-cut plan (`protectTokens: 0`)
at 73% of the usable window or after a known cache TTL elapses. Otherwise, the economic `cache_savings`
path activates only when `inputTokens` reaches at least 50% of the usable window, protects the most
recent 20,000 tokens of tool results, and requires at least 4,096 estimated tokens of savings where
discounted reads saved across the remaining rounds exceed the incremental cost of rewriting the
affected sampled suffix. The round estimate uses observed progress, caps the forecast at eight
rounds and respects the remaining step and tool-call budgets.

Anthropic Messages uses a 0.1× read rate and a 1.25× write rate for five-minute entries. The
one-hour write rate is 2×. Direct OpenAI uses the catalog's cached-input discount when available,
with a conservative 0.1× read-rate assumption otherwise and a 1× write rate. OpenAI's idle
lifetime depends on the model and routing policy, so it supplies no fixed expiration threshold.
A newer attempted request postpones the local expiration inference because a cancelled or
interrupted sample can have reached the provider. Cold starts, recovery before the first new
sample and unsupported protocols use the prior 40k/20k thresholds. Turning the flag off restores
the legacy projection.

A cut in cache-aware mode requires a host-issued output ID from the current turn or recovered
result, an exact archive reference in the message, a live `tool_output` offer and a positive
metadata check. This also applies when the mode uses the legacy thresholds. The dispatcher binds
the check to the current workspace, session and permission context. The archive checks the row's
retention period by ID and returns a boolean. Each preparation checks a candidate ID once, so an
expired or evicted capture or a withdrawn tool offer restores the original recorded message on the
next request. If a host lacks this check, the recorded evidence stays in the request when it fits.
The replacement gives the ID, starting offset and pagination instruction. Retrieval still runs
through `tool_output` and its current policy, source checks and redaction. Active check evidence,
verification probes, attachments, plan and user-input results, protected receipts and the inherited
fork prefix stay outside these cuts. The journal keeps the recorded result.

When provider cache economics are unavailable, pressure handling may still shorten a successful
plain-source `read` from the current turn if it has a complete result with no archive and the
request can still call `read`. The result explicitly marks the omitted text. A fresh range read
can recover the current source under current permissions. Prior command and MCP results and reads
that reference an unavailable archive require a live archive before pressure handling can cut them.

A model compaction request with previously projected archive evidence uses the original retained
messages. If they exceed the summarizer's window, this compaction is deferred. This protection
covers evidence already present in the recorded result. A producer's folded or truncated content
may have details available only through the retained capture.

## Verification tools and provider requests

`COSMEW_OPT_TOOL_SCHEMA` orders live schemas by first appearance within a turn. New offers append
and a withdrawn R01 schema can remain in the provider request while ordinary tools stay available
and the turn can use verification. A user-role runtime notice records changes in availability.
`TurnTools.setVerificationOffers` receives only live offers and a withdrawn verification call
returns `UNKNOWN_TOOL` before invoking the port. The projection removes other withdrawn tools
and refreshes live descriptors in place. This retains order across interleaved MCP and R01
activation while honoring removals and permission mode changes.

`COSMEW_OPT_PROVIDER_CACHE` retains Anthropic's header breakpoints and moves one recent message
breakpoint before the latest tool round when the tail extends past the documented 20-position
lookback. Consecutive tool-use and tool-result runs each count as one position. The most recent
cacheable block still gets a breakpoint. Five minutes remains the default. Set
`COSMEW_ANTHROPIC_CACHE_TTL=1h` for Anthropic Messages endpoints to opt into the higher write rate.
A pre-output cache-control rejection retries with five-minute entries before the existing
no-cache fallback. The retry decision applies to the adapter instance. Vertex keeps the
five-minute setting. Bedrock retains its existing cache points.

The Responses adapter keeps the hashed conversation key and aligns the ChatGPT routing header
with it. Direct OpenAI Chat Completions uses the same hashed key when given one. Other Chat
Completions adapters retain their existing wire format. A model compaction request can append its
summary prompt to the current main projection with its header and key when the full request and
output reserve fit. It disables tool execution, rejects unsolicited tool calls and otherwise uses
the ordinary compaction path. Anthropic can reuse header breakpoints across a `tool_choice` change,
while message-cache reuse can depend on that setting.

Responses requests continue to use `store: false` and resend Cosmew's current projection.
`previous_response_id` points to a provider-side chain that cannot express Cosmew's pruning,
rewind, compaction, cancellation or journal recovery. Safely adopting that path would require
explicit storage consent, a provider and account-bound continuation checkpoint, and a stateless
fallback with exact tool-result and replay semantics. Server-side Responses compaction is deferred
for the same recovery constraint.

## Estimates and diagnostics

The shared estimate uses three UTF-8 bytes per token and the existing media allowances.
Main turns and adapter cost guards count assistant replay when eligible for the selected model,
including opaque payloads and the reasoning field for providers that replay it. Provider-reported
tokens retain precedence as a pressure signal. Opaque transport metadata adds a bounded estimate
of up to 512 tokens per assistant message. Ciphertext size alone cannot characterize the recovered
model tokens. The token and context-integrity scripts use the same UTF-8 estimate for wire metrics.

Live cache telemetry keeps a bounded window of completed main samples. The newest enhanced entry
includes counts by prefix invalidation reason and counts of inferred expiry or routing key changes.
Optional fields report the pruning trigger and
estimated savings, appended and retained R01 schemas, replay overhead, and provider TTL and key
routing diagnostics. Compaction calls keep their separate usage accounting. No event envelope,
journal, SQLite migration or contract version change is required.

## Evidence

Inspected on 2026-12-03 against Cosmew base `751a3e0b` and the installed
`@ai-sdk/anthropic` 4.0.105 and `@ai-sdk/openai` 4.0.118 distributions. Anthropic rates,
lookback behavior, and TTL options come from the Claude prompt caching documentation. OpenAI
routing and stateless encrypted replay come from the OpenAI prompt caching and Responses
documentation. Those documentation pages have no pinned revision. Local fetch fixtures verify
wire JSON, fallback behavior and invariants. [Claude prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)
· [OpenAI prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)
· [Responses API](https://developers.openai.com/api/reference/resources/responses/websocket-events#response.create)

Needs verification for live billed cost, cache hits, latency and result quality across providers,
including the 73% pressure and round forecast on long workloads. Coordinator host benchmarks use
the same tasks, providers and flags when comparing revisions.
