# ADR 0164: Full Lifecycle Hooks Parity (13 Events, Async, MCP Hooks, and Safe Input Mutation)

- **Status**: Accepted
- **Date**: 2026-12-04
- **Contract version**: `1.105` (additive over `1.104`)
- **New package dependency edges**: `0` ([dependency-rules.md](../architecture/dependency-rules.md))

## Context

Cosmew previously implemented 5 synchronous command hook events (`PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `Stop`, `SessionStart`) in [ADR 0120](0120-executable-hooks-and-prompt-caching.md) and plugin-bundled `hooks/hooks.json` in [ADR 0125](0125-plugin-host-and-in-session-automation.md). Compared against Codex CLI (`openai/codex`), Cosmew lacked lifecycle coverage around session teardown, context compaction, subagent execution, user interrupts, model sampling telemetry, asynchronous hooks, MCP tool hooks, opt-in fail-closed error handling, `PostToolUse` feedback handling, and `PreToolUse` input rewriting.

## Decisions

### 1. Expanded Lifecycle Event Surface (`HOOK_EVENTS`)
- Extended `HOOK_EVENTS` from 5 to **13 events**:
  - Existing (enriched): `SessionStart` (with `source` matcher `startup|resume|clear|compact|fork` and blocking), `UserPromptSubmit`, `PreToolUse` (with `updatedInput`), `PostToolUse` (with `block` feedback), `Stop` (with `lastAssistantMessage`).
  - Added: `SessionEnd` (`reason`: `exit|clear|close|other`), `PreCompact` & `PostCompact` (`trigger`: `manual|auto`), `SubagentStart` & `SubagentStop` (`matcher`: `agentType`), `Interrupt`, `PreModelRequest`, and `PostModelRequest`.
- Added `HOOK_EVENTS_WITH_MATCHERS` and unified matcher evaluation via `matchesHookEventMatcher` in `@cosmew/security`.

### 2. Handler Capabilities & Validation (`@cosmew/contracts`, `@cosmew/security`, `@cosmew/workspace`)
- Shared `parseHookHandlerDefinition` validates both `settings.json` and plugin `hooks/hooks.json`:
  - `type: "command"`: adds `commandWindows`, `async` (background execution, max `8` concurrent, auto-aborted on `plan` mode or `shutdown()`), `statusMessage`, `onFailure` (`'continue' | 'block'`), and `additionalContextLimit`.
  - `type: "mcp_tool"`: invokes trusted user/plugin MCP tools via `HookMcpPort` without adding a dependency edge from `@cosmew/tools` to `@cosmew/mcp`. Forbidden on `SessionEnd` and `Interrupt`; enforces `mcpCallDepth` recursion guard and `permissions.deny` rules.
  - Invalid combinations (`async: true` with `onFailure: 'block'`, `async: true` on `mcp_tool`, or `onFailure: 'block'` on `SessionEnd`/`Interrupt`/`PostModelRequest`) are rejected with diagnostics at parse time.
  - `SessionEnd` and `Interrupt` timeouts are bounded to `1..5` seconds (default `3`s).
- Plugin hooks additionally receive `PLUGIN_ROOT`/`CLAUDE_PLUGIN_ROOT`/`COSMEW_PLUGIN_ROOT` and `PLUGIN_DATA`/`CLAUDE_PLUGIN_DATA`/`COSMEW_PLUGIN_DATA` (`<stateDirectory>/plugin-data/<pluginId>`), while `describeLoosening()` and plugin grant summaries expose all flags (`mcp_tool`, `async`, `onFailure: block`) before SHA-256 trust approval.

### 3. Security & Architecture Invariants Preserved
- **No permission grants**: hooks still never grant tool permissions (`allow` decisions are ignored).
- **`PreToolUse` `updatedInput` re-authorization**: when `PreToolUse` supplies `updatedInput`, `ToolOrchestrator` strips `test_auth`, re-runs `handler.prepare(updatedInput)` (including write-boundary, `.git`/`.cosmew`, LSP, and deferred resolution checks), and routes the newly prepared tool through the normal policy, approval, and revalidation pipeline.
- **Prompt cache preservation**: `PreModelRequest`/`PostModelRequest` observe attempts without mutating system instructions or the `stablePrefix` ([ADR 0155](0155-stable-prompt-prefix-and-context-safety.md)).
- **Read-only subagent containment**: read-only subagent profiles (`explore`, `plan`) omit child hook execution just as main `plan`/`review` sessions disable hooks.

## Consequences
- `CONTRACT_VERSION` advances from `'1.104'` to `'1.105'` (additive fields and ports only; `'1.104'` retained in `HeadlessEvent`).
- `apps/cli/src/bootstrap/startup.ts` wires `HookMcpPort`, subagent lifecycle hooks, `SessionStart` source tracking, `SessionEnd` on session close/exit, and `hookExecutor.shutdown()` before closing runtimes and MCP connections.
