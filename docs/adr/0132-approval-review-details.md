# ADR 0132 — Dữ liệu xem trước trong hộp thoại duyệt quyền

- **Trạng thái** Đã chấp nhận (2026-11-29).
- **Liên quan** [ADR 0061](0061-claude-code-permissions-and-sandbox.md), [ADR 0081](0081-sandbox-defaults-like-claude-code.md), [ADR 0092](0092-outside-workspace-approval.md), [kiểm tra U4](../delivery/tui-v4/ux-audit.md#u4--hộp-thoại-duyệt-và-các-bảng-chọn).

## Quyết định

Hợp đồng 1.73 bổ sung `PermissionPromptRequest.review` tuỳ chọn. ToolDispatcher lấy CWD chuẩn hoá, URL tại bước duyệt, query hoặc arguments, lý do thoát sandbox và phạm vi ngoài workspace từ thao tác đã chuẩn bị. Dispatcher và SDK xử lý giới hạn độ dài và che bí mật. JSON arguments MCP và query string của URL che thêm các trường credential thông dụng. Preview được gửi trong snapshot và sự kiện tương tác. IPC giữ phiên bản 2 vì trường bổ sung là tuỳ chọn và các consumer IPC sử dụng cùng kiểu snapshot.

Các giá trị review chỉ phục vụ hiển thị. ToolDispatcher và SDK tiếp tục dùng target và scope hiện có để đối chiếu rule, hash và grant. Headless JSONL phát contract 1.73.

Lệnh thoát sandbox và lệnh khớp `sandbox.excludedCommands` có lựa chọn duyệt lần này hoặc cả phiên, mặc định No. Rule đã cấu hình cho lệnh excluded vẫn được xét theo luồng ADR 0061. Lệnh trong phiên có sandbox tắt theo cài đặt dùng luồng duyệt thông thường của ADR 0081, gồm rule lưu được khi phù hợp. Hành vi tương ứng của Claude Code đối với lựa chọn lưu rule trên excluded commands **Needs verification**.

Solid/OpenTUI dành vùng cố định cho đích, lựa chọn và phím hủy. Preview dài có số dòng ẩn và dùng PgUp/PgDn hoặc con lăn. Up/Down giữ vai trò đổi lựa chọn. View dùng dữ liệu review khi backend cung cấp và vẫn mở được prompt cũ.
