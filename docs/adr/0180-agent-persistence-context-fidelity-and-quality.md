# ADR 0180: Agent Persistence, Context Fidelity, Wire Ergonomics, and Output Quality

- **Status:** Accepted
- **Date:** 2026-12-08
- **Contract version:** `1.110` (unchanged; internal-only enhancements across `@cosmew/contracts`, `@cosmew/core`, `@cosmew/models`, `@cosmew/tools`, and `@cosmew/agents`; zero new dependencies or storage migrations)
- **Related:** [ADR 0020](0020-progressive-code-exploration.md), [ADR 0038](0038-claude-style-file-tools.md), [ADR 0054](0054-model-compaction.md), [ADR 0061](0061-claude-code-permissions-and-sandbox.md), [ADR 0063](0063-retrievable-tool-evidence-and-context-continuation.md), [ADR 0105](0105-preserve-tools-on-request-validation-errors.md), [ADR 0137](0137-agent-turn-and-tool-reliability.md), [ADR 0160](0160-read-column-continuation.md), [ADR 0166](0166-auto-and-manual-markdown-planning.md), [ADR 0170](0170-token-optimization-and-over-optimization-audit.md), [ADR 0174](0174-streamline-verification-modes.md), [AGENTS.md](../../AGENTS.md)

## Context & Upstream Evidence

Side-by-side audits against peer coding agents using the same underlying models and reasoning efforts identified two root symptoms in Cosmew's agent loop and runtime scaffolding:

1. **Premature turn termination:** Models frequently stopped before finishing multi-file builds or fixing failing checks. Contributing factors included:
   - OpenAI Responses API turns emitting only interim `commentary` text (with zero tool calls and `finishReason: 'stop'`) being accepted as final answers.
   - Generic host guidance over-triggering `enter_plan_mode` on clear implementation tasks and lacking explicit root-cause retry discipline for nonzero command exits.
   - A single denied write path setting a turn-wide `writeDenied` flag that blocked subsequent legitimate edits to unrelated paths.
   - Wire and tool friction: `parallel_tool_calls` left unset on Responses requests, recoverable tool-argument JSON errors failing entire turns as `PROTOCOL`, and minor cross-agent parameter aliases (e.g., `command`/`file_path`) or opaque `EDIT_NO_MATCH` errors causing avoidable round failures.
2. **Lower engineering depth and build quality on multi-file applications:** Even with identical models and reasoning effort, Cosmew's outputs were more superficial or brittle because:
   - Over-compacted static guidance (~3.1 KB after [ADR 0170](0170-token-optimization-and-over-optimization-audit.md)) lacked model-family tailoring and omitted an explicit distinction between ambitious greenfield craftsmanship and surgical existing-repo discipline; GPT-5+ Responses requests also omitted `text.verbosity`.
   - Aggressive context pruning and elision triggered "Lost in the Middle" regressions: `ReadVisibility` elided reads up to 6 rounds / 72 KB back, `cache-pruning` evicted outputs with `protectTokens: 0` immediately on TTL expiry regardless of window utilization, file-change receipt compaction stripped post-formatter diffs, model compaction forced `'low'` reasoning effort with a tight summary output budget, and uncalibrated `bytes/3` estimates inflated context pressure and withdrew tools early.
   - Command output ceilings (`4,000` tokens default) and narrow folding windows (±2 lines around diagnostics, 8 trailing lines) clipped stack traces and compiler errors; built-in `explore`/`plan` subagents ran with tight budgets and `'low'` reasoning effort on `explore`.

### Upstream Evidence (inspected 2026-12-07)

All upstream references below were inspected read-only on `2026-12-07` for architectural comparison; no upstream code was copied verbatim:

- **[`openai/codex`](https://github.com/openai/codex/tree/0deacb508368)** (`rev 0deacb508368`, inspected `2026-12-07`):
  - Inspected turn loop and wire orchestration (`turn.rs`, `model_request.rs`, `stream_events_utils.rs`, `parallel.rs`).
  - Key patterns informing Cosmew: explicit `parallel_tool_calls: true` when tools are offered, model-tailored prompts (~21–26 KB), `text.verbosity` control on newer GPT families, strict `end_turn` / `commentary` channel discipline so interim commentary never silently ends a turn, and generous inline command output headroom (~10k tokens).
- **[`anomalyco/opencode`](https://github.com/anomalyco/opencode/tree/57f28ac6fc4c)** (`dev`, `rev 57f28ac6fc4c`, inspected `2026-12-07`):
  - Inspected `ToolInputRepairPlugin`, `tool_edit.ts`, `plugin/optimize.ts`, `compaction.ts`, and `model-request.ts`.
  - Key patterns informing Cosmew: safe pre-validation tool-input repair, line-numbered `edit` miss-hints on search mismatches, per-model-family prompt tuning, structured multi-section compaction handoffs, and headroom-clamped output caps for non-Anthropic gateways.

## Decision

We implement eight coordinated internal enhancements while keeping public `CONTRACT_VERSION` at `'1.110'` and preserving every security, permission, sandbox, and KV-cache prefix invariant.

### 1. Commentary-Only Detection & Bounded Continuations (`@cosmew/contracts`, `@cosmew/models`, `@cosmew/core`)

- Add `isCommentaryOnlyReplay(replay?: ProviderReplay): boolean` and optional `commentaryOnly?: true` on the internal `SAMPLED_PROMPT` completion metadata (`packages/contracts/src/prompt-estimate.ts`; symbol-keyed so JSONL/IPC envelopes remain unchanged). It returns `true` only for Responses API replays containing non-empty `phase: 'commentary'` text and zero `final_answer` or unphased text parts.
- `ProviderAdapter` (`packages/models/src/adapter.ts`) tags `SAMPLED_PROMPT.commentaryOnly` when `calls.size === 0 && finishReason === 'stop' && isCommentaryOnlyReplay(providerReplay)`.
- `TurnSampler` (`packages/core/src/agent/turn-sampler.ts`) forwards `commentaryOnly` onto `SampleResult`, and `TurnCompletion.nextStep()` (`packages/core/src/agent/turn-completion.ts`) enforces:
  - Bounded continuation up to `MAX_COMMENTARY_CONTINUATIONS = 3`, appending `COMMENTARY_CONTINUATION_NOTICE` as a runtime notice and resetting the counter whenever a real tool call executes (`sample.calls.length > 0`) or real user steering arrives (`TurnCompletion.resetContinuations()` in `packages/core/src/agent/turn.ts`).
  - Bounded continuation up to `MAX_NON_PAUSE_END_TURN_CONTINUATIONS = 5` for non-`pause_turn` `endTurn === false` responses (also reset on tool calls and real user steering), preventing infinite loops while keeping Anthropic `pause_turn` continuation semantics intact.

### 2. Model-Family Tailored Host Prompts (`packages/core/src/agent/prompt-profiles.ts`, `packages/core/src/agent/guidance.ts`)

- Introduce `resolvePromptFamily(modelId)` and `modelFamilyGuidance(family, capabilities)` supporting four profiles: `'openai-gpt'`, `'anthropic-claude'`, `'gemini'`, and `'default'`.
- Output is 100% static for a given `(family, capabilities)` pair, never embeds repository/user text, never mentions unoffered tools, and continues excluding dynamic `mcp__*` tool names so KV-cache prefixes stay byte-identical across deferred MCP activation.
- Measured 23-tool `explorationGuidance` sizes: `6,251` bytes (`openai-gpt`), `6,367` bytes (`anthropic-claude`), `6,455` bytes (`gemini`), and `6,278` bytes (`default`) (~`6.2–6.5 KB`, within the `9,600`-byte budget).
- Encode explicit **Ambition vs. Precision** engineering craft guidance:
  - **Greenfield apps, UIs, & new features:** end-to-end production-grade implementation (modular architecture, real state/routing/data flow, validation, edge cases, deliberate visual design, zero placeholder/TODO/stubbed core logic).
  - **Existing codebases:** surgical, tightly scoped changes that match local conventions, types, helpers, and error handling without drive-by rewrites.
- Refine `enter_plan_mode` guidance in `implementationGuidance()` so clear build/fix requests (including complete multi-file apps) proceed directly to implementation instead of stalling in planning, reserving `enter_plan_mode` for explicit plan requests or genuinely ambiguous architectural trade-offs.
- Refine `exec_command` guidance so nonzero exits are treated as diagnostic evidence requiring root-cause fixes and re-verification rather than premature surrender or blind identical retries.

### 3. Per-Target Write Denial Tracking (`packages/core/src/agent/turn-tools.ts`, `turn-completion.ts`, `turn.ts`)

- Replace single-flag global write blocking with per-target tracking:
  - `TurnTools.deniedWritePaths` records normalized target paths from `executionLockMode()` when a write denial resolves to `kind: 'exclusive-keys'`. Retries against those denied paths are refused locally without re-prompting, while authorized writes to unrelated paths continue through normal `ToolDispatcher` policy/approval checks.
  - Fail-closed fallback: `globalWriteDenied` is still engaged when `result.code === 'MODE_RESTRICTED'`, on explicit user refusal (`The user denied` / `declined by you`), or when the denied write call does not resolve to concrete `exclusive-keys`.
  - Expose `isPathWriteDenied(path)` / `hasDeniedWritePaths()` so `TurnCompletion`'s artifact check treats targets as blocked only when `globalWriteDenied` is set or all missing targets are individually denied.
- Preserve the security invariant that denied mutations are never retried automatically; both `globalWriteDenied` and `deniedWritePaths` reset exclusively via `clearWriteDenial()` on real user steering (never on synthetic system notifications).

### 4. Context Fidelity Across Pruning, Elision, Receipts, Compaction & Calibration (`@cosmew/contracts`, `@cosmew/core`)

- **Cache-aware pruning (`packages/core/src/context/cache-pruning.ts`):**
  - Raise `PRUNE_PRESSURE` to `0.78`.
  - Gate the `cache_expired` trigger on `inputTokens >= usableWindow * 0.5` (`CACHE_EXPIRED_MIN_PRESSURE = 0.5`) and protect the most recent `32_000` tokens (`CACHE_EXPIRED_PROTECT_TOKENS = 32_000`, `MINIMUM_ECONOMICS_SAVINGS = 4_096`) instead of wiping with `protectTokens: 0`.
- **Read-visibility elision (`packages/core/src/context/read-visibility.ts`):**
  - Narrow the recency window from `6 rounds / 72 KB` to `2 rounds / 20 KB` (`MAX_ELISION_ROUNDS = 2`, `MAX_ELISION_BYTES = 20_000`), mitigating "Lost in the Middle" when models re-read older files before editing.
- **File-change receipts (`packages/contracts/src/token-optimization.ts`):**
  - Preserve bounded post-formatter unified diffs in `compactFileChangeReceiptForModel()` whenever a formatter ran (`POST_FORMAT_DIFF_MAX_BYTES = 4_096` per file, `POST_FORMAT_DIFF_TOTAL_MAX_BYTES = 8_192` per receipt, sliced on valid UTF-8 code-point boundaries) so models immediately see formatter rewrites.
  - Increase inline LSP diagnostic caps from `24` lines / `768` bytes to `32` lines (`RECEIPT_DIAGNOSTIC_LIMIT = 32`) / `1_024` bytes (`RECEIPT_DIAGNOSTIC_BYTES = 1_024`).
- **Model compaction (`packages/core/src/context/model-compaction.ts`):**
  - Increase `SUMMARY_MAX_OUTPUT_TOKENS` to `16_384` (clamped by `Math.floor(window / 6)` and model `outputLimit`, with `SUMMARY_MAX_CHARS = 60_000` and `SUMMARIZER_TOOL_LIMITS = [24_000, 8_000, 2_000, 1_000]` retaining the `1_000`-byte small-window fallback tier).
  - Stop forcing `'low'` reasoning effort for high-effort sessions: preserve `'none' | 'minimal' | 'low' | 'medium'`, cap higher efforts at `'medium'` (or default to `'medium'` when reasoning is supported), and automatically retry on pre-output `UNSUPPORTED` errors via deterministic fallback efforts (`[input.reasoningEffort]` or `['low', undefined]`).
  - Upgrade `COMPACTION_PROMPT` to a structured 6-section handoff template (objective/constraints, architecture/decisions, completed work, active/blocked/remaining work, exact technical references, immediate next concrete action).
- **Calibrated context pressure (`packages/core/src/agent/turn-projector.ts`):**
  - Add `calibratedMeasure(estimate, round)` using the prior round's provider-reported ratio `lastInput / lastSampledEstimate` (applied when `rawRatio >= 0.4`, floored at `0.5`) to project deltas without letting conservative `bytes/3` over-estimation prematurely withdraw tools or force compaction.

### 5. Wire Protocol & Gateway Ergonomics (`packages/models/src/adapter.ts`, `packages/models/src/protocol-wires.ts`)

- **Parallel tool calls:** Emit `parallelToolCalls: true` on OpenAI Responses API requests whenever `request.tools.length > 0` (omitted when tool-free).
- **GPT-5+ `text.verbosity`:** Send `textVerbosity` on Responses API requests for GPT-5+ models (`OPENAI_GPT5_OR_LATER_MODEL`, configurable via `COSMEW_TEXT_VERBOSITY=low|medium|high|off|false|0`, defaulting to `'medium'`). On pre-output HTTP 400 rejection (`isTextVerbosityRejectionError` or `INVALID_INPUT` while `sentTextVerbosity` is true), retry once without `textVerbosity` and latch `textVerbosityUnsupported = true` on the adapter instance.
- **Headroom-aware default output cap:** Apply `DEFAULT_GATEWAY_OUTPUT_TOKENS = 32_768` (clamped by model `outputLimit` and `contextLimit - inputEstimate - 1_024`; omitted when `outputLimit < 16_384`, `headroom < 1_024`, or `cap >= contextLimit`) exclusively for `isCappedGateway()` targets (Gemini, Bedrock, and third-party OpenAI-compatible Chat gateways). OpenAI Responses, OAuth providers, and direct OpenAI Chat (`https://api.openai.com/v1`) continue omitting automatic default caps; Anthropic retains its required `max_tokens` path.
- **Soft-recovery for malformed advertised tool inputs:** When streaming emits `InvalidToolInputError` or `JSONParseError` for a valid, advertised tool (`idSchema` valid, present in `options.toolNames`, not `providerExecuted` or `NoSuchToolError`), wrap non-object payloads as `{__cosmew_invalid_json__: ...}` and forward the call through `ToolDispatcher` so the model receives a structured `INVALID_INPUT` tool error and self-corrects on the next round instead of aborting the turn with `PROTOCOL`. Malformed tool names and unknown tools still fail as `PROTOCOL`.

### 6. Tool Ergonomics, Safe Input Repair & Diagnostic Output Headroom (`packages/tools`)

- **Safe pre-validation input repair (`packages/tools/src/tool-input-repair.ts`, invoked in `packages/tools/src/orchestrator.ts` before Zod validation and authorization):**
  - Non-mutating `repairToolInput(toolName, rawInput, inputSchema)` applies strictly to built-in tools (immediately returning `rawInput` unchanged for all `mcp__*` remote tools so advertised MCP schemas validate strictly before approval). It maps well-known built-in parameter aliases (`SAFE_TOOL_ALIASES`: `exec_command` `command -> cmd`, `cwd -> workdir`; file tools `file_path`/`filePath -> path`; `edit` `oldString`/`newString`/`replaceAll`; `glob`/`grep` `directory`/`dir -> path`; `write_stdin` `sessionId -> session_id`, `input -> chars`) without overwriting existing canonical fields, and skips `{__cosmew_invalid_json__}` sentinel payloads.
  - Performs schema-guided coercion of numeric/boolean strings for declared `integer`/`number`/`boolean` properties and strips `null`/`undefined` only on optional fields (`!required.has(key)`).
  - **Security denylist:** `NEVER_COERCE_FIELDS = new Set(['dangerouslyDisableSandbox', 'sandbox_permissions', 'test_auth'])` ensures privilege-escalation and sandbox-bypass flags are never coerced, aliased, synthesized, or stripped.
- **Visibility-scoped `UNKNOWN_TOOL` hints (`packages/tools/src/dispatcher.ts`):**
  - `ToolRouter` maps familiar cross-agent tool names (`TOOL_NAME_HINTS`, e.g., `bash -> exec_command`, `view_file -> read`, `edit_file -> edit`) to concise hints (`Use "<hint>" instead.`) **only** when the target tool exists, is `exposed`, is `available()`, and passes `isVisible` (`!isToolDiscoveryDenied`), preventing leakage of denied or unavailable tools.
- **Bounded, redacted `EDIT_NO_MATCH` miss-hints (`packages/tools/src/handlers/file-edit.ts`):**
  - `buildEditMissHint(source, search)` attaches a line-numbered window (`L<n>: ...`, capped at `MAX_MISS_HINT_BYTES = 1_200`, `MAX_MISS_HINT_LINE_CHARS = 200`, skipped on files > `50_000` lines) around the closest matching lines when `replaceText()` finds no match.
  - Because `edit` enforces `requireCurrentRead()` prior to `replaceText()`, miss-hints only inspect files the model is already authorized to read at their current hash, and every error string passes through `ToolOrchestrator` redaction (`finalizeToolResult` / `Redactor`) before returning to the model.
- **Command output headroom & folding (`packages/tools/src/exec/command.ts`, `packages/tools/src/output-folding.ts`):**
  - Raise `EXEC_LIMITS.defaultOutputTokens` from `4_000` to `8_000` (32 KiB) and `maxOutputTokens` from `14_000` to `20_000` (80 KiB).
  - Expand `foldCommandOutput()` protection from ±2 lines to **±5 lines** around every diagnostic match and from 8 to **16 trailing lines**.

### 7. Subagent Thoroughness (`packages/agents/src/profiles.ts`)

- Raise `ROLE_DEFAULT_BUDGETS` for both `explore` and `plan` to `{maxSteps: 24, maxToolCalls: 60}`.
- Upgrade `BUILTIN_PROFILES.explore.reasoningEffort` from `'low'` to `'medium'` (with `resolveSubagentModelAndEffort` in `packages/agents/src/budgets.ts` gracefully falling back from `'medium'` to `'low'` on models that only advertise `'low'` without auto-escalating to `'high'`).
- Upgrade `developerInstructions` across all four built-in roles (`explore`, `worker`, `general`, `plan`) to encourage thorough tracing of types/callers/tests, complete non-placeholder edits, root-cause test verification, and evidence-backed reporting while keeping every `readOnly`, `maxSandboxMode`, `allowEscalation`, `allowNetworkInSandbox`, and `forbiddenTools` constraint unchanged.

### 8. Trade-offs & Security Invariants Preserved

- **Measured trade-offs:**
  - Static host guidance grows by ~`3.2–3.4 KB` (~`800–1,000` tokens on the 23-tool surface compared to [ADR 0170](0170-token-optimization-and-over-optimization-audit.md)'s `3,075`-byte floor). Because the prefix is byte-stable per `(family, capabilities)`, providers KV-cache it from round 2 onward (~90% cache read discount), trading a modest one-time prefix cost for substantially higher task completion and code quality.
  - Higher inline command headroom (32 KiB default), narrower read-elision (`2 rounds / 20 KB`), higher pruning thresholds (`0.78`, `32k` expiry protection), and retained post-formatter diffs increase active working context modestly in exchange for fewer `EDIT_NO_MATCH` failures, fewer `tool_output` refetches, and cleaner multi-file edits. Net token efficiency remains observable via `auditTokenOptimization` ([ADR 0170](0170-token-optimization-and-over-optimization-audit.md)).
- **Security invariants preserved:**
  - Every tool call—including inputs normalized by `repairToolInput` or soft-recovered from `InvalidToolInputError`—still traverses the complete `ToolDispatcher` pipeline (validate → path normalization & outside-working-directory prompt → policy → approval → revalidate → audit → execute → redact) with zero bypass paths.
  - `NEVER_COERCE_FIELDS` hard-blocks coercion or aliasing on `dangerouslyDisableSandbox`, `sandbox_permissions`, and `test_auth`.
  - `UNKNOWN_TOOL` never reveals hidden/denied tools; `EDIT_NO_MATCH` miss-hints execute only after `requireCurrentRead` and are redacted before leaving `ToolOrchestrator`.
  - Denied writes remain non-retriable within a turn until real user steering arrives; bounded continuation caps (`3` for commentary-only, `5` for non-pause `endTurn: false`) prevent unbounded retry loops.
  - `CONTRACT_VERSION` remains `'1.110'`; durable SQLite schemas, permission/sandbox boundaries, and repository-settings SHA-256 trust gates are untouched.

## Verification & Needs Verification

### Automated Contract & Security Coverage

Local contract and security test suites cover all eight pillars deterministically:

- `tests/contracts/agent-continuation.test.ts`: commentary-only continuation flow, 3-continuation ceiling without `PROTOCOL`, counter reset on real tool calls, and bounded non-pause `endTurn: false` completion.
- `tests/contracts/wave1-guidance.test.ts`: `resolvePromptFamily` classification, KV-cache prefix stability across repeated calls and dynamic `mcp__*` tools, capability scoping, and prompt byte-budget enforcement (`≤ 9,600` bytes).
- `tests/contracts/audit-wave1-core.test.ts` & `tests/contracts/phase1-stable-prefix-and-context-safety.test.ts`: per-target `deniedWritePaths` isolation vs. fail-closed `MODE_RESTRICTED` `globalWriteDenied`, plus calibrated context pressure safety.
- `tests/contracts/p01-cache-aware-context.test.ts`: `PRUNE_PRESSURE = 0.78`, `cache_expired` ≥ 50% pressure gate, and `32_000`-token protection window.
- `tests/contracts/model-receipt-compaction.test.ts`: `isCommentaryOnlyReplay`, bounded UTF-8-safe post-formatter diff preservation (≤ 4 KiB/file, 8 KiB/receipt), and `32` lines / `1_024` bytes diagnostic bounds.
- `tests/contracts/model-compaction.test.ts`: `16_384` (`window / 6`) handoff output budget, `'medium'` compaction effort with `UNSUPPORTED` fallback, and 6-section handoff prompt.
- `tests/contracts/prompt-caching-responses.test.ts` & `tests/contracts/provider-adapters.test.ts`: `parallel_tool_calls: true` on Responses API, `text.verbosity` + `COSMEW_TEXT_VERBOSITY` + 400 fallback, `SAMPLED_PROMPT.commentaryOnly`, headroom-clamped `32_768` default `outputCap` for third-party Chat/Gemini/Bedrock (omitted on OpenAI Responses, OAuth, and direct OpenAI Chat), and stream soft-recovery of `InvalidToolInputError` / `JSONParseError` for advertised tools while keeping malformed names and unknown tools as `PROTOCOL`.
- `tests/contracts/tool-input-repair.test.ts`: safe alias mapping, schema coercion, `NEVER_COERCE_FIELDS` enforcement (plus `.env`, `.git`, `READ_REQUIRED`, and outside-workspace policy checks), visibility-scoped `UNKNOWN_TOOL` hints, and bounded/redacted `EDIT_NO_MATCH` `missHint` (≤ `1_200` bytes).
- `tests/contracts/p03-output-folding.test.ts`: ±5 lines around diagnostics and 16 trailing lines preserved during command output folding.
- `tests/contracts/subagents.test.ts`: `explore`/`plan` `24 steps / 60 calls` default budgets, `explore` `'medium'` reasoning effort, and unchanged read-only/sandbox restrictions.

### Needs Verification

Per [AGENTS.md](../../AGENTS.md), mocked contract tests do not establish live upstream provider compatibility. End-to-end live verification on multi-file application build tasks remains **Needs verification** across:

- **ChatGPT OAuth & OpenAI Responses API (live):** real `commentary` vs. `final_answer` phase signaling, `parallel_tool_calls: true`, and `text.verbosity` acceptance / 400 fallback behavior on current GPT-5+ endpoints.
- **DeepSeek (live):** multi-file completion behavior, reasoning replay compatibility, and third-party Chat output-cap headroom handling.
- **OpenRouter (live):** third-party Chat gateway headroom-clamped `32_768` output cap and soft-recovery of malformed tool-call JSON across heterogeneous upstream models.
- **Google Gemini (live):** Gemini headroom-clamped output cap, tool-input repair ergonomics, and end-to-end build thoroughness under the `gemini` prompt profile.
