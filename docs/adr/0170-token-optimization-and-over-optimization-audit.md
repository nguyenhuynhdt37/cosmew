# ADR 0170: Deep Token Overhead Optimization & Anti-Over-Optimization Audit

- **Status:** Accepted
- **Date:** 2026-12-05
- **Contract version:** `1.108` (additive schemas and optional SDK/TUI fields; zero new package dependency edges)
- **Related:** [ADR 0020](0020-guidance-and-exploration.md), [ADR 0038](0038-read-before-edit-and-patch-safety.md), [ADR 0061](0061-claude-code-permissions-and-sandbox.md), [ADR 0119](0119-mcp-tool-search-and-resources.md), [ADR 0166](0166-auto-and-manual-markdown-planning.md), [AGENTS.md](../../AGENTS.md)

## Context

Three compounding sources of token waste and optimization risk were identified in Cosmew's prompt construction and runtime telemetry:

1. **Static prompt overhead on every request:** Across the 23 built-in tool descriptors (`ToolDispatcher.descriptors()` with plan tools active) and `explorationGuidance` (including `MEMORY_READ_GUIDANCE`), every `ModelRequest` spent **`16,857` wire bytes** (`12,586` bytes of tool schemas + `4,271` bytes of guidance), repeating verbose prose across tool definitions and guidance sections that duplicated schema constraints.
2. **Boilerplate command lifecycle headers in history:** Settled `exec_command` and `write_stdin` tool results emitted 4 fixed diagnostic lines (`Wall time: ...`, `Leader exit: exited.`, `Descendant termination: confirmed.`, `Output capture: closed.`) on every clean exit even when no anomaly occurred, multiplying across multi-round turns.
3. **Lack of visibility into optimization backfire ("over-optimization"):** Read elision, output folding, adaptive pruning, and truncation save tokens only when the model does not immediately spend extra rounds retrieving archived output (`tool_output`) or rereading unchanged/elided ranges (`read` with `force: true` or overlapping offsets). Without a quantitative net-savings audit, aggressive pruning or elision could silently yield negative net token savings.

## Decision

### 1. Static Prompt & Tool Descriptor Compaction (`@cosmew/contracts`, `@cosmew/core`, `@cosmew/agents`, `@cosmew/tools`)

- Tighten phrasing across `MEMORY_READ_GUIDANCE`, `explorationGuidance`, `buildAgentToolDescription`, `BUILTIN_PROFILES[*].description`, and built-in tool descriptors while keeping **100% of safety invariants, permission boundaries, untrusted-data labels, schema types/enums/bounds/patterns/requirements, `FIXED_SEARCH_DESCRIPTION` (`tool_search`), and KV-cache prefix stability** (`explorationGuidance` continues ignoring dynamic `mcp__*` tool names).
- Measured static wire overhead comparison (23-tool stub configuration):

| Component                                                      | Before (bytes) | After (bytes) |               Delta |
| -------------------------------------------------------------- | -------------: | ------------: | ------------------: |
| `read`                                                         |            635 |           614 |                 -21 |
| `glob`                                                         |            285 |           266 |                 -19 |
| `grep`                                                         |            805 |           797 |                  -8 |
| `skill`                                                        |            374 |           325 |                 -49 |
| `memory`                                                       |            582 |           554 |                 -28 |
| `tool_output`                                                  |            649 |           553 |                 -96 |
| `exec_command`                                                 |          1,241 |         1,177 |                 -64 |
| `apply_patch`                                                  |            908 |           794 |                -114 |
| `edit`                                                         |            427 |           378 |                 -49 |
| `multiedit`                                                    |            503 |           491 |                 -12 |
| `write`                                                        |            315 |           301 |                 -14 |
| `update_plan`                                                  |            545 |           521 |                 -24 |
| `enter_plan_mode`                                              |            312 |           274 |                 -38 |
| `write_plan`                                                   |            295 |           252 |                 -43 |
| `exit_plan_mode`                                               |            299 |           250 |                 -49 |
| `request_user_input`                                           |            833 |           786 |                 -47 |
| `web_search`                                                   |            336 |           264 |                 -72 |
| `web_fetch`                                                    |            473 |           411 |                 -62 |
| `lsp`                                                          |            746 |           671 |                 -75 |
| `lsp_rename`                                                   |            386 |           366 |                 -20 |
| `agent` (stub `DEFAULT_AGENT_DESCRIPTION`)                     |          1,064 |           863 |                -201 |
| `agent_wait`                                                   |            356 |           348 |                  -8 |
| `agent_close`                                                  |            217 |           189 |                 -28 |
| **23 Built-in Tools Subtotal**                                 |     **12,586** |    **11,445** |          **-1,141** |
| `explorationGuidance` (23 tools, incl. `MEMORY_READ_GUIDANCE`) |          4,271 |         3,075 |              -1,196 |
| **Total Static Overhead**                                      |     **16,857** |    **14,520** | **-2,337 (-13.9%)** |

Additional measured variants:

- 20-tool minimal stub (`token-overhead-budget.test.ts`): `11,680` + `4,172` = `15,852` -> `10,669` + `2,965` = **`13,634` bytes** (`-2,218` bytes).
- Full 25-tool surface (including `write_stdin`, `agent_message`, and `buildAgentToolDescription()`): `13,815` + `4,512` = `18,327` -> `12,568` + `3,214` = **`15,782` bytes** (`-2,545` bytes).
- `MEMORY_READ_GUIDANCE`: `795` -> **`564` bytes** (`-231` bytes).
- `buildAgentToolDescription()`: `625` -> **`489` bytes** (`-136` bytes).

### 2. Model-Visible Command Result Header Compaction

- Add `compactCommandResultForModel(content: string): string` (`packages/contracts/src/token-optimization.ts`, re-exported from `packages/core/src/context/builder.ts` and `@cosmew/core`) and apply it in `compactModelVisibleHistory` for `exec_command` and `write_stdin` messages via `WeakMap`-backed `cachedCompactContent`.
- **Strict clean-header match only:** Matches only when the message begins with:
  `/^Exit code: (-?\d+)\nWall time: [^\n]+\nLeader exit: exited\.\nDescendant termination: confirmed\.\nOutput capture: closed\.\nOutput:\n/`
  replacing that prefix with `` `Exit code: ${exitCode}\nOutput:\n` `` while preserving 100% of the trailing output body, `[Folding: ...]`, `[tool_output output_id=...]`, and `[Nested and path-scoped ...]` annotations.
- Anomalous outputs (`sandboxDenied`, `omittedBytes`, `capture ended before EOF`, `unconfirmed`, `Running session:`, `Timed out`, `Cancelled`, signal exits) stay verbatim.
- Durable SQLite records, UI events, `visibleCheckIndexed` in `continuation-ledger.ts` (`startsWith('Exit code: ...')` + `includes(excerptLine)`), idempotency, and prompt prefix KV-cache invariance (`lcpRatio === 1`) are 100% preserved.

### 3. Anti-Over-Optimization Audit (`TokenOptimizationAudit`, Runtime Telemetry & `auditTokenOptimization`)

- Define `tokenOptimizationVerdictSchema` (`'idle' | 'healthy' | 'watch' | 'over-optimized'`), `tokenOptimizationAuditSchema`, and `EMPTY_TOKEN_OPTIMIZATION_AUDIT` in `packages/contracts/src/telemetry.ts` (keeping `requestContextSchema` strict for durable `recovery.ts`).
- Implement pure `auditTokenOptimization(messages, modelVisible?)` and shared `utf8Slice` in `packages/contracts/src/token-optimization.ts` (re-exported via `@cosmew/core`, reused by `packages/core/src/context/builder.ts`), avoiding any `sdk -> core` dependency edge in [dependency-rules.md](../architecture/dependency-rules.md):
  - **Gross savings:** Sum token/byte reductions across file-change receipts, subagent `Activity:` stripping/truncation, `<task-notification>` compacting, clean `exec_command`/`write_stdin` header compaction (`historyCompactionSavedTokens`), read elision (`readElisionSavedTokens` including `[unchanged] This call returned...`), output folding (`[Folding: `, `[… folded N rendered bytes` and `foldCommandOutput()` `[… folded N routine/repeated/middle lines …]` -> `outputFoldingSavedTokens`), pruned outputs (`prunedSavedTokens` via diff or durable `~<N> tokens` parsing), and context truncation (`truncationSavedTokens`).
  - **Refetch backfire signals:**
    - `archiveRetrievals` / `archiveRetrievedTokens`: successful `tool_output` calls (`{..."output_id":...}`) excluding search misses (`found: false`).
    - `rereadsAfterCompaction` / `rereadTokens`: sequential scan pairing `assistant.toolCalls` with `tool` results by `toolCallId`, tracking segment-normalized relative paths (`normalizeAuditPath`), `writeEpochs` across `FILE_CHANGE_TOOLS` (including `PARTIAL_APPLY`) and `lsp_rename`, and per-epoch lost-context reads (elided, pruned, truncated, folded, or line/byte clipped; unclipped `[tool_output output_id=...]` pointers do not flag lost context). Excludes `cursor`, horizontal `column > 1` paging, negative-offset tail fallback collisions, and mutations/forward paging in new epochs.
  - **Net savings & verdict:**
    - `refetchTokens = archiveRetrievedTokens + rereadTokens`
    - `netSavedTokens = grossSavedTokens - refetchTokens`
    - `idle`: zero optimization activity and zero refetch.
    - `over-optimized`: `(refetches >= 2 && refetchTokens > 0 && (netSavedTokens < 0 || (grossSavedTokens > 0 && refetchTokens >= Math.ceil(grossSavedTokens * 0.6))))` OR `(rereadsAfterCompaction >= 2 && (grossSavedTokens === 0 || refetchTokens >= Math.ceil(grossSavedTokens * 0.5)))`. A single legitimate `tool_output` or `read` never triggers `over-optimized`.
    - `watch`: not `over-optimized`, and `(refetches >= 2)` OR `(refetchTokens > 0 && netSavedTokens < 0)` OR `(refetches >= 1 && grossSavedTokens > 0 && refetchTokens >= Math.ceil(grossSavedTokens * 0.25))` OR `(rereadsAfterCompaction >= 1)`.
    - `healthy`: all remaining active optimization sessions.

### 4. Runtime Telemetry, SDK, `/context`, `cosmew context`, and `/doctor` Surfacing

- **`packages/core` (`turn-types.ts`, `turn.ts`, `engine.ts`):** `TurnRun.prepare()` computes `auditTokenOptimization(source, history)` against the live model-visible projection (capturing `ReadVisibility` elision, `pruneOldToolOutputs`, `truncateToolResults`, and history compaction) and stores it on `ActiveTurn.tokenOptimization`. `Conversation.previewContext()` returns this live audit when active, or reuses `lastTokenAudit` / `this.readVisibility.project(history, 0).messages` when idle (cleared on compaction, refreshed on turn settle/durable refresh).
- **`packages/sdk/src/client.ts`:** `FutrynClient.context()` prefers `preview?.tokenOptimization` from `Conversation.previewContext()` and falls back to `WeakMap`-cached `auditTokenOptimization(history)` when disconnected/unavailable. `FutrynClient.diagnose()` appends a sanitized `Token optimization: ...` line when `verdict !== 'idle'` (with `reasons` when `verdict !== 'healthy'`).
- **`apps/tui`:** `reportRows` (`/context` summary, `cosmew context` / details `TOKEN OPTIMIZATION REVIEW` section), `contextBlock`, `contextText`, and `ContextBlockView` consume `context.tokenOptimization?.verdict` safely; idle sessions omit `Optimization:` lines so empty-session snapshots remain untouched.

## Consequences

- Every model request saves >`2,330` static wire bytes (~`13.9%` reduction on the 23-tool prompt surface, `2,545` bytes on the 25-tool surface) plus per-command lifecycle header savings in multi-round histories while preserving 100% of safety constraints, permission boundaries, continuation ledger integrity, and KV-cache prefix hits.
- Users and automated checks can immediately detect when pruning, folding, or read elision triggers excessive archive fetches or rereads (`watch` / `over-optimized`) via `/context`, `cosmew context`, and `/doctor`.
