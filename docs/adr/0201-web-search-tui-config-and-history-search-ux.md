# ADR 0201 — Cấu hình Tìm kiếm Web trong TUI (`SecureVault`) & Thiết kế lại UX `Ctrl+R`

## Trạng thái

Đã chấp nhận (`CONTRACT_VERSION = '1.117'`, `REMOTE_IPC_PROTOCOL_VERSION = 6`, SQLite `user_version = 17`; hợp đồng, `WebSearchService`, Remote IPC, `/search` + `/config`, và bảng `Ctrl+R` mới đã triển khai và kiểm thử; kết nối live tới các endpoint bên thứ ba bằng tài khoản thật được ghi nhận "Needs verification").

## Bối cảnh

1. **Tìm kiếm Web (`web_search`):** Trước đây cả 4 khóa API (`EXA_API_KEY`, `TAVILY_API_KEY`, `FIRECRAWL_API_KEY`, `PARALLEL_API_KEY`) chỉ được đọc một lần từ `process.env` tại lúc khởi động, không có giao diện cấu hình trong TUI, không lưu mã hóa trong `SecureVault`, không thể ghim nhà cung cấp ưu tiên hay kiểm tra kết nối trực tiếp, và lỗi xác thực/rate-limit bị gộp thành một thông báo `TRANSPORT` chung.
2. **Tìm lịch sử lời nhắc (`Ctrl+R`):** Bảng tìm lịch sử trước đây ngược chiều điều hướng `↑`/`↓`, dùng `Ctrl+S` dễ xung đột XOFF của terminal, thiếu con trỏ chỉnh sửa giữa chuỗi lọc và không dán vào ô lọc, tràn lề phải ở khung lọc, thiếu nền highlight dòng chọn/bộ đếm/badge phân loại, và có lỗi bản địa hóa tiếng Việt (`session` bị dịch thành `mọi nơi`, mốc thời gian cố định tiếng Anh).

## Quyết định

### 1. Hợp đồng `1.117` và cấu hình Web Search bảo mật
- Nâng `CONTRACT_VERSION` lên `'1.117'` (`packages/contracts/src/models/provider.ts`) và thêm `packages/contracts/src/tools/web-search.ts` định nghĩa `WebSearchProviderId`, `WebSearchProviderPreference`, `WebSearchStatus`, `WebSearchConfigPatch`, `WebSearchTestResult`, `WebSearchPort`, và `emptyWebSearchStatus()`.
- **Tách rạch ròi metadata và bí mật:**
  - Tùy chọn nhà cung cấp (`webSearch.provider`) lưu trong tệp cấp người dùng `~/.cosmew/settings.json` qua `FileAppearanceStore` (không bao giờ đọc từ settings trong repository; không thay đổi SQLite `settingsSchema` nên tương thích ngược hoàn toàn).
  - Mọi khóa API lưu mã hóa trong `SecureVault` dưới khóa UUID v4 tất định dẫn xuất từ `SHA-256('cosmew-web-search-v1:' + provider)` (tuân thủ `credentialRefSchema`), ưu tiên `Vault > Env`, và tự đăng ký ngay vào `Redactor`. `WebSearchStatus` và `RemoteStateSnapshot` không bao giờ chứa khóa thô.
- **Áp dụng tức thì & phân loại lỗi rõ ràng:** `WebSearchClient.reconfigure()` đóng kết nối MCP cũ và khởi tạo lại ngay không cần khởi động lại phiên; `ToolDispatcher` (gồm cả subagent) đọc `searchEndpoint` động qua getter; lỗi HTTP `401`/`403` ánh xạ sang `AUTH`, HTTP `402`/`429` ánh xạ sang `RATE_LIMIT`.
- **SDK, Remote IPC & TUI:** Bổ sung `webSearchStatus()`, `updateWebSearch(patch)`, `testWebSearch(provider?, signal?)` trên `CosmewClient` và `COSMEW_CLIENT_SURFACE`; `RemoteSnapshotCache.init()` fallback `emptyWebSearchStatus()` để giữ nguyên `REMOTE_IPC_PROTOCOL_VERSION = 6`. Trong TUI bổ sung `WebSearchDialog` (dùng `OpenDialogSelect` + `OpenDialogPrompt` che ký tự), mục `Web search` trong `/config` (nhóm `Models & Providers`) và lệnh slash `/search` (alias `/web-search`, hỗ trợ `status|auto|test`).

### 2. Thiết kế lại giao diện và thao tác `Ctrl+R`
- **Thao tác phím trực giác:** Đổi đúng chiều `↓`/`Ctrl+N` đi xuống mục cũ hơn (`+1`), `↑`/`Ctrl+P` đi lên mục mới hơn (`-1`), bổ sung `PageUp`/`PageDown`, `Ctrl+R` bấm lặp duyệt mục kế tiếp có quay vòng, `Tab`/`Shift+Tab` đổi phạm vi (`Phiên này` ↔ `Dự án` ↔ `Mọi nơi`, giữ `Ctrl+S` làm alias), `Enter` đưa vào ô nhập để kiểm tra trước khi gửi, `Esc` hủy và khôi phục bản nháp.
- **Chỉnh sửa ô lọc đầy đủ:** Tái sử dụng `applyCursorEditKey`, `insertAtCursor`, `sliceCursorWindow` (`apps/tui/src/ui/input/text-cursor.ts`) hỗ trợ `←`/`→`, `Home`/`End`, `Ctrl+A`/`Ctrl+E`, `Backspace`/`Delete`, `Ctrl+W`, `Ctrl+U`, và dán trực tiếp vào ô lọc.
- **Giao diện đồng bộ design system:** Bố cục căn khít `paddingX={2}` không tràn lề, thanh tiêu đề kèm pill phạm vi bấm chuột được và bộ đếm `1/N`, dòng chọn tô nền `theme.color('selection')`, badge phân loại (`shell`, `lệnh`/`cmd`, `↵ N dòng`), chỉ báo cuộn `↑/↓`, khung xem trước phân tách có highlight từ khóa, và bản địa hóa đầy đủ EN/VI.

## Hậu quả & Phần chưa kiểm chứng
- **Hậu quả tích cực:** Người dùng cấu hình, lưu khóa mã hóa và kiểm tra kết nối Web Search ngay trong TUI mà không cần thoát phiên hay ghi khóa dạng chữ vào tệp; thao tác `Ctrl+R` nhất quán với toàn bộ các bảng chọn khác trong Cosmew.
- **Needs verification:** Thử nghiệm live trên các endpoint Exa/Tavily/Firecrawl/Parallel với tài khoản trả phí/thật của từng nhà cung cấp và kiểm thử PTY trực tiếp trên nhiều bộ mô phỏng terminal.
