# Sessions và storage contracts

## Hợp đồng `1.113`, SQLite `user_version = 17` & Control Plane hiện hành (ADR 0183–0194)

Persistence (`@cosmew/persistence`) là chủ sở hữu duy nhất mọi thao tác ghi SQLite (`~/.cosmew/provider-auth.sqlite`, quyền tệp `0600`, mở với `O_NOFOLLOW`, hỗ trợ legacy roots). Phiên bản schema hiện hành là **`user_version = 17`** (nâng transactional từ `v0`–`v16`, từ chối fail-closed nếu DB có `user_version > 17`; [ADR 0193](../adr/0193-core-models-persistence-and-provider-parity.md), [ADR 0194](../adr/0194-architecture-guardrails-and-release-hardening.md)).

### 1. SQLite `user_version = 17` — Chỉ mục, Pruning, Read-First Recovery & WAL Check

- **6 chỉ mục thứ cấp mới ở `v17`:**
  - `idx_execution_turns_conv_rev` trên `execution_turns(conversation, user_revision)`
  - `idx_execution_turns_conv_state` trên `execution_turns(conversation, state)`
  - `idx_bg_task_history_conv_updated` trên `background_task_history(conversation, updated_at DESC)`
  - `idx_tool_audit_at` trên `tool_audit(at)`
  - `idx_tool_output_archive_created` trên `tool_output_archive(created)`
  - `idx_tool_output_archive_session` trên `tool_output_archive(session)`
- **`tool_audit` retention pruning (`MAX_TOOL_AUDIT_ROWS = 20_000`):** Trong cùng giao dịch `ToolAuditStore.append()`, khi `COUNT(*) > 20,000`, các bản ghi cũ nhất theo `rowid` được cắt bớt tự động để giữ kích thước bảng audit hữu hạn mà không làm mất dấu vết gần nhất.
- **`recover()` theo mô hình read-first (`ConversationEventStore.recover`):** Chạy giao dịch đọc `deferred` trước để tránh tranh chấp write lock khi không có foreign owner đã chết; chỉ nâng lên giao dịch `.immediate()` để chạy `abandonDead()` và tái xác minh khi phát hiện `needsAbandon`.
- **WAL check động (`openPrivateDatabase`):** Thử chuyển `PRAGMA journal_mode=WAL` với `PRAGMA busy_timeout=0` (tránh treo nếu tiến trình cũ vẫn giữ rollback journal), sau đó kiểm tra `journal_mode` thực tế: chỉ đặt `PRAGMA synchronous=NORMAL` khi thực sự đang ở chế độ `wal`; mọi chế độ rollback journal khác bắt buộc giữ `PRAGMA synchronous=FULL` (kết hợp `PRAGMA cache_size=-32768`, `PRAGMA mmap_size=134217728`, `PRAGMA temp_store=MEMORY`).
- **Thống kê can thiệp người dùng theo phiên (`SessionInterventionStats`, giữ tương thích ngược `user_version = 17`):**
  - `openPrivateDatabase` bổ sung tương thích ngược hai cột tùy chọn mà không tăng `user_version`: `tool_audit.conversation TEXT` (gắn ID phiên cho bản ghi audit công cụ; bản ghi cũ giữ `NULL`) và `input_retractions.reason TEXT` (phân loại nguồn gốc thu hồi đầu vào, ví dụ `'move-to-inbox'` so với người dùng tự rút/sửa; bản ghi cũ giữ `NULL`), đồng thời bảo đảm covering index `idx_tool_audit_conv` trên `tool_audit(conversation, phase, decision, reason)`.
  - Truy vấn `getSessionInterventionStats(db, id)` (`SqliteConversations.interventionStats(id)`) tổng hợp chỉ đọc theo chuỗi phiên nguồn `lineage` (qua `rewind_events` loại trừ `redo`/`summarize`) và cây phiên con `session_tree` (gộp `subagent_sessions`): `rejected` đếm `tool_audit` thuộc `session_tree` với `phase = 'decided'`, `decision = 'deny'`, `reason = 'user'`; `cancelled` đếm `execution_turns` thuộc `lineage` có `state = 'cancelled'`; `reverted` cộng số `rewind_events` thuộc `lineage` (`scope NOT IN ('redo', 'summarize')`) với `input_retractions` thuộc `lineage` có `COALESCE(reason, 'user') <> 'move-to-inbox'`.

### 2. Auto-Compaction 80%, `effectiveAutoCompactThreshold` & Memory Hardening

- **Ngưỡng tự động nén thống nhất ([ADR 0183](../adr/0183-invariant-compaction-cache-affinity-and-viewport-craft.md), [ADR 0193](../adr/0193-core-models-persistence-and-provider-parity.md)):** Mặc định **`80%`** cửa sổ khả dụng (`CONTEXT_COMPACTION_FRACTION = 0.8`). Người dùng có thể ghi đè qua `COSMEW_AUTO_COMPACT_PCT` (kẹp trong `[10%, 85%]` bởi `AUTO_COMPACT_MIN_FRACTION` / `AUTO_COMPACT_MAX_FRACTION`) và `COSMEW_AUTO_COMPACT_TOKEN_LIMIT` (không vượt ngưỡng phần trăm). Cả Core, SDK, TUI và ACP cùng gọi `effectiveAutoCompactThreshold(window, env?)` trong `@cosmew/contracts` và truyền `RequestContext.autoCompactThresholdTokens`.
- **`memories.auto_extract`, `Redactor` & `FileMemories` hardening ([ADR 0124](../adr/0124-exec-cicd-context-rules-auto-memory-and-lsp.md), [ADR 0192](../adr/0192-security-hardening-and-trust-invariants.md)):**
  - `memories.auto_extract` thực hiện kiểm tra chống TOCTOU ngay trước mỗi lời gọi `memories().write()` (`!signal?.aborted`, `toolsEnabled()`, chế độ không phải `plan`/`review`, không bị deny `Tool(memory)`).
  - `Redactor` và `streamRedaction` mở rộng nhận diện token/khóa (`ghp_`, `github_pat_`, `glpat-`, `xox[abprs]-`, `npm_`, `pypi-AgEI`, `AIza`, `AKIA`/`ASIA`, PEM private key, JWT 3 phần). `FileMemories` lọc bí mật (gồm DB URL credentials, `Basic`, `Cookie`) trên cả `name`, `description` và `content` trước khi ghi xuống `~/.cosmew/projects/<sha256>/memory/`.

### 3. Control Plane Tương tác — `cosmew web`, `cosmew acp` & TUI `/extensions` / Inline

- **Local Web Companion (`cosmew web`, [ADR 0190](../adr/0190-local-web-companion-and-acp-control-plane.md), [ADR 0194](../adr/0194-architecture-guardrails-and-release-hardening.md)):**
  - Chỉ bind `127.0.0.1`, xác thực 256-bit Bearer token constant-time hoặc HttpOnly `SameSite=Strict` session cookie (`__cosmew_web_session`, cấp qua `POST /api/auth/session`, thu hồi qua `POST /api/auth/logout`, tối đa 32 cookie), dynamic 128-bit CSP nonces (loại bỏ `'unsafe-inline'`), kiểm tra chặt `Host`, `Origin` và `Sec-Fetch-Site`.
  - Hỗ trợ đầy đủ control plane tương tác qua cùng `Application` / `ToolDispatcher` / SQLite `v17`: Sessions (`GET`/`POST`/`PATCH`/`DELETE /api/sessions*`, `GET /api/sessions/:id/messages`), SSE (`/api/events` với ring buffer 256, `Last-Event-ID`, backpressure), Prompt/Cancel, Permissions (`/api/permissions/:id`, cấm `always`/`settings.trust`), Questions (`/api/questions/:id`), Plan & Plan Approval (`/api/plan`, `/api/plan/approval`), Tasks (`/api/tasks`), Mode (`/api/mode`, cấm `bypassPermissions`), Models/Model (`/api/models`, `/api/model`), Compact (`/api/compact`), Image Attachments (`/api/attachments`, tối đa 2 MiB), và Diff (`/api/diff?base=session|uncommitted|branch`).
- **ACP Control Plane (`cosmew acp`, [ADR 0142](../adr/0142-acp-agent-server.md), [ADR 0190](../adr/0190-local-web-companion-and-acp-control-plane.md), [ADR 0194](../adr/0194-architecture-guardrails-and-release-hardening.md)):**
  - Giao thức ACP v1 qua stdio hỗ trợ `authenticate`, `session/new`, `session/load` (atomic rollback khi lỗi), `session/list`, `session/prompt`, `session/set_mode`, `session/set_model`, `session/set_config_option` (cấm `bypassPermissions`), `session/cancel`, thông báo `$/cancel_request` cho hủy request đang bay và bỏ qua dòng trống stdio.
  - Đầy đủ slash commands (`/help`, `/status`, `/model`, `/diff [uncommitted|session|branch]` với ngân sách 32 KiB độc lập, `/usage`, `/context`, `/compact`, `/trust` + `workspaceConsent` `allow_session`/`allow_always`), stateful stream redaction qua chunk/reasoning/discard, và capability-gated interactive question/plan approval RPCs.
- **TUI `/extensions` Hub & Inline Mode ([ADR 0181](../adr/0181-gui-level-native-terminal-inline-and-fullscreen.md), [ADR 0185](../adr/0185-opencode-full-viewport-dialog-ux.md), [ADR 0194](../adr/0194-architecture-guardrails-and-release-hardening.md)):**
  - `/extensions` cung cấp cổng hợp nhất tới 5 full-viewport 1-column Studios (`/mcp`, `/plugin`, `/hooks`, `/skills`, `/agents`) sử dụng chung cửa sổ backend/IPC v6.
  - Chế độ **Inline** (`--inline`, `/view`, `Alt+V`, `split-footer` native scrollback, OSC 52 clipboard, kitty pop + `SIGHUP` + resize cleanup) vận hành trên cùng backend tách tiến trình và trạng thái phiên SQLite `v17`.

---

> PA1 provider/auth implementation is documented in [providers/auth](../subsystems/providers-and-auth.md), [ADR 0005](../adr/0005-provider-auth-product.md) and the [acceptance report](../delivery/provider-auth-acceptance.md). The full subsystem/agent protocol below remains a future design except for the implemented slices above and below.

**Historical proposal; the implemented recovery slice is specified below.** Persistence là owner mọi SQLite write; core chỉ gọi transaction ports. Không có schema SQL/migration implementation trong Phase 0.

| Entity | Fields dự kiến | Invariant |
|---|---|---|
| Session | sessionId, workspaceId, ownerId, createdAt, revision, status, configHash | Scope workspace/owner bất biến trừ migration rõ |
| Message | messageId, sessionId, role, partsRefs, parentId?, provenance, state | Không sửa message committed âm thầm |
| Run | runId, sessionId, mode, state, writerEpoch, budgets, stopReason? | Một active writer/session; CAS revision |
| Event | eventId, sessionId, sessionSeq, envelope | Append-only; unique sequence |
| Invocation | invocationId, inputHash, targetRevision, state, receiptRef | Một logical command; unknown không replay |
| Checkpoint | checkpointId, sessionSeq, transcriptRef, contextRef, configHash, workspaceSnapshotRef, pendingInvocations | Tham chiếu event prefix đã committed |
| Grant | grantId, scopeHash, policyRevision, expiry, revocation | Secrets không nằm trong grant |
| Artifact | artifactId, mediaType, contentHash, size, retention, owner | Authorization khi đọc, content không mặc định trusted |

Session states: open/archived/deleting/deleted. Run states là runtime contract. Message states: partial/committed/interrupted; partial stream snapshot không giả thành complete message. Run recovery chuyển interrupted/recovery_required, không trực tiếp running trước reconcile.

Atomic unit: append durable events + update materialized session/run revision + invocation metadata trong cùng transaction. Publish sau commit. Checkpoint chỉ tham chiếu complete transaction; workspace filesystem không atomic cùng SQLite, do đó receipt và expectedRevision bắt buộc. SQLite single-writer, WAL dự kiến cần thử Bun/OS; busy timeout hữu hạn, queue bounded; lease epoch ngăn writer cũ sau restart ghi tiếp.

Resume input: sessionId, checkpointId hoặc durable cursor, expectedRevision, principal. Output: canonical transcript, active/unknown invocations, pinned config/profiles, workspace mismatch diagnostics. Không hồi sinh approval đã expired, model stream cũ, plugin handles hoặc credential bytes.

Retention: tách event metadata, prompt/tool content, audit và artifacts; configurable deletion theo owner; tombstone trước GC references. Backups phải mã hóa khi chứa nội dung repository và không lưu tokens. SQLite không tự mã hóa; encrypted DB/OS storage còn cần chọn. Export bỏ secrets và đánh dấu schemaVersion; import là untrusted data và không chạy embedded commands.

Migrations: monotonic schemaVersion, backup/restore và exclusive migration lock, reject newer unsupported DB; không âm thầm downgrade. Durable envelope major khác DB schema version. Rebuild views từ events cần đảm bảo không replay effects.

Acceptance: power-loss giữa intent/effect/result; concurrent resume; migration interruption; disk full trước approval và trước result; artifact GC vẫn giữ checkpoint references; tenant isolation và deletion. Chi tiết [persistence subsystem](../subsystems/persistence.md).

## PA1/TUI1 schema 2 usage receipts

[ADR 0009](../adr/0009-command-telemetry-and-account-continuation.md) adds transactional `turn_receipts(conversation, revision, data)` and migrates SQLite `user_version` 0/1 to 2. Newer versions are rejected. Turn outcome, times, selection IDs, nullable usage, price provenance and optional context/quota measurements are stored; prompts, credential material and reasoning text are excluded from receipts. Pending messages and initial receipts, and completed/interrupted messages and final receipts, are atomic pairs. Intermediate reported usage/context is persisted without asserting successful completion. Unclean exits can leave pending/unfinalized receipts; the UI does not report these as completed. No fabricated history backfill. Account continuation copies only committed messages into a new session, retaining the original and clearing session permission grants.

## TUI appearance profile 2

[ADR 0011](../adr/0011-monochrome-appearance.md) replaces the previous selectable multicolor catalog with system, dark and light monochrome appearances. Schema-1 settings remain readable: retired theme/wallpaper selections migrate separately for global and current project while preserving the selected mode and unrelated settings. Existing custom-theme files are retained without being offered as active choices. No SQLite or settings schema migration is required.

## TUI appearance profile 3

[ADR 0012](../adr/0012-theme-naming-and-semantic-colors.md) uses canonical IDs `auto`, `dark`, `light` and a new default ID `auto`; the stored `mode` values and schema remain unchanged. Profile-2 IDs are accepted aliases and migrate on initialization, separately for global and active project. Dark/light surfaces retain semantic accent/status/syntax colors. Downgrading to software before profile 2 may fall back to its own default for unfamiliar IDs.

## Implemented contract 1.12 / SQLite 4

[ADR 0030](../adr/0030-durable-conversation-recovery.md) supersedes the blanket future-only status and committed-only continuation rule above. SQLite owns ordered execution turns/events and task/context checkpoints. User acceptance is durable before model work; text, call intent and actual results survive failure. Terminal lifecycle transitions and event sequence/pairing are validated. Recovery merges legacy rows and journal ranges without invoking tools. Missing outcomes are unknown or not-executed, never successful. Resume and fork preserve evidence, clear grants and require current policy/revalidation for new calls.

Schema 0–3 upgrades transactionally to 4, adding execution_turns, conversation_events, conversation_checkpoints and tool_audit.scope_hash without rewriting historical messages. Versions above 4 are rejected; no downgrade. DELETE journal / FULL sync are used, not the historical proposed WAL/lease system. Live PID ownership fences concurrent turns; PID reuse fails closed. throughRevision in context snapshots is a hashed canonical-message prefix count. Optional store methods preserve custom-port compatibility; crash recovery requires the SQLite implementation. Filesystem effects are not atomic with SQLite receipts.

P7 switches the private database to WAL with FULL synchronization. The journal commits
coalesced assistant text within 250 ms or at the existing boundaries. Each commit
records the new text and checks the turn owner atomically. See [ADR 0129 §2.4](../adr/0129-solid-opentui-split-process.md#24-journal-stream-p7-2026-11-29).

## Stored settings validation (contract 1.74)

Schema-1 settings preserve the optional reserved account field `verifiedModels` on read and
update. Validation remains strict. Invalid stored JSON or settings report `STORAGE` with the first
offending path or unknown key, using `$` for the document root. The diagnostic omits rejected values
and raw parser messages. A rejected stored row stays intact.
[ADR 0133](../adr/0133-settings-compatibility-and-fatal-startup.md)

## Command sessions (contract 1.13, SQLite unchanged at 4)

Retained command sessions are ephemeral runtime objects, not durable conversation turns. A stored sessionId is evidence only; restart cannot reconstruct a live process or approval. Running results retain task pending work; actual final outputs/status are paired and journaled. No execution is replayed from history. Older strict contract readers may reject new fields; downgrade after new events is unsupported. See ADR0032.

## One-step undo and redo (contract 1.80)

The additive `redo_snapshots` table is owned by `CheckpointStore`. It saves an inverse
patch and the source session revision before undo writes. Publishing the undo fork
and its ready snapshot shares one SQLite transaction. Redo binds authorization and
expected file state to the active fork and records a receipt before retiring the
snapshot in the same transaction. A crash with an unfinished intent leaves the
snapshot ineligible for replay. The existing checkpoint file and session size
bounds apply to redo at workspace scope. [ADR 0141](../adr/0141-one-step-undo-redo.md)


## Host verification records (introduced in 1.86; removed in 1.112)

Removed in contract `1.112` ([ADR 0186](../adr/0186-remove-verification-feature.md)). Cosmew no longer writes verification records, `ToolResult.verification`, or `sessionVerificationModes`. For backward compatibility on `--resume` and startup, historical SQLite journals containing `verification.started`, `verification.updated`, `verification.workspace`, `verification.qaProbe`, `verification.completed`, or `result.verification` fields remain passively decoded and ignored on replay, and legacy `sessionVerificationModes` entries in the SQLite `settings` table are stripped cleanly on load. The SQLite schema version is unchanged. Historical design: [ADR 0147](../adr/0147-host-verification.md).
