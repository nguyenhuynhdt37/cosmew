# ADR 0179 — Tách độc lập các Studio (gỡ vỏ gộp Extensions) và nâng cấp Full-Height Rich GUI

Ngày 2026-12-07. Trạng thái chấp nhận.
Liên quan: [ADR 0131](0131-demand-driven-streaming-renderer.md), [ADR 0175](0175-mcp-studio-gui-ux.md), [ADR 0176](0176-fullscreen-studio-dialogs.md), [ADR 0177](0177-gui-workflows-and-interactive-chrome.md), [ADR 0178](0178-unified-mcp-style-studio-tui.md).

## Bối cảnh

Sau [ADR 0178](0178-unified-mcp-style-studio-tui.md) chuẩn hóa ngôn ngữ tab/overview/problem card cho toàn bộ các Studio TUI, còn 3 nút thắt UX/UI khi sử dụng thực tế trên màn hình rộng:

1. **Gộp `Plugins`, `Hooks`, `Skills`, `Agents` vào chung `ExtensionsDialog` (`shell-dialogs.tsx`)**: trong khi `/mcp` đã mở độc lập, 4 lệnh `/plugins`, `/hooks`, `/skills`, `/agents` vẫn mở bọc vỏ `Extensions` khiến giao diện bị 2 tầng tab chồng lên nhau (`Extensions: MCP | Plugins | Hooks | Skills | Agents` + tab riêng của Studio đó), tốn 3–4 dòng chiều cao và chia tách ngữ nghĩa phím `Tab`/`Shift+Tab`.
2. **Các Studio Full-Screen chưa thực sự căng 100% chiều cao (Full-Height)**: phần lớn Studio đặt `<ClickableFooterBar>` làm child trong body thay vì prop `footer` của `<Panel>`/`<Dialog>`, khiến `flexGrow` không kích hoạt, viền cột phải Inspector dừng cụt ở dòng 18–24 và thanh footer lơ lửng giữa màn hình 40 dòng.
3. **Mật độ thông tin Inspector chưa tận dụng diện tích màn hình rộng**: khi mở Full-Height 40+ dòng, cột phải Inspector cần hiển thị thông tin có cấu trúc rõ ràng (key-value canh thẳng cột, phân mục rõ ràng, preview tools/grants/output/transcript nhiều dòng hơn) thay vì tóm lược ngắn.

## Quyết định

- **Tách độc lập hoàn toàn `/plugins`, `/hooks`, `/skills`, `/agents` khỏi `ExtensionsDialog` (`apps/tui/src/solid/features/picker/shell-dialogs.tsx`):**
  - Mỗi lệnh mở trực tiếp Studio toàn màn hình 1 tầng tab duy nhất (`<PluginsDialog>`, `<HooksDialog>`, `<SkillsDialog>`, `<AgentsDialog>`, ngang hàng với `<McpDialog>`), nhận `onClose={options.closePanel}`.
  - `HooksDialog` giữ điều hướng nhanh `b` → `open('plugins')` và `p` → `open('permissions')`; `SkillsDialog` giữ `onFlush={flushSkillOverrides}` khi đóng; `shell-dialogs.tsx` chỉ flush `skillOverrides` khi đóng route `'skills'`.
  - File `apps/tui/src/solid/features/extensions/index.tsx` được gỡ khỏi runtime của `shell-dialogs.tsx` (chỉ giữ export tương thích ngược cho unit tests).
- **Nâng cấp tầng nền tảng Full-Height 100% (`panel.tsx`, `dialog-layout.tsx`, `picker-dialog.tsx`, `master-detail.tsx`):**
  - `Panel` & `DialogFrame`: khi `fillViewport()` (`fullScreen() && rows()`):
    - Tự gắn nút `<StudioCloseButton>` (`✕ Esc` bấm chuột trái, `width >= 48`) sát góc phải `SectionHeader`.
    - Vùng thân giữa nhận `flexGrow={1}` + `minHeight={0}` để đẩy thanh `footer` ghim cố định ở hàng cuối cùng của viewport, kèm đường kẻ phân cách mảnh `<Rule glyph="─" />` (`footerDivider`) khi `rows >= 18`.
    - Màn hình rất nhỏ (`40×15`) hoặc hộp thoại non-fullscreen (`PermissionRequestDialog`, inline modals) tự động ẩn `✕ Esc` & `footerDivider`, giữ trọn không gian hiển thị.
  - `MasterDetailPane`: bổ sung `fillHeight` (mặc định theo `useDialogFullScreen()`), đặt `flexGrow={1}` + `minHeight={0}` cho hàng split 2 cột để đường viền Inspector chạy liền mạch từ trên xuống sát `footerDivider`.
- **Thêm 3 primitive siêu nhẹ cho Rich Inspector (`apps/tui/src/solid/ui/studio-chrome.tsx`):**
  - `<StudioCloseButton>`, `<StudioSection>` (tiêu đề section kèm đường kẻ mảnh tùy chọn), và `<StudioMetaGrid>` (bảng key-value canh thẳng cột theo `stringCells`, cắt gọn bằng `truncateText`, đúng **1 Yoga `<Text>` node/dòng**, zero timers/effects).
- **Áp dụng Full-Height + Rich Inspector trên toàn bộ 13 Studio TUI (Đợt 1 & Đợt 2):**
  - Toàn bộ Studio (`MCP`, `Plugins`, `Hooks`, `Skills`, `Agents`, `Tasks`, `Models`, `Connect` ngoài onboarding, `Permissions` `PermissionRulesDialog`, `Settings`, `Sandbox`, `Sessions`, `Memory`, `Command Palette`, `Verification`) chuyển thanh footer ra prop `footer` của `<Panel>`/`<Dialog>`/`<DialogFrame>`, mở rộng `visibleRows` theo chiều cao thực `availableRows()`, và dùng `<StudioSection>` + `<StudioMetaGrid>` trình bày đầy đủ dữ liệu thật từ SDK:
    - `MCP`: metadata + preview tới 10 tên tool thật (`server.tools`) + catalog details.
    - `Plugins`: `Details` + giữ nguyên `SHA-256: <12chars> · <trustState>` + mở rộng danh sách grants (tới 10 dòng) và `Catalog preview:` (tới 12 plugin).
    - `Hooks` & `Skills`: `Hook details` + `Handler` + ví dụ JSON; `Skills` `Details` (`Visibility`, `Source`, `Size`, `Model call`, `File path`) + `Description` + `Visibility mode`.
    - `Agents` & `Tasks`: `Run details` / `Profile` / `Task details` + mở rộng preview output/transcript lên 12–14 dòng ở màn 40 dòng, giữ `0` idle `setInterval`.
    - `Models` & `Connect`: `Model details` (`Status`, `Provider`, `Capabilities`, `Context`, `Max output`, `Protocol`, `Pricing` thật từ `ModelInfo`) + effort pills bấm chuột; `Connect` `Provider details` + `Sign-in methods` / `Account details` + giữ nguyên 100% onboarding.
    - `Permissions`, `Settings`, `Sandbox`: `Rule overview`/`Pattern syntax`/`Mode & protection` (mở rộng grants SHA-256); `Setting details` + mở rộng `ConfigBody`; `Protection matrix` (`Filesystem write`, `Protected paths`, `Network access`, `Prompt behavior`) giữ highlight-only `setCursor(0)`.
    - `Sessions`, `Memory`, `Command Palette`, `Verification`: `Session details` + mở rộng conversation preview tới 12–16 dòng; `Memory details` + `Summary` (giữ `0` lời gọi `readMemory()` khi highlight root); `Command details` (15 lệnh ở 40 dòng); `Mode/Requirement/Finding details` trong `/verify`.

## Xác minh hiệu năng trên host

Đo độc lập trên macOS bằng `bun .superpowers/profile/bench.ts cosmew` (PTY `120×40`, 1.246 delta Markdown, sau `bun run build:tui`):

| Chỉ số | Baseline trước ADR 0177 | Sau ADR 0177 | Sau ADR 0178 (warm) | Sau ADR 0179 |
| :--- | ---: | ---: | ---: | ---: |
| `firstScreenMs` | `2064 ms` | `1745 ms` | `1839 ms` | **`2030 ms`** |
| `readyMs` | `2516 ms` | `2176 ms` | `2267 ms` | **`2464 ms`** |
| Typing median khi đang stream | `6 ms` | `5 ms` | `6 ms` | **`4 ms`** (max `10 ms`) |
| `stream rest` UI CPU (`mainCpuPct`) | `4.1%` | `4.7%` | `4.3%` | **`4.0%`** |
| `stream rest` Tree CPU (`treeCpuPct`) | `7.0%` | `7.8%` | `7.3%` | **`7.0%`** |
| `stream rest` frames / ANSI bytes | `328 / 174.380 B` | `321 / 172.514 B` | `326 / 170.594 B` | **`323 / 173.614 B`** |
| `idle after 3s` | `0.5% / 0f / 0 B` | `0.6% / 0f / 0 B` | `0.6% / 0f / 0 B` | **`0.0% / 0f / 0 B`** |
| `rssKb` | — | — | `275.856 KB` | **`245.360 KB`** |

Cả 6 suite kiểm thử hiệu năng (`19/19`) đều PASS: `0` scene nodes / 200 deltas, `0` answer remounts, `69 B` tail edit, `0` `structuredClone` / 200 frames, `0` Markdown computations / 20 in-line deltas, và `10.8 ms` typing trong long-stream test.

## Bất biến bảo mật giữ nguyên

- Toàn bộ `PermissionRequestDialog` (18 snapshots) không thay đổi hành vi hay giao diện; mọi lời gọi tool vẫn đi qua `ToolDispatcher`.
- Cổng tin cậy SHA-256 trên `Plugins`, `Hooks` và `Permissions` vẫn yêu cầu xác nhận tường minh; `Quick fix` trên `Sandbox` chỉ đổi con trỏ `setCursor(0)` và không tự gọi `updateSandbox`.
- `Connect Studio` giữ nguyên OS Keyring / `CredentialVault`, `revealLast: 4`, xóa `customKeyRef.current` khi back/save/unmount và không lộ plaintext token.
- `Memory Studio` giữ `0` lời gọi `client.readMemory()` khi highlight ở danh sách gốc; `Sessions Studio` giữ không lộ `Verification:` trên danh sách gốc `/resume`.
