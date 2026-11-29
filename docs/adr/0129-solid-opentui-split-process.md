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

### 2.4 Journal stream (P7, 2026-11-29)

Backend mở cơ sở dữ liệu riêng tư ở chế độ SQLite WAL với `synchronous=FULL`.
Commit đã hoàn tất vẫn phục hồi sau khi tiến trình chết. Giữ FULL cho cả
receipt, intent quyền và audit công cụ. Khi mở cơ sở dữ liệu cũ, SQLite đổi
journal mode trên cùng file. Schema sự kiện và định dạng IPC v2 giữ nguyên.

Một câu lệnh SQLite kiểm tra chủ sở hữu và trạng thái turn, cấp số thứ tự rồi
ghi batch `assistant.text`. Batch chỉ chứa phần text mới đã redact, được giữ
tối đa 250 ms hoặc đến ngưỡng 32.768 đơn vị UTF-16. Ranh giới journal và công
cụ, kết thúc, lỗi, hủy và shutdown vẫn flush. Tiến trình chết đột ngột có
thể làm mất phần text cuối đang chờ ghi. Intent và kết quả công cụ được commit
ngay theo [ADR 0030](0030-durable-conversation-recovery.md). Context checkpoint
tiếp tục theo [ADR 0054](0054-model-compaction.md).

Revision của settings thay đổi trong cùng transaction sửa settings, kể cả
khi connection khác ghi. Provider kiểm revision lúc đọc từng chunk. Commit
journal không kích hoạt parse lại settings. Xem số đo và giới hạn nghiệm thu
ở [Phase P7](../delivery/tui-v4/native-renderer.md#phase-p7).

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

Entry TTY ở E2 khởi động backend song song với renderer và hiển thị loading
frame trước snapshot. Xem phần bàn giao terminal bên dưới về thay đổi hiện tại.
Child vào backend host trực tiếp, không nạp compiler/UI hay CLI administration.
E2 giữ IPC v1 và public SDK/agent-events contract.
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

## Phase P2 — Giới hạn invalidation và công việc theo delta (2026-11-29)

Không đổi IPC v1, shared agent-events contract hay dependency. Remote transport
thêm tùy chọn cục bộ `immutableSnapshotReads`; composition root TUI bật nó.
Getter khi đó trả DTO được freeze đệ quy và giữ identity tới snapshot/phase mới;
SDK mặc định vẫn sao chép phòng vệ. Quyền, RPC và nội dung wire không đổi.
Status phase được cập nhật từ reactive event; các delta cùng phase giữ identity.

Transcript dùng Solid store theo id, signal text riêng từng item, danh sách id
chỉ đổi khi thêm/xóa/sắp xếp. Markdown giữ token block đã chốt và publication
riêng theo key; chỉ suffix chưa ổn định được lex lại. Citation scanner xử lý các
line/block hoàn tất, highlighter fence mở dùng checkpoint tăng gấp đôi và tô lại
đúng toàn bộ khi đóng. Text native dùng chung cache source/revision/width cho
measure và clip (tối đa bốn width mỗi source).

Compiler biên dịch trước toàn bộ TSX production trước khi renderer nhận input,
cache nội dung ở `<Cosmew state>/cache/solid`; cache key gồm source, compiler,
options, lockfile, Bun và environment. Babel config của repository không được
nạp. Cache hỏng/không ghi được vẫn biên dịch trong startup; sau startup không
biên dịch module production bị thiếu. Không tạo state canonical trước bước
adopt legacy state. Nhịp stream text/reasoning 50 ms (≤20 publication/s), semantic
transitions và phím vẫn tức thời.

Đo test native append cuộn xuống: 1.171 ANSI bytes/frame; target <500 chưa đạt.
OpenTUI 0.9.9 có sticky scene scroll nhưng không có API generic scroll-region diff
đồng bộ với comparison buffer. Xem [evidence/giới hạn upstream](../delivery/tui-v4/phase-p2-scroll-output.md).
Không coi cell-buffer tests là bằng chứng đạt CPU ≤5%; coordinator chạy lại host
profile và host tests. Các số đo trước/sau ở [Phase P2](../delivery/tui-v4/native-renderer.md#phase-p2--giảm-công-việc-theo-delta-2026-11-29).

## Startup failures and terminal handoff (2026-11-29)

IPC v3 adds a versioned `startup-error` handshake response. The backend host
uses the RPC error serializer for failures before host initialization or while
building the first snapshot. The parent retains the Cosmew error code, message
and retry metadata. A backend that exits without an IPC response still produces
a transport error. The public agent-events version and SQLite schema are unchanged.

The interactive entry waits for the backend snapshot and requested account and
model selections before probing the terminal. On exit, OpenTUI 0.9.9 restores
its alternate-screen and kitty keyboard stacks. Cosmew resets shared terminal
modes and drains stdin for 125 ms in raw mode before handing cooked input back
to the shell. This also covers normal exit, handled signals and a backend crash.
The startup diagnostic starts on a fresh line after terminal restoration.

Every await on the interactive exit path is bounded: shell/runtime cleanup
settles within 300 ms, renderer close within 250 ms, backend child flush/close
within 350 ms before closing SQLite, and the parent closes the child within
500 ms before escalating to `SIGTERM` and then `SIGKILL`. In interactive TUI
sessions, folder consent returns immediately while workspace discovery (skills
with batched `git check-ignore`, custom agents, memories, async sandbox probe)
and MCP startup warm in the background; `sendMessage` awaits any pending
preparation before starting a turn.
