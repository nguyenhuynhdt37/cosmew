# Native renderer — phase 1

Triển khai phần chuẩn bị của [ADR 0128](../../adr/0128-native-renderer-opentui.md).
Phase 1 giữ renderer Ink cho mọi đường chạy; chưa bật OpenTUI và không thêm dependency.

- `apps/tui/src/ink/render/` là facade duy nhất import trực tiếp `ink`.
  Component, runtime, test và helper dùng đường dẫn tương đối tới facade;
  `ink-testing-library` giữ nguyên.
- `selectRendererBackend(env, isTTY)` nhận `COSMEW_RENDERER=ink|native`;
  giá trị khác mặc định `native` nếu TTY tương tác, `ink` nếu không.
  Đây chỉ là policy cho phase 2, chưa đổi backend runtime.
- CLI entry đặt `NODE_ENV=production` khi biến chưa được đặt, rồi dynamic-import
  `main.ts` để React/reconciler chưa bị nạp sớm. Giữ giá trị `test`/development
  đã đặt. Test subprocess kiểm tra module CJS thực sự đã nạp của React và
  react-reconciler, cả mặc định, production tường minh và test; test còn render
  một frame TUI thật. Bun 1.4.4 chọn JSX trước khi entry đặt NODE_ENV; loader
  `production-jsx.ts` chỉ xử lý source TSX của TUI, phát `jsx/jsxs` qua
  `Bun.Transpiler` (`react-jsx`) thay cho `jsxDEV` không tồn tại ở production.
  Không phụ thuộc tsconfig của thư mục người dùng; binary đã compile không đi
  qua loader source này.
- `useTranscript` gom text/reasoning liền kề, giữ thứ tự và thời gian phần đầu,
  publish tối đa một cập nhật stream mỗi 50 ms (không debounce trượt thời hạn).
  Event khác, kết thúc item/turn và hủy flush ngay; export lấy snapshot đã flush.
  Unmount dọn timer; dữ liệu SDK không bị trì hoãn hay sửa đổi.
- `usePermissions` memo rules theo snapshot ổn định của `useStatus` và revision
  interaction của `useDialogRefresh`: sự kiện SDK thay đổi trạng thái/quyền
  làm mới; render cục bộ do gõ phím/spinner không đọc lại file settings.
  Revision SDK vẫn làm mới khi đang stream (thay đổi rules có thể giữ nguyên
  kind `streaming`). Không thay policy hay tự cấp quyền.

Test định thời bằng fake timer kiểm tra gom delta, flush khi hoàn tất/hủy,
chuyển tool/steer, snapshot và dọn timer. Test hook dùng SDK fixture thật kiểm
tra rules không bị đọc lại khi render cục bộ và cập nhật sau thay đổi quyền.
Mục tiêu CPU, độ trễ và parity trên backend native thuộc phase 2–3:
**Needs verification**; chưa có bằng chứng đo native trong phase 1.

Môi trường agent hiện tại từ chối bind listener loopback, Seatbelt lồng nhau,
`ps` và một số ghi dưới home thật. `bun test tests` đã chạy nhưng không thể
nghiệm thu toàn bộ suite trên host bị giới hạn này; cần chạy lại trên host
cho phép các fixture OS/network. Không coi các fixture bị chặn là bằng chứng
renderer native hoặc sandbox hoạt động.
