# ADR 0165: Complete Hook Handlers (HTTP, Prompt, Agent) and Remaining Lifecycle Events (19 Events)

- **Status**: Accepted
- **Date**: 2026-12-04
- **Contract version**: `1.106` (additive over `1.105`)
- **New package dependency edges**: `0` ([dependency-rules.md](../architecture/dependency-rules.md))
- **Upstream reference**: Claude Code Hooks Reference (`https://code.claude.com/docs/en/hooks`, checked 2026-12-04)

## Context

[ADR 0164](0164-full-lifecycle-hooks-parity.md) expanded Cosmew's hook system from 5 to 13 lifecycle events and added `mcp_tool`, `async`, `onFailure`, and `updatedInput`. However, compared to the full Claude Code hooks specification, Cosmew still lacked:

1. Three handler types: `type: "http"` (POST JSON webhook), `type: "prompt"` (single-turn LLM `{ok, reason}` gate), and `type: "agent"` (bounded read-only subagent verification returning `{ok, reason}`).
2. Six lifecycle events: `PostToolUseFailure`, `PermissionRequest`, `Notification`, `ConfigChange`, `WorktreeCreate`, and `WorktreeRemove`.

## Decisions

### 1. Five Hook Handler Types (`@cosmew/contracts`, `@cosmew/tools`, `apps/cli`)

- **`type: "command"`**: Existing shell command execution (respects OS sandbox, `async`, `${PLUGIN_ROOT}`, `${PLUGIN_DATA}`).
- **`type: "mcp_tool"`**: Existing user MCP tool invocation via `HookMcpPort`.
- **`type: "http"`**:
  - Sends a bounded `POST` (`Content-Type: application/json`) webhook payload directly via pinned DNS lookup (`node:http`/`node:https`, re-using `isPublicAddress` / `isPublicNat64Synthesized` from `web-fetch`).
  - **Transport & SSRF invariants**: Rejects embedded URL credentials and control chars; allows plain `http://` **only** for explicit loopback (`localhost`, `127.0.0.1`, `::1`); requires `https://` for external hosts; resolves DNS once, rejects private/link-local/metadata/NAT64-private answers, pins the socket lookup to the validated IP, and refuses `3xx` redirects.
  - **Sandbox network alignment**: When `sandbox.enabled` is true, non-loopback HTTP hooks require the host to match `sandbox.network.allowedDomains` via `domainAllowed`.
  - **Env var allowlist**: Header `$VAR` / `${VAR}` interpolation only resolves variables explicitly named in `allowedEnvVars`; unlisted variables expand to empty strings and never expose host secrets implicitly.
  - Supports `async: true` (bounded background execution) and `onFailure: 'continue' | 'block'`.
- **`type: "prompt"`**:
  - Single-turn structured evaluation via injected `HookPromptPort` (`ProviderHookPromptEvaluator`, `tools: []`, `maxOutputTokens: 512`, `timeout` `1..60`s defaulting to `30`s), interpolating `$ARGUMENTS` with the redacted event JSON.
  - Returns `{"ok": boolean, "reason"?: string}` (parsed deterministically, usage recorded on the session).
- **`type: "agent"`**:
  - Bounded read-only diagnostic subagent via injected `HookAgentPort` (`SubagentHookAgentEvaluator`, fixed `explore` profile, `analysisOnly: true`, `hooks: undefined`, `timeout` `1..120`s defaulting to `60`s), interpolating `$ARGUMENTS`.
  - **Recursion prevention**: Forbidden at parse time on `SessionEnd`, `Interrupt`, `PreModelRequest`, and `PostModelRequest`; `ProviderHookPromptEvaluator` calls `ModelPort.generate` directly outside `TurnRunner`; `SubagentHookAgentEvaluator` runs with `hooks: undefined`; and `HookExecutor` enforces an `evalDepth` re-entrancy guard.

### 2. Expanded Lifecycle Event Surface (19 Events)

- Added `PostToolUseFailure`, `PermissionRequest`, `Notification`, `ConfigChange`, `WorktreeCreate`, and `WorktreeRemove` to `HOOK_EVENTS`.
- Extended `HOOK_EVENTS_WITH_MATCHERS` and `matchesHookEventMatcher`:
  - `PostToolUseFailure` & `PermissionRequest` match `toolName` with Claude Code aliases (`Bash`, `Edit`, `Write`, etc.).
  - `Notification` matches `notification_type` (`permission_prompt | idle_prompt | turn_completed | turn_failed`).
  - `ConfigChange` matches config `source` (`user_settings | project_settings | local_settings | plugin_settings`).
- Updated `HOOK_UNBLOCKABLE_EVENTS` to include `PostToolUseFailure`, `Notification`, and `WorktreeRemove` alongside `SessionEnd`, `Interrupt`, and `PostModelRequest`.

### 3. Security & Architecture Invariants Preserved (`AGENTS.md`)

- **Zero Permission Escalation on `PermissionRequest`**: `ToolOrchestrator` routes all approval prompts through `PermissionRequest` first so hooks can auto-deny (`decision: "block"` or `hookSpecificOutput.decision.behavior: "deny"` -> `HOOK_BLOCKED`), or attach `additionalContext`. Unlike upstream Claude Code's optional auto-approve behavior, Cosmew **never** allows a hook (`PreToolUse` or `PermissionRequest`) to bypass user confirmation, policy rules, or session grants.
- **Repository & Plugin SHA-256 Trust Gate**: `describeHookFlags()`, `describeLoosening()`, and `parsePluginDirectory()` surface handler types (`http`, `prompt`, `agent`), `allowedEnvVars`, target URLs/prompts, and optional `model` overrides before trust approval; repository and plugin edits invalidate trust immediately.
- **Worktree Isolation**: `WorktreeCreate` may block isolated subagent worktree provisioning (`status: 'denied', code: 'HOOK_BLOCKED'`), while `WorktreeRemove` runs non-blocking when an unchanged isolated worktree is cleaned up. Host-managed `GitWorktrees` paths cannot be redirected by untrusted output.
- **Zero New Package Edges**: `@cosmew/tools` consumes `HookPromptPort` and `HookAgentPort` from `@cosmew/contracts`; concrete implementations live in `apps/cli/src/bootstrap/hook-evaluators.ts` and are wired in `apps/cli/src/bootstrap/startup.ts`.

## Consequences

- `CONTRACT_VERSION` advances from `'1.105'` to `'1.106'` (`'1.105'` retained in `HeadlessEvent`).
- `/hooks` TUI dialog (`HooksDialog`) displays `http`, `prompt`, `agent`, `mcp`, `async`, and `fail-closed` handler tags while preserving snapshot output for existing `command` and `mcp_tool` views.
