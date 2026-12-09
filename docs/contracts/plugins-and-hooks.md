# Extensions, plugins và hooks

## Hợp đồng triển khai hiện hành (Contract `1.113`, ADR 0120–0194)

Cosmew cung cấp User-Scoped Plugin Host (`~/.cosmew/plugins`), hệ thống Executable Lifecycle Hooks với **20 sự kiện**, và giao diện quản trị Plugin Studio (`/plugin`) + Hooks Studio (`/hooks`) + `cosmew plugin` / `cosmew hooks`. Mọi plugin và repository hook đều được coi là dữ liệu không tin cậy cho tới khi người dùng duyệt tường minh mã băm **SHA-256** hiện hành ([ADR 0120](../adr/0120-executable-hooks-and-prompt-caching.md), [ADR 0125](../adr/0125-plugin-host-and-in-session-automation.md), [ADR 0164](../adr/0164-full-lifecycle-hooks-parity.md), [ADR 0165](../adr/0165-complete-hook-handlers-and-events.md), [ADR 0167](../adr/0167-universal-plugin-format-and-remote-marketplace.md), [ADR 0184](../adr/0184-plugin-and-hooks-studio-parity.md), [ADR 0185](../adr/0185-opencode-full-viewport-dialog-ux.md), [ADR 0192](../adr/0192-security-hardening-and-trust-invariants.md), [ADR 0193](../adr/0193-core-models-persistence-and-provider-parity.md)).

### 1. Hệ thống 20 sự kiện vòng đời Hook (`HOOK_EVENTS`)

`packages/contracts/src/hooks.ts` định nghĩa chính xác **20 sự kiện vòng đời**:

| Nhóm | Sự kiện (`HOOK_EVENTS`) | Ghi chú hợp đồng & matcher |
| --- | --- | --- |
| Vòng đời tool | `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PostToolBatch` | `PreToolUse` chạy **trước** phân giải deferred helper như `lsp_rename` (với re-repair/re-prepare cho `updatedInput` và phát `PostToolUseFailure` nếu lỗi); hỗ trợ matcher neo `^...$` tuyến tính `O(n)` trên 3 sự kiện tool đơn |
| Quyền & thông báo | `PermissionRequest`, `Notification` | `PermissionRequest` chỉ được phép từ chối hoặc gắn `additionalContext` — **cấm auto-allow**; `Notification` hỗ trợ đủ 5 loại `permission_prompt \| idle_prompt \| turn_completed \| turn_failed \| auth_success` |
| Phiên & lượt chạy | `SessionStart`, `SessionEnd`, `UserPromptSubmit`, `Stop`, `Interrupt` | `SessionStart` matcher theo `source` (`startup \| resume \| clear \| compact \| fork`); `SessionEnd` theo `reason` (`exit \| clear \| close \| other`, timeout kẹp `1..5s`) |
| Ngữ cảnh & model | `PreCompact`, `PostCompact`, `PreModelRequest`, `PostModelRequest` | `PreModelRequest` / `PostModelRequest` luôn nhận đúng `modelId` đang gọi (kể cả model định tuyến `[model_routing].compact` và khi fallback về primary model theo [ADR 0193](../adr/0193-core-models-persistence-and-provider-parity.md)) |
| Subagent & worktree | `SubagentStart`, `SubagentStop`, `WorktreeCreate`, `WorktreeRemove` | Matcher trên `SubagentStart`/`SubagentStop`; thông báo vòng đời worktree cô lập |
| Cấu hình | `ConfigChange` | Matcher theo `source`: `user_settings \| project_settings \| local_settings \| plugin_settings` (`plugin_settings` kích hoạt khi cấu hình hoặc trạng thái trust của plugin thay đổi) |

- **5 loại handler (`HookHandlerType`):** `command` (chạy qua OS sandbox khi bật, hỗ trợ `commandWindows`, `async`, `onFailure`, `enabled?: boolean`), `mcp_tool` (kèm timer `unref`), `http` (chỉ HTTPS hoặc loopback HTTP tường minh, chống SSRF/DNS pinning, lọc `allowedEnvVars` và cấm nội suy các biến tiền tố nội bộ `COSMEW_*` / legacy, `response.destroy()` khi vượt giới hạn byte), `prompt` (`ProviderHookPromptEvaluator` dùng stream để tương thích provider chỉ hỗ trợ SSE), và `agent` (chỉ đọc).
- **Alias & tương thích đa-harness:** Hỗ trợ alias sự kiện `dsh` (`PreToolExecution`, `PostToolExecution`, `PostToolExecutionFailure`, `PostToolExecutionBatch`, `SessionStop`), shorthand object matcher, và file `hooks.json` độc lập (repository `.cosmew/hooks.json` vẫn chịu cổng SHA-256 trust).

### 2. Bất biến bảo mật Hook & Plugin (ADR 0185, ADR 0192, Phase 3)

- **Fail-closed Live Test (`P0-2`, [ADR 0192](../adr/0192-security-hardening-and-trust-invariants.md)):** `HookExecutor.testHook(..., {live: true})` (từ Hooks Studio hoặc `cosmew hooks test`) **từ chối cứng** chạy live đối với mọi hook có nguồn từ repository (`.cosmew/settings.json`, `.cosmew/settings.local.json`, `.cosmew/hooks.json`) hoặc plugin chưa ở trạng thái `trusted` khớp đúng mã băm SHA-256 hiện hành. Mọi hook chưa tin cậy chỉ được chạy dry-run/validation cấu trúc, không spawn tiến trình.
- **`PreToolUse` trước `lsp_rename` deferred:** Trong `ToolOrchestrator`, bước prepare đồng bộ gọn chạy trước, sau đó `PreToolUse` thực thi trước khi độ phân giải deferred của `lsp_rename` liên hệ language server; `updatedInput` từ hook đi qua lại chuỗi repair + validate + policy.
- **2-pass tar parser (ustar/pax) & fail-closed SRI (`P0-3`, [ADR 0192](../adr/0192-security-hardening-and-trust-invariants.md)):** Bộ cài đặt npm plugin (`apps/cli/src/bootstrap/plugin-remote.ts`) dùng bộ phân tích header `tar` 2 lượt do Cosmew kiểm soát hoàn toàn; từ chối tuyệt đối `symlink`, `hardlink` (`link`), block/char device, FIFO, đường dẫn tuyệt đối và path traversal (`..`). Mọi gói npm plugin bắt buộc phải có `dist.integrity` SRI hợp lệ (`sha512-...`/`sha256-...`) khớp byte-by-byte với tarball tải về; thiếu hoặc sai hash hủy cài đặt ngay, không fallback.
- **Atomic 2-step plugin swap (`packages/workspace/src/plugins.ts`, [ADR 0192](../adr/0192-security-hardening-and-trust-invariants.md)):** Cài đặt, cập nhật và rollback plugin luôn dựng trong thư mục staging cùng filesystem, xác thực cấu trúc và tính SHA-256 hoàn chỉnh trước khi đổi tên hoán đổi nguyên tử và lưu bản dự phòng rollback. Khi `plugin update` phát hiện nội dung đổi SHA-256, trust tự động thu hồi sang `'trust-changed'`.
- **Safe Default Focus cho xác nhận tin cậy (`PluginTrustConfirmDialog`, [ADR 0192](../adr/0192-security-hardening-and-trust-invariants.md)):** Hộp thoại `Approve SHA-256 Trust` trong TUI luôn đặt tiêu điểm mặc định ở `'cancel'` (`Keep Paused`); nhấn `Enter` vô ý giữ nguyên trạng thái tạm dừng an toàn. `OpenDialogConfirm` áp dụng mặc định `'cancel'` cho mọi `confirmTone` mang sắc thái nguy hiểm/cảnh báo (`'error' | 'warning' | 'bypass'`).
- **Định dạng đa-harness & giới hạn kích thước ([ADR 0167](../adr/0167-universal-plugin-format-and-remote-marketplace.md), [ADR 0185](../adr/0185-opencode-full-viewport-dialog-ux.md)):** Hỗ trợ định dạng `cosmew`, Claude Code (`.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`), Codex (`.codex-plugin/plugin.json`, `plugin.toml`, `.codex/mcp.json`, `.agents/plugins/marketplace.json`) với giới hạn `16 MiB` mỗi tệp / `64 MiB` mỗi plugin và tối đa `2048` mục / `4 MiB` cho marketplace catalog; clone Git HTTPS làm cứng và pin commit 40-hex `sha`.
- **Không chạy in-process arbitrary JS plugin:** Plugin mở rộng thông qua hooks, skills, commands, agents, MCP và LSP descriptors đã khai báo — không nạp mã JS tùy ý trực tiếp vào tiến trình core/security để bảo toàn ranh giới sandbox và vault.

---

## Đề xuất kiến trúc Phase 0 (Lịch sử tham khảo)

**Ghi chú lịch sử Phase 0:** Phần dưới đây là bản phác thảo khái niệm ban đầu trước khi mô hình User-Scoped Plugin Host & Executable Hooks (ADR 0120–0192) được chọn và triển khai; các module `extensions`/`compat-opencode`/`compat-deepseek` in-process vẫn nằm ngoài phạm vi hiện tại do ranh giới sandbox/vault.

| Record | Fields | Invariant |
| --- | --- | --- |
| ExtensionManifest | id, version, entrypoints, contractRange, hostKinds, requestedCapabilities, dependencies, configSchema, provenance | ID/version/host xác thực trước load; request không bằng grant |
| ExtensionContext | extensionId, generation, scopedLogger, configSnapshot, grantedServiceProxies, abort | Không raw DB/shell/credential/core handles |
| Registration | registrationId, kind, ownerGeneration, priority, disposer | Dispose idempotent; stale generation không callable |
| HookRequest | hookId, eventType, immutableSnapshot, deadline, runId? | Hook không mutate shared object |
| HookResult | continue/veto/transform, patch?, diagnostics | Chỉ hook được cấp transform mới đổi allowed fields |
| ServiceDescriptor | namespace, version, methods, schemas, permissionScopes | DI presence không cấp privilege |

Hook categories: observer (async, không sửa run), transform (ordered, pure hoặc side effects riêng qua dispatcher), gate (veto trong scope; không bypass deny). Hook transform args buộc normalize/schema/permission lại. Không cho phép hook tự thay successful receipt thành fake success. Skills là text + provenance + scope, không mang executable permission. Discovery paths không tự thực thi npm scripts. Xem thêm [Compatibility matrix](../compatibility/compatibility-matrix.md).
