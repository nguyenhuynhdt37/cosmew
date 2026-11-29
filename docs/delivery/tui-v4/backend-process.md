# Backend chạy ở tiến trình riêng & `RemoteCosmewClient` (ADR 0129 §2.2)

## 1. Tổng quan

Theo [ADR 0129](../../adr/0129-solid-opentui-split-process.md) (§2.2), backend Cosmew (composition root gồm `models`, `security`, `persistence`, `core`, `tools`, `workspace`, `mcp`) có thể chạy trong một tiến trình con Bun riêng biệt (`bun apps/cli/src/index.ts __backend`) giao tiếp với tiến trình UI qua kênh Bun IPC (`Bun.spawn({ipc})` ↔ `process.send`).

Tiến trình UI chỉ giữ một `RemoteCosmewClient` (`@cosmew/sdk`) triển khai cùng giao diện TypeScript `CosmewClient` như client trong cùng tiến trình. Không có bất kỳ quyết định quyền hay ghi SQLite nào bị chuyển sang tiến trình UI.

## 2. Giao thức IPC (`REMOTE_IPC_PROTOCOL_VERSION = 2`)

Định nghĩa tại [protocol.ts](../../../packages/sdk/src/remote/protocol.ts) và đặc tả phiên bản tại [remote-ipc.md](../../contracts/remote-ipc.md):

1. **Handshake**: Client gửi `hello{protocolVersion}`; backend kiểm tra phiên bản, đăng ký toàn bộ observer trên SDK client, và trả `hello-ack{protocolVersion, revision, state}` kèm `RemoteStateSnapshot` ban đầu.
2. **RPC**: `call{id, method, args}` → `result{id, value}` | `error{id, error}`. Với các RPC có thay đổi trạng thái (`mutatesState: true`), backend đẩy `snapshot` mới **trước** khi trả `result` để các getter đồng bộ phía UI đọc ngay trạng thái mới nhất không bị race condition.
3. **Snapshot đẩy từ backend**: `snapshot{revision, state}` được đẩy sau mỗi thay đổi trạng thái (coalesce theo microtask, không đẩy lặp trong lúc stream `textDelta`).
4. **Chuyển tiếp sự kiện**: `event{seq, channel, payload}` với `seq` tăng đơn điệu giữ nguyên thứ tự cho 8 kênh (`reactive`, `interaction`, `plan.proposed`, `subagent.notice`, `background.task`, `hook.ran`, `scheduled.job`, `editor.mode`).
5. **Hủy xuyên tiến trình**: `cancel{id}` truyền `AbortSignal` qua ranh giới tiến trình cho cả RPC và stream; khi consumer gọi `return()` trên async iterator, client tự gửi `cancel{id}` để backend hủy turn và abort HTTP request tới provider.
6. **Streaming (`sendMessage`)** đi từ `stream-open` qua `stream-item{seq, value}` tới `stream-end` hoặc `stream-error`. Host gom delta cùng loại trong cửa sổ 50 ms và flush ở các ranh giới theo [hợp đồng IPC v2](../../contracts/remote-ipc.md).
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

- **Mặc định BẬT** cho Solid TTY tương tác (E1, ADR0129).
- `COSMEW_BACKEND_PROCESS=0` giữ SDK trong cùng tiến trình; `--backend-process` bật tường minh.
- `COSMEW_UI=ink` dùng backend tại chỗ để tương thích UI cũ trong giai đoạn chuyển tiếp.
- `cosmew exec`, chế độ non-TTY/headless và các bộ test hiện có vẫn dùng SDK client trong cùng tiến trình.
- Phụ thuộc kiến trúc: `@cosmew/sdk` chứa protocol, bảng phân loại, `CosmewIpcHost` và `RemoteCosmewClient` (không import `apps/cli`); `apps/cli/src/backend-host.ts` là composition root duy nhất gọi `startup()` và spawn tiến trình con.

## 5. Backend hot paths

Sau khi đo CPU profile của TUI thật khi provider stream ~1.250 delta (cách nhau 25 ms), 5 điểm nóng ở tầng backend đã được tối ưu mà vẫn bảo toàn ngữ nghĩa quyền, tính nhất quán và khôi phục dữ liệu:

1. **Gom ghi `assistant.text` trong `TurnRun`** ([packages/core/src/agent/turn.ts](../../../packages/core/src/agent/turn.ts)):
   - Trước đây `handleEvent` gọi `record({type: 'assistant.text', ...})` mở 1 SQLite transaction cho từng delta (~40 transaction/giây).
   - Nay các delta `assistant.text` liên tiếp của cùng một response được gom vào bộ đệm và chỉ ghi xuống journal tối đa **1 lần mỗi 100 ms** (cả theo đồng hồ tường lẫn timer 100 ms đã `.unref()`), và **luôn flush ngay lập tức** trước mọi sự kiện không phải delta (`model.requested`, `model.completed`, `model.finished`, `tool.call`, `tool.intent`, `tool.result`), trước khi dispatch tool, trước khi turn hoàn tất/thất bại, khi hủy (`AbortSignal`) và khi tiến trình thoát (`process.once('exit')`).
   - **Ghi chú về độ bền (Durability note)**: Khôi phục sau crash giữa chừng vẫn tái dựng nguyên vẹn lịch sử hội thoại, mọi tool call/intent/result đã ghi và toàn bộ text đã flush (gắn nhãn `[incomplete response: ...]`). Khi tiến trình bị dừng đột ngột (`SIGKILL`/crash cứng) ngay lúc đang stream text, **tối đa ≤ 100 ms text mới nhất** trong bộ đệm chưa kịp flush có thể bị mất; mọi ranh giới công cụ và kết thúc turn vẫn được flush đồng bộ hoàn toàn.
2. **Cache tái dựng phiên theo high-water mark của journal** ([packages/persistence/src/event-store.ts](../../../packages/persistence/src/event-store.ts), [packages/persistence/src/session-store.ts](../../../packages/persistence/src/session-store.ts)):
   - `ExecutionJournal.recover()` và `SqliteConversations.get()`/`recover()` trước đây đọc và parse lại toàn bộ `conversation_events` + `groupEvents`/`validateTurn`/`reconstructConversation` trên mỗi lần SDK gọi `status()`, `usage()`, `context()`.
   - Nay kết quả tái dựng và `SessionRecord` được cache theo `sessionId` kết hợp chữ ký thay đổi SQLite (`PRAGMA data_version` + `total_changes()`, giới hạn LRU 16 phiên) và high-water mark `lastSeq`. Khi không có ghi mới (và không có turn đang chạy thuộc tiến trình khác cần kiểm tra `abandonDead`), `get()`/`recover()` không đọc bảng journal; khi có event mới được append, `ExecutionJournal` chỉ đọc và parse phần delta `seq > lastSeq`. Mọi thao tác append, compaction, rewind, xóa hoặc đổi phiên đều làm mới ngay lập tức, không bao giờ trả dữ liệu cũ.
3. **Cache lịch sử tác vụ nền và danh sách subagent theo revision SQLite ở tầng store** ([packages/persistence/src/background-task-history.ts](../../../packages/persistence/src/background-task-history.ts), [packages/persistence/src/session-store.ts](../../../packages/persistence/src/session-store.ts)):
   - `SqliteBackgroundTaskHistory.list()` và `SqliteConversations.listSubagentSessions()`/`getSubagentSession()` cache kết quả theo cặp `(PRAGMA data_version, total_changes())` (giới hạn LRU 16 mục, bỏ qua cache khi có subagent đang `running`), nên các lần TUI đọc `backgroundTasks()`/`subagents()` khi DB không đổi không chạy lại truy vấn SQLite hay `JSON.parse()`/Zod parse, trong khi mọi ghi trực tiếp vào store, chuyển trạng thái live trong `CommandRuntime` hay đăng ký/cập nhật subagent foreground đều phản ánh ngay lập tức mà không phụ thuộc UI event.
4. **Memoize chuẩn hóa đường dẫn sandbox theo snapshot settings** ([packages/security/src/settings.ts](../../../packages/security/src/settings.ts), [apps/cli/src/bootstrap/permission-settings.ts](../../../apps/cli/src/bootstrap/permission-settings.ts)):
   - `sandboxPathGlobs()` chỉ gọi `canonicalVariants()` (tức `realpathSync.native`) theo kiểu lazy khi thực sự có rule `Read`/`Edit` khớp.
   - `FilePermissionSettings.snapshot()` tái sử dụng cùng tham chiếu `PermissionSettingsSnapshot` khi mtime/size/ino của các file settings, trạng thái tin cậy và `sessionAdditionalDirectories` không đổi; `sandboxConfigFromSettings()` memoize `additionalDirectories`, `denyRead`, `denyWrite` qua `WeakMap<PermissionSettingsSnapshot, ...>` để settings không đổi không bao giờ gọi lại `realpathSync`.
5. **Cache cài đặt và danh sách tài khoản/provider** ([packages/persistence/src/index.ts](../../../packages/persistence/src/index.ts), [packages/models/src/accounts.ts](../../../packages/models/src/accounts.ts), [packages/models/src/registry.ts](../../../packages/models/src/registry.ts)):
   - `SqliteSettings` cache đối tượng `Settings` đã parse theo cặp `(PRAGMA data_version, total_changes())` và cung cấp `cacheKey()`, nên các lần đọc liên tiếp không chạy lại `SELECT`, `JSON.parse`, Zod schema hay `structuredClone`, đồng thời vẫn phát hiện ngay mọi ghi trong cùng tiến trình và từ tiến trình khác (như đăng xuất ở tiến trình khác).
   - `AccountManager` và `ProviderRegistry` cache danh sách và bảng tra cứu `byId`/`byAlias` theo `cacheKey()` và vô hiệu hóa ngay sau mọi thao tác ghi.
- Bằng chứng kiểm thử: [tests/contracts/backend-hot-paths.test.ts](../../../tests/contracts/backend-hot-paths.test.ts).
