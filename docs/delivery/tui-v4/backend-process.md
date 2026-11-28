# Backend chạy ở tiến trình riêng & `RemoteCosmewClient` (ADR 0129 §2.2)

## 1. Tổng quan

Theo [ADR 0129](../../adr/0129-solid-opentui-split-process.md) (§2.2), backend Cosmew (composition root gồm `models`, `security`, `persistence`, `core`, `tools`, `workspace`, `mcp`) có thể chạy trong một tiến trình con Bun riêng biệt (`bun apps/cli/src/index.ts __backend`) giao tiếp với tiến trình UI qua kênh Bun IPC (`Bun.spawn({ipc})` ↔ `process.send`).

Tiến trình UI chỉ giữ một `RemoteCosmewClient` (`@cosmew/sdk`) triển khai cùng giao diện TypeScript `CosmewClient` như client trong cùng tiến trình. Không có bất kỳ quyết định quyền hay ghi SQLite nào bị chuyển sang tiến trình UI.

## 2. Giao thức IPC (`REMOTE_IPC_PROTOCOL_VERSION = 1`)

Định nghĩa tại [protocol.ts](../../../packages/sdk/src/remote/protocol.ts) và đặc tả phiên bản tại [remote-ipc.md](../../contracts/remote-ipc.md):

1. **Handshake**: Client gửi `hello{protocolVersion}`; backend kiểm tra phiên bản, đăng ký toàn bộ observer trên SDK client, và trả `hello-ack{protocolVersion, revision, state}` kèm `RemoteStateSnapshot` ban đầu.
2. **RPC**: `call{id, method, args}` → `result{id, value}` | `error{id, error}`. Với các RPC có thay đổi trạng thái (`mutatesState: true`), backend đẩy `snapshot` mới **trước** khi trả `result` để các getter đồng bộ phía UI đọc ngay trạng thái mới nhất không bị race condition.
3. **Snapshot đẩy từ backend**: `snapshot{revision, state}` được đẩy sau mỗi thay đổi trạng thái (coalesce theo microtask, không đẩy lặp trong lúc stream `textDelta`).
4. **Chuyển tiếp sự kiện**: `event{seq, channel, payload}` với `seq` tăng đơn điệu giữ nguyên thứ tự cho 8 kênh (`reactive`, `interaction`, `plan.proposed`, `subagent.notice`, `background.task`, `hook.ran`, `scheduled.job`, `editor.mode`).
5. **Hủy xuyên tiến trình**: `cancel{id}` truyền `AbortSignal` qua ranh giới tiến trình cho cả RPC và stream; khi consumer gọi `return()` trên async iterator, client tự gửi `cancel{id}` để backend hủy turn và abort HTTP request tới provider.
6. **Streaming (`sendMessage`)**: `stream-open` → `stream-item{seq, value}` → `stream-end` | `stream-error`.
7. **Reverse RPC (Backend → UI)**: `reverse-call{id, target, args}` → `reverse-result` | `reverse-error` dùng cho callback UI truyền lên (`setScheduledTurnExecutor`, `quickConnectProvider.chooseModel`, `runShellCommand.onOutput`, `runBatch.onProgress`) và UI prompt handler (`onPermissionPrompt`, `onQuestionPrompt`, `onPlanApproval`).
8. **Vòng đời tiến trình**:
   - **Graceful shutdown**: `shutdown` → backend dừng streams/calls, gọi `app.shutdownCommands()` và `app.db.close()` để flush SQLite, trả `shutdown-ack` rồi thoát.
   - **Parent chết (kể cả `SIGKILL`)**: backend bắt sự kiện `disconnect` và kiểm tra `process.ppid` định kỳ (500 ms) để tự thoát sạch, không để lại tiến trình mồ côi.
   - **Backend crash**: `RemoteCosmewClient` reject toàn bộ pending RPC/stream bằng `RemoteBackendError` (`remoteCode: 'BACKEND_EXITED'`) và phát sự kiện `backend.exited` qua `onBackendExited(...)`.

## 3. Phân loại toàn bộ bề mặt `CosmewClient` (183 phương thức)

Bảng dữ liệu đầy đủ nằm tại [surface.ts](../../../packages/sdk/src/remote/surface.ts) (`COSMEW_CLIENT_SURFACE`), được kiểm tra tự động ở cả `tsc --noEmit` và test hoàn chỉnh [remote-surface.test.ts](../../../tests/contracts/remote-surface.test.ts):

| Nhóm (`RemoteSurfaceCategory`) | Số lượng | Cơ chế trên `RemoteCosmewClient` |
|---|---:|---|
| `rpc` | 34 | Gửi `call` qua IPC, trả `Promise` |
| `stream` | 1 | `sendMessage`: `stream-open` / `stream-item` / `stream-end` / `cancel` |
| `snapshot` | 65 | Đọc đồng bộ từ `RemoteStateSnapshot` mới nhất |
| `subscription` | 8 | Đăng ký lắng nghe `event` chuyển tiếp nguyên thứ tự |
| `reverse-rpc` | 4 | `setScheduledTurnExecutor`, `requestPermission`, `askUser`, `proposePlan` |
| `unsupported-remote` | 71 | Gọi đồng bộ ném `UnsupportedRemoteError` (`UNSUPPORTED_REMOTE`); dùng `client.call('<method>', ...)` (hoặc bản async riêng) |
| **Tổng** | **183** | Khớp 100% phương thức public của `CosmewClient` |

### Danh sách 71 phương thức `UNSUPPORTED_REMOTE`

Các phương thức đồng bộ có tác dụng phụ (mutation) hoặc truy vấn trực tiếp SQLite/filesystem không thể phục vụ đồng bộ an toàn từ snapshot. Gọi trực tiếp sẽ ném `UnsupportedRemoteError` (`code: 'UNSUPPORTED'`, `remoteCode: 'UNSUPPORTED_REMOTE'`) nêu rõ phương thức async thay thế (mặc định là `client.call('<tên>', ...args)`):

- **Staging & hình ảnh**: `stagePromptAttachments`, `clearPromptAttachments`, `removeImageAttachment`
- **Quyền, sandbox & thư mục làm việc**: `setPermissionMode`, `cyclePermissionMode`, `addPermissionRule`, `removePermissionRule`, `updateSandbox`, `addAdditionalDirectory`, `setToolsEnabled`, `trustWorkspace`, `revokeToolGrants`, `enqueuePermissionRequest`, `resolvePermission`, `approvePendingSettings`, `setPromptsAvailable`, `setSettingsTrustPrompts`, `reviewSettingsTrust`, `dismissPermissionDialog`
- **Chế độ, ngân sách & chỉ dẫn**: `setDefaultTurnBudget`, `setTurnBudget`, `setAdditionalInstructions`, `setMode`, `cycleMode`
- **Giao diện, theme & tùy chọn**: `updateAppearance`, `saveCustomTheme`, `removeCustomTheme`, `updateUserPreferences`, `completeOnboardingStep`, `setEditorMode`
- **Kỹ năng & workspace**: `reloadSkills`, `saveSkillOverrides`, `listWorkspaceFiles`, `getWorkspaceDiff` *(dùng `client.refreshWorkspaceDiff(options)` hoặc `client.call('getWorkspaceDiff', options)`)*, `reviewEvidence`
- **Lịch chạy, MCP & sự kiện**: `startScheduledJob`, `stopScheduledJob`, `invalidateMcpPermissions`, `notifyMcpStatusChanged`, `emitReactiveEvent`
- **Kế hoạch, câu hỏi & subagent**: `planUpdated`, `editPlanProposal`, `resolvePlanApproval`, `setUserInputAvailable`, `answerQuestion`, `dismissQuestion`, `stopSubagent`
- **Provider, tài khoản & model**: `providerAuthProgress`, `addProvider`, `validateCustomProvider`, `removeProvider`, `useAccount`, `renameAccount`, `addManualModel`, `selectModel`, `setReasoningEffort`
- **Phiên, hàng đợi & lịch sử**: `getSession`, `createSession`, `resumeSession`, `forkSession`, `deleteSession`, `clearSessionView`, `exportSession`, `submitWhileBusy`, `takeQueuedMessage`, `releaseQueuedMessage`, `sendQueuedNow`, `retractQueuedInput`, `retractQueuedEntries`, `promptHistory`, `steerMessage`

## 4. Cách bật & giới hạn hiện tại

- **Mặc định TẮT** trên nhánh hiện tại (vì React/Ink TUI hiện hữu vẫn gọi trực tiếp một số phương thức đồng bộ trong nhóm `UNSUPPORTED_REMOTE`; TUI Solid/OpenTUI sắp tới sẽ dùng `client.call(...)` và bật mặc định).
- **Cách bật (opt-in cho phiên TTY tương tác)**:
  - Biến môi trường: `COSMEW_BACKEND_PROCESS=1 bun run cosmew`
  - Hoặc cờ CLI: `bun run cosmew --backend-process`
- `cosmew exec`, chế độ non-TTY/headless và các bộ test hiện có vẫn dùng SDK client trong cùng tiến trình.
- Phụ thuộc kiến trúc: `@cosmew/sdk` chứa protocol, bảng phân loại, `CosmewIpcHost` và `RemoteCosmewClient` (không import `apps/cli`); `apps/cli/src/backend-host.ts` là composition root duy nhất gọi `startup()` và spawn tiến trình con.
