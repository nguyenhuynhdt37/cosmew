# ADR 0178 — Chuẩn hóa toàn bộ Studio TUI theo khuôn mẫu MCP Studio và tối ưu hiệu năng tối đa

Ngày 2026-12-07. Trạng thái chấp nhận.
Liên quan: [ADR 0131](0131-demand-driven-streaming-renderer.md), [ADR 0159](0159-lightweight-runtime.md), [ADR 0175](0175-mcp-studio-gui-ux.md), [ADR 0176](0176-fullscreen-studio-dialogs.md), [ADR 0177](0177-gui-workflows-and-interactive-chrome.md).

## Bối cảnh

Sau [ADR 0175](0175-mcp-studio-gui-ux.md) thiết kế `/mcp` theo giao diện Studio 4 tab trực quan và [ADR 0176](0176-fullscreen-studio-dialogs.md)–[ADR 0177](0177-gui-workflows-and-interactive-chrome.md) mở rộng bố cục 2 cột Full-Screen, giao diện các Studio còn lại trong Cosmew TUI vẫn tồn tại 4 điểm chưa đồng nhất và 1 điểm suy giảm hiệu năng nhẹ trên đường stream nóng:

- `Plugins` (`/plugins`) vẫn là danh sách phẳng có action rows lẫn trong list thay vì kiến trúc 4 tab tách bạch như `MCP Studio`; các Studio khác (`Hooks`, `Skills`, `Agents`, `Tasks`, `Sessions`, `Memory`, `Models`, `Connect`, `Permissions`, `Settings`, `Sandbox`) dùng hỗn hợp `PanelTabs` cũ hoặc không có thanh tab, không đồng nhất về số đếm, dấu chú ý `!` và thẻ xử lý sự cố kèm `Quick fix`.
- Một số màn hình 2 cột (`Models`, `Agents`, `Tasks`, `Sessions`, `Memory`, `Connect`) vẫn đặt chuỗi gợi ý `hint` của `ListPicker` bên trong cột trái hẹp, gây gãy dòng khó đọc (như `Alt+→\nactions` trong `model-120x40.txt`).
- Mỗi Studio tự dựng riêng dòng tổng quan, trạng thái rỗng và khung cảnh báo dẫn đến trùng lặp cấu trúc và thừa Yoga node.
- Trong [ADR 0177](0177-gui-workflows-and-interactive-chrome.md), việc tách từng chip của `ComposerFooter` thành các `<Box>`/`<Text>` riêng để bấm chuột làm tăng `~14–20` Yoga node trên đường stream nóng, đẩy `stream rest` UI CPU trên host từ `4.1%` lên `4.7%`.

## Quyết định

- **Tạo bộ Studio Chrome dùng chung siêu nhẹ (`apps/tui/src/solid/ui/studio-chrome.tsx`):**
  - `<StudioTabs<T>>`: thanh tab chuẩn MCP Studio hỗ trợ nhãn gọn ở màn hình hẹp (`compactLabel` khi `width < 52`), số đếm `(N)`, dấu chú ý ` !` với màu `warning`, chế độ `NO_COLOR`/`16`/`256`/`truecolor`, phân biệt `embedded` (không cướp `Tab`/`Shift+Tab` khỏi `ExtensionsDialog`), click chuột trái (`isPrimaryClick` + `stopPropagation()` + `useInputEnabled()`), và phím nhảy `1–N` an toàn (tắt ở các picker có gõ lọc chữ số).
  - `<StudioOverview>`: gói toàn bộ tóm tắt tổng + các phân đoạn màu ngữ nghĩa (` · `) vào **đúng 1 Yoga `<Text>` node**.
  - `<StudioProblemCard>`: chuẩn hóa thẻ cảnh báo `⚠ <title>`, mô tả ngắn gọn và nút `Quick fix` bấm chuột trực tiếp trong Inspector bên phải.
  - `<StudioEmptyState>`: khung giới thiệu trạng thái rỗng 1 node `<Text>` memoize `wrapText`.
  - Chuyển `McpStudioTabs` sang bọc `<StudioTabs>` (giữ 100% từng pixel cũ, 0 thay đổi snapshot MCP).
- **Nâng cấp `Plugins Studio` (`/plugins`) lên chuẩn 4-Tab GUI giống MCP Studio:**
  - 4 tab `<StudioTabs>`: `Installed (N) !` · `Browse (K)` · `Install` · `Marketplaces (M)`, lazy-mount bằng `<Switch>`/`<Match>` (tab ẩn = `0` Yoga node).
  - Tab `Installed` hiển thị `<StudioOverview>`, `<StudioEmptyState>` kèm lối vào nhanh khi rỗng, Inspector hiển thị `SHA-256` 12 ký tự kèm `trustState` và `<StudioProblemCard>` với `Quick fix` bấm chuột duyệt tin cậy qua `client.managePlugin`.
  - Tab `Browse` hỗ trợ chuyển nhanh giữa nhiều marketplace qua `<PillBar compact>` hoặc hướng dẫn thêm marketplace chính thức/tùy chỉnh khi trống; tab `Install` dùng bố cục 2 cột `<MasterDetailPane arrowFocus={false}>` kèm hướng dẫn định dạng nguồn và cổng bảo mật SHA-256; tab `Marketplaces` giữ quản lý catalog 2 cột.
- **Chuẩn hóa 10 Studio còn lại cùng ngôn ngữ MCP Studio & sửa dứt điểm lỗi gãy dòng footer cột trái:**
  - `Hooks` (`/hooks`): 2 tab (`Active Hooks (N) !` · `Lifecycle Events (20)`, giữ phím `v` tương thích ngược), `<StudioOverview>` và `<StudioProblemCard>` cho untrusted plugin/repo hooks (`b`/`p`).
  - `Skills` (`/skills`): 4 tab lọc nguồn (`All` · `Project` · `Personal` · `Built-in`), memoize 1 lần bảng kích thước token `Buffer.byteLength`, `<StudioOverview>` và `<StudioEmptyState>` chỉ rõ đường dẫn `.cosmew/skills/<name>/SKILL.md` trên mọi kích thước màn hình.
  - `Agents` (`/agents`) & `Tasks` (`/tasks`): 3 tab lọc (`All` · `Runs` · `Agent Types` và `All` · `Running` · `Completed`), `<StudioOverview>`, `<StudioProblemCard>` cho run/task lỗi, definition error, tools disabled hoặc chờ duyệt quyền; giữ `0` idle `setInterval`.
  - `Sessions` (`/resume`) & `Memory` (`/memory`): `<StudioTabs>` (`All Sessions` · `Active Chat` · `+ New Chat` và `Memories` · `Lessons !` · `Open Folder`) chuyển bằng click & `Tab`/`Shift+Tab` (không cướp chữ số từ bộ lọc `ListPicker`), `<StudioOverview>`, `<StudioProblemCard>` khi memory tắt; giữ bất biến không lộ `Verification:` ở root `/resume` và không gọi `client.readMemory()` khi mới highlight ở root `/memory`.
  - `Models` (`/model`) & `Connect` (`/login`): `<StudioTabs>` (`All Models` · `Recent` · `+ Add Model` và `Providers` · `Connected !` · `+ Custom Provider` ngoài onboarding), `<StudioOverview>`, `<StudioProblemCard>` cho provider chưa kết nối, model `Chat only` (`tools: 'unsupported'`), hoặc tài khoản `invalid`/`expired` với nút `Re-authenticate`; giữ `arrowFocus={false}` và `←/→` chỉnh effort trong `/model`, giữ nguyên hoàn toàn luồng onboarding.
  - `Permissions` (`/permissions`, chỉ trong `PermissionRulesDialog`), `Settings` (`/config`/`/status`/`/usage`/`/cost`), `Sandbox` (`/sandbox`): nâng cấp `PanelTabs` sang `<StudioTabs>` có đếm số và dấu `!`, thêm `<StudioOverview>` & `<StudioProblemCard>` (untrusted repository settings, sandbox tắt/thiếu dependency), đồng thời giữ nguyên 100% `PermissionRequestDialog`, short-terminal `Usage` scroll và `OptionList` highlight-only click safety.
  - Toàn bộ Studio 2 cột tắt `hint={false}` trong `ListPicker` cột trái và đặt **1 dòng `<ClickableFooterBar>` toàn chiều ngang** ngay dưới `<MasterDetailPane>`.
- **Tối ưu đường nóng streaming (`ComposerFooter` về 2 fixed Yoga nodes):**
  - Refactor `apps/tui/src/solid/features/composer/status.tsx` để dòng trạng thái `statusLine` luôn duy trì **đúng 2 Yoga node cố định (`1 <Box> + 1 <Text>`)** ngay cả khi có `props.onAction`.
  - Tính sẵn khoảng tọa độ `[start, end)` trong `parts()` đã memoize (kèm hàm so sánh `partsEqual` và các primitive memo nông cho `context`/`goalChip`) và xử lý click qua 1 hàm `onMouseDown` duy nhất dựa trên `event.x - (target?.x ?? inset())`.

## Xác minh hiệu năng trên host

Đo độc lập trên macOS bằng `bun .superpowers/profile/bench.ts cosmew` (PTY `120×40`, 1.246 delta Markdown, sau `bun run build:tui`):

| Chỉ số | Baseline trước ADR 0177 | Sau ADR 0177 | Sau ADR 0178 (Mẫu 1 — cold) | Sau ADR 0178 (Mẫu 2 — warm) |
| :--- | ---: | ---: | ---: | ---: |
| `firstScreenMs` | `2064 ms` | `1745 ms` | `2179 ms` | `1839 ms` |
| `readyMs` | `2516 ms` | `2176 ms` | `2627 ms` | `2267 ms` |
| Typing median khi đang stream | `6 ms` | `5 ms` | `5 ms` | `6 ms` |
| `stream rest` UI CPU (`mainCpuPct`) | `4.1%` | `4.7%` | `4.7%` | `4.3%` |
| `stream rest` Tree CPU (`treeCpuPct`) | `7.0%` | `7.8%` | `7.9%` | `7.3%` |
| `stream rest` frames / ANSI bytes | `328 / 174.380 B` | `321 / 172.514 B` | `322 / 173.542 B` | `326 / 170.594 B` |
| `idle 3s` & `idle after 3s` | `0 / 0 B` (`0.5%` UI sau) | `0 / 0 B` (`0.6%` UI sau) | `0 / 0 B` (`0.6%` UI sau) | `0 / 0 B` (`0.6%` UI sau) |

Cả 6 suite test hiệu năng TUI (`19/19`) đều xanh: `0` scene nodes / 200 deltas (cả `tools: false` và `tools: true`), `0` answer remounts, `69 B` tail edit, `0` `structuredClone` / 200 frames, `0` Markdown computations / 20 in-line deltas, và `16.7 ms` typing / `10.5 ms` detail scroll trên transcript 3.000 mục.

## Bất biến bảo mật giữ nguyên

- Mọi lời gọi tool, tệp và lệnh shell tiếp tục đi qua `ToolDispatcher`; không tạo đường gọi vòng hay tự động phê duyệt.
- Cổng tin cậy SHA-256 của `Plugins`, `Hooks` và `Permissions` (`settings.json` / `settings.local.json`) vẫn yêu cầu xác nhận tường minh từ người dùng; nút `Quick fix` trên `Permissions` và `Sandbox` chỉ điều hướng tới tab duyệt hoặc di chuyển con trỏ highlight (`setCursor(0)`), tuyệt đối không tự duyệt hộ hoặc tự bật/tắt sandbox ngoài ý muốn.
- `PermissionRequestDialog` không bị sửa đổi hành vi; `OptionList` giữ nguyên chỉ-highlight khi click chuột.
- `Connect Studio` giữ nguyên bảo vệ `CredentialVault` / OS Keyring, che khóa `revealLast: 4`, xóa `customKeyRef.current` khi quay lại/lưu/unmount và không ghi plaintext token.
