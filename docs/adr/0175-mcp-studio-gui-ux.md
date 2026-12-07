# ADR 0175 — Thiết kế lại UX/UI `/mcp` thành cửa sổ MCP Studio trực quan (4 tab, Master-Detail, AuthWizard hợp nhất)

Ngày 2026-12-07. Trạng thái chấp nhận. Contract 1.110.
Liên quan: [ADR 0068](0068-user-mcp-scope.md), [ADR 0102](0102-mcp-manager-parity.md), [ADR 0119](0119-deferred-mcp-tool-search.md), [ADR 0174](0174-streamline-verification-modes.md).

## Bối cảnh

Trình quản lý MCP cũ tích hợp `/mcp` như một tab phụ bên trong hộp thoại `Extensions`, hiển thị danh sách 1 cột kèm các phím tắt rời rạc (`c`/`d`/`r`), giấu hàng loạt thao tác thiết yếu (sửa URL/lệnh, chẩn đoán kết nối, xóa công cụ, nhập khóa API/token) bên trong tầng menu phụ `Advanced settings`. Người dùng phổ thông gặp 4 điểm nghẽn lớn:
- Phải đi qua nhiều bước rời rạc sau khi thêm mới (thêm tắt -> bật -> kết nối -> mới phát hiện cần nhập biến hoặc đăng nhập).
- Khi dán JSON/lệnh rồi đổi tên hiển thị sang tên mới tránh trùng lặp, biến preview `cosmew-import:<uuid>` bị hủy và bắt người dùng nhập lại toàn bộ bí mật từ đầu.
- Công cụ phổ biến như Playwright chưa có lối tắt cài đặt 1 chạm từ tab duyệt tìm.
- Thao tác đăng nhập OAuth trình duyệt và nhập API key / PAT bị tách rời; khi máy chủ không hỗ trợ Dynamic Client Registration (DCR), người dùng phải tự quay ra tầng `Advanced settings` tìm mục nhập bearer token.

## Quyết định

- **Tách `/mcp` thành cửa sổ MCP Studio độc lập với 4 Tab GUI:**
  - Lệnh `/mcp [installed|browse|add|import]` (và hộp thoại tương ứng) mở trực tiếp cửa sổ `MCP Studio` với thanh `McpStudioTabs` gồm 4 tab: `Installed (N)` (gắn cờ `!` khi có mục cần xử lý), `Browse`, `Add Server`, `Import (N)`.
  - Hỗ trợ điều hướng đầy đủ bằng click chuột (`onMouseDown`), phím `Tab`/`Shift+Tab` (đăng ký chuẩn trên `Tabs`), phím `1–4` và đóng về transcript bằng `onClose` (`Closed mcp`), đồng thời giữ tương thích khi `McpDialog` được nhúng trong `ExtensionsDialog`.
  - Lệnh `/plugin`, `/hooks`, `/skills`, `/agents` tiếp tục mở `Extensions` Hub như trước.
- **Bố cục Master-Detail 2 cột thích ứng & ngôn ngữ "Zero-Jargon":**
  - Ở `Installed` khi `width >= 84`, danh sách công cụ bên trái và thẻ chi tiết + hàng nút hành động trực tiếp bên phải hiển thị song song (`→`/`Enter` chuyển tiêu điểm cột phải, `←`/`Esc` quay về cột trái, hoặc click chuột chạy hành động ngay); tự động thu gọn về 1 cột khi `width < 84`.
  - Loại bỏ hoàn toàn menu ẩn `Advanced settings`; phẳng hóa mọi thao tác trên thẻ công cụ (`Sign in…`, `Connect now`/`Reconnect`, `View tools (N)`, `API keys & headers/settings`, `Edit web address…`/`Edit command…`, `Test connection`, `Turn off`/`Turn on`, `Remove…`).
  - Thay thuật ngữ kỹ thuật nặng bằng nhãn tự nhiên (`Online service` / `Local tool`, `Needs sign-in`, `Off`, `Issue`, `Account`, `API keys & settings`).
- **Tab `Browse`, `Add & Connect`, bảo toàn `previewOriginName` và `AuthWizard` hợp nhất:**
  - `Browse` tự động tải danh sách phổ biến ngay khi mở và tích hợp `SearchBox` gõ trực tiếp tìm kiếm trên Registry, hiển thị huy hiệu `✔ Installed` cho mục đã có; khi `width >= 84` hiển thị khung xem trước chi tiết bên phải.
  - Contract `1.110` (`@cosmew/contracts`) bổ sung `McpCatalogRecipe['suggestedSnippet']` (gắn `'npx @playwright/mcp@latest'` cho `Playwright` để mở thẳng `PasteSetup` tự phân tích; giữ `tested: false, registryListed: false`) và `McpManagementAction['previewOriginName']` cho hành động `'add'`. `'1.109'` được giữ trong union `HeadlessEvent['contractVersion']`.
  - `McpConfigValues.publish()` & `McpManager.upsertServer()` hỗ trợ `previewOriginName` (kiểm tra hợp lệ `validMcpServerName` và ràng buộc chặt cùng `mcpImportIdentity(spec)`) giúp đổi tên hiển thị không làm mất preview secret `cosmew-import:<uuid>`.
  - Luồng thêm/cài đặt mặc định chọn `Add & Connect` (`enabled: true`, vẫn giữ lựa chọn `Save without connecting`), sau khi lưu thành công tự động kiểm tra trạng thái để dẫn thẳng vào `EnvEditor` (nếu thiếu biến) hoặc `AuthWizard` (nếu cần đăng nhập).
  - `AuthWizard` hợp nhất Browser OAuth và nhập API Key / Token (ẩn `••••`, lưu Keychain qua `CredentialVault`), cho phép chuyển sang nhập API Key/Token ngay lúc đang chờ trình duyệt bằng `AbortController` nội bộ, và tự động fallback mượt sang nhập API Key/Token khi OAuth metadata hoặc client registration không khả dụng.

## Bất biến bảo mật giữ nguyên

- Mọi cấu hình MCP chỉ đọc/ghi từ `~/.cosmew/mcp.json`; file cấu hình trong repository không bao giờ tự khởi chạy.
- Mọi thao tác thay đổi cấu hình vẫn yêu cầu hộp thoại xác nhận rõ đích URL/lệnh trước khi lưu hoặc kết nối.
- Mọi secret và bearer token luôn đi qua `FileMcpAuthStore` + `CredentialVault` và đăng ký với `Redactor`, không bao giờ xuất plaintext vào `mcp.json` hay nhật ký giao diện; `login` kèm `bearer` giữ nguyên giới hạn riêng cho GitHub MCP (`tests/mcp/manager.test.ts`), các máy chủ HTTP khác dùng `credentials` kèm `expectedEndpoint`.

## Hệ quả

- Người dùng mới có thể duyệt tìm, dán cấu hình README, nhập từ ứng dụng khác (Claude Desktop/Code, Cursor, VS Code, Codex, Gemini CLI, OpenCode), sửa biến thiếu và đăng nhập OAuth/API key trọn vẹn trong một cửa sổ GUI thống nhất không cần nhớ phím tắt ẩn.
- Hợp đồng `CONTRACT_VERSION` nâng từ `'1.109'` lên `'1.110'`.
