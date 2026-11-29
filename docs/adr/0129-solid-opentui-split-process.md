# ADR 0129 — TUI Solid + OpenTUI, backend chạy ở tiến trình riêng

- **Trạng thái**: Đã chấp nhận (2026-11-29). Thay thế phần "giữ React" của [ADR 0128](0128-native-renderer-opentui.md);
  facade và các việc tăng tốc của ADR 0128 (giai đoạn 1) vẫn giữ làm bước chuyển tiếp.
- **Hợp đồng chia sẻ**: thêm giao thức IPC giữa TUI và backend (phiên bản hóa riêng, xem §2.2); hợp đồng SDK không đổi.
- **Dependency mới**: `@opentui/core`, `@opentui/react` (chỉ trong giai đoạn chuyển tiếp), `@opentui/solid` 0.9.9,
  `solid-js` 1.9.12 (MIT).

## 1. Bối cảnh
Xem số đo ở ADR 0128 §1. Ước tính CPU khi stream (120×40): Ink+React ~35%; OpenTUI+React ~5–6%;
OpenTUI+Solid+backend tách tiến trình ~2%. Người dùng yêu cầu cấu hình hiệu năng cao nhất trong TypeScript,
giống OpenCode (Solid + OpenTUI core + OpenTUI Solid renderer, TUI là client của một server).

## 2. Quyết định

### 2.1 UI: Solid trên OpenTUI
- UI mới ở `apps/tui/src/solid/` dùng `@opentui/solid` (JSX biên dịch bởi babel-preset-solid qua plugin Bun,
  chỉ áp cho thư mục này trong giai đoạn chuyển tiếp để không ảnh hưởng file React).
- Cấu trúc giữ nguyên quy ước hiện tại: `features/<name>/` (view + `logic.ts` thuần + test), `ui/` cho component
  dùng chung, keymap trung tâm (contexts/action id kiểu Claude Code, `~/.cosmew/keybindings.json`), overlay router,
  theme (ThemeEngine dùng lại nguyên vẹn, preview cục bộ trong dialog theo ADR 0127).
- Logic thuần (`logic.ts`, keymap, theme engine, input parsers, presentation caches) được dùng lại, không viết lại.
- Khi mọi feature đã chuyển và test tương đương pass, runtime chỉ còn Solid; mã React/Ink và `ink-testing-library`
  bị xóa. Test component chạy bằng renderer thử nghiệm của OpenTUI (`@opentui/core/testing`).

### 2.2 Backend ở tiến trình riêng
- `cosmew` (TTY) khởi chạy backend (composition root hiện tại: models, security, persistence, core, tools,
  workspace) trong một tiến trình con Bun với kênh IPC; TUI chỉ giữ một `RemoteCosmewClient` cùng giao diện
  `CosmewClient` (`@cosmew/sdk`).
- Lệnh/hàm async là RPC; getter đồng bộ đọc một **snapshot** trạng thái mà backend đẩy sang sau mỗi thay đổi
  (status, appearance, session, permissions, preferences…); sự kiện SDK được chuyển tiếp nguyên thứ tự.
- Quyền và bảo mật không đổi: mọi quyết định permission vẫn ở backend (`ToolDispatcher`, `@cosmew/security`);
  TUI chỉ hiển thị dialog và gửi câu trả lời. Tiến trình con chết → TUI báo lỗi rõ và thoát sạch, không treo.
- `cosmew exec`, `--headless` và test dùng client trong cùng tiến trình như cũ (`COSMEW_BACKEND_PROCESS=0`).

### 2.3 Nhịp khung
- Gom stream tối đa ~30 khung/giây; phím người dùng vẽ ngay. React production / Solid production build.

## 3. Nghiệm thu
Cùng kịch bản `.superpowers/profile/run.ts`: CPU tiến trình TUI khi stream ≤ 5% một nhân, gõ phím trung vị
≤ 16 ms, cuộn ≤ 16 ms; toàn bộ test (đã chuyển) pass; test PTY pass; không mất tính năng trong
`docs/delivery/tui-v4/parity.md`/spec hiện có.

## 4. Phương án bị loại
React + OpenTUI (ADR 0128, chậm hơn ~1 điểm % và giữ cây React); Rust/ratatui (phải viết lại toàn bộ agent);
Worker cùng tiến trình (GC và crash vẫn chung tiến trình; OpenCode tách tiến trình).

## 5. Hệ quả
Thay đổi lớn nhất của `apps/tui` kể từ ADR 0059: một thời gian hai UI cùng tồn tại; mọi tính năng mới của TUI
phải viết ở `apps/tui/src/solid/`. Hành vi native trên Windows/Linux, IME, clipboard: Needs verification.


## E1 — Ghi nhận tích hợp (2026-11-29)

Solid TTY và backend riêng là mặc định; Ink và backend tại chỗ là escape hatch
chuyển tiếp. Hình dạng IPC v1 không đổi. Remote client thêm observer cục bộ
`onSnapshotChanged` (không phải method CosmewClient hay bản tin mới); semantic
callbacks được công bố sau snapshot để dialog không đọc request cũ. SDK
`notifyStateChange` dùng trường detail có sẵn (`state-changed`) để mutation giữa
stream vẫn đẩy snapshot và cập nhật ngay. Public shared contract không đổi.

Text primitive mặc định giữ wrap-ansi trim:false bằng source-based measurement;
không thay đổi text hay style sau NFC normalization. Stream publish34ms, native
renderer target/max60fps để phím không bị trì hoãn. Test renderer không thay
nghiệm thu PTY/perf; các giới hạn host còn Needs verification trong delivery notes.

## E2 — Kết thúc chuyển tiếp (2026-11-29)

UI chỉ còn Solid + OpenTUI, JSX plugin áp dụng toàn bộ `apps/tui`; facade,
React/Ink runtime/view/dependency và selector chuyển tiếp bị gỡ. Logic thuần và
keymap ở `src/core/`; test native giữ baseline chữ đã đối chiếu trước khi xóa
renderer cũ. Non-TTY dùng renderer headless native và vẫn chỉ in một frame,
không chạy lệnh ban đầu hay xin quyền workspace. `COSMEW_BACKEND_PROCESS=0` giữ
backend tại chỗ. Xem [bảng test](../delivery/tui-v4/e2-test-map.md) và
[ghi nhận E2](../delivery/tui-v4/native-renderer.md#e2--chỉ-còn-solid--opentui-2026-11-29).

Entry TTY khởi động backend song song với renderer; minimal loading frame không
có client/permission authority, shell đầy đủ chỉ mount sau snapshot. Child vào
backend host trực tiếp, không nạp compiler/UI hay CLI administration. IPC v1 và
public SDK/agent-events contract không đổi; không có migration persistence.
Phép đo startup tại fixture và giới hạn host được ghi trong delivery notes.

## Phase P — Giữ cây native khi stream/cuộn (2026-11-29)

Không đổi IPC v1, SDK hay dependency. Plugin Bun giải quyết Solid về client
`dist/solid.js` (store/web tương ứng). Bun 1.4.4 có thể giải quyết static package
imports trước runtime `onResolve`: entry SSR khi đó chỉ **re-export** client,
không chép implementation client vào tên `server.js`. Cách cũ tạo hai module
identity và gán sai tên nguồn trong profile. Test so identity với client tường
minh và kiểm tra signal/effect trong child từ cwd ngoài repository.

Transcript giữ anchor theo item id, block theo kind/index; Markdown/code/diff giữ
node theo vị trí. Derivation của danh sách/item trả dữ liệu, không tạo lại JSX của toàn transcript
khi delta/viewport đổi. Native Text theo revision của source + width/style, không
serialize styled chunks ở mỗi lifecycle pass. Chi tiết test và số đo host còn chờ
ở phần Phase P của delivery notes. Không suy ra mức CPU/độ trễ host từ test cell buffer.
