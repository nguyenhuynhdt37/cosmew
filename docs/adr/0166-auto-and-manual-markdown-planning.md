# ADR 0166: Auto & Manual Markdown Planning (`enter_plan_mode`, `write_plan`, Unified `/plan`, `/plan open`)

- **Status**: Accepted
- **Date**: 2026-12-04
- **Contract version**: `1.107` (additive over `1.106`)
- **New package dependency edges**: `0` ([dependency-rules.md](../architecture/dependency-rules.md))

## Context

Cosmew previously split manual planning across two inconsistent paths:

1. `Shift+Tab` / `--permission-mode plan` set `permissionMode === 'plan'`, which exposed `exit_plan_mode` ([ADR 0071](0071-plan-approval.md)), saved `<stateDir>/plans/<id>-<rev>.md`, and opened `PlanApprovalDialog` (`Ctrl+G` external editor). However, it did not set `mode() === 'plan'`, so it did not receive the planning system prompt instructions in `apps/cli/src/bootstrap/startup.ts`.
2. `/plan` in the TUI set `mode() === 'plan'` without switching `permissionMode` to `'plan'`, so `canProposePlan()` stayed `false`, `exit_plan_mode` was omitted, no `.md` plan file was created, and no approval dialog opened.
3. Furthermore, Cosmew lacked proactive planning (`enter_plan_mode` for complex multi-file tasks), mid-investigation Markdown drafting (`write_plan`), human-readable plan file slugs, compaction preservation of the Markdown plan, and `/plan open` / `/plan show`.

## Decisions

### 1. Unified Plan State & Permissions (`@cosmew/sdk`, `apps/cli`)

- `FutrynClient.canProposePlan()` is now unified for both `(permissionModeValue === 'plan' || currentMode === 'plan') && currentMode !== 'review' && toolsEnabled()`.
- `startup.ts` emits the unified `PLAN` `modeInstructions` whenever either `client?.mode() === 'plan'` or `(client?.permissionMode() === 'plan' && client?.mode() !== 'review')`, without altering `analysisOnly` (preserving known-safe read-only shell behavior from ADR 0061 / ADR 0162 when entered via `permissionMode === 'plan'`).
- Approving a plan persists `chat` mode in session settings (`rememberSessionMode(record.sessionId, 'chat')`).

### 2. Proactive Planning & Incremental Markdown Drafting (`@cosmew/tools`, `@cosmew/core`)

- Added `enter_plan_mode({reason?, title?})` (`agent.state`):
  - Exposed **only** in interactive root sessions while `currentMode === 'chat'` and `permissionModeValue !== 'plan'` (`canEnterPlanMode()`).
  - Never offered in headless `cosmew exec` (`userInputAvailable === false`) or in subagents (`profiles.ts` hard deny + `agentState` omission).
  - Calling `enter_plan_mode` mid-turn invokes `setPermissionMode('plan')` (revoking pending approvals and session grants), sets `mode` to `'plan'`, and notifies `liveToolOffer` so the next round replaces `enter_plan_mode` and write tools with `write_plan` and `exit_plan_mode`.
- Added `write_plan({plan, title?})` (`agent.state`):
  - Saves/updates a durable `draft` Markdown artifact inside `<stateDir>/plans/` via `SqliteConversations.savePlanProposal` (same `0700` dir, `0600` file, `O_NOFOLLOW`, `uid`, `fsync` and `redact` invariants from ADR 0071, now with optional slugified stem `<slug>-<shortId>-<rev>.md`).
  - `exit_plan_mode` accepts an optional `plan` and `title` so the model may either pass the Markdown plan directly or omit `plan` to submit the latest `write_plan` draft.
- Updated `explorationGuidance` in `packages/core/src/agent/guidance.ts` (under the 4,800-byte prompt budget) so small tasks code directly while complex multi-file or architectural tasks call `enter_plan_mode` first; added `'enter_plan_mode'` and `'write_plan'` to `PROTECTED_PRUNE_TOOLS`.
- Extended `assembleHandoff` in `packages/core/src/context/model-compaction.ts` to preserve approved or draft Markdown plan records across compaction.

### 3. Manual `/plan open` and `/plan show` (`apps/tui`, `@cosmew/sdk`)

- `routeCommand` handles single-token subcommands `/plan open` (`/plan edit`) via `editPlanFile` (`$VISUAL` / `$EDITOR`) and `/plan show` (`/plan status`, `/plan path`), while keeping multi-word requests (e.g. `/plan open modal on click`) routed as planning prompts.
- User-edited drafts (`source: 'user'`, `status: 'draft'`) saved via `savePlanDraft` are injected into root `contextNotes` during `chat` mode so the user can author or refine `.md` plans directly before running implementation.
- Remote IPC surface (`surface.ts`, `remote/client.ts`) classifies `canEnterPlanMode`, `enterPlanMode`, and `savePlanDraft` without incrementing `REMOTE_IPC_PROTOCOL_VERSION`.

## Consequences

- `CONTRACT_VERSION` advances from `'1.106'` to `'1.107'` (`'1.106'` retained in `HeadlessEvent`).
- `planProposalSchema` adds `'draft'` status plus optional `title` and `source` (`'agent' | 'user'`).
- Existing `plan-approval.test.ts` file path format (`<uuid>-<rev>.md` when `title` is omitted), `tui-modes.test.ts`, and `permission-modes.test.ts` remain backwards-compatible.
