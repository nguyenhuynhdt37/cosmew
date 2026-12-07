# ADR 0176 — Nâng cấp toàn bộ Studio/Manager sang Full-Screen GUI và bố cục Master-Detail 2 cột tương tác

Ngày 2026-12-07. Trạng thái chấp nhận.
Liên quan: [ADR 0061](0061-claude-code-permission-model.md), [ADR 0068](0068-user-mcp-scope.md), [ADR 0102](0102-mcp-manager-parity.md), [ADR 0175](0175-mcp-studio-gui-ux.md).

## Bối cảnh

Sau [ADR 0175](0175-mcp-studio-gui-ux.md) nâng cấp `/mcp` thành MCP Studio trực quan, các bảng quản trị và danh mục còn lại trong Cosmew TUI vẫn mở dạng hộp thoại nổi nửa màn hình gắn dưới transcript, chia theo bố cục 1 cột hẹp:
- Hạn chế số lượng dòng hiển thị đồng thời trên màn hình lớn (`120×40`), phải cuộn liên tục khi duyệt danh sách dài (`/models`, `/config`, `/skills`, `/hooks`, `/plugins`, `/resume`, `/help`).
- Thiếu khung xem trước trực tiếp (Live Inspector) và hàng nút thao tác rõ ràng bên cạnh item đang chọn, buộc người dùng nhấn sâu vào nhiều tầng submenu hoặc tự nhớ các phím tắt ẩn.
- Trước đây thuộc tính `OverlayEntry.fullScreen` bị gộp chung vai trò vừa điều khiển tràn khung vừa chặn phím `Esc` (`trapEscape`), khiến chỉ có `AgentConversation` bật được toàn màn hình còn mọi màn hình Studio khác không thể tận dụng viewport đầy đủ mà vẫn đóng mượt bằng `Esc`.

## Quyết định

- **Tách biệt `OverlayEntry.fullScreen` và `OverlayEntry.trapEscape` (`OverlayRouter`, `LiveDialog`, `DialogFrame`, `Panel`):**
  - Thêm `OverlayOpenOptions` (`fullScreen`, `trapEscape`), `setFullScreen` và `setTrapEscape` trong `apps/tui/src/solid/contexts/overlay.tsx`; các guard chặn `Esc` toàn cục (`use-overlay-dismissals.ts`, `use-shell-keybindings.ts`) kiểm tra `trapEscape` thay vì `fullScreen`.
  - Bổ sung context `DialogFullScreen` (`useDialogFullScreen()`) trong `dialog-layout.tsx`; khi `fullScreen` bật, `LiveDialog`, `DialogFrame`, `Panel` và `useDialogSize` tự động phủ kín `100% columns × rows`, ghim `footer` xuống đáy mà không đẩy `options` xuống đáy, đồng thời đặt lại `optionsHeight`/`footerHeight` về `0` khi không có slot tương ứng.
- **Phân định rạch ròi Full-Screen Studio vs In-Context Live Picker (`shell-dialogs.tsx`):**
  - Mở Full-Screen (`{fullScreen: true}`) cho các màn hình quản lý và trung tâm duyệt chọn: `/mcp`, `/plugins`, `/hooks`, `/skills`, `/agents`, `/models`, `/connect` (`/login`, `/accounts`, `/logout`), `/config` (`/settings`, `/status`, `/usage`, `/cost`), `/permissions`, `/sandbox`, `/resume`, `/memory`, `/tasks`, `/verify`, `/help` (`?`), `/diff` (standalone overlay), `/rewind` (`Esc Esc`), và `Command Palette`.
  - Giữ nguyên dạng khung nổi gắn dưới transcript (`INLINE_ROUTES` và `present()`) cho các luồng cần đọc kèm ngữ cảnh hội thoại trực tiếp: `permission:<id>`, `question:<id>`, `plan:<id>`, `effort`, `context`, `undo`, `themes`, và `command-choice`. Đặc biệt `/theme` giữ live preview để người dùng quan sát ngay tác động của bảng màu lên phần transcript phía trên.
- **Tạo Deep Module `<MasterDetailPane>` và `<InspectorActions>` (`apps/tui/src/solid/ui/master-detail.tsx`):**
  - Tự động chia 2 cột Master-Detail trên màn hình rộng (thường từ `width >= 84..92` và `rows >= 18`) và tự động thu gọn về 1 cột sạch đẹp trên màn hình nhỏ (`40×15`, `80×24`).
  - Hỗ trợ điều khiển tương tác hoàn chỉnh ở cột Inspector bằng click chuột (`onMouseDown`) và bàn phím (`useMasterDetailFocus`):
    - Các màn hình không dùng mũi tên ngang tự nhận `→`/`←` chuyển tiêu điểm giữa danh sách và thẻ hành động.
    - Các màn hình đã gắn sẵn phím `←/→` cho tab hoặc chỉnh giá trị inline (`Settings`, `Permissions`, `Sandbox`, `Models`, `Help`) sử dụng `arrowFocus={false}` để chuyển tiêu điểm bằng `Alt+→`/`Alt+←` mà không xung đột phím.
  - Áp dụng quy tắc **Clean Labels**: ở chế độ 2 cột, cột danh sách bên trái ẩn `description` dài (giữ `keywords` để tìm kiếm đầy đủ) nhằm tránh `ListPicker` cắt cụt nhãn, đồng thời chuyển toàn bộ mô tả chi tiết, trạng thái, cảnh báo và thao tác sang Live Inspector bên phải.

## Bất biến bảo mật giữ nguyên

- Mọi tool call, file operation và lệnh shell tiếp tục đi qua `ToolDispatcher` không có đường vòng.
- Cổng tin cậy SHA-256 cho repository settings/plugins (`/permissions`, `/plugins`) vẫn không thể duyệt ngầm qua `Enter`; mọi thao tác duyệt hoặc vượt sandbox giữ nguyên xác nhận tường minh.
- Cấu hình MCP chỉ đọc/ghi tại `~/.cosmew/mcp.json`; mọi token/credential đi qua `CredentialVault` và bộ lọc `safeText`/`Redactor` trong cả cột trái lẫn Live Inspector cột phải.

## Hệ quả

- Toàn bộ hệ thống Studio trong Cosmew TUI thống nhất trải nghiệm GUI hiện đại, tận dụng tối đa màn hình rộng (`120×40`), hiển thị chi tiết trực tiếp không cần nhớ phím tắt ẩn nhưng vẫn bảo đảm gọn khung trên thiết bị hẹp (`40×15`, `80×24`).
- Các luồng kiểm duyệt quyền, hỏi đáp, kế hoạch, nỗ lực mô hình và chọn theme giữ nguyên khả năng đối chiếu trực tiếp với transcript.
