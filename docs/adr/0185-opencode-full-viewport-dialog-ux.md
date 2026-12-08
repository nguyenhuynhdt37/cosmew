# ADR 0185: Giao diện Full-Viewport 1 cột & Ngữ pháp UX chuẩn OpenCode cho Studio và Extensions Hub

- **Trạng thái:** Accepted
- **Ngày:** 2026-12-08
- **Phiên bản Contract:** Giữ nguyên `1.111` (không thay đổi public wire/SDK contract)
- **Liên quan:** ADR 0061 (Permissions & Settings Trust), ADR 0101 (Skill Manager), ADR 0102 (MCP Manager), ADR 0125 (User Plugins), ADR 0164 / 0165 (Hooks Runtime), ADR 0167 (Plugin Marketplaces), ADR 0175 / 0178 / 0179 (Studio TUI Chrome), ADR 0181 (Native Inline & Fullscreen), ADR 0184 (Plugin & Hooks Studio Parity)

## Bối cảnh

Sau đợt hoàn thiện tính năng của MCP Studio, Plugin Studio và Hooks Studio (`ADR 0184`), trải nghiệm thao tác thực tế trên terminal (120×40 lẫn màn hình hẹp 40×15) bộc lộ 4 nút thắt UX và kỹ thuật cốt lõi:

1. **Bố cục Master-Detail 2 cột gây chật chội và tạo bẫy tiêu điểm (focus trap):**
   - Toàn bộ các màn hình Studio (`/mcp`, `/plugin`, `/hooks`, `/skills`, `/agents`) sử dụng `MasterDetailPane` chia đôi màn hình 50/50 cùng `useMasterDetailFocus`, buộc người dùng nhấn `→` để nhảy sang cột hành động bên phải rồi nhấn `←`/`Esc` quay lại danh sách. Đường dẫn thao tác dài dòng, đường kẻ hộp dày đặc, và cột trái bị cắt ngắn mô tả trên terminal chuẩn 80–120 cột.
2. **Tìm kiếm hai chế độ (modal `/` search):**
   - Người dùng phải nhấn `/` để vào chế độ lọc hoặc nhớ các phím đơn (`t`, `x`, `r`, `1–5`) dễ xung đột với việc gõ từ khóa tìm kiếm; không thể gõ lọc trực tiếp song song với điều hướng `↑`/`↓` như mô hình command palette hiện đại.
3. **Màn hình trống khi chưa cài đặt mục nào (0 installed):**
   - Mở `/plugin`, `/mcp` hoặc `/hooks` khi chưa cài đặt mục nào dẫn vào trạng thái trống thụ động, buộc người dùng tự đoán bước tiếp theo để chuyển sang tab khám phá danh mục hoặc thư viện mẫu.
4. **Giới hạn kích thước tệp plugin còn chặn gói thực tế lớn:**
   - Mức `MAX_PLUGIN_FILE_BYTES = 2 MiB` và `MAX_PLUGIN_TOTAL_BYTES = 32 MiB` trong ADR 0184 vẫn từ chối cài đặt các plugin thực tế có tệp bundle lớn hơn 2 MiB (điển hình như `chrome-devtools-mcp`).

## Dẫn chứng Upstream

Khảo sát chỉ đọc (read-only) kiến trúc dialog TUI của OpenCode để làm chuẩn ngữ pháp tương tác và bố cục một cột, đồng thời bảo toàn kiến trúc full-viewport và mô hình bảo mật riêng của Cosmew:

- **Nguồn:** `https://github.com/anomalyco/opencode`
- **Ngày truy cập:** `2026-12-08`
- **Revision / Commit:** `6b228b485e56c30c9850649f84bf86aee9f3387e`
- **Các tệp tham chiếu:**
  - `packages/tui/src/ui/dialog.tsx` — Cấu trúc `DialogLayout`, `DialogHeader`, `DialogFooter` nền nổi 2 nhóm hành động trái/phải, khoảng lề rộng 3 ô (`inset`).
  - `packages/tui/src/ui/dialog-select.tsx` — Danh sách 1 cột với tìm kiếm trực tiếp luôn bật (`searchInTitle`), điều hướng `↑`/`↓` song song khi đang gõ, tự động làm phẳng tiêu đề nhóm khi lọc, hàng chọn full-bleed kèm thanh dẫn, hỗ trợ click chuột một chạm.
  - `packages/tui/src/ui/dialog-prompt.tsx` — Hộp nhập/dán giá trị tức thì kèm trạng thái `busy` và hành động phụ ở footer.
  - `packages/tui/src/ui/dialog-confirm.tsx` — Hộp thoại xác nhận hai nút trái/phải (`←`/`→`/`Tab`/`Enter`/`Esc`).
  - `packages/tui/src/component/dialog-mcp.tsx` — Tương tác bật/tắt nhanh bằng `Space` và danh sách trạng thái máy chủ gọn 1 dòng.
  - `packages/tui/src/component/dialog-skill.tsx` — Danh sách kỹ năng 1 cột căn cột tên + mô tả mờ, xử lý lỗi tải rõ ràng không sập hộp thoại.
  - `packages/tui/src/component/dialog-agent.tsx` — Danh sách agent gọn 1 cột với `searchInTitle`, marker `●` cho mục hiện hành và chọn trực tiếp.

> Ghi chú giới hạn bằng chứng: các tệp upstream trên là snapshot tại commit `6b228b485e56c30c9850649f84bf86aee9f3387e` ngày `2026-12-08`; Cosmew không sao chép mã nguồn upstream mà xây dựng bộ primitives phù hợp với hệ thống theme, keymap và mô hình bảo mật của Cosmew.

## Quyết định

### 1. Giữ Full-Viewport 100% kết hợp Ngữ pháp UX chuẩn OpenCode

Theo phản hồi người dùng, Cosmew **giữ nguyên chế độ chiếm 100% không gian Full-Viewport** (không thu nhỏ thành modal nổi giữa màn hình) để tối đa hóa số dòng hiển thị trên terminal lớn (`120×40`) trong khi vẫn thu gọn an toàn trên màn hình hẹp (`40×15`), kết hợp **100% ngữ pháp UX và thao tác tay chuẩn OpenCode**:

- Loại bỏ hoàn toàn bố cục chia đôi 2 cột (`MasterDetailPane`, `useMasterDetailFocus`), cột phải 50% và bẫy tiêu điểm `→`/`←` trên các màn hình Studio.
- Mọi danh sách sử dụng **tìm kiếm trực tiếp luôn bật** (`searchInTitle: true`): gõ chữ để lọc fuzzy ngay lập tức mà không cần bấm `/`, đồng thời `↑`/`↓`/`PgUp`/`PgDn` luôn hoạt động song song; nhấn `Esc` lần đầu xóa từ khóa lọc (`esc clear`), nhấn `Esc` lần hai lùi bước hoặc đóng hộp thoại.
- **Thao tác tay nhất quán:** `Space` (chế độ `whenEmpty` hoặc `always`) và `Ctrl+Space` bật/tắt nhanh ngay tại dòng; `Enter` thực thi hành động chính hoặc đẩy subview lên ngăn xếp; các phím lệnh dùng tổ hợp `Ctrl+<key>` (như `Ctrl+A`, `Ctrl+B`, `Ctrl+R`, `Ctrl+S`, `Ctrl+T`, `Ctrl+X`) để không xung đột với tìm kiếm trực tiếp; toàn bộ nút ở header, tab và footer đều hỗ trợ click chuột một chạm.

### 2. Bộ UI Primitives thống nhất (`apps/tui/src/solid/ui/`)

Chuẩn hóa 4 nhóm thành phần dùng chung cho toàn bộ các Studio và hộp thoại:

- **`OpenDialogLayout`, `OpenDialogHeader`, `OpenDialogTabs`, `OpenDialogDetailStrip`, `OpenDialogFooter` (`open-dialog.tsx`):** Bố cục full-viewport 1 cột với lề ngang thích ứng (`openDialogInset`), thanh tiêu đề/tìm kiếm 1 dòng kèm nút `esc` bấm được, thanh tab tối giản 1 dòng, vùng chi tiết cố định 2–3 dòng phía trên footer (tránh giật danh sách khi di chuyển con trỏ), và dải footer nền nổi full-bleed chia 2 nhóm (hành động cấp hộp thoại bên trái, hành động mục hiện tại bên phải).
- **`OpenDialogSelect` (`open-dialog-select.tsx`):** Danh sách 1 cột full-viewport với thanh dẫn active `┃` full-bleed, marker `●` cho trạng thái hiện hành, phân nhóm `CATEGORY` tự phẳng khi đang lọc, chấm điểm fuzzy ưu tiên tiêu đề, `Space`/`Ctrl+Space` thông minh, và chặn dán raw (`onRawPaste`) cho luồng dán JSON/URL.
- **`OpenDialogPrompt` (`open-dialog-prompt.tsx`):** Màn hình nhập liệu tức thì hỗ trợ che ký tự bí mật (`masked`), nhiều dòng (`multiline`), dán clipboard và hiển thị lỗi kiểm tra tại chỗ.
- **`OpenDialogConfirm` (`open-dialog-confirm.tsx`):** Hộp thoại xác nhận full-viewport với 2 nút trái/phải (`←`/`→`/`Tab`/`y`/`n`/`Enter`/`Esc`) và trạng thái bận (`busy`).
- **`OpenDialogErrorDetails` (`open-dialog-error.tsx`):** Trình xem chi tiết, nhật ký chẩn đoán, hồ sơ cấu hình và kết quả kiểm thử có thể cuộn toàn màn hình (`↑`/`↓`/`PgUp`/`PgDn`/con lăn chuột).

### 3. Tái thiết kế đồng bộ các màn hình Studio & Extensions Hub

- **MCP Studio (`/mcp`), Plugin Studio (`/plugin`), Hooks Studio (`/hooks`):** Chuyển toàn bộ sang `OpenDialogSelect` / `OpenDialogPrompt` / `OpenDialogConfirm` / `OpenDialogErrorDetails`. Khi 0 mục đã cài đặt, mở thẳng sang danh mục khám phá (`Browse` / `Templates` / `Events`) để loại bỏ màn hình trống; giữ đầy đủ luồng cài đặt, dán cấu hình, nhập từ công cụ khác, kiểm tra chẩn đoán (`doctor`), hoàn tác (`rollback`) và thử nghiệm hook.
- **Skills Studio (`/skills` — `apps/tui/src/solid/features/skills/index.tsx`):**
  - Danh sách 1 cột full-viewport (`searchInTitle: true`, `placeholder="Search skills…"`), thanh tab nguồn gọn `All (N) · Project (N) · Personal (N) · Built-in (N)`.
  - Mỗi hàng 1 dòng thoáng: tên kỹ năng, mô tả mờ, trạng thái `Enabled ✓` / `Name only` / `User only` / `Disabled ○` kèm ước lượng token (`~Nt`), nhóm theo nguồn (`PROJECT`, `PERSONAL`, `BUILT-IN`).
  - `Space` (`whenEmpty`) và `Ctrl+Space` xoay vòng visibility (`on → name-only → user-invocable-only → off → on`) ngay tại dòng; `Enter` mở ngăn xếp chọn 4 chế độ visibility (hoặc trình xem chi tiết đối với kỹ năng bị tác giả khóa `disableModelInvocation`); `Ctrl+S` bật/tắt sắp xếp theo ngân sách token; Detail Strip cố định 2–3 dòng hiển thị hướng dẫn chế độ hiện tại, đường dẫn tệp, ước lượng token và chẩn đoán; lỗi lưu khi đóng sử dụng `OpenDialogConfirm` (`Retry save` / `Discard changes & close`).
- **Agents Studio (`/agents` — `apps/tui/src/solid/features/agents/index.tsx`):**
  - Danh sách 1 cột full-viewport kiểu `DialogAgent` (`searchInTitle: true`, `placeholder="Search agents…"`), marker `●` cho subagent đang chạy, tabs `All / Runs / Agent Types`, giữ nguyên bất biến **0 idle `setInterval`** khi không có tiến trình con đang chạy.
  - Phím tắt `Ctrl+T` mở trực tiếp transcript (`AgentConversation`), `Ctrl+X` dừng subagent đang chạy, `Ctrl+R` làm mới; `Enter` trên child run mở danh sách hành động 1 cột (kèm chuyển sibling `←`/`→` và trình xem chi tiết đầy đủ cuộn được `OpenDialogErrorDetails`); `Enter` trên agent type mở hồ sơ đầy đủ cuộn được (`OpenDialogErrorDetails`), `Esc` lùi từng bước.
- **Extensions Hub (`/extensions` — `apps/tui/src/solid/features/extensions/index.tsx`):**
  - Thay thế khung `Rule` dày (`▔`), `PanelTabs` cũ và dòng gợi ý `Tab/Shift+Tab switch tabs` bằng thanh `OpenDialogHeader` + `OpenDialogTabs` siêu gọn 1 dòng (`MCP · Plugins · Hooks · Skills · Agents` + `esc`), loại bỏ viền đôi và không bọc thừa padding ngang.
  - Truyền lại ngân sách dòng con chính xác qua `LiveDialog` sau khi trừ chiều cao thực đo của thanh Hub để footer của mọi dialog con luôn ghim sát đáy mà không bị cắt.
  - Tránh xung đột phím `Tab` với các dialog con có tab riêng: hỗ trợ `Alt+1..5`, `Ctrl+Tab`, click chuột trên thanh Hub, và giữ `Tab`/`Shift+Tab` ở Hub khi `subflowLocked === false` (các dialog con như `SkillsDialog` và `AgentsDialog` ở chế độ `embedded` đặt tab con trong `subheader` để nhường `Tab` cho Hub).

### 4. Nâng giới hạn kích thước gói Plugin (`@cosmew/workspace`)

- Nâng `MAX_PLUGIN_FILE_BYTES` từ `2 MiB` lên **`16 MiB`** và `MAX_PLUGIN_TOTAL_BYTES` từ `32 MiB` lên **`64 MiB`** nhằm cài đặt thành công các gói thực tế có tệp bundle lớn như `chrome-devtools-mcp`, trong khi vẫn giữ trần hữu hạn chống tràn bộ nhớ/đĩa khi quét, băm SHA-256 và sao chép an toàn.

## Bất biến bảo mật được bảo toàn

Mọi nâng cấp UX đều không nới lỏng bất kỳ ranh giới tin cậy nào của Cosmew:

- **SHA-256 Trust cho Plugin và Repository Settings (`ADR 0061`, `ADR 0125`):** Dữ liệu cấu hình trong repository và plugin người dùng vẫn là dữ liệu không tin cậy; mọi thành phần thực thi của plugin (`hooks`, `mcpServers`, `lspServers`) tiếp tục ở trạng thái tạm dừng cho đến khi người dùng xác nhận đúng mã băm nội dung SHA-256 (kể cả sau cài mới, import, cập nhật và rollback).
- **Zero Auto-Trust (`ADR 0184`):** Ghi hoặc nhập hook/settings vào tệp `project` hoặc `local` không bao giờ tự động gọi `trust()`; mọi thay đổi nội dung tệp settings trong repo phải qua hộp thoại duyệt lại theo hash SHA-256 mới.
- **Plugin MCP OS Keyring Vault (`ADR 0102`, `ADR 0184`):** Máy chủ MCP do plugin khai báo tuyệt đối không đọc ngầm `process.env` của máy chủ; các giá trị bí mật do người dùng cung cấp tường minh được lưu qua OS keyring vault (`FileMcpAuthStore`, tệp tham chiếu quyền `0o600`) và tự động dọn sạch khi gỡ cài đặt plugin.
- **Fail-closed Sandbox & Redaction:** Lệnh kiểm thử và công cụ tiếp tục tôn trọng chế độ `plan`, sandbox fail-closed (không tự fallback ngoài sandbox khi lỗi), và che lọc bí mật đầu ra trước khi hiển thị lên TUI.
