# ADR 0177 — Trải nghiệm GUI toàn diện, chuẩn hóa luồng thao tác và bảo toàn hiệu năng gốc

Ngày 2026-12-07. Trạng thái chấp nhận.
Liên quan: [ADR 0131](0131-demand-driven-streaming-renderer.md), [ADR 0159](0159-lightweight-runtime.md), [ADR 0175](0175-mcp-studio-gui-ux.md), [ADR 0176](0176-fullscreen-studio-dialogs.md).

## Bối cảnh

Sau [ADR 0176](0176-fullscreen-studio-dialogs.md) đưa các màn hình gốc của Studio lên chế độ Full-Screen 2 cột, vẫn còn 4 nhóm điểm nghẽn UX trên các bề mặt và luồng con của Cosmew TUI:
- Các bước con (drill-down) của `/resume`, `/memory` (`Lessons` và trình đọc chi tiết), `/agents`, `/login` (kể cả Custom Provider Wizard 8 bước), `/plugins`, `/hooks` và `/rewind` vẫn rơi khỏi giao diện 2 cột về màn hình 1 cột đơn lẻ và thiếu nút quay lại bấm chuột được.
- Một số bề mặt toàn màn hình lớn như `Command Palette`, `/verify`, `/diff`, cùng các tab tổng quan `/status`, `/usage`, `/stats`, `/sandbox` (`Dependencies`, `Config`) và `/help` (`General`) vẫn bố trí 1 cột dọc hoặc thiếu thanh lọc/hành động bấm chuột trực tiếp.
- Các bề mặt shell chính (`ComposerFooter`, `SandboxBanner`, `SessionModeBanner`, cột `WORKSPACE` trên `WelcomeHero`, thanh `DetailedFooter` trong chế độ `Ctrl+O`) và thanh footer của các hộp thoại In-Context (`PermissionRequest`, `Question`, `PlanApproval`, `Undo`, `StartupGate`, `SecurityNotes`) mới chỉ là chuỗi gợi ý tĩnh chưa cho phép tương tác chuột trực tiếp.
- Mọi nâng cấp GUI cần giữ vững hoàn toàn các mục tiêu hiệu năng gốc đã thiết lập tại [ADR 0131](0131-demand-driven-streaming-renderer.md) và Phase P8 (`UI CPU ≤ 5%`, `Tree CPU ≤ 8%`, gõ phím trung vị `≤ 10 ms`, `0` idle frames/timers, `0` `structuredClone`, `0` computation phụ trên đường stream nóng).

## Quyết định

- **Tạo bộ primitive thanh công cụ GUI nhẹ (`apps/tui/src/solid/ui/action-bar.tsx`):**
  - Cung cấp 3 thành phần zero-timer, zero-effect: `<BreadcrumbBar>` (nút `← Back` bấm chuột + tiêu đề hiện tại + slot `extra` single-evaluation qua `children()`), `<PillBar>` (các pill chọn/lọc/hành động tôn trọng `NO_COLOR`, `16/256/truecolor` và chế độ `compact`), và `<ClickableFooterBar>` (ghim `markPanelControl`, giữ đúng định dạng text của `KeyHint` nhưng cho phép bấm chuột tường minh từng hành động).
  - Mọi handler chuột đều lọc chuột trái không modifier (`isPrimaryClick`), gọi `event.stopPropagation()` và kiểm tra `useInputEnabled()`.
- **Nâng cấp Shell Chrome, WelcomeHero và Detailed Transcript (`Ctrl+O`) với 0% overhead trên đường nóng:**
  - `ComposerFooter` giữ nguyên 100% văn bản hiển thị và luật cắt độ rộng, gắn `onMouseDown` trực tiếp lên các segment đã memoize trong `parts()` để click mở `/model`, `/effort`, `/fast`, `/usage`, `/verify`, `/tasks`, `/goal`, `/help`, xoay permission mode (hoặc `/permissions`), bật `Ctrl+O` hoặc dừng lượt đang chạy — không thêm `createEffect`, timer hay lời gọi SDK khi stream/gõ phím.
  - `WelcomeHero` cho phép click trực tiếp các dòng cột `WORKSPACE` (`Model`, `Account`, `Mode`, hậu tố `sandbox`, `Tools`).
  - `DetailedFooter` (`Ctrl+O`) tách các cụm gợi ý thành vùng bấm chuột (`toggle`, `show all`, `editor`, `search`, `help`, `n/N`) và cho phép click vào banner `⏸ Decision pending / Dialog open` để thoát về hội thoại.
- **Giữ vững bố cục Studio 2 cột + `<BreadcrumbBar>` và hợp lý hóa luồng trên mọi màn hình con:**
  - `/resume`: thêm phím tắt trực tiếp tại danh sách gốc (`Ctrl+R` đổi tên, `Ctrl+F` fork, `Ctrl+D` xóa bên cạnh `Ctrl+N`), đồng thời giữ bố cục 2 cột kèm preview hội thoại + `Verification` cho cả 3 bước `actions`, `rename`, `delete`.
  - `/memory`: đưa `Memories | Lessons` lên `PanelTabs` có badge số lượng (chuyển nhanh bằng click hoặc `Tab`), nâng cấp `Lessons` và khung đọc chi tiết/xác nhận xóa lên 2 cột + Breadcrumb. Giữ bất biến không gọi `client.readMemory()` khi mới highlight ở danh sách gốc để không tăng sai `usage_count`.
  - `/agents` & `/tasks`: thêm phím tắt nhanh `t` (mở transcript) và `x` (dừng agent đang chạy) tại danh sách gốc `/agents`; nâng cấp Run Detail / Agent Type Profile lên 2 cột kèm nút đổi sibling `◀/▶`; bổ sung thanh GUI Action Toolbar bấm chuột (`← Back`, `◀/▶`, `■ Stop`, `✎ Message`, `☷ Detailed`, `⇣ Follow`, `↑ Top`) trên `AgentConversation` và `TaskOutput`.
  - `/login`, `/plugins`, `/hooks`, `/rewind`: thêm `PanelTabs` (`Providers | Connected accounts`) ngoài onboarding, Live Summary Card 2 cột cho các bước xác thực và Custom Provider Wizard 8 bước (tuyệt đối không hiển thị plaintext API key), nút `[Copy sign-in URL]`, và bố cục 2 cột + `<BreadcrumbBar>` cho `PluginActionsView`, `PluginUninstallConfirmView`, `Marketplaces`, `Hooks Event Guide`, `Rewind Confirm`.
- **Nâng cấp Command Palette, `/verify`, `/diff` và Overview Dashboards:**
  - `CommandPaletteDialog`: bổ sung `<PillBar>` lọc theo Category (kèm `Tab`/`Shift+Tab` và `Esc` 3 bước: xóa query → reset category → đóng) và bố cục 2 cột với Command Inspector + nút `[▶ Run]`.
  - `VerificationDialog` (`/verify`): ở `>= 92` cột hiển thị thanh `<PillBar>` (`Off`/`Strict`, `Save default`, `Re-check`) và 2 cột Live Evidence Inspector tự động hiện chi tiết tiêu chí/finding đang chọn mà không cần nhấn Enter mở từng dòng.
  - `DiffDialog` & `DiffSidePanel`: bổ sung toolbar bấm chuột (`Layer`, `Base`, `Copy`, `Refresh`, `Full/Files`, `✕`) và bố cục Side-by-Side 2 cột cho `DiffDialog` ở `>= 96` cột.
  - `Settings` (`Status`, `Usage`, `Stats`), `Sandbox` (`Dependencies`, `Config`), `Help` (`General`): bố trí Dashboard 2 cột trên màn hình rộng kèm click `Appearance scope`, banner `Untrusted`, `d details`, `r refresh quota`, `[Open Mode tab]` và quick-jump pills.
- **Tương tác chuột an toàn cho hộp thoại quyết định In-Context:**
  - Giữ nguyên 100% bất biến của `OptionList` và `ListPicker`: click lên dòng lựa chọn chỉ đổi con trỏ highlight, không tự cấp quyền hay thực thi.
  - Chuyển thanh footer của `PermissionRequestDialog`, `QuestionRequestDialog`, `PlanApprovalDialog`, `UndoDialog`, `SecurityNotes` và `StartupGate` sang `<ClickableFooterBar>` giữ nguyên từng ký tự text, giúp người dùng chuột thực hiện xác nhận/từ chối/góp ý/mở editor một cách tường minh và an toàn.

## Xác minh hiệu năng trên host

Đo trên macOS bằng `bun .superpowers/profile/bench.ts cosmew` (PTY `120×40`, 1.246 delta Markdown, sau `bun run build:tui`):

| Chỉ số | Mục tiêu gốc (`ADR 0131` / `P8`) | Baseline trước ADR 0177 | Sau ADR 0177 |
| :--- | ---: | ---: | ---: |
| `firstScreenMs` | — | `2064 ms` | `1745 ms` |
| `readyMs` | — | `2516 ms` | `2176 ms` |
| Typing median khi đang stream | `≤ 10 ms` | `6 ms` | `5 ms` |
| `stream rest` UI CPU (`mainCpuPct`) | `≤ 5.0% – 5.5%` | `4.1%` | `4.7%` |
| `stream rest` Tree CPU (`treeCpuPct`) | `≤ 8.0% – 9.0%` | `7.0%` | `7.8%` |
| `stream rest` frames / ANSI bytes | — | `328 / 174.380 B` | `321 / 172.514 B` |
| `idle 3s` & `idle after 3s` | `0 frames / 0 B` | `0 / 0 B` (`0.3%` UI sau) | `0 / 0 B` (`0.3%` UI sau) |

Cả 6 suite test hiệu năng TUI (`19/19`) đạt sạch: `0` scene nodes / 200 deltas, `0` answer remounts, `69 B` tail edit, `0` `structuredClone`, `17.3 ms` typing và `0` lần gọi lại SDK `status()` trên transcript 3.000 items.

## Bất biến bảo mật giữ nguyên

- Mọi thao tác công cụ, tệp và lệnh shell tiếp tục đi qua `ToolDispatcher`; không tạo đường tắt bỏ qua kiểm duyệt hoặc cổng tin cậy SHA-256 của repo/plugins.
- Mặc định an toàn (`Deny` cho escalation & `settings.trust`, `No, exit` cho `StartupGate`, `Keep` cho xóa session/memory/plugin) và hành vi chỉ-highlight của `OptionList` được giữ nguyên hoàn toàn.
- Mọi credential tiếp tục đi qua `CredentialVault` và không bao giờ hiển thị plaintext API key trong Summary Card.
