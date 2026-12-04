# ADR 0161 — Ngừng QA tự động trong Cosmew

Ngày 2026-12-03. Trạng thái chấp nhận. Contract 1.103.

Cosmew bỏ QA subagent, reviewer tự động và các tùy chọn cấu hình riêng của QA
khỏi luồng sản phẩm. Host không dựng reviewer và không đưa `verify_qa` vào
danh sách công cụ. Chế độ `off`, `light`, `strict`, `adaptive`, `/verify check`,
`status`, `rounds`, `rerun` và `report` tiếp tục dùng bằng chứng của lượt chính.
Các phép kiểm cơ học vẫn qua ToolDispatcher và quy tắc quyền hiện hành.

CLI báo rõ tùy chọn `--verify-qa` và `--verify-qa-model` đã được bỏ. Lệnh cũ
trong REPL và TUI chỉ báo đã ngừng hỗ trợ. Cosmew SDK chấp nhận chỉnh số vòng
sửa cơ học, từ chối chỉnh cấu hình QA, và không dùng QA browser để sửa cấu hình
MCP. Các ứng dụng nhúng core có thể tự cung cấp reviewer qua port hiện có.

Đọc cấu hình cũ và verdict QA lịch sử vẫn được hỗ trợ. Các trường QA trong
cấu hình cũ không điều khiển lượt mới. Chạy lại kiểm tra cơ học tạo verdict dựa
trên bằng chứng mới. Lịch sử đã ghi vẫn giữ dữ liệu cũ. Schema lưu trữ và phong
bì IPC/JSONL giữ phiên bản đang dùng.

Benchmark so sánh agent dùng grader độc lập sau khi agent dừng. Các bài fixture
R01 vẫn dùng được trong benchmark đó. Báo cáo ngày 2026-12-03 chạy Cosmew với
`--verify off`, nên dữ liệu đó mô tả baseline agent loop và không đo tác động
riêng của việc gỡ QA. [Kết quả](../delivery/agent-compare-report-2026-12-03.md)
