# Hợp đồng giao thức IPC giữa UI và Backend (`REMOTE_IPC_PROTOCOL_VERSION = 6`)

Tài liệu này ghi nhận phiên bản hóa của kênh Bun IPC cho kiến trúc tách tiến trình theo [ADR 0129](../adr/0129-solid-opentui-split-process.md) (§2.2). Mô hình quyền theo [ADR 0061](../adr/0061-claude-code-permissions-and-sandbox.md).

SDK contract 1.73 bổ sung trường `review` tuỳ chọn trên permission prompt trong snapshot và callback UI. Trường này chứa phần hiển thị đã redact. Scope, quyết định và việc thực thi thuộc backend. [ADR 0132](../adr/0132-approval-review-details.md)

SDK contract 1.75 adds `recentModels` to the snapshot and the `fetchCustomModels`, `updateProvider`, and `removeCustomProvider` calls. `connectAccount` accepts `activate: false` to save credentials without switching the active conversation. `selectModel` accepts `freshContext` to apply selection before clearing the current conversation view. These flows require a 1.75 backend. [ADR 0135](../adr/0135-opencode-style-login-and-model-picker.md)

SDK contract 1.76 adds `responseContext` and `totalTokens` to the existing session usage snapshot and status projection. The split-process UI uses the snapshot to publish request usage alongside transcript text. The wire envelope and RPC methods stay the same. [ADR 0136](../adr/0136-opencode-usage-parity.md)

SDK contract 1.77 adds `OUTPUT_LIMIT` to the existing turn error envelope. Shell evidence capture stays inside the backend and uses the existing tool-output reference. [ADR 0137](../adr/0137-agent-turn-and-tool-reliability.md)

SDK contract 1.80 adds RPC methods `previewUndo`, `undoLast` and `redo`.
The first returns only metadata. The latter two take the standard remote AbortSignal
and send the new session snapshot on success. File snapshots remain in the backend.
The IPC envelope is unchanged. [ADR 0141](../adr/0141-one-step-undo-redo.md)

SDK contract 1.83 adds the idle-session RPC `supersedeRequirement(id, byId)`. The backend validates both
requirement IDs against the active conversation's delivered journal. The call records a user decision
about continuation only. [ADR 0145](../adr/0145-continuation-ledger.md)

SDK contract 1.84 adds `lessons` to the workspace snapshot and the RPCs `disableLesson`, `deleteLesson`,
and `resetLesson`. The existing turn stream carries `lesson.learned`, `responseDiscarded` with reason
`lesson`, and the host verification delta. Undo and user shell outcomes can include `learnedLesson`.
[ADR 0146](../adr/0146-lessons-from-mistakes.md)

SDK contract 1.85 adds `fastMode` and `fastModeSupported` to status and the remote snapshot.
The `setFastMode(enabled)` RPC changes Fast Mode for the current idle session. The setting lives
in memory for that session. [ADR 0148](../adr/0148-session-fast-mode.md)

SDK contract 1.86–1.98 previously added the `verification` snapshot field and host verification RPCs (`setVerificationMode`, `checkVerificationFreshness`, `recheckVerification`, `setVerificationOptions`, `listVerificationBrowserServers`, `applyVerificationBrowserConfig`) ([ADR 0147](../adr/0147-host-verification.md)). These verification snapshot fields, stream events, and RPCs were removed in contract `1.112` ([ADR 0186](../adr/0186-remove-verification-feature.md)).

SDK contract 1.86 also adds the active session's `goal` snapshot field (`GoalView | null`),
the `goal` event stream (`GoalEvent`, exposed via `observeGoal`), and the
`startGoal`, `pauseGoal`, `resumeGoal`, `clearGoal` and `waitForGoal` RPCs.
IPC protocol 5 requires the snapshot field and negotiates the new surface.
[ADR 0149](../adr/0149-autonomous-goal-mode.md)

IPC protocol 6 adds the `desktopNotifications` user preference, `client-focus` messages,
and typed notification events. A connected UI starts focused and reports transitions as
`{type: 'client-focus', focused}`. The backend forwards
`{type: 'event', seq, event: {type: 'notification', notification}}` to the UI regardless of
focus. Its optional background callback runs when the host has no focused UI. Notification
events are transient and use backend-generated IDs. [ADR 0150](../adr/0150-desktop-notifications.md)

SDK contract 1.115 adds optional `userPreferences.uiLanguage` (`en` or `vi`) to the existing snapshot and `updateUserPreferences` request. An absent value lets the TUI display English. The `language` onboarding checkpoint uses `completeOnboardingStep`. The IPC protocol stays at version 6. [ADR 0197](../adr/0197-tui-display-language.md)

SDK contract 1.116 bổ sung trường `imageModelStatus` (`ImageModelStatus`) vào `RemoteStateSnapshot` và đăng ký `selectImageModel` trong `COSMEW_CLIENT_SURFACE` dạng `rpcCallable: true, mutatesState: true` (`category: 'unsupported-remote'`, gọi bất đồng bộ từ client từ xa qua `remote.call('selectImageModel', ...)` / `callClient` và đẩy snapshot mới trước khi resolve). Phiên bản giao thức giữ nguyên `REMOTE_IPC_PROTOCOL_VERSION = 6`; `RemoteSnapshotCache.init()` áp dụng fallback `emptyImageModelStatus()` để tương thích ngược với các snapshot cũ không có trường này. [ADR 0200](../adr/0200-multi-account-image-generation-and-visual-craft.md)

SDK contract 1.117 bổ sung trường `webSearchStatus` (`WebSearchStatus`, chỉ chứa metadata nguồn khóa `vault|env|none`, không chứa khóa thô) vào `RemoteStateSnapshot`, đồng thời đăng ký `updateWebSearch` và `testWebSearch` dạng `rpc` (`mutatesState: true`) trên `COSMEW_CLIENT_SURFACE`. `REMOTE_IPC_PROTOCOL_VERSION = 6` được giữ nguyên và `RemoteSnapshotCache.init()` áp dụng fallback `emptyWebSearchStatus()` cho snapshot cũ. [ADR 0201](../adr/0201-web-search-tui-config-and-history-search-ux.md)

SDK contract 1.119 bổ sung trường `voiceStatus` (`VoiceStatus`, chỉ chứa metadata nguồn khóa `vault|env|account|none`, không chứa khóa thô) vào `RemoteStateSnapshot`, đồng thời đăng ký `updateVoice`, `testVoice` (`mutatesState: true`) và `transcribeVoice` (truyền payload `Uint8Array` WAV 16kHz + `AbortSignal` qua `wire-codec`) trên `COSMEW_CLIENT_SURFACE`. `REMOTE_IPC_PROTOCOL_VERSION = 6` giữ nguyên với fallback `emptyVoiceStatus()`. [ADR 0204](../adr/0204-multilingual-voice-dictation-and-routing.md)

Trường tùy chọn `sessionInterventions` (`SessionInterventionStats`: `{rejected, cancelled, reverted}`) được bổ sung vào `RemoteStateSnapshot` và đăng ký dạng `snap` (`sessionInterventions`) trên `COSMEW_CLIENT_SURFACE` để đồng bộ thống kê can thiệp người dùng của phiên đang hoạt động qua snapshot. `REMOTE_IPC_PROTOCOL_VERSION = 6` giữ nguyên; `RemoteSnapshotCache.init()` áp dụng fallback `{rejected: 0, cancelled: 0, reverted: 0}` để tương thích ngược với snapshot cũ không có trường này.

## Phiên bản

- Hằng số: `REMOTE_IPC_PROTOCOL_VERSION = 6` (`packages/sdk/src/remote/protocol.ts`).
- Handshake bắt buộc ở gói đầu tiên:
  - Client → Backend: `{type: 'hello', protocolVersion: 6}`
  - Backend → Client: `{type: 'hello-ack', protocolVersion: 6, revision, state}` hoặc `{type: 'hello-error', protocolVersion, message}`.
- Nếu lệch phiên bản, `RemoteCosmewClient.connect()` từ chối kết nối với `RemoteBackendError` (`remoteCode: 'PROTOCOL_MISMATCH'`).

## Các loại bản tin

- **Client → Backend (`RemoteClientMessage`)**:
  - `hello`, `call`, `stream-open`, `stream-attach`, `stream-detach`, `cancel`, `reverse-result`, `reverse-error`, `set-ui-handlers`, `client-focus`, `shutdown`.
- **Backend → Client (`RemoteBackendMessage`)**:
  - `hello-ack`, `hello-error`, `result`, `error`, `stream-item`, `stream-end`, `stream-error`, `snapshot`, `event`, `reverse-call`, `shutdown-ack`.

## Stream và snapshot

- `stream-item` có thể chứa nhiều fragment `textDelta` hoặc `reasoningDelta` liền kề của cùng stream và cùng loại. Host gửi theo cửa sổ 50 ms và flush trước mọi ranh giới sự kiện, kể cả prompt, hủy và shutdown. Consumer nối `text` theo thứ tự nhận và dùng `seq` của bản tin. Thông báo activity lặp lại cùng phase và detail được gộp trong lúc stream.
- `hello-ack` gửi snapshot đầy đủ. Các bản tin `snapshot` tiếp theo chỉ chứa field thay đổi so với trạng thái đã gửi cho từng kết nối. Field vắng mặt giữ giá trị cũ. Tag `{__cosmewWire: 'undefined'}` và `null` cập nhật field tường minh. Host chỉ tăng revision khi có delta cần gửi.
- Client chỉ áp dụng snapshot có revision mới hơn. `onSnapshotChanged` chỉ chạy khi có field thay đổi. Getter của UI dùng chung giá trị bất biến của field giữ nguyên từ revision trước.
- UI và backend từ cùng bản cài đặt dùng cùng phiên bản. Cơ chế gộp delta được mô tả trong [ADR 0131](../adr/0131-demand-driven-streaming-renderer.md).

## Detached local backend

IPC v6 supports several connections through `CosmewIpcHost.attachTransport()`. The POSIX CLI uses
newline-delimited JSON over a private workspace Unix socket. Frames are capped at 32 MiB by default.
Invalid JSON, invalid UTF-8 and oversized frames close the connection. Message observer errors are
isolated from the connection. The Bun IPC child uses the same v6
handshake and message formats. An optional `restartWhenIdle` flag on hello lets a compatible
endpoint retire itself on a version mismatch when its work and other connections have settled.

Detached snapshots include `activeStreamId` and `activeStreamPrompt` while a message stream is
active. Both fields are null after it settles. `{type: 'stream-attach', id}` flushes pending deltas,
replays the bounded stream suffix, and subscribes that connection to live items and the terminal
stream message. An attach for an already finished stream returns `stream-end`. The snapshot carries
the updated conversation history. `{type: 'stream-detach', id}` unsubscribes the connection and
`{type: 'cancel', id}` aborts the backend turn. Pending permission, question, and plan decisions
remain in the snapshot across disconnects, including the original permission scope hash.

The host broadcasts notification events to handshaken UIs. It invokes its background notification
callback when no connected UI reports focus. [ADR 0151](../adr/0151-detached-local-backend.md)

## Chuẩn hóa dữ liệu trên dây (`encodeWireValue` / `decodeWireValue`)

Mọi đối số, kết quả và sự kiện đều structured-clone và JSON-safe. Các kiểu không phải JSON gốc được bọc tường minh bằng khóa `__cosmewWire`:

- `undefined`, `date` (`ms`), `bigint` (`value`), `uint8array` (`base64`), `map` (`entries`), `set` (`values`), `signal` (`signalId`), `callback` (`callbackId`).
- `error`: bảo toàn trung thực `CosmewError` (`code`, `message`, `retryable`, `retryAfterMs`), `ProviderBillingError` (`providerHint`), `McpManagementError` (`code`), `UnsupportedRemoteError` (`remoteCode: 'UNSUPPORTED_REMOTE'`, `method`, `alternative`), `RemoteBackendError` (`remoteCode`, `exitCode`, `signalCode`) và `Error` chuẩn.

## Bất biến bảo mật

- Toàn bộ quyết định quyền (`ToolDispatcher`, `@cosmew/security`, xác thực `scopeHash`, hết hạn, ghi rule) ở lại tiến trình backend.
- UI chỉ nhận sự kiện / reverse-RPC hiển thị hộp thoại và gửi lại quyết định.
- Đổi cấu trúc bản tin không tương thích ngược phải tăng `REMOTE_IPC_PROTOCOL_VERSION` và cập nhật cả `RemoteCosmewClient` lẫn `CosmewIpcHost`.
