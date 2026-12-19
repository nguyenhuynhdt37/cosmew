# Agent events và commands

## Hợp đồng `1.119`

Nâng `CONTRACT_VERSION` lên `'1.119'` (`packages/contracts/src/models/provider.ts`), bổ sung hợp đồng phiên âm giọng nói đa ngôn ngữ (`VoiceStatus`, `VoiceConfigPatch`, `VoiceTestResult`, `VoiceTranscriptionRequest`, `VoiceTranscriptionResult`, `VoiceTranscriptionPort` tại `packages/contracts/src/tools/voice-transcription.ts`), trường `settings.voiceSelection?: Selection | null` (tự dọn về `null` khi đăng xuất tài khoản), danh mục slash command `/voice` (alias `/stt`, overlay `voice`), đồng bộ `voiceStatus` trên `RemoteStateSnapshot` (kèm fallback `emptyVoiceStatus()` giữ nguyên `REMOTE_IPC_PROTOCOL_VERSION = 6`) và các RPC `updateVoice`, `testVoice`, `transcribeVoice` trên `COSMEW_CLIENT_SURFACE`. SQLite `user_version = 17` và envelope JSONL giữ nguyên tương thích ngược. [ADR 0204](../adr/0204-multilingual-voice-dictation-and-routing.md)

## Hợp đồng `1.118`

Nâng `CONTRACT_VERSION` lên `'1.118'` (`packages/contracts/src/models/provider.ts`), bổ sung trường tùy chọn `Provider.limits` (`providerLimitsSchema`, `modelLimitsDeclarationSchema` tại `packages/contracts/src/models/provider-limits.ts`) cho phép khai báo tường minh `contextLimit` và `outputLimit` ở cấp provider và theo từng model trong `~/.cosmew/config.toml` (`[model_providers.<id>.limits]` / `.limits.models.<modelId>` hoặc `context_limit`/`output_limit` cấp gốc), với độ ưu tiên `model > provider > catalog`. Đồng thời gia cố bảo vệ KV-cache 3 trạng thái chống cắt mù `legacy`, vá tiền tố compaction khi bật `readElision` kèm fallback `useCachedPrefix`, chuẩn hóa SSE cho custom Responses gateways và nâng cấp ngân sách/`reasoningEffort` cho evaluator/hook/session-title trên model reasoning. `REMOTE_IPC_PROTOCOL_VERSION = 6`, SQLite `user_version = 17` và envelope JSONL giữ nguyên tương thích ngược. [ADR 0202](../adr/0202-provider-model-limits-and-kv-cache-hardening.md)

## Hợp đồng `1.117`

Bổ sung hợp đồng cấu hình Tìm kiếm Web (`WebSearchStatus`, `WebSearchConfigPatch`, `WebSearchTestResult`, `WebSearchPort` tại `packages/contracts/src/tools/web-search.ts`), lưu tùy chọn `webSearch.provider` ở `~/.cosmew/settings.json` và khóa API mã hóa trong `SecureVault`, thêm lệnh slash `/search` (alias `/web-search`, overlay `web-search`), đồng bộ `webSearchStatus` trên `RemoteStateSnapshot` cùng RPC `updateWebSearch`/`testWebSearch` (`REMOTE_IPC_PROTOCOL_VERSION = 6` giữ nguyên với fallback `emptyWebSearchStatus()`), và đại tu giao diện + thao tác `Ctrl+R`. [ADR 0201](../adr/0201-web-search-tui-config-and-history-search-ux.md)

## Hợp đồng `1.116`

Bổ sung công cụ tạo ảnh đa tài khoản `generate_image` (`capability: 'fs.write'`), mở rộng `settings.imageSelection?: Selection | null` (ràng buộc `validAccount`, tự dọn về `null` khi đăng xuất tài khoản đang ghim), thêm hợp đồng `ImageModelStatus` / `ImageGenerationPort` (`packages/contracts/src/tools/image-generation.ts`), danh mục slash command thêm `/image-model` (alias `/imgmodel`, overlay `image-models`), đồng bộ `imageModelStatus` trên `RemoteStateSnapshot` và RPC `selectImageModel` (`REMOTE_IPC_PROTOCOL_VERSION = 6` giữ nguyên với fallback `emptyImageModelStatus()`). Envelope JSONL và SQLite `user_version = 17` giữ tương thích ngược. [ADR 0200](../adr/0200-multi-account-image-generation-and-visual-craft.md)

## Hợp đồng `1.115`

SDK thêm `UserPreferences.uiLanguage?` (`en` hoặc `vi`) vào tùy chọn người dùng và danh mục slash command thêm `/language`. Locale chỉ áp dụng ở TUI, không đổi nội dung hoặc phiên bản envelope JSONL phát ra. [ADR 0197](../adr/0197-tui-display-language.md)

## Hợp đồng `1.114`

Checkpoint bỏ nội dung cũ của file bí mật và báo rõ lý do khi không thể khôi phục file. Hook compaction nhận model và `provider_id` của mỗi đích, kể cả khi fallback. Reader vẫn hỗ trợ checkpoint và event cũ. [ADR 0191](../adr/0191-secret-file-writes-ask.md), [ADR 0193](../adr/0193-core-models-persistence-and-provider-parity.md)

## Hợp đồng `1.113`, Lõi thực thi, SQLite `v17` & Control Plane (ADR 0193, ADR 0194)

[ADR 0193](../adr/0193-core-models-persistence-and-provider-parity.md) và [ADR 0194](../adr/0194-architecture-guardrails-and-release-hardening.md) nâng `CONTRACT_VERSION` từ `'1.112'` lên **`'1.113'`** (giữ toàn bộ các phiên bản lịch sử trong `HeadlessEvent['contractVersion']`), giữ nguyên **`REMOTE_IPC_PROTOCOL_VERSION = 6`** ([remote-ipc.md](remote-ipc.md)) và nâng SQLite lên **`user_version = 17`** (6 chỉ mục thứ cấp mới, `tool_audit` retention pruning `20,000` dòng, `recover()` read-first và kiểm tra WAL động; xem [sessions-and-storage.md](sessions-and-storage.md)).

- **Tin nhắn & ngữ cảnh (`@cosmew/contracts`):**
  - Cho phép đính kèm `application/pdf` trên cả tin nhắn `user` lẫn `tool` (tối đa 8 tệp, `MAX_ATTACHMENT_BYTES = 20 MiB`; byte đính kèm user luôn tạm thời, không lưu vào journal).
  - Xuất nguồn chân lý duy nhất `CONTEXT_COMPACTION_FRACTION = 0.8`, `AUTO_COMPACT_MIN_FRACTION = 0.1`, `AUTO_COMPACT_MAX_FRACTION = 0.85`, `effectiveAutoCompactThreshold(window, env?)` và `RequestContext.autoCompactThresholdTokens?: number` đồng nhất Core, SDK, TUI và ACP.
  - Thu hẹp `supportsFastMode` trên Anthropic về dòng Claude 4+ (bao gồm `vertex-anthropic`) và mở rộng OpenAI tới `gpt-7+` (loại trừ `-nano`/`-chat*`).
  - Gỡ trường chết `GoalHostEvidence.verificationStatus` còn sót sau [ADR 0186](../adr/0186-remove-verification-feature.md).
- **Bất biến vòng lặp & telemetry (`@cosmew/core`):**
  - `deliverSteering()` tra cứu lại đúng tham chiếu mục sau `await skills?.loadPrompt(...)` và chỉ giao khi `requests > 0`, khớp tuyệt đối với `reconstructTurn()` và `retractQueuedInput()`.
  - `ExecutionGate` khóa loại trừ giữa wildcard `{kind: 'shared'}` (`keys.size === 0` như `glob`/`grep`/`lsp` không path) và `{kind: 'exclusive-keys'}` (`edit`/`write`/`apply_patch`).
  - Continuation Ledger nhận check hoàn tất qua `write_stdin`, tính `check.stale` và `resolve` theo `check.startedSeq`, tránh cắt đôi UTF-16 surrogate pair ở `boundedCommand`; `CacheTelemetry.finish()` trừ cả `cacheReadTokens` và `cacheWriteTokens`.
  - Auto-compaction ở `round === 0` loại bỏ `this.user` chưa commit khỏi `cachePrefix.messages`; thêm small-window fallback an toàn sang primary model, transient retry 1 lần và bọc `commitMidTurnCompaction()` để lỗi ghi tạm thời không làm rơi sự kiện `completed`.
- **Interactive Control Plane (Phase 4 — `cosmew web` & `cosmew acp`):**
  - `cosmew web` (loopback `127.0.0.1`) phát SSE với ring buffer 256 sự kiện, `Last-Event-ID`, backpressure và đồng bộ `responseDiscarded`, `userMessage`, `permissionExpired`, `questionResolved`, cùng đầy đủ tương tác Question/Plan/Tasks/Mode/Model/Compact/Attachments/Diff/Session CRUD qua HttpOnly cookie + dynamic 128-bit CSP nonces.
  - `cosmew acp` (ACP v1 stdio) hỗ trợ `session/list`, `session/set_model`, `session/set_config_option`, `$/cancel_request`, capability-gated question/plan approval, stateful stream redaction và các lệnh slash `/help`, `/status`, `/model`, `/diff [base]`, `/usage`, `/context`, `/compact`, `/trust`.

## Gỡ bỏ Verification Engine (contract 1.112)

[ADR 0186](../adr/0186-remove-verification-feature.md) gỡ bỏ hoàn toàn Verification Engine (`/verify`, `--verify`, các công cụ kiểm chứng host, `VerificationDialog`, `VerificationTurn`, `VerificationObserver`, `VerificationController` và bề mặt SDK/IPC kiểm chứng) và nâng `CONTRACT_VERSION` từ `'1.111'` lên `'1.112'` (giữ các phiên bản `'1.85'`..`'1.111'` trong union `HeadlessEvent['contractVersion']`).

- **`HeadlessEvent` và `ModelEvent`:** Gỡ nhánh `{type: 'verification', ...}` khỏi `HeadlessEvent`; gỡ các sự kiện `verification.started`, `verification.updated`, `verification.completed` và `textDelta.source: 'host-verification'` khỏi `ModelEvent`. `cosmew exec --json` phát phong bì JSONL `'1.85'` cho lượt đơn và `'1.90'` cho `--goal` (không còn phong bì `'1.98'`).
- **Tóm tắt phiên và biên nhận công cụ:** Gỡ `SessionSummary.verification` và `ToolResult.verification`.
- **Tương thích ngược thụ động cho dữ liệu lịch sử:** 5 sự kiện journal SQLite cũ (`verification.started`, `verification.updated`, `verification.workspace`, `verification.qaProbe`, `verification.completed`) vẫn được giải mã dạng `passthrough` trong `executionEventDataSchema` và bỏ qua êm ái khi replay (`--resume`, trước hoặc sau `turn.finished`). Trường `result.verification` cũ trên `tool.result` và `inheritedContinuation` được lược bỏ êm ái khi nạp. Khóa `verification` trong `~/.cosmew/settings.json` và `sessionVerificationModes` trong bảng `settings` của SQLite cũ được bỏ qua êm ái khi đọc. Schema SQLite giữ nguyên.
- **Cơ chế được bảo toàn:** `account_verifications` (`client.verifyAccount()`), xác thực tin cậy SHA-256 cho plugin và repository settings, `/goal` / `--goal`, hệ thống Learned Lessons (`lesson.completion`, `lesson.correction`, `textDelta {source: 'lesson-verification'}`), và nhóm mẫu hook `'verification'` không bị thay đổi.

### Lịch sử phiên bản hợp đồng gần đây (1.86–1.118)

| Contract    | Nội dung chính                                                                                                              | Trạng thái      | Tham chiếu                                                                |
| ----------- | --------------------------------------------------------------------------------------------------------------------------- | --------------- | ------------------------------------------------------------------------- |
| `1.118`     | `Provider.limits` (`contextLimit`/`outputLimit` cấp provider & per-model), bảo vệ KV-cache 3 trạng thái, vá compaction `readElision`, tương thích Responses SSE & evaluator model reasoning | Hiện hành       | [ADR 0202](../adr/0202-provider-model-limits-and-kv-cache-hardening.md)   |
| `1.117`     | Cấu hình Web Search trong TUI (`/config`, `/search`, `SecureVault`, `WebSearchStatus`) & đại tu UX `Ctrl+R`                 | Đã thay ở `1.118` | [ADR 0201](../adr/0201-web-search-tui-config-and-history-search-ux.md)    |
| `1.116`     | Công cụ tạo ảnh đa tài khoản `generate_image`, `settings.imageSelection`, `ImageModelStatus` và lệnh `/image-model` | Đã thay ở `1.117` | [ADR 0200](../adr/0200-multi-account-image-generation-and-visual-craft.md) |
| `1.115`     | Tùy chọn ngôn ngữ giao diện terminal và lệnh `/language` | Đã thay ở `1.116` | [ADR 0197](../adr/0197-tui-display-language.md) |
| `1.114`     | Checkpoint bỏ nội dung file bí mật, thông báo lỗi restore, hook compaction theo từng provider/model | Đã thay ở `1.115` | [ADR 0191](../adr/0191-secret-file-writes-ask.md), [ADR 0193](../adr/0193-core-models-persistence-and-provider-parity.md) |
| `1.113`     | Native `application/pdf` cho user, `effectiveAutoCompactThreshold`, `supportsFastMode` (Claude 4+ & `gpt-7+`), SQLite `v17`, bất biến vòng lặp/compaction/ledger và Phase 4 Web/ACP control plane | Đã thay ở `1.114` | [ADR 0193](../adr/0193-core-models-persistence-and-provider-parity.md), [ADR 0194](../adr/0194-architecture-guardrails-and-release-hardening.md) |
| `1.112`     | Gỡ bỏ hoàn toàn Verification Engine; giữ giải mã thụ động cho journal và settings lịch sử                                   | Đã thay ở `1.113` | [ADR 0186](../adr/0186-remove-verification-feature.md)                    |
| `1.111`     | Plugin Studio & Hooks Studio parity (`hooksManager`, `manageHooks`, `PluginManagementAction` mở rộng, `enabled?` trên hook) | Hiện hành       | [ADR 0184](../adr/0184-plugin-and-hooks-studio-parity.md)                 |
| `1.110`     | Giao diện MCP Studio 4 tab (`McpCatalogRecipe`, `add.previewOriginName`, `AuthWizard`)                                      | Hiện hành       | [ADR 0175](../adr/0175-mcp-studio-gui-ux.md)                              |
| `1.109`     | Tinh gọn chế độ kiểm chứng về `off` / `strict` và dọn mã chết QA/adaptive                                                   | Đã gỡ ở `1.112` | [ADR 0174](../adr/0174-streamline-verification-modes.md)                  |
| `1.108`     | Universal Multi-Harness Plugins & Remote Marketplaces (`PostToolBatch`, `HooksSnapshot` mở rộng)                            | Hiện hành       | [ADR 0167](../adr/0167-universal-plugin-format-and-remote-marketplace.md) |
| `1.106`     | Đầy đủ 5 loại hook handler và 19 sự kiện vòng đời                                                                           | Hiện hành       | [ADR 0165](../adr/0165-complete-hook-handlers-and-events.md)              |
| `1.103`     | Ngừng QA subagent và reviewer tự động; giữ dữ liệu QA lịch sử                                                               | Đã gỡ ở `1.112` | [ADR 0161](../adr/0161-retire-automated-verification-qa.md)               |
| `1.102`     | `BackgroundTask.tty` và dọn terminal nền trong `cosmew exec`                                                                | Hiện hành       | [ADR 0088](../adr/0088-background-task-display.md)                        |
| `1.101`     | `read` column continuation cho dòng dài                                                                                     | Hiện hành       | [ADR 0160](../adr/0160-read-column-continuation.md)                       |
| `1.100`     | Ngân sách Explicit Interactive QA                                                                                           | Đã gỡ ở `1.112` | [ADR 0147](../adr/0147-host-verification.md)                              |
| `1.99`      | Live cache diagnostics (`Conversation.cacheTelemetry()`)                                                                    | Hiện hành       | [ADR 0154](../adr/0154-cache-telemetry-and-instruction-reads.md)          |
| `1.86–1.98` | Host Verification Engine (verdicts, runtime/browser/UI probes, freshness, QA subagent)                                      | Đã gỡ ở `1.112` | [ADR 0147](../adr/0147-host-verification.md)                              |
| `1.86`      | Autonomous Goal Mode (`GoalEvent`, `observeGoal`, JSONL `'1.90'`)                                                           | Hiện hành       | [ADR 0149](../adr/0149-autonomous-goal-mode.md)                           |

## Plugin Studio & Hooks Studio Parity (contract 1.111)

[ADR 0184](../adr/0184-plugin-and-hooks-studio-parity.md) mở rộng hợp đồng plugin (`PluginCatalogItem`, `PluginImportSource`, `PluginDoctorReport`, nguồn cài `npm`, thông tin `lsp` và `rollback`, cùng 6 hành động mới `recommended`, `search`, `import-scan`, `import`, `doctor`, `rollback` trên `PluginManagementAction`), thêm cờ tùy chọn `enabled?: boolean` cho cả 5 loại hook handler, định nghĩa bề mặt quản trị hook (`HooksManagerSnapshot`, `HookTemplate`, `HookImportSource`, `HookTestResult`, `HookManagementAction`, `hooksManager()`, `manageHooks()`), và giữ nguyên bất biến Zero Auto-Trust / SHA-256. `CONTRACT_VERSION` nâng lên `'1.111'` (`'1.110'` giữ trong `HeadlessEvent`).

## Giao diện MCP Studio 4 tab theo phong cách GUI (contract 1.110)

[ADR 0175](../adr/0175-mcp-studio-gui-ux.md) làm lại luồng UX/UI của `/mcp` thành cửa sổ **MCP Studio** độc lập với 4 tab (`Installed`, `Browse`, `Add`, `Import`), hỗ trợ click chuột và `Tab`/`Shift+Tab`, bố cục Master-Detail 2 cột (`width >= 84`), kho `Browse` kèm tìm kiếm trực tiếp và `Playwright` `suggestedSnippet` qua `McpCatalogRecipe`, bảo toàn tham chiếu bí mật preview khi đổi tên qua `McpManagementAction` `add.previewOriginName`, và luồng `AuthWizard` hợp nhất Browser OAuth với nhập API Key/Token. `CONTRACT_VERSION` nâng lên `'1.110'` (`'1.109'` giữ trong `HeadlessEvent`).

## Universal Multi-Harness Plugins & Remote Marketplaces (contract 1.108)

[ADR 0167](../adr/0167-universal-plugin-format-and-remote-marketplace.md) adds native support for Claude Code (`.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`), OpenAI Codex CLI (`.codex-plugin/plugin.json`, `plugin.toml`, `.codex/mcp.json`, `.agents/plugins/marketplace.json`, `${CODEX_PLUGIN_ROOT}` / `${CODEX_PLUGIN_DATA}`), and DeepSeek Harness (`dsh` event aliases & shorthand hook entries), standalone `hooks.json` (with repository `.cosmew/hooks.json` SHA-256 trust gating), linear-time `O(n)` anchored regex matchers (`^Bash$`, `^(Bash|Edit)$`), hardened HTTPS Git cloning with pinned 40-hex `sha` checkout, `2048`-entry / `4 MiB` marketplace catalogs, the 20th hook event `PostToolBatch` (`PostToolExecutionBatch`), enriched `HooksSnapshot` (`installedCounts`, `untrustedRepoCount`, `untrustedPluginCount`, `diagnostics`), `cosmew plugin marketplace`, `/plugin marketplace`, TUI catalog browser/20-event `/hooks` view, and `plugin update` with automatic `'trust-changed'` revocation when content SHA-256 changes. `CONTRACT_VERSION` advances to `'1.108'` (`'1.107'` retained in `HeadlessEvent`).

## Complete Hook Handlers & Lifecycle Events (contract 1.106)

[ADR 0165](../adr/0165-complete-hook-handlers-and-events.md) expands Cosmew's hook system from 2 handler types / 13 events to all 5 handler types (`command`, `mcp_tool`, `http`, `prompt`, `agent`) and 19 lifecycle events (`PostToolUseFailure`, `PermissionRequest`, `Notification`, `ConfigChange`, `WorktreeCreate`, and `WorktreeRemove`). HTTP hooks enforce HTTPS (or explicit loopback HTTP), SSRF/DNS-pinning checks, `allowedEnvVars` scoping, and `sandbox.network.allowedDomains`; `PermissionRequest` hooks may deny or attach context but never auto-grant permissions. IPC v6, SQLite schemas, and existing `hook.ran` / `HeadlessEvent` shapes remain backward-compatible.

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
`{type: 'goal', event}` with JSONL envelope 1.90. It exits with code 4 when
the goal is `blocked` or `budget_limited`. [ADR 0149](../adr/0149-autonomous-goal-mode.md)

## Earlier shared contracts

Historical contracts **1.86–1.98**, **1.100**, **1.103**, and **1.109** ([ADR 0147](../adr/0147-host-verification.md), [ADR 0161](../adr/0161-retire-automated-verification-qa.md), [ADR 0174](../adr/0174-streamline-verification-modes.md)) previously defined and evolved the Host Verification Engine. All active verification events, tools, settings, and RPCs were removed in contract **1.112** ([ADR 0186](../adr/0186-remove-verification-feature.md)); historical SQLite journals containing `verification.*` records or `result.verification` fields and legacy settings keys remain passively decoded and ignored on replay/load.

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
- Auto compaction mặc định ở **80%** cửa sổ khả dụng (`CONTEXT_COMPACTION_FRACTION = 0.8`, điều chỉnh qua `COSMEW_AUTO_COMPACT_PCT` trong `[10%, 85%]` và `COSMEW_AUTO_COMPACT_TOKEN_LIMIT` thông qua hàm dùng chung `effectiveAutoCompactThreshold` của `@cosmew/contracts`; [ADR 0183](../adr/0183-invariant-compaction-cache-affinity-and-viewport-craft.md) và [ADR 0193](../adr/0193-core-models-persistence-and-provider-parity.md) cập nhật mốc 85% lịch sử của ADR 0063), luôn kích hoạt trước khi rút tool; `/compact [instructions]` / `CosmewClient.compact(instructions?, {signal})` → `CompactionOutcome {compacted, strategy?, tokensBefore, tokensAfter, usage, fallback?, reason?}` runs it while idle and throws `POLICY` during a turn. Usage of the summary call is counted in the turn (auto) or added to the latest agent turn receipt (`ConversationStore.addUsage`, manual).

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
