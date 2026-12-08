# ADR 0186: Gỡ bỏ hoàn toàn Verification Engine (`/verify` và `--verify`)

- **Trạng thái:** Accepted
- **Ngày:** 2026-12-08
- **Phiên bản Contract:** `1.112` (nâng từ `1.111`)
- **Thay thế / Gỡ bỏ:** [ADR 0147](0147-host-verification.md) (Host Verification), [ADR 0161](0161-retire-automated-verification-qa.md) (Retire Automated Verification QA), [ADR 0174](0174-streamline-verification-modes.md) (Streamline Verification Modes)
- **Liên quan:** [ADR 0061](0061-claude-code-permissions-and-sandbox.md) (Permissions & Settings Trust), [ADR 0087](0087-task-aware-verification.md) (Task-Aware Verification), [ADR 0125](0125-plugin-host-and-in-session-automation.md) (User Plugins), [ADR 0145](0145-continuation-ledger.md) (Continuation Ledger), [ADR 0146](0146-lessons-from-mistakes.md) (Lessons from Mistakes), [ADR 0149](0149-autonomous-goal-mode.md) (Autonomous Goal Mode), [ADR 0163](0163-exec-cached-account-verification.md) (Exec Cached Account Verification), [ADR 0165](0165-complete-hook-handlers-and-events.md) (Complete Hook Handlers & Events), [ADR 0171](0171-npm-distribution-and-self-update.md) (npm Distribution & Self-Update), [ADR 0184](0184-plugin-and-hooks-studio-parity.md) (Plugin & Hooks Studio Parity)

## Bối cảnh

Host Verification Engine được đưa vào từ [ADR 0147](0147-host-verification.md) (contract `1.86`–`1.98`) với tham vọng gắn bộ phân tích yêu cầu, ghim SHA-256 oracle, quét bề mặt sản phẩm, probe runtime (`verify_http`, `verify_terminal`, `verify_qa`, browser/UI MCP), vòng sửa bổ sung tự động và hộp thoại kiểm chứng vào trực tiếp lõi agent loop. Qua hai đợt tinh gọn trước đó — [ADR 0161](0161-retire-automated-verification-qa.md) (contract `1.103`) gỡ QA subagent/reviewer tự động và [ADR 0174](0174-streamline-verification-modes.md) (contract `1.109`) bỏ hai chế độ `light`/`adaptive`, chỉ giữ `off` (mặc định) và `strict` — bức tranh kiến trúc đã lộ rõ ba vấn đề cốt lõi:

1. **Chi phí duy trì xuyên tầng vượt quá giá trị thực tế:** Dù tắt mặc định (`off`), Verification Engine vẫn trải rộng qua toàn bộ 8 lớp của monorepo (`@cosmew/contracts`, `@cosmew/core`, `@cosmew/tools`, `@cosmew/workspace`, `@cosmew/sdk`, `@cosmew/persistence`, `apps/cli`, `apps/tui`) — bao gồm `VerificationTurn`, `VerificationObserver`, `VerificationController`, `VerificationDialog`, bộ tool `verification_plan` / `verify_http` / `verify_terminal` / `verify_qa`, trạng thái `verification` trong mọi snapshot Remote IPC, trường `SessionSummary.verification`, cấu hình `settings.json` / SQLite `sessionVerificationModes`, và một nhánh phong bì `HeadlessEvent` riêng (`"1.98"`).
2. **Trùng lặp với các cơ chế gọn nhẹ và tổng quát hơn của Cosmew:**
   - Định hướng kiểm chứng theo bản chất tác vụ và biên nhận công cụ ([ADR 0087](0087-task-aware-verification.md)) cùng chẩn đoán LSP ngay sau mỗi lần ghi đã giúp model tự chạy và xác nhận test/build trong vòng lặp chính.
   - Hệ thống **Learned Lessons** & **Continuation Ledger** ([ADR 0145](0145-continuation-ledger.md), [ADR 0146](0146-lessons-from-mistakes.md)) theo dõi ràng buộc người dùng và ngăn kết luận sớm mà không cần dựng bộ parser yêu cầu cứng hay công cụ probe riêng.
   - Hệ thống **Hooks** 20 sự kiện / 5 loại handler cùng **Hooks Studio** ([ADR 0165](0165-complete-hook-handlers-and-events.md), [ADR 0184](0184-plugin-and-hooks-studio-parity.md)) cho phép người dùng định nghĩa cổng kiểm tra tự động (`Stop`, `PostToolUse`, nhóm mẫu `'verification'`) hoàn toàn tùy biến theo từng dự án.
   - **Autonomous Goal Mode** (`/goal`, `--goal`, [ADR 0149](0149-autonomous-goal-mode.md)) xử lý gọn gàng các tác vụ nhiều lượt cần kiểm tra tiêu chí hoàn tất.
3. **Độ phức tạp không cần thiết cho người dùng và contract công khai:** Các lệnh/cờ `/verify`, `--verify`, badge trạng thái verdict và phong bì JSONL tách biệt (`"1.98"`) làm tăng diện tích bề mặt sản phẩm và tạo thêm ràng buộc không đáng có khi nâng cấp agent loop và giao diện TUI.

## Quyết định

### 1. Gỡ bỏ hoàn toàn Verification Engine trên tất cả các lớp

Cosmew gỡ sạch toàn bộ tính năng Verification Engine và nâng `CONTRACT_VERSION` từ `'1.111'` lên **`'1.112'`**:

- **`@cosmew/contracts` (`CONTRACT_VERSION = '1.112'`):**
  - Gỡ nhánh `{type: 'verification', ...}` khỏi `HeadlessEvent`; giữ các giá trị lịch sử `'1.85'`..`'1.111'` cùng `CONTRACT_VERSION` (`'1.112'`) trong union `HeadlessEvent['contractVersion']`.
  - Gỡ các sự kiện `verification.started`, `verification.updated`, `verification.completed` và nguồn `textDelta.source: 'host-verification'` khỏi `ModelEvent`.
  - Gỡ `SessionSummary.verification`, `ToolResult.verification`, khóa `sessionVerificationModes` khỏi `settingsSchema`, cùng toàn bộ kiểu/schema đặc thù của Verification Engine (`VerificationMode`, `VerificationVerdict`, `VerificationSnapshot`, `VerificationSettings`, `VerificationPlan`, v.v.).
- **`@cosmew/core`:**
  - Gỡ `VerificationTurn`, `VerificationObserver`, bộ phân tích tiêu chí kiểm chứng, cơ chế ghim SHA-256 oracle, vòng sửa bổ sung và cổng chặn hoàn tất của Verification Engine khỏi agent loop.
- **`@cosmew/tools` và `@cosmew/workspace`:**
  - Gỡ các công cụ `verification_plan`, `verify_http`, `verify_terminal`, `verify_qa` (cùng mã còn sót liên quan) và logic quét bề mặt / fingerprint workspace phục vụ riêng cho Verification Engine.
- **`@cosmew/sdk` và Remote IPC:**
  - Gỡ `VerificationController`, trường `verification` trong remote snapshot, và các phương thức/RPC kiểm chứng (`verification()`, `setVerificationMode`, `checkVerificationFreshness`, `recheckVerification`, `setVerificationOptions`, `listVerificationBrowserServers`, `applyVerificationBrowserConfig`).
- **`apps/cli`:**
  - Gỡ cờ `--verify` khỏi `cosmew`, `cosmew tui` và `cosmew exec`.
  - `cosmew exec --json` phát phong bì JSONL `'1.85'` cho lượt đơn và `'1.90'` cho `--goal` (không còn phong bì `'1.98'` hay mã thoát `3` từ verification gate; mã thoát `3` chỉ còn cho lỗi `PROVIDER_BILLING`).
- **`apps/tui`:**
  - Gỡ lệnh slash `/verify`, hộp thoại `VerificationDialog`, badge trạng thái kiểm chứng trên footer/header và các tùy chọn verification trong `/config` / `/settings`.
- **Cài đặt người dùng (`~/.cosmew/settings.json`):**
  - Gỡ khóa `verification` khỏi schema cài đặt hoạt động.

### 2. Thiết kế tương thích ngược thụ động cho dữ liệu lịch sử của người dùng

Việc gỡ bỏ Verification Engine **không làm hỏng phiên lịch sử hay tệp cấu hình hiện có** của người dùng khi nâng cấp lên bản mới:

1. **SQLite Execution Journal (`--resume` / khôi phục hội thoại):**
   - `executionEventDataSchema` trong `@cosmew/contracts` giữ 5 nhánh schema thụ động dạng `passthrough` cho các bản ghi lịch sử: `verification.started`, `verification.updated`, `verification.workspace`, `verification.qaProbe`, và `verification.completed`.
   - Bộ tái dựng journal (`@cosmew/persistence` `journal-reconstruction`) bỏ qua êm ái cả 5 loại sự kiện này — bất kể xuất hiện trước hay sau `turn.finished` — mà không ném lỗi `STORAGE` hay đánh dấu journal hỏng.
   - Khi giải mã `tool.result` và `inheritedContinuation`, hàm tiền xử lý (`stripLegacyVerificationField`) tự động lược bỏ trường `result.verification` cũ (nếu có) trước khi kiểm chuẩn theo `toolResultSchema`.
   - Phiên bản schema SQLite giữ nguyên, không cần migration phá hủy dữ liệu lịch sử.
2. **Cấu hình cũ trên đĩa và trong SQLite:**
   - Khóa `verification` còn sót trong `~/.cosmew/settings.json` được bỏ qua êm ái khi nạp cài đặt người dùng.
   - Khóa `sessionVerificationModes` còn sót trong bản ghi JSON của bảng `settings` trong SQLite được lược bỏ êm ái trong `parseStoredSettings` trước khi kiểm chuẩn với `settingsSchema`.

### 3. Ranh giới bảo toàn (100% không bị ảnh hưởng)

Việc dọn sạch Verification Engine tuân thủ ranh giới chặt chẽ để không chạm tới các cơ chế độc lập có tên gọi tương tự:

- **`account_verifications` ([ADR 0163](0163-exec-cached-account-verification.md)):** Bảng SQLite, bộ nhớ đệm TTL 24 giờ và luồng `client.verifyAccount()` xác thực tài khoản/mô hình provider.
- **Xác thực tin cậy SHA-256 ([ADR 0061](0061-claude-code-permissions-and-sandbox.md), [ADR 0125](0125-plugin-host-and-in-session-automation.md), [ADR 0171](0171-npm-distribution-and-self-update.md), [ADR 0184](0184-plugin-and-hooks-studio-parity.md), [ADR 0185](0185-opencode-full-viewport-dialog-ux.md)):** Cổng duyệt SHA-256 cho repository settings và plugin người dùng (`hooks`, `mcpServers`, `lspServers`), cũng như kiểm tra `SHA256SUMS.txt` khi tự cập nhật binary độc lập.
- **Autonomous Goal Mode (`/goal`, `--goal`, [ADR 0149](0149-autonomous-goal-mode.md)):** Toàn bộ vòng lặp mục tiêu nhiều lượt, `GoalEvent` và phong bì JSONL `'1.90'`.
- **Lệnh Git nội bộ (`git rev-parse --verify`):** Các thao tác kiểm tra tham chiếu Git trong tầng workspace/worktree.
- **Nhóm mẫu hook `'verification'` ([ADR 0184](0184-plugin-and-hooks-studio-parity.md)):** Phân loại `'verification'` trong `CURATED_HOOK_TEMPLATES` và Hooks Studio.
- **Hệ thống Learned Lessons & Continuation Ledger ([ADR 0145](0145-continuation-ledger.md), [ADR 0146](0146-lessons-from-mistakes.md)):** `lesson-turn`, `lesson-mistakes`, `ContinuationLedger`, sự kiện journal `lesson.completion` / `lesson.correction`, `responseDiscarded {reason: 'lesson'}`, và `textDelta {source: 'lesson-verification'}`.

## Bất biến bảo mật & Hệ quả

- **Bảo toàn toàn bộ bất biến bảo mật:** Đường thực thi qua `ToolDispatcher`, chế độ `plan` chỉ đọc, OS sandbox fail-closed (macOS Seatbelt / Linux Bubblewrap), redaction đầu ra và quy tắc Zero Auto-Trust cho cấu hình/plugin trong repository giữ nguyên không đổi.
- **Kiến trúc tinh gọn hơn:** Giảm mạnh mã nguồn duy trì, xóa bỏ các nhánh điều kiện đặc thù khỏi agent loop, SDK surface, Remote IPC snapshot và TUI.
- **Nâng cấp liền mạch cho người dùng:** Mọi phiên làm việc lưu trong SQLite và tệp `~/.cosmew/settings.json` từ các phiên bản trước vẫn mở lại (`--resume`) và hoạt động bình thường.
- **Lộ trình thay thế rõ ràng:** Người dùng cần cổng kiểm tra tự động sau khi sửa mã sử dụng hệ thống **Hooks** (`/hooks`, `Stop` / `PostToolUse` hook hoặc các mẫu nhóm `'verification'`), chạy lệnh kiểm thử trực tiếp qua shell trong sandbox, hoặc dùng `/goal` / `--goal` cho các mục tiêu nhiều bước.
