# ADR 0174 — Tinh gọn chế độ kiểm chứng (`off` | `strict`) và dọn mã chết QA

Ngày 2026-12-07. Trạng thái chấp nhận. Contract 1.109.
Liên quan: [ADR 0147](0147-host-verification.md), [ADR 0161](0161-retire-automated-verification-qa.md), [ADR 0173](0173-codebase-consolidation-and-deep-modules.md).

## Bối cảnh

Sau khi [ADR 0161](0161-retire-automated-verification-qa.md) gỡ bỏ QA subagent và reviewer tự động khỏi luồng sản phẩm, chế độ `adaptive` chỉ còn là bộ cộng điểm heuristic tĩnh phân loại `light` hoặc `strict`, trong khi mặc định `off` đã có theo dõi biên nhận sửa file ([ADR 0087](0087-task-aware-verification.md)), nhắc kiểm tra bài học ([ADR 0146](0146-lessons-from-mistakes.md)), LSP diagnostics và `Stop` hook. Với các phiên cũ còn lưu `adaptive`, câu chào hỏi hoặc hỏi đáp thông thường vẫn kích hoạt `VerificationTurn`, phát sinh quét fingerprint/ngữ cảnh thừa và dễ xuất hiện cảnh báo `⚠ Not verified` gây nhiễu. Ngoài ra, trong `@cosmew/core` và `@cosmew/tools` vẫn còn tồn tại nhiều mã chết của vòng lặp QA/reviewer.

## Quyết định

- **Chỉ giữ hai chế độ kiểm chứng sản phẩm: `off` và `strict`.**
  - `off` (mặc định): giữ nguyên đường thực thi chuẩn không có overhead kiểm chứng của host.
  - `strict`: kiểm chứng cơ học qua `ToolDispatcher` (ghim SHA-256 oracle, biên nhận ghi, kết quả test runner, runtime probes `verify_http` / `verify_terminal` / MCP người dùng, `/verify check`, `/verify rerun`, `/verify status`, `/verify rounds`, `/verify report`, và mã thoát `3` ở `cosmew exec --verify strict`).
- **Tương thích ngược cho dữ liệu lưu trữ và lịch sử:**
  - `storedVerificationModeSchema` giữ đủ `'off' | 'light' | 'strict' | 'adaptive'` để đọc cấu hình cũ trên đĩa và giải mã nguyên vẹn các verdict lịch sử trong SQLite journal (`verification.started/updated/completed`), không làm vỡ `/resume` hay `settings.json`.
  - `normalizeVerificationMode()` chuẩn hóa `'light'` và `'adaptive'` từ cấu hình người dùng hoặc cấu hình phiên cũ về `'off'`.
  - CLI `--verify light|adaptive` trả mã thoát `64` kèm thông báo đã ngừng hỗ trợ trên `stderr`; lệnh REPL và TUI `/verify light|adaptive` hiển thị thông báo hướng dẫn chuyển sang `off` hoặc `strict`.
- **Dọn mã chết QA/Reviewer/Adaptive:**
  - Xóa `verification-adaptive.ts`, `verification-review.ts`, handler/policy `verify_qa` và các nhánh `qaSubagent` / `independentReview` / `proactiveQa` khỏi `@cosmew/core`, `@cosmew/tools` và hợp đồng `ToolPort.verificationQa` / `VerificationReviewerPort`.
  - Nâng `CONTRACT_VERSION` lên `'1.109'` (`'1.108'` giữ trong union `HeadlessEvent['contractVersion']`). Schema SQLite và phong bì JSONL (`1.85`/`1.90`/`1.98`) giữ nguyên.

## Hệ quả

- Loại bỏ hoàn toàn nhiễu `⚠ Not verified` và chi phí prompt/tool ở các phiên cũ từng bật `adaptive`/`light`.
- Giao diện `/verify` và `/settings` gọn còn `Off` và `Strict`, vẫn hiển thị chính xác nhãn `resumedFromMode` và verdict chi tiết khi mở lại phiên lịch sử.
