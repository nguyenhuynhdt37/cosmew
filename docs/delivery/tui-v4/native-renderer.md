# Native renderer — Solid + OpenTUI

Trạng thái hiện tại ở phần E2 bên dưới; các phần trước giữ lịch sử chuyển đổi.

## Phase 1 — Facade chuyển tiếp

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

## Solid foundation

Nền Solid triển khai [ADR 0129](../../adr/0129-solid-opentui-split-process.md)
ở `apps/tui/src/solid/`, cùng tồn tại với React/Ink. Mặc định vẫn là React/Ink;
`COSMEW_UI=solid bun run cosmew` chọn shell Solid chuyển tiếp. Shell có transcript
và composer giữ chỗ, `/theme`, `/help` và `?`; các tính năng agent, onboarding và
backend tách tiến trình sẽ chuyển ở những pha sau. Đây chưa phải nghiệm thu parity
hay bằng chứng đạt mục tiêu CPU/độ trễ của ADR.

- `plugin.ts` dùng Babel/preset đã được khóa bởi `@opentui/solid` 0.9.9, với
  `generate: 'universal'`, `moduleName: '@opentui/solid'`, tắt Babel config của
  repository. Filter chỉ nhận `apps/tui/src/solid/**/*.tsx`; plugin chính thức
  0.9.9 nhận mọi JSX nên không dùng preload toàn cục của upstream. Giữ phép đổi
  Solid server runtime sang client runtime của upstream để signals/effects hoạt
  động trong Bun. Mỗi TSX Solid có `@jsxImportSource @opentui/solid` và nằm trong
  phạm vi typecheck chung. TSX React tiếp tục dùng compiler hiện tại.
- `bunfig.toml` preload plugin cho test/runtime từ repository; CLI cũng nạp plugin
  qua đường dẫn tương đối với entry trước dynamic-import `main`, kể cả khi cwd là
  thư mục khác và CLI dùng `--config=/dev/null`. Loader React production bỏ qua
  thư mục Solid. Không thêm dependency compiler trực tiếp.
- Runtime dùng `createCliRenderer` + Solid `render`, alternate screen, 60 fps,
  `exitOnCtrlC: false`, console overlay tắt. OSC 11 được đo trước khi renderer lấy
  stdin. Shell sở hữu Ctrl+C; host dọn renderer, keybindings watcher và signal
  handlers khi thoát. Ctrl+G/Ctrl+Z nhả terminal rồi khôi phục qua suspend/resume.
- Context client chuyển SDK reactive events thành signals; theme bao ThemeEngine
  hiện tại; preview chỉ tạo context con, không thay trạng thái engine. Keymap dùng
  lại router/rules/store/user config thuần, runtime theo dõi file keybindings người
  dùng. Overlay thay composer; terminal size theo resize của OpenTUI.
- UI dùng lại parser, caches, highlight và helpers thuần của React. Lớp Text
  native bật paint hook công khai để khớp cách xuống dòng/ellipsis của Ink,
  giữ màu inline và tính lại theo resize; không sửa ThemeEngine. Test đối chiếu
  frame chữ ở 40/80/120 cột; theme đối chiếu riêng ở 110/60/40 cột trước khi
  ghi snapshot; harness `testing/render-solid.tsx` dùng native test
  renderer, có frame/press/resize/unmount. `testing/solid-session.tsx` cung cấp
  `openSolid` cùng các thao tác của `openInk` để chuyển test feature dần; chưa chạy
  turn hay mô phỏng startup gate của các pha sau.

Nguồn đọc trực tiếp ngày 2026-11-29: package cài tại
`node_modules/.bun/@opentui+solid@0.9.9*/node_modules/@opentui/solid/`
(`README.md`, `scripts/{preload,solid-plugin,solid-transform}.js`, `.d.ts`, renderer),
`@opentui/core` 0.9.9 (`renderer.d.ts`, `testing/*.d.ts`) và `solid-js` 1.9.12
(`README.md`, exports/runtime). Hành vi TTY thật trên Windows/Linux, IME, clipboard,
và phép đo native vẫn **Needs verification**. Coordinator chạy `bun test tests`
trên host; agent chỉ chạy `bun test apps` trong sandbox hạn chế hiện tại.

Tối ưu row-window của transcript React chưa chuyển trong foundation: Solid
Markdown/Diff hiện để native cull ô ngoài viewport; transcript/scroll virtualization
sẽ theo pha port transcript. Đây không phải bằng chứng hiệu năng cho transcript lớn.

## E1 — Solid mặc định và backend tách tiến trình

TTY tương tác dùng Solid + OpenTUI mặc định. `COSMEW_UI=ink` giữ renderer Ink
trong giai đoạn chuyển tiếp (đồng thời dùng backend tại chỗ để tương thích các API
đồng bộ cũ); `COSMEW_BACKEND_PROCESS=0` giữ backend tại chỗ với Solid.
`--backend-process` vẫn bật tường minh; các cờ quyền được chuẩn hóa bằng
`permissionFlagsToCliArgs(resolvePermissionFlags(options))` trước khi chuyển cho
`__backend`. `exec` và non-TTY không khởi chạy backend riêng. Non-TTY chỉ in frame
xem trước, không chạy lệnh khởi đầu hay xin quyền workspace.

Shell Solid sở hữu turn, kiểm tra account, hủy, steer/inbox, scheduled turns,
shell command và slash-command task. Composer đầy đủ dùng keymap chung, history,
autocomplete, editor, clipboard, task footer; dialog thay composer, transcript có
cuộn native/Jump to bottom, diff panel, detailed viewer và duration. Các route
Usage/Status/Cost dùng tab Settings; `/context` in grid vào transcript khi rảnh.
AgentConversation dùng TranscriptItem Solid cho lịch sử con.

Getter remote đọc snapshot; mutation và truy vấn không hỗ trợ đồng bộ dùng
`callClient` có kiểu, chờ backend xác nhận trước khi đọc kết quả/đóng dialog.
Permission/question/plan dùng reverse RPC; đóng view từ chối yêu cầu còn chờ,
không cấp quyền từ UI. Snapshot có observer riêng để không đọc trạng thái cũ từ
semantic event đến trước snapshot. Mutation trong lúc stream có detail
`state-changed`, được flush ngay; chỉ text/reasoning thông thường bị gom.

Transcript stream và SDK stream revision publish mỗi 34 ms (≤30 lần/giây),
semantic transition/finish/cancel flush ngay; phím thay signal ngay. Renderer giữ
`targetFps=60`, `maxFps=60` để không giới hạn phím ở30fps. Text primitive áp dụng
wrap-ansi trim:false, giữ khoảng trắng đầu continuation, style và Unicode; phép đo
lấy source thay buffer đã soft-wrap. Resize width khôi phục flexShrink vì setter
OpenTUI numeric width tắt shrink; transcript không vẽ đè pinned block.

Test native giữ test Ink và bổ sung bản Solid của các suite shell/component,
đối chiếu golden Ink chỉ đọc, reverse RPC với CosmewIpcHost/RemoteCosmewClient thật
và frame 40 cột. PTY, phép đo CPU/keypress, clipboard/IME và Windows/Linux vẫn
**Needs verification** trên host. Không coi test renderer là bằng chứng OS/live.

Kết quả kiểm tra E1 trong sandbox (2026-11-29): `bun run typecheck`,
`bun run format`, `bun run lint` và `git diff --check` thành công.
`bun test apps`: **1828 pass, 4 skip, 0 fail; 22 snapshots; 1832 test /176 file**
(246,88 giây), HOME/COSMEW_HOME tạm được đặt trước khi khởi động Bun.
Không phát hiện khác biệt chức năng qua các test parity. Suite vẫn phát cảnh báo
native về `TerminalConsoleCache`/remove renderable trong các test panel; chưa có
bằng chứng từ cảnh báo đó để kết luận leak trong một phiên TTY thực tế.
`bun test tests` và nghiệm thu PTY/CPU/keypress/scroll do coordinator chạy trên host;
kết quả test renderer ở đây không thay thế các phép đo đó.

## E2 — Chỉ còn Solid + OpenTUI (2026-11-29)

Xóa toàn bộ view, hook và facade renderer React/Ink, gồm runtime, app và
integrated shell cũ. Không còn selector backend Ink hay escape hatch
`COSMEW_UI=ink`; `COSMEW_BACKEND_PROCESS=0` vẫn giữ backend tại chỗ. Logic thuần,
keymap, presentation caches, parser và test thuần chuyển sang `src/core/`, giữ
ThemeEngine, input parsers và clipboard ở vị trí cũ. Các kiểu props trước đây
nằm trong view được tách khỏi implementation. Plugin Solid nhận toàn bộ TSX
trong `apps/tui`, không cần loader production JSX cũ.

Non-TTY và `renderToString` dùng renderer native headless/cell-buffer của
OpenTUI: một frame xác định, không bật tool, không chạy initial command, không
xin quyền workspace hay chiếm alternate screen. Các test SDK dùng `openSolid`,
component dùng `renderSolid`/`renderSessionView`; golden ở
`solid/testing/golden-solid/`. Bảng đối chiếu từng suite và các ca phải port bổ
sung nằm trong [e2-test-map.md](e2-test-map.md). Các snapshot parity được ghi từ
frame Ink đã xác nhận bằng Solid trước khi xóa implementation cũ; sau đó test
chỉ dựng Solid và so cùng nội dung. Không bỏ ca chưa có tương đương.

Đã gỡ `ink`, `ink-testing-library`, `react`, `@types/react`, `@opentui/react`
khỏi manifest và lockfile bằng `bun remove --ignore-scripts` với cache tạm;
`react-reconciler` chỉ là dependency gián tiếp và được gỡ cùng cây cũ. Không thêm
dependency mới. Lần đầu bị chặn cache HOME, lần chạy lại dùng
`BUN_INSTALL_CACHE_DIR` dưới `/tmp` thành công; coordinator không cần sửa lock.

### Độ trễ khởi động

Root cause trong đường khởi động cũ: parent nạp cả composition root rồi child
nạp lại; chờ snapshot đầu trước khi import UI; runtime chờ RPC đồng bộ nối tiếp,
ThemeEngine và probe nền terminal trước frame đầu. Entry TTY nhẹ nay khởi chạy
child song song với import/compiler/renderer; child vào trực tiếp backend host,
không nạp CLI administration hoặc compiler JSX. Renderer vẽ frame tối thiểu khi
đang chờ snapshot và chỉ mount shell có quyền thao tác khi client thật sẵn sàng.
Không tăng timeout của test project-context.

Script đo: `bun scripts/measure-tui-startup.ts 5` (HOME/COSMEW_HOME tạm riêng cho
mỗi run, PTY 100×30, onboarding xong, chưa cấp consent). Đo từ spawn đến frame
chữ đầu và đến `Accessing workspace:`; thứ tự mode được đảo giữa các run.

| Bản đo sandbox | Backend tại chỗ: frame / consent (ms) | Backend riêng: frame / consent (ms) |
| --- | --- | --- |
| Trước tối ưu, trung vị 2 run | 2499,5 / 2499,5 | 2412 / 2412 |
| Sau tối ưu, trung vị 5 run | 2210 / 2210 | 1744 / 1769 |
| Kiểm tra lại E2 cuối, trung vị 3 run | 2233 / 2233 | 1645 / 1664 |

Overhead consent backend riêng **−441 ms** (lần kiểm tra cuối **−569 ms**), đạt mục tiêu ≤+100 ms trong fixture
đo này. Năm mẫu consent backend riêng: 1769, 1747, 1855, 1975, 1745 ms. Sandbox
không tái hiện được tail >5s của host đang chạy suite; coordinator cần chạy lại
project-context PTY nhiều lần và perf trên host. Đây là phép đo PTY fixture,
không phải nghiệm thu đầy đủ CPU/scroll/keypress/live provider hay OS khác.

### Kiểm tra E2 trong sandbox

`bun run typecheck`, `bun run format`, `bun run lint` và `git diff --check`
thành công. `bun test apps`: **1258 pass, 0 fail; 407 snapshots; 30474 assertions;
1258 test / 121 file (145,12 giây)**. HOME/COSMEW_HOME tạm được đặt trước khi
khởi động Bun. Scan các import React/Ink, pragma JSX React, testing library cũ
và binding OpenTUI React trong `apps/tui` không có kết quả; toàn bộ cây `src/ink`
đã vắng mặt. Bảng đối chiếu đủ **79/79 file test**, không có test chưa ánh xạ.
Tám golden native được kiểm tra lại từng byte với revision E1.

Lần chạy toàn bộ đầu tiên phát hiện test CLI gộp hai subprocess vào cùng ngân
sách 5s; đã tách thành sáu tổ hợp env/cwd, giữ timeout từng test. Fixture export
transcript cũng có race teardown: renderer bị hủy khi native terminal action
chưa xong, khiến resume lỗi lan sang test sau. Fixture nay join action trước khi
hủy, có regression test thất bại khi bỏ join; wait editor 3s được assert với
frame diagnostics, không tăng timeout. Độ trễ editor ban đầu không tái hiện
trong các lần chạy riêng/lặp; lần chạy toàn bộ cuối thành công.

Cảnh báo `TerminalConsoleCache` listener của native renderer từ E1 vẫn xuất hiện
trong test panel/model; chưa có bằng chứng leak ở phiên TTY thực tế. Coordinator
chạy `bun test tests`, PTY và perf trên host; riêng project-context PTY cần lặp
để xác minh tail trên host có tải. Agent không chạy suite `tests` trong sandbox.
