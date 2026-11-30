# ADR 0141 — Undo và redo một lượt

- Ngày: 2026-12-01
- Trạng thái: Đã triển khai
- Contract: 1.80

## Hành vi

- `/undo` chọn checkpoint trước lượt người dùng đã hoàn tất gần nhất của nhánh hiện tại.
  Hộp thoại cho biết số file sẽ đổi và liệt kê một số đường dẫn. Enter chọn **Undo**
  mặc định, phím mũi tên đổi lựa chọn và Esc hủy. Khi cần, hộp thoại thay hành động đầu
  bằng **Undo conversation only** và báo trước rằng có thay đổi file không thể hoàn tác.
  Sau khi thành công, nội dung câu hỏi đã redact trở lại ô soạn thảo để người dùng sửa.
- `/redo` khôi phục lần undo gần nhất. Nhiều lần undo tạo một ngăn xếp theo thứ tự
  ngược. Lượt mới xóa ngăn xếp của workspace. Ghi file qua Cosmew hoặc hiệu ứng
  không theo dõi được làm redo mất hiệu lực. Sai khác về nội dung, mode hoặc sự tồn
  tại của file tại đích undo khiến redo từ chối trước khi ghi.
- Undo tách phiên tại checkpoint, giữ phiên gốc và execution journal. Redo mở lại phiên
  nguồn và kiểm tra revision hai đầu. Checkpoint trước thời điểm tách vẫn được dùng
  cho lần undo kế tiếp. Chuyển phiên do undo/redo giữ chế độ quyền đang chọn và thu
  hồi session grants. `/rewind` và `/checkpoint` vẫn mở bộ chọn checkpoint.
- SDK cung cấp `previewUndo()`, `undoLast()` và `redo()`. Xác nhận từ TUI gắn với
  checkpoint đã xem. Cả ba đi qua RPC ở TUI tách tiến trình. `cosmew exec` giữ nguyên
  giao diện dòng lệnh.

## Lưu trữ và quyền

`CheckpointStore` sở hữu bảng SQLite `redo_snapshots`. Migration thêm bảng và chỉ mục
vào schema hiện hành. Sau khi dispatcher kiểm quyền, undo lưu nội dung, mode và gốc
làm việc của đúng các file sẽ ghi, cùng hash/mode dự kiến sau undo và vị trí hội thoại.
Hash/mode và sự tồn tại của file được kiểm lại trước khi ghi. Chỉ khi restore thành công,
transaction tạo phiên đích mới chuyển snapshot sang trạng thái cho phép redo. Snapshot
còn dùng được sau khi mở lại phiên đích từ một tiến trình mới. Redo ghi intent, chạy
cùng handler `restore_checkpoint`, và chỉ lấy snapshot khỏi ngăn xếp khi thành công.
`rewind_events` lưu receipt và liên kết lịch sử của các nhánh.

Dispatcher giữ kiểm tra rule, chế độ quyền, approval, audit và revalidation. Handler
chỉ nhận yêu cầu từ host và dùng `SecureFiles` để ghi. Undo/redo bỏ qua lifecycle hook
và chẩn đoán LSP trong chính thao tác restore để tránh chạy thêm tiến trình; rewind
từ bộ chọn tiếp tục dùng hook và chẩn đoán hiện hành. Tiến trình cùng dùng SQLite
kiểm tra intent restore đang chạy. Kiểm tra file cũng áp dụng cho sửa đổi bên ngoài
Cosmew. Crash hoặc lỗi ghi một phần có thể để lại file đã đổi và phiên nguồn còn
nguyên như ADR 0073. Intent chưa hoàn tất không thể redo. Không tự phát lại thao tác.

Giới hạn redo là 16 MiB mỗi snapshot, 64 MiB và 100 snapshot mỗi workspace. Nội dung
có secret đã đăng ký, hồ sơ file nhị phân, file không còn thuộc gốc đã cấp quyền hoặc
vượt giới hạn của checkpoint/patch chỉ hỗ trợ undo hội thoại. Gốc hợp lệ là workspace
hoặc working directory bổ sung còn được tin cậy. Với checkpoint cũ thiếu thông tin
gốc, restore một lượt chỉ nhận file trong workspace chính. Shell, hook chạy lệnh,
MCP và subagent có thể ghi ngoài tập checkpoint nên dùng lựa chọn hội thoại khi lượt
đã chạy các tác vụ này. Giới hạn của ADR 0073 về thư mục, symlink, file đặc biệt và
thay đổi không được theo dõi vẫn áp dụng.

## Đối chiếu upstream

Tài liệu OpenCode TUI, mục *History*, truy cập ngày 2026-12-01. URL ban đầu chuyển
hướng sang `/docs/cli/tui/`. Tài liệu xác nhận undo lượt gần nhất, khôi phục câu hỏi
vào ô soạn và redo phần vừa hoàn tác. Trang tài liệu không công bố revision.
**Needs verification** cho revision nguồn, khôi phục file ngoài Git, độ bền sau khi
khởi động lại và hành vi khi ghi một phần của OpenCode.
[Tài liệu OpenCode TUI](https://opencode.ai/docs/tui/)
