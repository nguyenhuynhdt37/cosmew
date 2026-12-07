# Agent events và commands

## Giao diện MCP Studio 4 tab theo phong cách GUI (contract 1.110)

[ADR 0175](../adr/0175-mcp-studio-gui-ux.md) làm lại luồng UX/UI của `/mcp` thành cửa sổ **MCP Studio** độc lập với 4 tab (`Installed`, `Browse`, `Add`, `Import`), hỗ trợ click chuột và `Tab`/`Shift+Tab`, bố cục Master-Detail 2 cột (`width >= 84`), kho `Browse` kèm tìm kiếm trực tiếp và `Playwright` `suggestedSnippet` qua `McpCatalogRecipe`, bảo toàn tham chiếu bí mật preview khi đổi tên qua `McpManagementAction` `add.previewOriginName`, và luồng `AuthWizard` hợp nhất Browser OAuth với nhập API Key/Token. `CONTRACT_VERSION` nâng lên `'1.110'` (`'1.109'` giữ trong `HeadlessEvent`).

## Tinh gọn chế độ kiểm chứng về `off` | `strict` (contract 1.109)

[ADR 0174](../adr/0174-streamline-verification-modes.md) loại bỏ hai chế độ `light` và `adaptive` khỏi luồng sản phẩm, chỉ giữ `off` (mặc định) và `strict`. Cấu hình cũ lưu `light`/`adaptive` được chuẩn hóa êm về `off` qua `normalizeVerificationMode()`, còn lịch sử SQLite journal chứa verdict `light`/`adaptive` vẫn giải mã và khôi phục bình thường. CLI `--verify light|adaptive` trả mã thoát `64`, TUI/REPL `/verify light|adaptive` báo đã ngừng hỗ trợ. `ToolPort.verificationQa`, `VerificationDispatch.runQa`, `VerificationReviewerPort`, `VerificationReviewRequest` cùng mã chết QA/adaptive được gỡ bỏ. `CONTRACT_VERSION` nâng lên `'1.109'` (`'1.108'` giữ trong `HeadlessEvent`).

## Universal Multi-Harness Plugins & Remote Marketplaces (contract 1.108)

[ADR 0167](../adr/0167-universal-plugin-format-and-remote-marketplace.md) adds native support for Claude Code (`.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`), OpenAI Codex CLI (`.codex-plugin/plugin.json`, `plugin.toml`, `.codex/mcp.json`, `.agents/plugins/marketplace.json`, `${CODEX_PLUGIN_ROOT}` / `${CODEX_PLUGIN_DATA}`), and DeepSeek Harness (`dsh` event aliases & shorthand hook entries), standalone `hooks.json` (with repository `.cosmew/hooks.json` SHA-256 trust gating), linear-time `O(n)` anchored regex matchers (`^Bash$`, `^(Bash|Edit)$`), hardened HTTPS Git cloning with pinned 40-hex `sha` checkout, `2048`-entry / `4 MiB` marketplace catalogs, the 20th hook event `PostToolBatch` (`PostToolExecutionBatch`), enriched `HooksSnapshot` (`installedCounts`, `untrustedRepoCount`, `untrustedPluginCount`, `diagnostics`), `cosmew plugin marketplace`, `/plugin marketplace`, TUI catalog browser/20-event `/hooks` view, and `plugin update` with automatic `'trust-changed'` revocation when content SHA-256 changes. `CONTRACT_VERSION` advances to `'1.108'` (`'1.107'` retained in `HeadlessEvent`).

## Complete Hook Handlers & Lifecycle Events (contract 1.106)

[ADR 0165](../adr/0165-complete-hook-handlers-and-events.md) expands Cosmew's hook system from 2 handler types / 13 events to all 5 handler types (`command`, `mcp_tool`, `http`, `prompt`, `agent`) and 19 lifecycle events (`PostToolUseFailure`, `PermissionRequest`, `Notification`, `ConfigChange`, `WorktreeCreate`, and `WorktreeRemove`). HTTP hooks enforce HTTPS (or explicit loopback HTTP), SSRF/DNS-pinning checks, `allowedEnvVars` scoping, and `sandbox.network.allowedDomains`; `PermissionRequest` hooks may deny or attach context but never auto-grant permissions. IPC v6, SQLite schemas, and existing `hook.ran` / `HeadlessEvent` shapes remain backward-compatible.

## Kiểm chứng cơ học và dữ liệu QA lịch sử (contract 1.103)

Cosmew gỡ QA subagent và reviewer tự động. `/verify` vẫn mở kiểm chứng host
và `/verify check` vẫn chạy phép kiểm cơ học. SDK từ chối đặt tùy chọn QA trên
host Cosmew. Dữ liệu QA lịch sử vẫn giải mã được. [ADR 0161](../adr/0161-retire-automated-verification-qa.md)

## Dọn terminal nền trong `cosmew exec` (contract 1.102)

`BackgroundTask.tty?: true` đánh dấu shell chạy trong PTY. SDK, snapshot IPC và
lịch sử SQLite giữ trường này khi có. `stopBackgroundTask(id, {notifyParent: false})`
vẫn lưu snapshot và phát `task.finished` khi shell được dừng, với `delivery` bỏ
trống và không thêm thông báo vào inbox của phiên cha. `cosmew exec` dùng tùy
chọn này khi inbox trống và chỉ còn terminal đang chạy. Phiên bản IPC, envelope
JSONL, schema SQLite và cách dừng mặc định của TUI giữ nguyên. [ADR 0088](../adr/0088-background-task-display.md)

## Read column continuation (contract 1.101)

The `read` schema adds an optional `column` for paging within one line of a plain-text file.
Line offsets and event payloads keep their existing shapes. See the
[tool contract](tools-and-permissions.md) and [ADR 0160](../adr/0160-read-column-continuation.md).

## Explicit Interactive QA budgets (contract 1.100)

Explicit Interactive QA uses configured verification and remaining turn limits.
`VerificationReviewRequest.contextWindowTokens` carries the per-request model
context limit independently from the total QA token budget. Progress uses
`qaActivity.maxSteps: 0` when no step limit applies. IPC and JSONL envelope
versions stay unchanged. [ADR 0147](../adr/0147-host-verification.md)

## Live cache diagnostics (contract 1.99)

`Conversation.cacheTelemetry()` returns the latest 256 completed main model requests for the live
conversation. It reports common-prefix length and invalidation reason alongside provider usage.
The ratio uses the previous request as the baseline. Compaction summaries are excluded. The
provider request, `requestContext`, turn receipts, event payloads, JSONL envelopes, and durable
storage keep their existing shapes. [ADR 0154](../adr/0154-cache-telemetry-and-instruction-reads.md)

## Autonomous Goal Mode (contract 1.86)

`client.observeGoal(listener)` emits `GoalEvent` objects with a `goal: GoalView` and
optional `turn` and `message`. Event types are `goal.started`, `goal.turn.started`,
`goal.evaluated`, `goal.paused`, `goal.resumed`, `goal.completed` and `goal.stopped`.
`cosmew exec --goal <objective> --json` emits these as `HeadlessEvent` payloads
`{type: 'goal', event}` with JSONL envelope 1.90 when host verification is Off and 1.98 when enabled. It exits with code 4 when
the goal is `blocked` or `budget_limited`. [ADR 0149](../adr/0149-autonomous-goal-mode.md)

## Host verification (contract 1.98)

[ADR 0147](../adr/0147-host-verification.md) adds user-only verification settings, with modes
`off`, `light`, `strict` and `adaptive`. Off is the default. The budget can lower the corrective-turn limits
with `maxSteps`, `maxToolCalls`, `maxTokens`, `maxDurationMs` and `maxCostUSD`. Adaptive uses risk to
select concrete requirements for deeper verification. The independent reviewer defaults to disabled. SDK
`verification()` returns `{mode, settingsMode, verdict}`, and
`setVerificationMode(mode, scope = 'session')` changes just the session or persists the selected mode and active options with
`scope: 'user'`. The current turn captures its mode at start.

`verification.started`, `verification.updated` and `verification.completed` carry `{verdict}` in the SDK stream
and execution journal. An update with `continuing: true` marks the preceding answer provisional without
discarding streamed text. The verdict identifies the turn, mode, tracked-write generation, per-criterion
provenance/status/reason/evidence IDs, aggregate status, required/passed counts, stop reason and corrective
budget limits/usage. A separate host status line uses `textDelta.source: 'host-verification'`.
The journal retains verdicts across resume and context compaction. Off adds none of these events or fields.

`cosmew exec --verify <mode> --json` maps SDK verification events to `{type: 'verification', phase, verdict}`
with optional `continuing: true` on an update. A completed Strict run with unmet required criteria emits
`turn.completed` and exits 3. Provider billing failure also uses 3 and emits `turn.failed`. Off retains JSONL
envelope version 1.85 (1.90 for goal runs). Enabled runs advertise 1.98. Adaptive also exits 3 when a concrete binding
criterion marked `requiresFreshEvidence` remains unmet.

Contract 1.87 adds optional runtime targets to criteria and `evidence.probe` to verdicts. The tagged
probe carries a target identity, a typed observation, assertions for HTTP/terminal, a SHA-256 digest
and a bounded excerpt. Evidence retains its tracked-write generation and freshness. Trusted
`tool.result.verification.probe` supplies observations to the ledger. Journal formats from 1.86
remain readable because the new fields are optional. These snapshot fields fit the existing IPC envelope. The current transport uses IPC v6.

Contract 1.88 adds optional `risk`, `riskReasons` and `probePriority` on Adaptive verdicts and criteria.
Criteria can record compound command groups and requested write paths. Oracle status
`authorized_edit` records an explicit path edit. Same-generation conflicting results can mark
the criterion and evidence `flaky`. A bounded advisory `reviewer` finding can cite evidence IDs and
carry a `disagreement` flag with a host explanation. Its request and usage count toward the existing
verification budget. Older verdicts remain readable and the SQLite schema stays unchanged.

Contract 1.89 accepts backslashes in validated relative oracle paths submitted to `verification_plan`.
Oracle identities use workspace-relative forward slashes. Earlier paths and verdicts remain readable.
The event payloads, IPC version and SQLite schema stay unchanged. [ADR 0147](../adr/0147-host-verification.md)

Contract 1.90 adds optional `verdict.workspaceDigest` and `verdict.workspaceCoverage` with values `complete`, `partial`, `truncated`
and `unavailable`. The host attaches an optional `verification.workspace` checkpoint to completed shell
tool results. A changed fingerprint sets `verification.unscopedChange: true` and can supply redacted
`verification.changedPaths`. The journal also records
`verification.workspace {observation: {workspace, unscopedChange?, changedPaths?}}` outside tool receipts.
The checkpoint contains coverage, an optional SHA-256 digest of the Git state and an optional
`pathsIncomplete: true` flag. The ledger advances the write generation at the observation's own sequence
when it records an unscoped change. The journal event is internal. The SDK and JSONL read coverage through
the existing verdict events. Older journals remain readable. The IPC envelope and SQLite schema stay unchanged. Off keeps its 1.85 envelope and creates no workspace observations. [ADR 0147](../adr/0147-host-verification.md)

Contract 1.91 adds an optional `ToolPort.verificationSurface()` profile. Enabled turns read a bounded
set of workspace manifests once per turn. The profile lists detected web, API, TUI, CLI, desktop and
mobile surfaces with untrusted signals and launch hints. Relevant hints appear in the runtime notice.
Prose and runtime requests can gain HTTP or terminal probes when the host supports them. A plain
mechanical test request with no background task gains zero probe schemas or hint tokens.

Command observations can include `stdoutExcerpt`, `stderrExcerpt`, `runtimeErrors`, `changedPaths`
and `orphanWarning`. Strict CLI evidence can fail on an unhandled runtime error even when the
command exits zero. HTTP observations can include `authKind` and `serverLogs`, and targets may carry a
`testAuthDigest`. The loopback probe accepts bounded custom headers and synthetic `test_auth` values.
It keeps test credentials out of permission previews and probe evidence and correlates redacted server
logs on HTTP errors, assertion failures and request errors. Off retains envelope 1.85 and adds no
verification prompts, events, fingerprints or tools. The IPC envelope and SQLite schema stay unchanged.
[ADR 0147](../adr/0147-host-verification.md)

Contract 1.92 extends `verify_terminal` with up to 32 steps, including approved SGR mouse input
and `waitStable`. A stability wait requires fresh PTY bytes after the last input or resize and a
quiet interval with no screen or cursor changes. The Windows runtime uses native ConPTY when available. Screen assertions now cover cursor column,
regular expressions over bounded redacted screen text, highlighted text, and redraw bursts.
`no_flicker` defaults to zero bursts. A burst starts when six full redraws occur within 100 ms.
Terminal observations can include `cursorCol`, `highlighted`, `renderHealth`, and a redacted
`timeline` retaining the last 16 frames. Timeline entries use zero-based step indexes and record
before and after text for changed rows. These fields are optional in persisted evidence from
earlier contracts. Off retains its 1.85 envelope. [ADR 0147](../adr/0147-host-verification.md)

Contract 1.93 recognizes browser `navigate`, `interact`, `snapshot`, `telemetry`, and `screenshot`
actions. Browser probes can carry a redacted `actionTrail` of up to 16 actions, `consoleErrors`,
`pageErrors`, `failedRequests`, `layoutIssues`, `serverLogs`, and `visual` evidence. The host ties
observations to a browser server connection, session, navigation and workspace generation.
Same-origin route changes can confirm the destination of a form or SPA workflow. Fresh,
provenance-bound browser errors, server or network failures, and visual failures can fail a
criterion even when a snapshot shows its expected text. Browser log correlation requires an owned
running verification task associated with the affected loopback origin.
Earlier browser probes remain readable. Off retains its 1.85 envelope, and the IPC envelope and SQLite schema stay unchanged. Tier 1 stores host visual facts.
Tier 2 uses attested screenshot attachments in a vision-capable QA review. [ADR 0147](../adr/0147-host-verification.md)

Contract 1.94 adds `desktop` and `mobile` criteria and MCP UI probes. The optional ToolPort discovery
methods list user-configured adapters with at least one available observer. Focus, interaction,
snapshot, screenshot and log evidence is bound to the server connection, Cosmew session, target
and tracked-write generation. Target metadata comes from explicit report headers or structured
MCP metadata. Snapshot text can establish visible content. Screenshot attachments can record
blank-screen and pixel-diff facts, and crash logs and runtime errors can defeat matching snapshots.
Missing adapters produce a blocked verdict with `/mcp` guidance. Off keeps JSONL 1.85 and emits no
UI verification evidence. The IPC envelope and SQLite schema stay unchanged.
[ADR 0147](../adr/0147-host-verification.md)

Contract 1.95 adds optional `verification.maxCorrectionRounds` (0–3, default 2) and
`verification.exploratory` (default off). Corrective rounds and review share the existing
25% reserve and the remaining turn budget. An identical gap ends correction with
`repeated_failure`, a flaky required check ends it with `flaky`, and reaching the reserve or
round cap ends it with `budget`. Earlier verdicts may still use `round_limit`.

Enabled verdicts may include `correctionRounds`, which counts corrective rounds started, and
`diagnostic`, which includes observed symptoms, reproduction steps, redacted evidence snippets
with optional evidence IDs, and workspace-relative candidate modules from stack frames and recent
writes. Candidates are investigation leads. `diagnostic.regressedCriteria` identifies criteria
that passed earlier in the turn and now fail or have stale evidence. `/verify` shows a bounded
selection of diagnostics. The reviewer can receive the exploratory setting, the product surface,
tracked changed paths and evidence IDs from its packet. A host with an exploratory implementation
can return an advisory `exploratory` summary with scenario counts and evidence IDs. Host criteria
still determine the verification status.
[ADR 0147](../adr/0147-host-verification.md)

Contract 1.96 reports the freshness of a recovered verdict as `pending`, `current`,
`changed`, or `unavailable`. Resume is synchronous. The host checks the saved workspace
fingerprint in the background. Runtime observations of a prior host process or server
require a fresh check. An enabled headless resume with a verdict emits
`{type: 'verification', phase: 'restored', verdict, freshness}` before the next turn.
Plain output reports the recovered state on stderr. If headless drains multiple turns, the
stderr verdict and verification exit code use the first verdict that failed the gate.

`VerificationSnapshot` can include `freshness`, `resumedFromMode`, session `options` and
up to eight `rounds` for the current or recovered turn. `SessionSummary.verification`
provides mode, status, passed and required counts, and stop reason when a verdict exists.
`projectVerificationCheckStatus` and `formatResumeVerificationNotice` share the same
state across clients. Session mode overrides survive a restart and carry to forks.
`checkVerificationFreshness`, `recheckVerification(criterionId?)` and
`setVerificationOptions` use the existing IPC call mechanism on v6 hosts. A mechanical recheck
uses ToolDispatcher authorization and spends zero provider tokens. Its optional `recheck` result reports the number of commands
run and a reason when an eligible command was skipped. The refreshed verdict and fingerprint are
persisted in the SQLite journal. Clients project Verified, Unmet, Needs recheck and Unchecked,
with a transient Checking state while inspection runs.
Off runs retain the 1.85 JSONL envelope. Off sessions without a historical verdict perform no
verification freshness work. [ADR 0147](../adr/0147-host-verification.md)

Contract 1.97 adds the optional session settings `qaSubagent` (`off`, `readonly`, or
`interactive`), `qaBlocking`, `qaModel` ({`accountId?`, `modelId`}), and
`isolateProbesToQa`. The existing `setVerificationOptions` RPC accepts these settings.
Sending `qaModel: null` over JSON IPC clears the session model override.
Without an explicit QA mode, `exploratory: true` continues to run the legacy advisory review.
An explicitly enabled QA mode defaults to blocking findings. Interactive QA isolates runtime
probes by default. Readonly QA keeps runtime probes on the main agent by default.

Verdicts may carry `exploratory.mode`, `exploratory.blocking` and up to eight
`exploratory.findings`. Each finding has a scenario, symptom and severity, with
optional evidence ID, workspace-relative file, line and candidate module. The host
accepts a blocking failure only in its tracked-write generation, supported by a file and
line from a verified read or a fresh successful evidence ID. It can reopen correction
even when every binding criterion passed. An identical gap terminates as `repeated_failure`. Headless runs
with an unresolved blocking QA failure exit 3.

Live `verification.updated` events may carry `verdict.qaActivity` with `phase`,
`step`, `maxSteps` and optional `tool` and `detail`. These transient events have
no `continuing` marker and are excluded from the execution journal. Authorized,
typed runtime probe receipts can satisfy isolated runtime criteria. The private journal
records these as `verification.qaProbe` with `callId` and `probe`. The bounded,
policy-filtered Git excerpt and screenshot attachments remain in the QA request
context. The transport uses IPC v6 and the SQLite schema stays unchanged.
The verification Off JSONL envelope remains 1.85.
[ADR 0147](../adr/0147-host-verification.md)

Contract 1.98 adds optional `qaBrowser` settings to the verification snapshot and QA review request.
Interactive QA receives configured browser targets and bounded loopback URLs from running workspace-owned
tasks. Adapter selection limits browser tool descriptors while the ToolDispatcher continues to authorize
each probe. Verification snapshots use the existing IPC v6 envelope.

Whole-message continuation nudges such as `continue` and `tiếp` add no binding criterion. A prose-only
criterion can pass when a successful QA review cites a host-attested runtime probe from the current
tracked-write generation after the criterion was accepted. A later write requires fresh evidence, even if
QA cites the earlier digest again. Mechanical requirements still need their matching observations.

The TUI renders a sourced host verification warning once while retaining it in transcript text.
[ADR 0147](../adr/0147-host-verification.md)

Phase 9 exposes `verify_qa` to eligible Adaptive and Strict turns. It returns a redacted QA report
as a tool result and uses the existing `verification.updated` and `verification.qaProbe` events for
progress and evidence. The stop hook reuses same-generation findings and still blocks on unresolved
defects. Further writes require fresh evidence. This behavior uses the existing contract 1.98 event
shapes and envelopes. [ADR 0147](../adr/0147-host-verification.md)

Phase 10 makes `/verify rerun [criterion]` available in enabled modes after a pass, an incomplete
QA run, or before the first verdict. Reruns and proactive QA can recover scope from prior session
writes or the policy-filtered uncommitted Git diff. Findings and transport failures can prompt one
tool-free reply in the user's language via the existing `verification.updated` event with
`continuing: true`. The saved verdict completes the turn if that request fails or exceeds its budget.
[ADR 0147](../adr/0147-host-verification.md)

### Live-run verification fixes from `18fc6221`

Edit clauses accept bounded outcome qualifiers such as `cho đúng`, `correctly`, and
`so the tests pass`. An ordinary requested source edit does not become an oracle.
Test, fixture, or runner dependencies and explicitly protected paths can be pinned.
A required test can record an authorized edit when its exact path is an explicit edit target.

Informational command clauses can require an exact read-only command such as `git status`,
`git log`, `git diff`, `git show`, `ls` or `cat`. A trusted receipt from the workspace root
after the last tracked write satisfies that check. The receipt includes the observed exit code.
Compound shell commands, redirection and write flags are outside this grammar.

Optional `probe.authorizationDenied` on trusted dispatcher receipts and verdict evidence records
a user decline, non-interactive decline, revoked approval, or policy denial. `probe.policyDenied`
carries the redacted matched rule when available. The matching criterion stays `blocked`
throughout the issuing turn, even if a later observation succeeds. A repeated probe returns
the earlier denial and `Do not retry or work around it` without prompting again. The host allows
at most one final model response with tools withheld. A later turn evaluates its own authorization.
Older journals remain readable.

The interactive `/verify` panel shows the verdict, criteria and drill-down evidence, and supports
switching mode for the session or in user settings. Freshness, diagnostics, round history, QA
progress and mechanical rechecks use the existing snapshot and RPCs. [ADR 0147](../adr/0147-host-verification.md)

## Earlier shared contracts

Shared contract **1.85** adds optional `ModelRequest.fastMode`, SDK status fields
`fastMode` and `fastModeSupported`, and the session setter `setFastMode(enabled)`.
Headless JSONL advertises 1.85 with the existing event payloads.
[ADR 0148](../adr/0148-session-fast-mode.md)

Shared contract **1.84** adds user-scoped learned lessons. SDK calls `lessons()`,
`disableLesson(id)`, `deleteLesson(id)` and `resetLesson(id)` expose host-owned lesson state.
`lesson.learned {id, kind, level, message}` reports transitions to `reminder` or `check`. The stream
can discard a premature response with `responseDiscarded {reason: 'lesson'}` and append a host
verification line as `textDelta {source: 'lesson-verification', text}`. Successful explicit undo and
user shell calls can return an optional `learnedLesson` event alongside their outcome.
The private journal records `lesson.completion` and `lesson.correction`. Optional
`ToolResult.lessonEvidence` contains bounded typed dispatcher receipts. Model-facing tool content
keeps its existing shape. [ADR 0146](../adr/0146-lessons-from-mistakes.md)

Previous shared contract **1.83** adds host continuation metadata. The local execution journal records
`requirement.superseded {id, byId}` after an explicit host action. `model.requested.integrity` optionally records
`{required, present, restored, missing}`. A local `context.integrity {counts}` records the same counters when
a request is refused for integrity. The counters contain no message, command, output, reference or fingerprint.
`ContextSnapshot.ledger` is optional and versioned independently of the v1 snapshot. Old snapshots restore
from durable history. `client.supersedeRequirement(id, byId)` operates on the idle active conversation.
The existing `CONTEXT_LIMIT` envelope reports an input that cannot fit. [ADR 0145](../adr/0145-continuation-ledger.md)

Previous shared contract **1.81** adds the user preference `autoFormat` (default true) and the optional native `CommandRuntime.runFilter` port used by the existing file-edit tools. [ADR 0143](../adr/0143-auto-format-edited-files.md)

Previous shared contract **1.80** adds the SDK commands for one-step undo and redo. [ADR 0141](../adr/0141-one-step-undo-redo.md).

Previous shared contract **1.79** adds MCP snippet parsing, user import discovery and secure environment and header management. [ADR 0139](../adr/0139-mcp-easy-setup-import-and-secure-env.md). Previous shared contract **1.78** adds `inspect_settings` and the `settings.read` capability for its permission prompts. [ADR 0138](../adr/0138-settings-inspection.md). Previous shared contract **1.77** (turn output-limit recovery and bounded shell evidence capture. [ADR 0137](../adr/0137-agent-turn-and-tool-reliability.md)). Previous shared contract: **1.76** (optional last-response context on turn receipts and session usage totals. [ADR 0136](../adr/0136-opencode-usage-parity.md)). Previous shared contract: **1.75** (persistent recent model selections, provider configuration/discovery SDK methods, and account activation options. [ADR 0135](../adr/0135-opencode-style-login-and-model-picker.md)). Previous shared contract: **1.74** (preserved account `verifiedModels` metadata. [ADR 0133](../adr/0133-settings-compatibility-and-fatal-startup.md)). Previous shared contract: **1.73** (optional approval `review` display data for cwd, origin URL, arguments, outside-workspace markers and sandbox escape justification. [ADR 0132](../adr/0132-approval-review-details.md)). Previous shared contract: **1.72** (appearance `syncWithSystem`/`lightTheme`/`darkTheme` for GitHub Primer themes with a light/dark pair that follows the terminal background. [ADR 0127](../adr/0127-github-themes-and-sync-appearance.md)). Previous shared contract: **1.70** (User-scoped Plugin Host `/plugin`/`/reload-plugins`/`cosmew plugin` with SHA-256 execution trust for hooks & MCP, in-session `/loop` & `/schedule` automation with safety caps, parallel `/batch` fan-out via `SubagentManager`, and `/setup-bedrock`/`/setup-vertex`. [ADR 0125](../adr/0125-plugin-host-and-in-session-automation.md)). Previous shared contract: **1.69** (CI/CD `cosmew exec` flags `--json-schema`/`--max-turns`/`--max-budget-usd`/`--fallback-model`/`--system-prompt`/`--add-dir`/`--resume`/`--continue`, path-scoped `.cosmew/.claude/rules` + `@import` + `.cosmew/.claude/commands`, guarded `memories.auto_extract`, and 13 built-in + user-level `[lsp.<id>]` language servers. [ADR 0124](../adr/0124-exec-cicd-context-rules-auto-memory-and-lsp.md)). Previous shared contract: **1.68** (Cross-platform infrastructure: `CommandSandbox.proxySocketPath` for Linux bubblewrap `--unshare-net` Unix-socket `socat` proxy bridge, Linux/Windows image & text clipboard, standalone `bun build --compile` packaging, and Windows unsandboxed execution/editor hardening. [ADR 0123](../adr/0123-cross-platform-bwrap-proxy-clipboard-packaging-windows.md)). Previous shared contract: **1.67** (Enterprise Cloud Providers: AWS Bedrock Converse/SigV4/Bearer + `cachePoint`, Google Vertex AI Gemini & Claude + pure ADC/Service Account OAuth2, and Azure OpenAI / AI Foundry v1 & deployment endpoints. [ADR 0122](../adr/0122-enterprise-cloud-providers-bedrock-vertex-azure.md)). Previous shared contract: **1.66** (MCP prompts `/mcp__server__prompt`, validated MCP image/PDF attachments, dynamic `list_changed` notifications with TOCTOU identity invalidation, and managed npm update/rollback provenance. [ADR 0121](../adr/0121-mcp-prompts-media-notifications-and-provenance.md)). Previous shared contract: **1.65** (executable lifecycle hooks with untrusted-repo trust gating, Anthropic ephemeral prompt caching, `/add-dir`, `/reload-skills`, `/autocompact`, `/btw`, structured `/export`, and wired capability reporting. [ADR 0120](../adr/0120-executable-hooks-and-prompt-caching.md)). Previous shared contract: **1.64** (deferred MCP `tool_search`, `mcp_resource`, archive MCP identity binding, and optional usage counter preservation. [ADR 0119](../adr/0119-deferred-mcp-tool-search-and-resources.md)). Previous shared contract: **1.63** (canonical MCP/rewind command overlays. [ADR 0118](../adr/0118-canonical-command-panel-metadata.md)). Previous shared contract: **1.62** (bypass external command cwd with sandbox off and explicit ask rules. [ADR 0117](../adr/0117-bypass-external-cwd.md)). Previous shared contract: **1.61** (Usage quota projection. [ADR 0116](../adr/0116-usage-quota-projection.md)). Previous shared contract: **1.60** (gateway model selection before login. [ADR 0115](../adr/0115-gateway-model-selection.md)). Previous shared contract: **1.59** (large MCP tool catalogs. [ADR 0114](../adr/0114-large-mcp-tool-catalogs.md)). Previous shared contract: **1.58** (in-place model switching and quick provider login. [ADR 0112](../adr/0112-in-place-session-model-switching.md), [ADR 0113](../adr/0113-quick-third-party-provider-login-and-catalog-limits.md)). Previous shared contract: **1.57** (MCP OAuth diagnostics and credential target binding. [ADR 0109](../adr/0109-mcp-oauth-discovery-and-recovery.md)). Previous shared contract: **1.56** (GitHub MCP authentication; [ADR 0107](../adr/0107-github-mcp-authentication.md)). Previous shared contract: **1.55** (capability-scoped approval revocation; [ADR 0108](../adr/0108-capability-scoped-approval-revocation.md)). Previous shared contract: **1.54** (MCP manager; [ADR 0102](../adr/0102-mcp-manager.md)). Previous shared contract: **1.53** (skill visibility, settings and invocation. [ADR 0101](../adr/0101-skill-manager.md). SQLite 13). Previous shared contract: **1.52** (Claude-compatible slash command routing, generated session titles, and SDK session title status. [ADR 0100](../adr/0100-claude-project-and-session-commands.md). SQLite 13). Previous shared contract: **1.51** (project instructions, transcript, editor and session slash commands; [ADR 0099](../adr/0099-project-and-session-slash-commands.md); SQLite 13). Previous shared contract: **1.50** (standalone summary billing; [ADR 0098](../adr/0098-standalone-summary-billing.md); SQLite 12). Previous shared contract: **1.49** (guarded worktree handoff; [ADR 0097](../adr/0097-worktree-review-handoff.md)). Previous shared contract: **1.48** (source-attributed usage and typed quota; [ADR 0094](../adr/0094-provider-usage-and-quota-attribution.md)). Previous shared contract: **1.47** (request context and per-request diagnostics; [ADR 0093](../adr/0093-request-context-telemetry.md)). Previous shared contract: **1.46** (external file/cwd approval; [ADR 0092](../adr/0092-outside-workspace-approval.md)). Previous shared contract: **1.44** (user editor preference; [ADR 0091](../adr/0091-vim-prompt-editor.md)). Previous shared contract: **1.43** (explicit subagent messaging and agent approval prompt capability; [ADR 0089](../adr/0089-subagent-task-management.md); SQLite 11). Previous shared contract: **1.42** (background task command overlay; [ADR 0088](../adr/0088-background-task-display.md)). Previous shared contract: **1.41** (provider-bound opaque reasoning replay and host evidence digests; [ADR 0082](../adr/0082-provider-reasoning-replay.md), [ADR 0083](../adr/0083-context-evidence-dedup.md), [ADR 0084](../adr/0084-mcp-tool-execution-correctness.md)). Previous shared contract: **1.40** (Cosmew rename and optional user-declared provider reasoning metadata; [ADR 0076](../adr/0076-cosmew-project-rename.md), [ADR 0078](../adr/0078-user-declared-reasoning-efforts.md)). Previous shared contract: **1.39** (P3: diff bases, editable plan approval, summarize rewind, selective retract and session/history scopes; [ADR 0074](../adr/0074-p3-review-and-session-controls.md); SQLite 10). Previous contract: **1.38** (P1: background tasks, queued input, plan approval, images, checkpoints and hook/MCP status; [delivery](../delivery/tui-v4/p1-backend.md); SQLite 9). Historical versions: **1.37** (1.37: bounded session-scoped tool-output archive and mediated retrieval; [ADR 0063](../adr/0063-retrievable-tool-evidence-and-context-continuation.md)). **1.31** (1.31: memory mutation capability and edit policy; 1.30: MemoryInfo usage/unused, display citation parser và ranked index context; [ADR 0057](../adr/0057-user-scoped-project-memories.md). 1.29: user-scoped MemoriesPort/schema, memory tool, SDK và /memory; [ADR 0057](../adr/0057-user-scoped-project-memories.md). 1.28: skills catalog/port, optional `ToolResult.skillDirectory`, instructions tổng ≤32.768 ký tự với budget metadata skill riêng 8.000; [ADR 0056](../adr/0056-skills-discovery-and-mediated-invocation.md). 1.27: `CommandSandbox.mode` `'danger-full-access'`, `PermissionResolutionScope` `'always'`, `PermissionPromptRequest` `decisions`/`alwaysRule`/`approved_always`, `Network`/`Unsandboxed` rule tools and Codex presets; [ADR 0055](../adr/0055-codex-approval-decisions-network-and-full-access.md). 1.26: `context.compacted` model event, model-written `ContextSnapshot.strategy`, `CompactionOutcome`, optional `ConversationStore.addUsage`; [ADR 0054](../adr/0054-model-compaction.md). 1.25: optional `ModelRequest.cacheKey`, `CommandSandbox.unsandboxed`; [ADR 0053](../adr/0053-codex-sandbox-and-approval-alignment.md)). [ADR 0052](../adr/0052-headless-exec-and-sdk-interactions.md)
adds headless exec JSONL and typed SDK interaction subscriptions. [ADR 0050](../adr/0050-chatgpt-invalid-grant-recovery.md) adds
the optional non-secret `Settings.chatgptHostID`.
[ADR 0051](../adr/0051-uat-diagnostics-usage-and-execution-evidence.md) versions additive headless UAT
report metadata/evidence and corrects usage aggregation; it adds no agent event or command.

> PA1 provider/auth implementation is documented in [providers/auth](../subsystems/providers-and-auth.md), [ADR 0005](../adr/0005-provider-auth-product.md) and the [acceptance report](../delivery/provider-auth-acceptance.md). The full subsystem/agent protocol below remains a future design except for that explicit slice.

**Thiết kế contract v1; Not implemented.** Public wire format dự kiến JSON-compatible; IDs là opaque strings, thời gian UTC RFC3339, số sequence là integer không âm an toàn hoặc decimal string nếu vượt giới hạn. Không truyền Error/function/SDK instances. Bảng này là schema mô tả, chưa có TypeScript declarations.

| Envelope field             | Bắt buộc           | Invariant                                       |
| -------------------------- | ------------------ | ----------------------------------------------- |
| contractVersion            | Có                 | Major/minor; reader từ chối major lạ            |
| eventId, type              | Có                 | ID duy nhất; type phân biệt payload             |
| sessionId, sessionSeq      | Durable            | Seq tăng đơn điệu theo session, unique pair     |
| runId, stepId, attemptId   | Theo phạm vi       | Attempt thuộc đúng step/run                     |
| correlationId, causationId | Có / khi có parent | Truy vết, không dùng thay authorization         |
| emittedAt                  | Có                 | Không dùng sắp thứ tự                           |
| payload                    | Có                 | Validate theo type/version; giới hạn bytes      |
| streamId, streamSeq        | Delta              | Tăng trong một attempt; không có sessionSeq giả |

| Type                                  | Payload chính                                                       | Trạng thái / nghĩa                         |
| ------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------ |
| session.created / message.accepted    | workspaceId, messageId, role, contentRefs, revision                 | Message durable trước model request        |
| run.started                           | mode, configHash, budget, parentRunId?                              | idle → preparing                           |
| step.started / model.requested        | contextHash, modelRef, attemptId                                    | preparing → streaming                      |
| model.delta                           | kind(text/reasoning/tool-fragment), callId?, fragment               | Ephemeral; reasoning có policy riêng       |
| model.completed                       | finishReason, normalizedCalls, usage, responseRef                   | Chỉ complete call mới dispatch             |
| tool.requested                        | invocationId, descriptorVersion, inputHash, target                  | validated request                          |
| approval.requested / resolved         | approvalId, scopeHash, expiry, policyRevision / decision, principal | waiting_approval → runnable/denied         |
| tool.started                          | invocationId, leaseId, targetRevision                               | Intent durable trước side effect           |
| tool.completed / failed               | invocationId, resultRef / error, outcomeCertainty                   | Một logical outcome; unknown cần reconcile |
| context.compacted                     | sourceRange, summaryRef, tokenEstimate, provenance                  | Không xóa bản gốc                          |
| run.cancel_requested                  | reason, requestedBy                                                 | nonterminal → cancelling                   |
| run.completed / failed / cancelled    | finalMessageRef?, stopReason, usage, unresolvedInvocations          | Terminal một lần                           |
| capability.changed / extension.failed | registryGeneration, capabilityId / error                            | Không đổi descriptor đang chạy             |

Commands: SubmitMessage(commandId, sessionId, expectedRevision, content), CancelRun(commandId, runId), ResolveApproval(commandId, approvalId, scopeHash, decision), ResumeSession(commandId, checkpointId, expectedRevision). Server deduplicate commandId theo principal/session, trả cùng acknowledgement; payload khác cho cùng key là conflict. Unauthorized command không tạo domain action.

Error record: code, category(validation/auth/policy/provider/tool/storage/transport/cancel), safeMessage, retryable, outcomeCertainty(none/completed/unknown), diagnosticRef. Không nhét stack/secret/raw headers vào public event. Missing seq làm client resync; unknown minor event được bỏ qua chỉ nếu optional, unknown command bị reject.

Versioning: thêm optional field/minor event phải có default và negotiation; đổi semantics/required field cần major, ADR và migration. Store append cùng state revision trong transaction; publisher sau commit. At-least-once delivery, consumer dedup eventId; không hứa exactly-once side effects. Replay durable events không gọi lại executor.

Acceptance: duplicate Submit không tạo run thứ hai; concurrent terminal CAS thắng một; dropped deltas không phá durable replay; invalid schema bị chặn trước state mutation; restart không emit lại side effects. Xem [event flow](../architecture/event-flow.md).

## One-step undo and redo (contract 1.80)

`previewUndo(): Promise<UndoPreview | null>` reports the last completed turn's
checkpoint ID, affected paths and whether file restoration is available.
`undoLast({checkpointId?, scope?}, signal?)` defaults to `both`. Pass the preview ID
to bind confirmation to that turn, or use `conversation` to undo only the messages.
`redo(signal?)` replays the newest undo when the current session and files match.
An outcome has `restored`, an optional `sessionId`, and an optional safe failure
`code` and `message`. Successful undo includes the redacted prompt in `draft`.
A failure with `FILES_CHANGED` tells the TUI that the workspace changed after undo.

The operations use the existing permission interaction and session state projection.
The original execution journal is preserved. No provider event or JSONL shape is
introduced. [ADR 0141](../adr/0141-one-step-undo-redo.md)

## Headless exec / SDK interactions (contract 1.24)

[ADR 0052](../adr/0052-headless-exec-and-sdk-interactions.md) defines the implemented S1 slice.
`client.onInteractionEvent(listener)` subscribes before `sendMessage` and returns an unsubscribe
function. `InteractionEvent` is `{type: 'permission.requested' | 'question.asked', request}`
(a discriminated union with `PermissionPromptRequest` or `PendingQuestion`). Each observer receives
an isolated sanitized clone. A callback may resolve the request immediately using its id/scope;
permission notifications run after the waiter is installed. Aborted/settled permissions are not
announced as pending. Observer exceptions grant nothing. Existing `onReactiveEvent` consumers
remain compatible and need no migration. `status().approvalPolicy` reports the current policy.
UAT now subscribes to these events instead of polling the pending lists; pending-list APIs remain.

`cosmew exec --json` emits one serialized `HeadlessEvent` per line: existing `ModelEvent` fields at
the top level, typed interaction events, then exactly one terminal `turn.completed` or
`turn.failed` (`error: {code, message}`). Each line includes `contractVersion: "1.28"`, `seq`
starting at 1. Provider `completed` can occur within a multi-request turn; only `turn.completed`
means the entire run succeeded. `responseDiscarded` invalidates the current provisional response;
plain output / `-o` keep only the final response. This stream is not the future durable domain
envelope table above, and it is not a Codex wire-format compatibility claim.

Argument/startup diagnostics go to stderr. Exit codes: 0 completed; 1 failed/cancelled turn or
output write; 2 missing explicit `--cd` consent or usable tool account/model; 64 invalid arguments
or empty/oversized stdin. Without TTY the default approval policy is `never`; even explicitly
selected interactive policies deny prompts immediately when no input UI is attached. Exec sets
`setUserInputAvailable(false)`; SDK questions then return unavailable without waiting. Tools still
use ToolDispatcher. No new execution authority, persistence schema, dependency or external agent.

## Model compaction (contract 1.26)

[ADR 0054](../adr/0054-model-compaction.md). Additive for older consumers:

- Model event `context.compacted` `{trigger: 'auto' | 'manual', strategy: 'model' | 'excerpt', tokensBefore, tokensAfter, fallback?}`: older model-visible history was replaced by a handoff summary (`model`) or, when the model call failed, by the extractive checkpoint (`fallback: true`). Token counts are conservative estimates. It is emitted before the request that uses the compacted context and is not journaled; the durable record is the `ContextSnapshot` (`strategy: 'model'` carries `retainedUserRequests` = recent user messages up to 20,000 tokens, and `summary` = handoff text). Recovery after restart renders it; source history is never changed. `cosmew exec --json` forwards it like other model events.
- Auto compaction starts at 85% of the usable window, before tool withdrawal (ADR 0063 supersedes the earlier 90% trigger); `/compact [instructions]` / `CosmewClient.compact(instructions?, {signal})` → `CompactionOutcome {compacted, strategy?, tokensBefore, tokensAfter, usage, fallback?, reason?}` runs it while idle and throws `POLICY` during a turn. Usage of the summary call is counted in the turn (auto) or added to the latest agent turn receipt (`ConversationStore.addUsage`, manual).

The optional SDK `UserPreferencesStore` and `context().autoCompact` report are
additive within 1.43. `autoCompact` defaults to true. When false, automatic
model and excerpt checkpoints are skipped, and manual compaction and context
size limits still apply. The preference adds no event or receipt field.
[ADR 0080](../adr/0080-user-settings-appearance.md)

## Implemented execution evidence (contract 1.12)

The [ADR 0030](../adr/0030-durable-conversation-recovery.md) SQLite journal persists user.accepted, model.requested, assistant.text, tool.call, tool.intent, tool.result and turn.finished with stable turn IDs and per-conversation sequences. This is a private recovery projection of public domain events, not an implementation of every proposed envelope above. Provider reasoning is transient. Lifecycle states are pending/running → completed/failed/cancelled/interrupted; terminal events cannot reopen execution. Unknown tool outcomes are explicit protocol outputs, never successful audit receipts. STALLED is a public error/stop reason for bounded no-progress termination.

Contract 1.47 adds the optional local context estimate to `model.requested` and the matching `model.finished` record with outcome, error code and nullable provider token counts. The turn receipt can include `errorCode` for the final failure, cancellation or process exit. Recovery still uses `model.completed` to determine whether response text was committed. [ADR 0093](../adr/0093-request-context-telemetry.md)

## Local backend and desktop notifications (IPC v6)

IPC v6 carries typed desktop notification events and focus reports from attached UIs. The backend
delivers background notifications when no UI reports focus. The frontend projects the session and
pending-interaction state into its terminal title.
[ADR 0150](../adr/0150-desktop-notifications.md) · [IPC contract](remote-ipc.md)

A POSIX daemon can keep consuming the SDK turn stream after its local UI disconnects. Stream detach
releases a remote subscription. Explicit cancellation still reaches the backend turn signal.
Reattach replays a bounded suffix of transient events for the active stream and keeps the original
pending interaction IDs and permission scope hashes in the state snapshot. After a crash the replay
buffer is lost, and the SQLite journal remains authoritative for completed results and
`EXECUTION_UNKNOWN` recovery. [ADR 0151](../adr/0151-detached-local-backend.md)

## Execution streaming (contract 1.13)

ADR0032 adds core-owned toolOutputDelta(callId, name, stream, text) for bounded redacted command progress. Provider streams cannot fabricate this domain event. ToolPort may receive an optional progress callback; final results and intents remain durable and exactly paired. Deltas are transient, not proof of successful completion. Closing the iterator cancels owned execution and journals the observed bounded result.

## Codex-parity loop and steering (contract 1.14)

[ADR 0033](../adr/0033-codex-parity-agent-loop.md) adds, all optional for older consumers:

- `ToolDescriptor.parallel?: boolean` — Codex `supports_parallel_tool_calls`. Only declared tools share execution; absent means exclusive. It is ordering metadata, never permission.
- Journal event `user.steered(steerId, message)` — user input accepted into the active turn, durable before acceptance is reported. Recovery shows it before the next non-first `model.requested` of that turn, or after everything else when the turn ended first. Legacy rows without it remain valid.
- Model event `steered(steerId, content)` — the steering message became model-visible before the next request.
- `SteerOutcome` (`accepted` + `turnId`/`steerId`, or `no_active_turn` / `turn_mismatch` / `not_steerable` / `empty_input`), returned by `Conversation.steer`, the optional `CosmewBackendPorts.steerTurn` and `CosmewClient.steerMessage`.

`toolCallComplete` is now dispatched as soon as it arrives; results are still emitted and recorded in model-output order after the response. Adapters must emit it only for calls whose arguments are complete.

## Codex-parity completion (contract 1.15)

[ADR 0033](../adr/0033-codex-parity-agent-loop.md), additive:

- `model.requested.protocol: 2` + journal event `model.completed(stepId)`: streamed text of a protocol-2 request is provisional until its response completed. Reconstruction drops a superseded (retried/preempted) response's text and labels text of a turn that ended mid-response `[incomplete response …]`. A response cut by the output-token limit (`finishReason: 'length'`) is never committed: the engine does not record `model.completed` for it, so its text is reconstructed as `[incomplete response …]`, not as a final answer. Legacy requests stay committed.
- `user.accepted.carried[]`: undelivered steering of earlier turns that this turn consumed, placed before its user message. Undelivered steering of finished turns is `RecoveredConversation.pendingInput`, never history. A stale or duplicate carry is refused.
- Model events `completed.endTurn` (only `false` from a provider signal such as Anthropic `pause_turn`), `responseDiscarded(reason: retry|preempted, attempt?)`, `inputDeferred(steerIds, reason)`.
- SDK: `submitWhileBusy` (steer or queue for the next turn), `takeQueuedMessage`, `queuedMessages`, `queuedInput`; port `queuedInput`.

## Generation limits (contract 1.17)

See [ADR 0036](../adr/0036-codex-generation-limits.md): Codex values only (`GENERATION_LIMITS`, `codexBackoffMs`), optional `Provider.streamIdleTimeoutMs`, optional `ModelRequest.maxOutputTokens` (none sent by default), no size ceilings on messages/tool calls/diffs, `responseDiscarded.maxRetries` on every retry. Widening only; 1.16 data still parses.

## Unified exec terminal (contract 1.16)

ADR 0034 adds no new agent event. Command ports gain optional `CommandSandbox` (`read-only`/`workspace-write`, approved `network`), `tty`/`shell`/`login` on requests, `sandboxDenied` outcomes (tool result code `SANDBOX_DENIED`, output kept, never retried), runtime `capabilities()`/`resize()`, and session launch facts used by stdin review. Each command or stdin result carries only output produced since the previous call on that session. `toolOutputDelta` semantics are unchanged; a PTY session streams merged output as `stdout`.

## Chat/config integration (contract 1.18)

[ADR 0037](../adr/0037-chat-configuration-command-parity.md): optional user work-budget preferences and per-session Chat/Plan/Review mode metadata use validated atomic settings storage. Modes are workflow restrictions, not grants. Session navigation revokes delegation, permission modes and grants; persisted modes never restore execution authority. SDK registry metadata drives canonical slash dispatch, aliases, overlay discovery and command shortcuts. `/fork` uses the existing durable history-copy port without replay.

Workspace diff metadata adds optional staged/unstaged/untracked layer, original path, binary/truncation and readiness diagnostics. Async refresh updates a single cached report; render must never execute Git. Report totals cover returned lines/files, and bounded results are labeled. Optional terminal-runtime status reports the actual selected sandbox and limitations. A failed probe is unavailable, never successful execution.

Turn receipts may declare `kind: user-shell`; these retain execution evidence without counting a user shell operation as provider usage. Missing kind means an agent receipt for backward compatibility.

## Wave 1 integration (contract 1.19)

[ADR 0040](../adr/0040-codex-approval-policy.md),
[0041](../adr/0041-full-read.md), [0042](../adr/0042-plan-and-questions.md),
[0043](../adr/0043-sandboxed-code-intelligence.md),
[0044](../adr/0044-mcp-and-web-tools.md) define the additive wave-1 contract.

- Capabilities add `agent.state`, `user.input`, `code.intel`, `network.search`,
  `network.fetch`; Plan/Review permit these read/session-state capabilities but
  still withhold writes and process execution. Permission policy remains a gate,
  not authority supplied by a tool descriptor.
- `ToolResult.attachments` and tool `Message.attachments` carry bounded media
  (`mime`, base64 `data`, redacted `name`) beside the existing string content.
  Transcript/journal text excludes base64; the persistence side table reattaches
  media by call id on recovery. Older rows without attachments remain valid.
- The SDK adds `plan()`, `listPendingQuestions()`, `answerQuestion()`,
  `dismissQuestion()`, UI availability control, and observer notifications
  `plan.updated`, `question.asked`, `question.answered`. These are SDK observer
  notifications, not new durable domain envelopes. They do not replace the active
  streaming/tool activity state. Plan and pending-question display text are
  redacted before exposure. Question answers are tool results, never grants.
- SQLite schema 6 adds per-session plans, discovered instruction directories and
  bounded media storage. Schema 5 databases migrate transactionally; future
  schemas fail closed. Answered questions persist as paired tool results;
  interrupted pending dialogs are not replayed as live interactions after restart.
- `CommandRuntime.spawnService?` and `ServiceProcess` form the optional sandboxed
  helper port. Existing command runtimes without it remain valid and report LSP
  unavailable. No helper execution is restored by journal replay.
- Successful write receipts may include `diagnostics: string[]`; the TUI renders
  them in error color below the edit. Standalone `diagnostics.reported` and
  `mcp.server.status` SDK notifications from the original plan are not implemented;
  web search uses fixed adapters, not a general MCP server-management surface.
- All rule edits revoke dispatcher/prompt session caches. Restrictive edits (adding
  deny/ask or removing allow) also deny/settle unresolved prompts, so a stale
  dialog cannot approve an operation after policy tightens. Adding allow preserves
  the current “don’t ask again” approval and other pending requests. New project read-rule checks cannot override builtin hard
  denies or silently approve secret reads.

The single public version bump is 1.18 → 1.19 for the integrated wave. Earlier
wave commits referred to 1.19 while under construction; this integrated constant
and consumers now agree. No wave-2 subagents/memory/skills/general MCP or wave-3
CodeMode contract is claimed here.

## Skills (contract 1.28)

[ADR 0056](../adr/0056-skills-discovery-and-mediated-invocation.md). `client.skills()` →
`SkillsReport {skills: SkillMetadata[], errors: SkillDiagnostic[], warnings: SkillDiagnostic[]}`.
Metadata gồm `name`, `description`, `source: project|user|system`, `path`, `directory`, `shortPath`,
`disableModelInvocation`, optional `argumentHint`; không chứa body hay grant. Diagnostic có `code`,
optional `path`. SDK clone report; trước folder consent hoặc backend chưa hỗ trợ trả arrays rỗng.

`skill {name}` qua dispatcher, không nhận path tùy ý; `ToolResult.content` là SKILL.md đã redact,
optional `skillDirectory` là thư mục tài nguyên (informational, không phải quyền đọc/ghi).
Core gắn directory vào tool message; wrappers dùng schema mới để nhận field optional này.
Output skill tối đa 65.536 byte sau redact, các tool khác giữ bound cũ; truncation báo qua `truncated`.
Metadata model 8.000 ký tự, ẩn disabled entries, cảnh báo khi rút/bỏ; tổng `instructions` tăng tới
32.768 ký tự cho host guidance. Toàn bộ catalog là untrusted project data trong user/project-context message, không đưa vào
`ModelRequest.instructions` (chỉ host guidance). Body từ explicit slash/mention là user-scoped context
của lượt gọi; không trở thành system authority. `$name` bỏ qua common environment variables
(case-insensitive) và fenced/inline code; `/name` giữ nguyên.
`SkillsPort` được inject vào core (`instructions`, `loadPrompt`), không thêm package dependency hay
persistence schema. Canonical `/skills` và `/name args` trong TUI; `$name` cũng hoạt động ở `cosmew exec`.
`allowed-tools` không có semantics cấp quyền. Consumer JSONL dùng version 1.28; không thêm agent event.

## Memories (contract 1.29)

[ADR 0057](../adr/0057-user-scoped-project-memories.md). `MemoryMetadata {name, description, type}` với
`type: user|feedback|project|reference`; `MemoryWrite` thêm `content`. `MemoriesPort` cung cấp
`directory`, `list/read/write/delete/context`; persistence sở hữu durable file writes.
`memory {action: list|read|write|delete, name?, description?, type?, content?}` dùng `agent.state` cho list/read, `agent.state.write` cho write/delete (contract 1.31),
không approval filesystem, vẫn qua dispatcher/audit/redact. Read/delete cần slug; write cần đủ field.
File ≤16 KiB gồm frontmatter, directory ≤1 MiB/256 entries; secret-like input bị từ chối.
SDK contract 1.36 adds the permission model of [ADR 0061](../adr/0061-claude-code-permissions-and-sandbox.md) (see tools-and-permissions.md); SDK contract 1.35 ([ADR 0060](../adr/0060-ink-tui-integration-and-memory-write.md)) thêm
`client.writeMemory(entry: MemoryWrite): Promise<ToolResult>`: consent + idle chat, schema validation,
port `memoryAction(write, name, entry)` gọi memory tool qua dispatcher/audit/redact; plan/review,
read-only và deny rule vẫn chặn ghi. Consumers read/delete giữ nguyên.
SDK `client.memories()` trả metadata clone; `client.readMemory(name)`/`deleteMemory(name)` trả
`Promise<ToolResult>` qua dispatcher. Backend không hỗ trợ trả list rỗng/UNSUPPORTED cho actions.
`memoryDirectory()` và `openMemoryDirectory()` là đường UI/host cho folder cố định, không model tool.
`/memory` mở Modal; args `list`, `read <name>`, `delete <name>`, `open`.

`~/.cosmew/projects/<sha256(canonical workspace)>/memory/MEMORY.md` được nạp tối đa 200 dòng/25.000 byte
vào user/project-context có nhãn untrusted và nhắc kiểm chứng, không vào `ModelRequest.instructions`.
Không có ký ức thì không thêm context; `cosmew exec` dùng cùng cơ chế S3. `COSMEW_MEMORY=0` hoặc
`[memories] enabled = false` ở host config user tắt loading/tool; không đọc config repo.
Port context optional của core phải được bỏ khi S5 tạo subagent. Không thêm event hay migration SQLite;
headless envelopes/consumers dùng 1.29.

### Learned lessons (contract 1.84)

`Lesson {id, kind, scope, checkCommand?, level, stats, evidenceRefs, createdAt, updatedAt}`. Phạm vi là
glob thư mục hoặc định danh đã băm cùng tên tool. `/memory` → Lessons xem và quản lý dữ liệu người dùng.
`learnFromMistakes` mặc định bật. `COSMEW_MEMORY=0` tắt cả lesson. [ADR 0146](../adr/0146-lessons-from-mistakes.md)

### Memories bổ sung (contract 1.30)

`MemoriesPort.list()` / `client.memories()` → `MemoryInfo[]`, metadata cũ cộng
`usage_count: number`, `last_usage: string|null` (UTC ISO), `updated_at: string`, `unused: boolean`.
Write input giữ nguyên, không nhận counters. Successful read tăng sidecar `.usage.json` trước khi trả output.
Mục lục overflow ưu tiên fresh, count rồi recency; không đổi disk index. User `[memories] max_unused_days`
mặc định 30, clamp 0..365; SDK/UI chỉ gợi ý xoá, không tự prune.

SDK `parseMemoryCitations(text, streaming?)` → `{content, files}` cho presentation. Model thêm block
`<oai-mem-citation><citation_entries>name.md:1-3|note=[reason]</citation_entries></oai-mem-citation>`
cuối câu trả lời ngoài code fence; standalone `name.md` entries cũng đọc được. Parser loại index/path/range sai,
dedupe, giữ code examples, ẩn block dở; TUI render một dòng “Ký ức đã dùng: …” cho assistant text cả stream/replay.
Journal, SDK model events và headless JSONL giữ text gốc; không có event/schema Message mới hay SQLite migration.
Citations là model-declared provenance, không phải proof hay grant. Không đưa memory body/metadata vào instructions.
Auto extraction vẫn deferred/off; `auto_extract=true` chỉ báo unsupported, không chạy ngầm.

### Memory mutation policy (contract 1.31)

`agent.state.write` is a distinct tool/prompt capability for durable memory edits.
Read Only sandbox and Plan/Review (`analysisOnly`) refuse write/delete before storage,
including after an awaited approval. List/read stay available as `agent.state`.
Memory edits use permission kind `edit` and `Tool(memory …)` project rules:
`untrusted` asks; normal Auto/on-request and never approve without a prompt unless
a project rule restricts them. No new events or SQLite migration.

### Subagents (contract 1.32, ADR 0058)

Tool `agent` (`agent.spawn`, parallel) và ba sự kiện: `subagent.started {callId, agentId, agentType, description, modelId, reasoningEffort?, forkContext?, background?}`,
`subagent.progress {…, currentTool?, toolCount, usage, steps?}` (gộp theo `callId`, có thể bị bỏ khi hàng đợi đầy) và
`subagent.finished {…, status: completed|failed|cancelled, toolCount, usage, durationMs, summary?, errorCode?, steps?}`.
Thứ tự: started → progress* → finished, trước tool result của cha. Chỉ Cosmew phát; provider stream phát `subagent.*` là lỗi `PROTOCOL`.
`steps` đã redact và bounded. `cosmew exec --json` phát cùng envelope (`contractVersion` 1.32). SDK: `client.subagents(sessionId?)`,
`client.inspectSubagent(agentId)`, `ReactiveAgentEventKind` thêm ba kind. Prompt quyền có `subagent {agentId, agentType, description}`.
Persistence: bảng `subagent_sessions` (SQLite vẫn 8). Con ẩn khỏi `listSessions()`.

### Subagents S5b (contract 1.33, ADR 0058)

`agentType`/`SubagentType` là string (built-in hoặc tên agent tuỳ chỉnh). `subagent.progress/finished` có `background?: true` cho con nền; sự kiện của con nền sau khi tool call `agent` đã trả về không đi qua stream của lượt mà qua `client.onSubagentNotice(notice)` (`SubagentNotice {agentId, parentSessionId, agentType, description, status: completed|failed|cancelled, delivery: steered|queued}`) và `ReactiveAgentEvent` `subagent.finished`. Kết quả tới model là input `<subagent id status type description>` (steer vào lượt đang chạy hoặc next-turn input bền), không phải event.
Tool mới (chỉ offer khi phiên đã có con; `agent.spawn`, parallel): `agent_message {id, message}`, `agent_wait {ids?, timeout_ms?}` (mặc định 30000, kẹp 10000..3600000), `agent_close {id}`. `agent` nhận `background: true` -> `{"id","status":"running"}`. SDK: `client.agentTypes()` (`AgentTypesReport {types: AgentTypeView[], errors, warnings}`), `client.stopSubagent(id)`, `client.onSubagentNotice()`. Slash `/agents`. SQLite vẫn 8.

### Subagents S5c (contract 1.34, ADR 0058)

`agent` nhận `isolation: "worktree"`: con chạy trong Git worktree riêng (xem ADR). Kết quả tool/thông báo nền thêm dòng `Worktree kept with changes: <path> (branch <branch>)` hoặc `The isolated worktree had no changes and was removed.`. Mã lỗi mới: `AGENT_BUDGET_EXHAUSTED` (cap/ngân sách lượt cha đã hết, từ `agent`/`agent_message`). `[agents] max_child_tokens|max_child_duration_ms|max_child_cost_usd` trong `~/.cosmew/config.toml`. `SubagentSessionRecord.isolation?: 'worktree'` (cột SQLite `isolation`, SQLite vẫn 8). `cosmew exec` chờ con nền và chạy các lượt thông báo.

## P1 SDK (contract 1.38)

ADR 0069–0073 bổ sung snapshot/notifications cho background tasks, queue retraction,
plan approval và image attachments. `task.started|updated|finished` mang metadata task
đã redact; completion shell gửi durable `<task-notification>` qua cùng parent inbox.
`hook.ran` có `{event,name,summary,blocked?}`. Từ contract **1.65** ([ADR 0120](../adr/0120-executable-hooks-and-prompt-caching.md)), composition root nối `HookExecutor` nên `hooks().supported` là `true` khi backend hỗ trợ (tắt ở chế độ `plan`, và bỏ qua mọi hook repo chưa được duyệt hash SHA-256); host không nối port vẫn trả `{supported: false, hooks: []}`. SDK export các type renderer cần dùng, TUI không
import core/tools/persistence. MCP status phản ánh hub và HTTP search adapter đang
được inject; management/OAuth flags false. Adapter search chưa khởi tạo được báo
`disabled` (lazy, chưa có connection evidence), không giả connected.

SQLite v9 thêm input retraction receipts và state P1; migration additive, journal
không sửa tại chỗ. Consumers nâng lên 1.38 trước khi bật các event mới. SDK host
thiếu optional port phải trả UNSUPPORTED/empty snapshot có cờ hỗ trợ, không tự tạo
đường execution thay thế. Chi tiết migration và giới hạn bằng chứng ở ADR tương ứng.

### Background tasks (contract 1.38, ADR 0070)

Contract 1.43 ([ADR 0089](../adr/0089-subagent-task-management.md)) adds SDK
`sendSubagentMessage(agentId, message, signal?): Promise<ToolResult>` and the
optional composition ports `sendSubagentMessage(parentSessionId, agentId,
message, signal?)` and `observeSubagentEvents(listener)`. The latter emits
`{parentSessionId, event: SubagentEvent}` for out-of-turn child lifecycle updates;
the parent ID is resolved from stored child ownership. Streamed and out-of-turn
events use the same SDK projection; they do not create another execution loop.
The messaging port invokes `agent_message` through ToolDispatcher and its normal
permission path. SQLite 11 retains redacted bounded shell task snapshots; history
is observer data, not process authority. Restored running shells show stopped;
children without live scheduler ownership show interrupted/PROCESS_EXIT. No
automatic replay/resume/reattachment occurs.

`BackgroundTask` là snapshot shell unified-exec hoặc projection background child:
`{id, kind: shell|agent, description, status: running|done|failed|stopped, startedAt, exitCode?, outputTail}`.
SDK `backgroundTasks(sessionId?)`, `stopBackgroundTask(id): Promise<boolean>` và
`backgroundCurrentTask(): BackgroundTask|undefined` không tạo executor. Chuyển foreground chỉ
release wait/abort linkage, giữ ID/process/sandbox/lease. Stop unknown/finished trả false.
`onBackgroundTaskEvent` phát `{type: task.started|task.updated|task.finished, task, parentSessionId?, delivery?: steered|queued}`;
reactive notifications cùng kind không thay active activity. Đây là observer notifications, không
phải provider event hay durable envelope mới. Text redact và tail bounded 8.192 ký tự; subscriber
không được cấp quyền. Completion shell `<task-notification>` vào cùng durable steering/inbox
đường với background subagent trước khi event có delivery xuất hiện. Task execution là live-only;
inbox đã lưu tồn tại qua restart. Không thêm SQLite migration.

## P3 SDK (introduced in 1.39, current contract 1.40; ADR 0074)

`WorkspaceDiffReport` thêm effective `base` và `capabilities` theo nguồn; SDK nhận optional base.
`PlanProposal` thêm optional path/revision (row cũ vẫn đọc); approved/feedback outcome có edited plan khi revision > 1,
feedback đi cùng mode trong một resolution. `editPlanProposal` không grant. `RewindScope` thêm summarize,
focus instructions giới hạn/redact, outcome cho biết model/excerpt và fallback. `retractQueuedEntries` selective
trả id/type/content; no-argument `retractQueuedInput` cũ vẫn giữ. `PromptHistoryEntry` có id/sessionId/content/timestamp,
scopes session/project/everywhere; model/effort session scope không persist user preference.
Không có producer event mới; observer state update và JSONL hiện dùng version 1.40. SQLite 10 thêm nullable canonical
workspace và timestamp metadata cùng bounded prompt_history projection của actual submissions/steering. Migration từ 9 giữ unknown là NULL; copied context/handoff không tạo prompt mới; binary cũ từ chối schema mới.

### Sandbox controls (additive contract 1.40, ADR 0081)

Optional `PermissionSettingsPort.updateSandbox(patch)` writes user settings via
composition; SDK `updateSandbox` revokes grants and pending prompts after saving.
Optional backend/SDK `sandboxDependencies()` returns `SandboxDependenciesReport`
(platform and named ok/detail items), without claiming backend health acceptance.
SDK status adds `sandboxBlockedOperations`, counting distinct current-turn command
`SANDBOX_DENIED` outcomes. No new durable or provider event; no schema migration.

### First-run onboarding (additive contract 1.40, ADR 0086)

An optional user settings store supplies onboarding state and saves each completed step.
The SDK exposes these operations to the TUI. No new provider, journal or headless events.

`client.verifyAccount(signal?)` returns `{ok: true}` or `{ok: false, reason}`
with reason `no-account | auth | network | model | billing`. The `billing` result may include
a safe `providerHint`. The SDK client caches verification by account, credential generation
and model. This call does not add a turn or an event. The TUI submits the first user message
through the normal turn stream. [ADR 0086](../adr/0086-first-run-onboarding.md#first-interactive-message)

`PROVIDER_BILLING` is an additive error code. If verification fails for billing, `cosmew exec`
exits with status 3 and, in JSON mode, emits the existing `turn.failed` event with
`error.code: "PROVIDER_BILLING"` and the safe diagnostic in `error.message`.
The error and event envelopes retain their existing fields.

### Prompt editor preference (contract 1.44, ADR 0091)

The optional user-settings port adds editor-mode reads and writes. The SDK provides
`editorMode()`, `setEditorMode(mode)`, and `subscribeEditorMode(listener)`.
Headless envelopes carry the current contract version with the existing event
payloads and SQLite schema.

### External file and cwd approval (contract 1.46, ADR 0092)

`CommandRequest.cwdRoots` can include an external canonical cwd authorized for one invocation. It never extends OS-sandbox writable roots. SDK permission inputs support `requiresApproval` so outside file requests ask in acceptEdits unless a rule or bypass permits them. External cwd command approval uses `requiresApproval` and `ignoreAllowRules` together, including in bypass mode. Event envelopes are unchanged.

### Source-attributed usage (contract 1.48, ADR 0094)

`Usage.breakdown` optionally partitions aggregate counters by known provider/account/model/session/agent. `breakdownTruncated` marks source attribution coalesced into an unknown bucket. Quota entries optionally add `kind` and `windowMinutes`; missing identity/kind stays unknown. SDK summaries add byProvider/byAccount and source-aware byModel/byAgent, with partial coverage and separate estimated/reported USD. Account limits add typed kind, observation/model scope, availability and stale status. Event envelopes and SQLite schema are unchanged.

### Guarded worktree handoff (contract 1.49, ADR 0097)

Worktree child results now lead with bounded review instructions distinguishing
committed and uncommitted changes. Supported files include complete JSON for an
ordinary parent `apply_patch` call with exact `expected_files` preimage guards.
No new lifecycle event, permission grant or storage schema is introduced.
Headless envelopes use 1.49. See the tools contract and ADR 0097 for conflict and
unsupported-file behavior; unresolved worktrees remain available for review.

### Standalone summary billing (contract 1.50, ADR 0098)

`SessionRecord.additionalUsage` optionally carries billed requests without an
agent receipt. SDK summaries and source quota scans include it without adding
turns or copying historical charges into a fork. SQLite schema 12 stores it
separately; future schema versions fail closed. `knownCostUSD` exposes a lower
bound for budget guards when aggregate pricing is unknown. Headless envelopes use
1.50; event payloads are unchanged.

## MCP management (contract1.54)

Host-only SDK `mcpManager()` and `manageMcp(action,signal?)` expose configured/auth/connection/install snapshots and explicit user management. Config/source/catalog metadata carry no grant. Config and credential changes revoke cached/pending tool permissions. MCP tool registration includes connection identity generation, so pending authorization cannot execute a replaced endpoint with identical schema. No new model tool or SQLite migration. See ADR0102.

Contract 1.79 extends the existing IPC-capable `manageMcp` method with `parse`, `import-scan`, `set-env`, `set-headers` and `secure-env`. Parse results and import sources replace sensitive values with temporary backend references that can be submitted to `add`. Actions can supply explicit secrets separately for existing config keys. Snapshots return each key's value kind and only show literal values that pass secret detection. [ADR 0139](../adr/0139-mcp-easy-setup-import-and-secure-env.md)

### Measured TUI context (contract 1.76)

A turn receipt optionally has `responseContext` with inclusive input plus output tokens, the responding model's full context window when known, and the active durable checkpoint identity when present. Null clears the observation after in-turn compaction. Older receipts omit the field. The SDK exposes the current observation and inclusive token subtotal via `usage()` and status. Usage events retain their payload shape and also report changed observations supplied at response completion. [ADR 0136](../adr/0136-opencode-usage-parity.md)
