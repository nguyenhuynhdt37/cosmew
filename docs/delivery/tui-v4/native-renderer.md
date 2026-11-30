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

## Phase P — Hiệu năng sau E2 (2026-11-29)

Profile host tại `852374b`: UI **34%** một nhân khi stream, **861 frame**, **2,48 MB**
terminal output cho khoảng **15 KB** nội dung; PgUp **40–49 ms**, typing trung vị
**7 ms**, backend **3,8%**. Target UI ≤5%, PgUp ≤16 ms. Chưa có profile host sau sửa.

Nguyên nhân và thay đổi:

- Loader trước đây đọc `solid.js` nhưng đánh giá nó dưới tên `server.js`; một
  import client tường minh có identity khác. Plugin nay resolve về client và có
  forwarding entry cho static imports mà Bun 1.4.4 đã resolve trước hook. Không
  thực thi SSR; compiler, test, CLI ngoài cwd repository dùng cùng client module.
  Test identity thất bại trước sửa, child kiểm chứng signal/effect thật.
- `Transcript` và `TranscriptItem` tạo JSX trong memo: delta hay đổi vùng nhìn
  dựng lại toàn cây. Nay memo chỉ tạo dữ liệu; `For` dùng id item và kind/index
  block, lookup giữ giá trị cuối cho đến khi Solid dispose row bị xóa. Tail
  Markdown cập nhật text trên node đang mount, kể cả khi phía trước có thinking
  và tool đã xong. Tool presentation so sánh nông dữ liệu/settings thay vì bị
  invalidation bởi getter focus/width khi text đổi.
- Markdown block có key theo offset nguồn tuyệt đối (giữ khi liveTail cắt đầu);
  inline runs, code và diff dùng `Index` theo vị trí; `WindowedRows`
  có render callback nhận accessor, giữ subtree khi scroll offset đổi. Viewport
  vẫn dùng scrollbox và spacer, chỉ mount item mới lọt vào vùng nhìn/overscan.
  Không giữ toàn bộ lịch sử native để đổi lấy tốc độ cuộn. Wheel burst chỉ publish
  tọa độ reactive ở cuối microtask: native hit map của frame trước còn trỏ vào
  row đang sống trong cả burst, không đánh rơi report khi row rời window.
  Key Markdown tìm offset trên cùng source đã sanitize như lexer, tránh trùng key
  và mất paragraph khi source chứa terminal controls.
- `Text.clip` trước đây gather/wrap/`JSON.stringify` chunks ở mỗi lifecycle và
  renderBefore. Nay source có revision riêng (measurement có thể clear dirty
  flag), cache width/wrap/whitespace, so sánh text/style nông khi cần. Theme cache
  key dùng các field appearance tường minh, không stringify cả object. IPC UI
  không có vòng so snapshot bằng JSON cần thay.
- OpenTUI **0.9.9** đã giữ `resolveRenderLib` singleton ở module scope; `core` và
  `core/testing` cùng import chunk Bun, Cosmew không gọi `dlopen`. Kiểm tra cùng
  library instance qua nhiều lần render/flush; không thêm loader khác. Số self
  samples mang tên `dlopen` không tự chứng minh số lần mở library. Cần đối chiếu
  lại profile host sau sửa.

Nguồn upstream đọc tại dependency đã cài, ngày 2026-11-29: `solid-js@1.9.12`
`package.json` (conditional exports), `@opentui/solid@0.9.9`
`scripts/solid-plugin.js`, `index.bun.js`; `@opentui/core@0.9.9`
`TextNode`, `TextRenderable`, `resolveRenderLib`, `testing.bun.js` và các chunk
Bun tương ứng trong `node_modules/.bun/`. Đây là bằng chứng source tại version
pin, không thay nghiệm thu OS/live.

Regression dùng native renderer thật, spy `nativeScene.createNode`, không dùng
kích thước cây cuối cùng để che remount. Fixture 120×40, 200 text deltas qua
`reduceTranscript`, animation tắt; thêm case reasoning/tool trước streaming tail.

| Kiểm tra cell buffer | Trước sửa | Sau sửa |
| --- | ---: | ---: |
| Scene node mới / 200 text deltas, một answer | 1.251 | 0 |
| Scene node mới / 200 deltas, answer có tool/thinking | Chưa đo baseline | 0 |
| Scene node mới / 200 deltas Markdown có heading/list/code và tail trượt | 2.211 (sau bước positional) | 465 |
| Scene node mới / 10 PgUp | 1.773 | 803 |
| Item mới / 10 PgUp, mỗi item mount tối đa một lần | Chưa đo baseline | 100 |
| ANSI bytes: frame đầu / sửa tail cùng một dòng | Chưa đo baseline | 6.439 / 69 |

803 = 100 item mới ×8 node +3 node điều khiển/spacer; item chồng giữa hai vùng
nhìn giữ identity. Test output ghi native ANSI vào Writable trong bộ nhớ, assert
không có `STATIC_ROW` được gửi lại và số cell đổi dưới hai dòng; không phải PTY.
Baseline 200-delta đã log đủ allocation rồi gặp timeout 5s lúc kết thúc test;
regression mới có budget 20s cho 200 lần flush, không dùng budget đó làm SLA.

### Các sửa host E2 đi kèm

- CLI failure tái hiện được không socket: sáu native preview qua spawnSync với
  budget cũ 5s → Bun báo `killed 1 dangling process`, child `tui --resume ... -c`
  exit 1, stderr rỗng, test hết hạn ở 5.253 ms. Đây là deadline của test giết
  child, không phải lỗi precedence resume. E2 đã thay Ink preview bằng native
  renderer mới cho mỗi subprocess. Contract gốc gọi **8** CLI; nay drain pipes/
  đợi child bất đồng bộ và có budget toàn case 20s, giữ mọi assertion exit/frame,
  không đổi timeout PTY hay SLA sản phẩm. Probe tạm đã xóa. Test
  CLI không socket bổ sung kiểm chứng `tui -c` và `tui --resume <id> -c` ưu tiên
  resume tường minh, không gọi provider. Host cần chạy lại fixture contract gốc.
- Branding scan bỏ exception Ink đã xóa, scan file hiện có (kể cả untracked),
  bỏ entry Git đã xóa khỏi working tree; negative assertion vẫn bắt branding
  ngoài token được cho phép trên cùng dòng.
- Help dùng PanelTabs, giữ chuỗi `General   Commands   Custom commands` và đổi
  tab bằng bàn phím/click. Notice nằm sau transcript thay vì cuộn mất phía trên.
- PTY synthetic dùng TerminalScreen chung, decode UTF-8 theo chunk, resize grid
  cùng terminal, kiểm trạng thái màn hình thay vì nối raw ANSI rồi strip. Marker
  input-ready đi qua IPC riêng, không ghi vào grid. Giữ bảo đảm không viết lại history,
  mouse/alternate-screen, consent, quyền, tasks, resize và confirmed exit.
- Handler Escape của conversation/list tiêu thụ phím, shell nhường Select của
  agents/fullscreen trước các context hạng cao; trở về menu còn `Stop agent`.
  Focus tool chỉ cuộn khi nó ra ngoài viewport. Project-context đợi turn done
  và composer idle trước double Ctrl-C, không tăng timeout PTY.

### Sửa wait PTY sau lần chạy host (2026-11-29)

`bun test tests/end-to-end/tui-native-synthetic-pty.test.ts` tái hiện đúng lỗi
`ctrl+y to paste deleted text` trong sandbox, không cần socket. `Timed out waiting
for Solid frame` là cause của cùng wait đó: grid đã đổi từ 80 xuống 36 cột nhưng
child vẫn gửi cursor đến cột 51–78. `Bun.Terminal.resize()` trong fixture macOS
không báo resize cho child; thêm `SIGWINCH` như các PTY resize khác làm test pass,
không sửa sản phẩm hay tăng timeout. OpenTUI 0.9.9 đọc `stdout.columns/rows` trong
`sigwinchHandler` và gọi `requestResize` (dependency cài tại
`apps/tui/node_modules/@opentui/core/chunk-bun-qkerj9a2.js`, đọc ngày 2026-11-29).

Wait chữ trong các PTY synthetic, CLI login và `tui-ink-pty.test.ts` chỉ đọc grid,
bỏ fallback raw stream và offset byte. Cell đã có trên màn hình (ví dụ chữ `t`
cuối hint) không cần được renderer gửi lại. Prompt `cosmew>` lặp trong login phải
ở dòng hiện tại, tránh nhận nhầm prompt cũ còn trong grid. Assertion raw cho
mouse/alternate-screen, scrollback ordering, không repaint history và không lộ
secret vẫn giữ. Marker input-ready dùng IPC để không làm thay đổi terminal.
Readiness của line CLI không TTY cũng đọc grid với newline chuẩn hóa từ pipe;
giữ các assertion `/tasks`/`/bashes`, exit code và lỗi, thêm assertion startup.

Xác minh cục bộ: synthetic PTY pass 3/3 rerun, 47 assertions/run; hai contract
TerminalScreen pass; hai PTY không socket trong file cũ pass. Probe login không
socket đi qua đủ bốn prompt bằng grid và thoát 130 với `CANCELLED`; probe tạm đã
xóa. Những case cần server trong hai file PTY/login dừng ở `Bun.serve` với
`EADDRINUSE` trong sandbox, cần chạy lại trên host.
`bun run typecheck`, `bun run format`, `bun run lint` pass;
`bun test apps`: 1267 pass, 0 fail, 407 snapshots (123 files, 174,78s).
Line CLI `/tasks`/`/bashes`: 1 pass, 5 assertions. Suite apps vẫn phát cảnh báo
`TerminalConsoleCache` đã ghi nhận ở E2; không coi đó là bằng chứng TTY leak.

### Bảng host Phase P (coordinator đo lại)

Chạy `.superpowers/profile/run.ts <outDir>` và
`.superpowers/profile/analyze.ts <profile.json>` với đúng fixture/PTY 120×40.
Không điền số ước tính từ allocation test.

| Chỉ số host | Baseline Solid `852374b` | Phase P | Target |
| --- | ---: | --- | ---: |
| UI CPU khi stream (% một nhân) | 34% | 17,6% | ≤5% |
| Frame | 861 | 849 | — |
| Terminal bytes | 2,48 MB | 2,51 MB | Theo dòng đổi |
| PgUp | 40–49 ms | 15 ms | ≤16 ms |
| Typing median | 7 ms | 8 ms | ≤16 ms |
| Backend CPU | 3,8% | 4,4% | — |

Coordinator cần `bun test tests`, suite PTY (gồm synthetic và project-context lặp
nhiều lần trên host có tải), cùng profile trên. Sandbox agent không bind listener
loopback/chạy PTY. Kết quả quality checks của lần sửa này ghi ở báo cáo bàn giao;
không coi Phase P đã đạt target CPU/latency khi chưa có số host.

### Quality checks cuối trong sandbox

`bun run typecheck`, `bun run format`, `bun run lint`, `git diff --check`: pass.
`bun test apps`: **1267 pass, 0 fail; 407 snapshots; 30505 expect() calls;
1267 tests / 123 files; 179,12s**. Sáu file contract không socket (branding guard,
project/cosmew branding, theme engine, sandbox dependencies, backend permission
forwarding): **32 pass, 0 fail; 466 expect() calls**. Cảnh báo
TerminalConsoleCache listener đã có từ E1 vẫn xuất hiện; không suy ra leak TTY.

## Phase P2 — Giảm công việc theo delta (2026-11-29)

Coordinator đã đo lại Phase P trên host, PTY 120×40, khoảng 1.250 Markdown deltas
cách nhau 25 ms (`.superpowers/profile/run.ts` + `analyze.ts`): UI CPU **17,6%**
(từ 34%, target ≤5%), backend **4,4%**, **849 frame / 2,51 MB**, PgUp median
**15 ms**, typing median **8 ms**. Solid client build đã được xác nhận. Đây là
baseline **trước P2**, không phải kết quả nghiệm thu P2.

### Nguyên nhân và sửa

- Giữ native node chưa đủ: `Transcript.byId` là memo chung, mỗi delta làm source
  memo của cả 200 item chạy lại. `item-store.ts` dùng `createStore` theo id,
  reconcile danh sách id, signal content riêng từng item và snapshot metadata
  bất biến. Width, focus và cửa sổ danh sách không phụ thuộc content của mọi
  item. Counter qua context chỉ quan sát, không thay cách scheduler Solid chạy.
- Markdown cache theo toàn source bỏ lỡ mọi chuỗi đang lớn dần; map token chung
  tiếp tục fan-out dù token identity đã giữ. Parser giữ block đã chốt, chỉ lex
  suffix từ block chưa ổn định; block publication dùng keyed store riêng.
  Fence mở không indent bỏ qua lexer cho append không có marker (closure vẫn
  vào Marked). Giữ block cuối để list/table/setext/fence có thể tiếp tục; reference definition
  tới muộn chỉ refresh block có thể chứa reference. Trong scroll viewport,
  answer ≤262.144 ký tự giữ prefix ổn định; view đứng riêng giữ live-tail cũ,
  chuỗi lớn hơn vẫn dùng tail có giới hạn.
- Highlight fence mở trước đây tô lại toàn source. Checkpoint tăng gấp đôi giữ
  tổng input highlight tuyến tính; suffix mới tạm dùng màu prose, đóng fence
  hoặc đổi theme/language thì tô lại chính xác toàn source.
- `itemPresentation` gọi `parseMemoryCitations` trên từng cumulative prefix và
  toàn answer mỗi delta. Scanner giữ fence/citation state, đọc các line mới,
  chỉ gọi SDK parser cho citation block hoàn tất. Cache giới hạn 8 item / 2 MiB.
- Remote getter `status`, `activeSession`, `context`, background tasks, plan…
  gọi `structuredClone` mỗi lần đọc. TUI bật immutable snapshot reads; freeze
  đệ quy và reuse identity. SDK consumer mặc định vẫn nhận defensive copy.
  Reactive phase thay đổi cập nhật status một lần, cùng phase giữ identity.
- JSX plugin chỉ có cache module trong process; lazy import khi mở panel có thể
  gọi Babel giữa stream. `compiler.ts` + `prepareSolidRuntime` biên dịch trước
  production TSX và cache JS theo hash ở state dir. Cache hỏng được kiểm integrity,
  cache không ghi được dùng memory; key đổi theo source/options/compiler/lock/Bun.
  Warm process không nạp Babel. Nếu canonical state chưa tồn tại và không đặt
  `COSMEW_HOME`, chưa tạo disk cache để giữ bước migrate legacy state của CLI.
- Text `clip` và Yoga measure gom source chunks và wrap/truncate lại khi reflow.
  Cache theo source revision + width/style, dùng chung measurement/paint, giữ
  tối đa bốn width. Source/style đổi vẫn invalidate, resize vẫn kiểm native width.
- Text/reasoning publish mỗi 50 ms; semantic event/cancel flush ngay, phím qua
  renderer 60 fps. Backend không đẩy snapshot cho từng reasoning delta để tránh
  đi vòng bộ pacing; toàn bộ events vẫn tới observers theo đúng thứ tự.

### Regression và số đo trong sandbox

| Phép kiểm | Trước | Sau P2 |
| --- | ---: | ---: |
| Item-source computations, 200 item × 10 deltas | 2.000 | 10 |
| Item + presentation + entries, cùng fixture | — | 30, chỉ item stream |
| Markdown 15.000 ký tự / 1.000 delta | Lex toàn prefix mỗi delta | 29.985 ký tự tổng input lexer |
| Fence mở ~15 KB / 1.000 delta, tổng lexer chars | 7.528.516 | 15.016 |
| Block-source computations, 20 tail deltas | Mọi block | 20, chỉ tail |
| Citation parser, 1.000 plain deltas | Prefix + toàn answer mỗi delta | 0; citation hoàn tất 1 lần |
| Highlight fence mở / 1.000 delta | Toàn fence mỗi delta | <2× source cuối; <3× kể cả đóng fence |
| `structuredClone`, 200 frame đọc 9 getter | Clone mỗi getter đọc | 0 |
| Text source gathers / 20 reflow không đổi source | 60 | 0 |
| Babel transforms khi lazy import sau prepare | Có thể biên dịch module mới | 0 (cold và warm process) |
| Stream publications / giây (1.000 delta) | Deadline 34 ms | 20; semantic/key không đợi |
| Native ANSI bytes / một dòng append cuộn, 120×40 | — | **1.171; chưa đạt <500** |

Fixture bytes dùng Writable nhận ANSI thật, header/composer giữ nguyên, các hàng
chồng dịch đúng một hàng. OpenTUI đã dùng sticky bottom + viewport culling;
0.9.9 chưa có API generic ANSI scroll-region diff cho scrollbox. Không chèn ANSI
ngoài native session gây lệch comparison buffer. Test ghi số thực và giới hạn
repaint, không giả vờ assert đã đạt target 500. Nguồn upstream đã đọc, revision
package/integrity và phần còn thiếu nằm ở [ghi nhận output](phase-p2-scroll-output.md).

P2 **chưa nghiệm thu CPU/output**: coordinator cần chạy host tests và profile
cùng fixture để đo CPU ≤5%, frame, bytes, typing/PgUp và xác nhận không có Babel
samples sau startup. Không suy ra CPU host từ counter hoặc native test renderer.

### Quality checks P2 cuối trong sandbox

`bun run typecheck`, `bun run format`, `bun run lint`, `git diff --check`: **pass**.
Lượt `bun test apps` cuối: **1.294 pass, 0 fail; 407 snapshots; 49.843 expect()
calls; 132 files; 169,37 s** (Phase P ghi nhận 1.267 test). Lượt đầu phát hiện
6 snapshot live-tail của view đứng riêng và 1 assertion reasoning-immediate;
đã giữ live-tail ngoài scroll viewport và kiểm deadline reasoning bằng fake
clock. Không re-record snapshot. Cảnh báo TerminalConsoleCache listener có sẵn
vẫn xuất hiện. Không chạy host tests hay profile thay coordinator.

Summary lines:

```text
typecheck / format / lint / diff-check: PASS
apps: 1294 pass, 0 fail, 407 snapshots
item-source computations: 2000 -> 10 / 10 deltas / 200 items
unchanged text gathers: 60 -> 0 / 20 reflows
UI snapshot structuredClone: 0 / 200 frames / 1801 reads
stream publications: 20/s; semantic/key immediate
scrolling append: 1171 bytes/frame; target <500 NOT MET
host CPU <=5% / host tests / profile: coordinator pending
```

## Phase P3 — Bỏ polling từng text node (2026-11-29)

Baseline host sau P2 do coordinator cung cấp: PTY 120×40, khoảng 1.250 Markdown
delta, 20–24 frame/s, UI CPU **18,0%**, **7,6 ms CPU/frame**, **3,3 KB/frame**;
PgUp median **7 ms**, gõ phím bình thường. Đây là số **trước P3**. Chưa chạy host
tests/profile trong pha này; không suy ra CPU host từ test renderer.

### Nguyên nhân đã xác minh và thay đổi

- `primitives.tsx` gắn `clip` vĩnh viễn vào `onLifecyclePass` và `renderBefore`.
  Điều này vô hiệu hóa `_needsLifecyclePass` của `TextRenderable`: ngay cả text
  không đổi vẫn vào JS, đọc `width` và gọi FFI lấy layout. P3 chỉ đăng ký một lần
  composition khi source/style/wrap thay đổi, rồi gỡ hook. Không còn paint hook
  cho mọi text. Cache source revision + width và so sánh chunks/style vẫn giữ;
  content bằng nhau không gửi lại native text. `spanStyle` là memo so sánh giá trị,
  tránh gán lại attributes/fg/bg giống nhau khi chỉ nội dung inline thay đổi.
- `layout-changed` có tên trong declarations nhưng source 0.9.9 **từ chối listener
  trên non-root** (`assertSupportedEvent`). Native text còn bỏ qua JS
  `onSizeChange` ở resize path mặc định. `CosmewText.onResize` override đúng điểm
  extension để nhận completed-size notification, gọi native text behavior cũ
  và clip chỉ node vừa resize; layout đã được native quan sát, không polling.
  Text khởi tạo với width ≤1 vẫn đưa raw source vào native, giữ border `│`, table
  cells và code ngắn trước khi kích thước cuối được tính.
- `windowed-rows.tsx` bỏ lifecycle hook đọc `y`. Mỗi window giữ origin logic đã
  đo và số hàng prewrap; first/end tính từ scroll offset + origin + chiều cao
  hàng cố định 1. Chỉ đo lại origin khi window/content reflow; viewport chuyển
  revision kích thước qua context từ completed-size notification. PgUp thông thường
  không đọc lại native `y` của window hoặc từng hàng.
- `markdown.tsx` thay keyed recursive store và entry/key arrays tạo lại mỗi
  delta bằng record/signal riêng cho block. Prefix đã chốt giữ nguyên entry,
  native children và key array; chỉ signal block mở đổi. Chỉ copy danh sách khi
  cấu trúc/key thực sự thay đổi. Source-key Map giữ lại prefix theo token identity
  và chỉ tìm lại offset của suffix; thay source/sourceOffset vẫn invalidate.
  Parser vẫn dùng Marked, giữ các trường hợp reference tới muộn, list, table,
  setext và fence đóng; không đóng băng block cuối quá sớm.

### Counter native và giới hạn suy luận profile

`testing/measure-work.test.tsx` bọc **callback thật** truyền vào
`resolveRenderLib().sceneSetMeasure`, không mock kết quả đo. Fixture mount đủ
200 transcript item, không dùng item virtualization để che O(mounted). Chạy
50 delta riêng từng frame ở item cuối, cả prose đơn giản và Markdown có 50 block
đã chốt trong answer đang stream. Đồng thời đếm lifecycle visits và
`sceneGetLayout`; idle frame phải có 0 measure callbacks. Regression giới hạn
≤6 callbacks/frame, ≤2 lifecycle visits và ≤2 layout reads.

| Phép đo test native | Trước P3 | Sau P3 |
| --- | ---: | ---: |
| Prose: JS measure callbacks/frame, 50 delta × 200 item mount | 3 | 3 (150 tổng) |
| Prose: lifecycle visits/frame | 400 | 1 |
| Prose: native layout reads/frame | 400 | 1 |
| Markdown: JS measure callbacks/frame, cùng số item/delta | 2 | 2 (100 tổng) |
| Markdown: lifecycle visits/layout reads mỗi frame | 613 / 613 | 1 / 1 |
| Idle: JS measure callbacks/frame | 0 | 0 |
| Window origin reads / 10 PgUp | 20 | 0; resize vẫn cập nhật |
| Block-source publications / 20 tail delta | 20, chỉ tail (P2) | 20, chỉ tail; bỏ store/entry churn |
| Answer remounts / 200 Markdown delta | 0 (P2) | 0 |
| ANSI bytes / sửa tail cùng dòng | 69 (P2) | 69 |
| ANSI bytes / append dòng đầu làm viewport cuộn | 1.171 (P2) | 1.197 |
| ANSI bytes/frame / 50 append dòng làm viewport cuộn | 1.200 trung bình; 1.170–1.327 | 1.214 trung bình; 1.196–1.288 |

Counter cho thấy measure cache native đã giữ được text không đổi trong fixture
này **ngay trước P3**; site `sceneFrameStepWithMeasures → runMutation` bao cả
native layout, không tự chứng minh có callback cho mọi node. Không tuyên bố
đã tái hiện hoặc đã sửa O(mounted) measure callbacks của mọi host workload.
Test mới khóa invariant theo delta; coordinator cần đối chiếu callback count
và inclusive native time trong profile thực, nhất là khi width/height thay đổi.
Baseline replay dùng source tại `1a248e9` trong bản sao `/tmp`, dependency cũ giữ
nguyên, cùng test P3; không checkout/reset/stash hay thay source của workspace.

### Output khi bottom-follow

`scroll-output.test.tsx` nay đo **50** append bằng Writable nhận ANSI thật, cùng
fixture 120×40, header 3 hàng + transcript 32 hàng + composer 5 hàng. Mỗi bước
kiểm 30 hàng chồng dịch đúng một hàng, dòng mới xuất hiện và header/composer
không được gửi lại. Layout ổn định chỉ sửa tail cùng hàng vẫn là 69 bytes.
Khi append xuống hàng, các hàng có vị trí mới thực sự đổi nên native encoder
vẫn diff chúng. **Chưa đạt <500 bytes/frame; P3 không giảm output cuộn**.

Đã cân nhắc static/live split: đóng băng history tới khi block hoàn tất sẽ đổi
hành vi bottom-follow; riêng fixture fence mở 60–110 dòng, live region cũng cao
hơn viewport nên vẫn phải cuộn trong live region. Chưa đổi semantics đó hoặc
chèn ANSI scroll ngoài native session/comparison buffer. Khả năng generic
scroll-region diff vẫn như [evidence P2](phase-p2-scroll-output.md); đây là phần
còn thiếu, không phải bằng chứng đã đạt target output hoặc CPU.

Nguồn upstream đọc trực tiếp 2026-11-29: `@opentui/core@0.9.9`, revision npm pin
trong `bun.lock` (integrity bắt đầu `sha512-Dq4pFkTvM6QkQw8lcplnRF1JFbW5vSSY`),
<https://github.com/anomalyco/opentui>, `packages/core/src/{Renderable,NativeScene}.ts`
và `renderables/{Text,TextNode,TextBufferRenderable}.ts` (sourcesContent của
artifact cài tại `apps/tui/node_modules/@opentui/core/*.js.map`). Không xác minh
Git tag/commit từ npm artifact. Không thêm dependency, đổi IPC/SDK contract hay
permission boundary.

### Quality checks P3 cuối trong sandbox

`bun run typecheck`, `bun run format`, `bun run lint`, `git diff --check`: **pass**.
Lượt `bun test apps` cuối: **1.297 pass, 0 fail; 407 snapshots; 50.249 expect()
calls; 133 files; 175,52 s**. Không re-record snapshot. Các regression về search
Unicode, code/table ngắn, border của side diff và golden frame giữ nguyên.
Cảnh báo TerminalConsoleCache listener có sẵn vẫn xuất hiện. Baseline replay
chạy cùng test mới: 3 pass/3 fail đúng các assertion lifecycle/origin; đây là
red/green evidence của polling, không phải failure ở bản sửa cuối.

Summary lines:

```text
typecheck / format / lint / diff-check: PASS
apps: 1297 pass, 0 fail, 407 snapshots
200 mounted items / 50 deltas:
  prose measures: 3 -> 3/frame; lifecycle/layout reads: 400 -> 1/frame
  Markdown measures: 2 -> 2/frame; lifecycle/layout reads: 613 -> 1/frame
idle measures: 0/frame; regression bound: <=6/changed frame
row-window origin: 20 -> 0 reads / 10 PgUp; resize refresh preserved
same-line tail: 69 -> 69 ANSI bytes
scroll append first: 1171 -> 1197 ANSI bytes
scroll append mean / 50 frames: 1200 -> 1214 ANSI bytes; target <500 NOT MET
host CPU <=5% / host tests / profile: coordinator pending
```

## Phase P4 — Giảm lượng output khi stream (2026-11-29)

Baseline host sau P3 do coordinator cung cấp: PTY 120×40, khoảng 1.250 delta
Markdown/25 ms, UI **16% CPU**, **733 frame**, **3.265 bytes/frame**; khoảng **2,39 MB**
cho 15 KB text. JS sampled khoảng 2,75 s trong 4,9 s CPU process. Các số dưới
đây là test renderer, không thay profile host hoặc chứng minh CPU ≤5%.

### Harness trên shell thật và nguyên nhân

`solid/testing/frame-diff.test.tsx` dùng `openSolid`, SDK fixture thật và OpenTUI
native renderer 120×40, truecolor, animation bật. Nội dung lấy đúng cấu trúc
`.superpowers/profile/run.ts`: 40 section, heading, paragraph có bold/inline
code/link, list và fence TypeScript; mỗi delta 12 ký tự, cách 25 ms, giữ pacing
50 ms của shell. Spinner/timer, tip, effort và footer đều hiện. Sau replay có
30 append một ký tự không xuống dòng; probe này **không nằm trong mẫu tính
byte budget** của Markdown. Không dùng component viewport đứng riêng thay shell.

Mỗi frame giữ danh sách hàng/cột thực sự đổi trong cell buffer, kể cả fg/bg và
attributes; đếm ANSI thật trước/sau adapter, số hàng/cell được in và lệnh scroll.
`P4_FRAME_TRACE=1` in JSON từng frame; mặc định in breakdown từng vùng và summary.
VT oracle độc lập áp dụng output gốc và output tối ưu, so **mọi styled cell ở
mọi frame**. Không chỉ so plain text hoặc kích thước cây native.

Baseline đỏ đầu tiên: **911 frame, 2.906,78 bytes/frame**, assertion ≤400 fail.
Sau khi thêm probe và tách mẫu Markdown, lượt regression cuối đo **915 Markdown
frame, 2.904,09 → 257,41 bytes/frame** (giảm khoảng **91%**).

- Nguyên nhân lớn là **hàng đổi vị trí thật khi bottom-follow**. Native encoder
  không dùng terminal scroll-region: paragraph được gửi bằng nhiều CUP + SGR
  truecolor, thường một run cho mỗi từ vì khoảng trắng trùng buffer cũ bị bỏ
  qua. Plain scroll fixture 1,2 KB trước đây không đại diện cho mixed Markdown.
- Không tìm thấy repaint rộng do spinner: tick bình thường chỉ đổi một cell.
  Effort, footer, border và nền composer không phát lại trong replay. Không sửa
  timer, parser hoặc box bằng một giả thuyết chưa tái hiện. Native sticky bottom
  hiện có giữ đúng vị trí; probe cùng dòng không phát scroll hay đổi hàng phía
  trên tail. Không thêm `scrollTo(Infinity)` theo delta.
- Hide cursor bị lặp mỗi frame; adapter bỏ hide đã có hiệu lực. Giữ synchronized
  output vì scroll + residual paint cần nguyên tử; không bỏ delimiter để làm đẹp
  số byte. Overhead control sau sửa còn khoảng 20 bytes/frame.

### Thay đổi và bottom-follow

[ADR 0130](../../adr/0130-streaming-terminal-frame-output.md) ghi quyết định.
`solid/output/frame-output.ts` bọc sink của NativeSession, chỉ tối ưu native copy
chứa đúng một synchronized frame hoàn chỉnh. Shadow VT giữ text + style; chỉ
nhận vùng dịch lên 1–8 hàng khi từng cell, cả khoảng trắng/nền, khớp chính xác.
Phát DECSTBM + SU, trả margins về toàn màn hình, rồi in các cell còn khác; nối
run cùng style qua khoảng trống đã biết. Cursor, style và pending-wrap ở cột cuối giữ nguyên.
Native scene và comparison buffer **không bị sửa**; không chèn ANSI song song
bên ngoài output queue, không gom copy để đợi delimiter.

Nhờ scroll là một phần của output transaction tương đương, không cần trì hoãn
history hoặc dựng thêm một cây static/live Markdown. Tail vẫn ở cuối viewport;
dòng mới cuộn ngay một lần. Probe cùng dòng có **52 frame, tối đa 2 hàng đổi**
(tail và spinner), không có cell đổi phía trên tail, **0 lệnh scroll**. Các hàng
dịch khi xuống dòng vẫn thay đổi trên màn hình, nhưng không phải in lại chúng.
Oracle khóa nội dung/styles trước/sau, không thay semantics bottom-follow để
đạt byte budget.

| Vùng | ANSI bytes/frame trước → sau | Hàng được in/frame trước → sau | Cell thực sự đổi/frame (hai bên bằng nhau) |
| --- | ---: | ---: | ---: |
| Transcript, hàng 0–28 | 2.624,54 → 71,74 | 7,81 → 0,29 | 347,99 |
| Streaming tail, hàng 29–31 | 241,23 → 148,72 | 0,92 → 0,94 | 31,82 |
| Spinner/tip, hàng 32–33 | 16,32 → 16,98 | 0,36 → 0,36 | 0,40 |
| Footer, hàng 38–39 | 0 → 0 | 0 → 0 | 0 |
| Effort, hàng 34 | 0 → 0 | 0 → 0 | 0 |
| Borders/backgrounds composer, hàng 35–37 | 0 → 0 | 0 → 0 | 0 |
| Control/cursor/scroll | 22 → 19,96 | 0 → 0 | 0 |
| Tổng | **2.904,09 → 257,41** | **9,09 → 1,59** | **380,21** |

Hàng/cột trong trace đánh số từ 0. Byte CUP gán cho vùng đích, SGR gán cho hàng
cursor hiện tại; control không vẽ cell có nhóm riêng. Vì SGR biên vùng và residual
repair, số byte spinner/tail có thể tăng nhẹ dù nội dung giống nhau. Số được
làm tròn; không nhầm số hàng được **in** với hàng được terminal **dịch**.

Runtime dùng adapter ở cả startup pending và shell tương tác. Giữ SIGWINCH qua
`requestResize`, `remote: false`, chuyển external stdout qua interception động
của renderer và khôi phục write/đóng wrapper kể cả khi shutdown lỗi. Callback
chỉ trả sau sink thật; test kiểm sink failure, backpressure, suspend/resume routing,
cursor transition, styled scroll/residual edits, unknown geometry và resize.
`tests/fixtures/terminal-screen.ts` hiểu DECSTBM/SU để host PTY tests và profile
không đọc sai các hàng đã scroll; regression kiểm header/footer được giữ nguyên.

### Giới hạn và quality checks

Adapter chỉ tối ưu tập CSI/SGR đã kiểm và ký tự ASCII/BMP rộng một cell. Combining
mark, wide cell, emoji/ZWJ, OSC hyperlink, image hoặc control lạ đi qua nguyên byte
và tắt tối ưu cho vòng đời adapter. Frame bị chia/nhiều frame cùng copy cũng
fallback, không tạo queue chờ riêng. Resize invalidate shadow; suspend/external
output không nhận diện được chọn fallback bảo thủ. Chỉ tối ưu copy ≤1 MiB, shadow ≤100.000
cell. Không tuyên bố budget cho đường fallback. Host tmux/screen/zellij giữ sink
native vì OpenTUI suy host-multiplexer capabilities từ identity `process.stdout`.

**Native paint/diff vẫn chạy**; thay đổi này giảm output và các run SGR ở terminal.
Bọc stdout chuyển native writer sang custom Writable, nên CPU JS/output driver,
terminal capabilities và restoration trên host cần đo lại. **CPU UI ≤5%, host
tests và profile: coordinator pending / Needs verification**. Không suy ra CPU
từ byte budget hoặc VT oracle. Nguồn upstream, ngày và npm revision pin được ghi
trong ADR 0130; không thêm dependency hoặc đổi public SDK/IPC contract.

Lệnh tái hiện trace đầy đủ:

```sh
P4_FRAME_TRACE=1 bun test apps/tui/src/solid/testing/frame-diff.test.tsx
```

`bun run typecheck`, `bun run format`, `bun run lint`, `git diff --check`: **pass**.
Quality suite và targeted regression cuối được ghi ở summary dưới; không re-record
snapshot. Cảnh báo `TerminalConsoleCache` listener có sẵn vẫn xuất hiện.

Summary lines:

```text
typecheck / format / lint / diff-check: PASS
Markdown replay: 915 frames, 2904.09 -> 257.41 ANSI bytes/frame (budget <=400)
painted rows/frame: 9.09 -> 1.59; every styled terminal cell equivalent
same-line: 52 frames, <=2 changed rows; 0 transcript changes above tail; 0 scrolls
footer / effort / composer borders-backgrounds: 0 bytes and 0 changed rows
apps: 1304 pass, 0 fail, 407 snapshots / 135 files (210.43 s)
targeted final frame trace/output/runtime + PTY oracle: 12 pass, 0 fail
host CPU <=5% / host tests / profile: coordinator pending
```

## Kết quả host cuối (coordinator, 2026-11-29)

Đo bằng `.superpowers/profile/run.ts` (PTY 120×40, provider giả stream ~1.250 delta Markdown cách nhau 25 ms,
khoảng 15 KB chữ), macOS arm64, Bun 1.4.4, máy có tải (load 5–10). CPU lấy bằng `ps` cho tiến trình UI và các
tiến trình con (backend). Số "không profiler" chạy với `PROF_OFF=1`.

| Chỉ số | Ink + React dev (trước) | Giai đoạn 1 (Ink, React prod, gom khung) | Solid E1 | P | P2 | P3 | P4 (cuối) | Mục tiêu |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| CPU tiến trình UI khi stream | 35–38% | 33% | 34% | 17,6% | 18,0% | 16,0% | **16,1–16,2%** (không profiler) | ≤ 5% |
| CPU tiến trình backend | (cùng tiến trình) | (cùng tiến trình) | 3,8% | 4,4% | 5,5% | 5,9% | 6,5% | — |
| Khung khi stream | ~1.250 | 487 | 861 | 849 | 735 | 733 | 729–744 | — |
| Byte ghi ra terminal | ~1,05 MB | 654 KB | 2,48 MB | 2,51 MB | 2,47 MB | 2,39 MB | **~210 KB** (~288 B/khung) | — |
| Gõ phím (trung vị) | 26 ms | 36 ms | 7 ms | 8 ms | 4 ms | 7 ms | **7–15 ms** | ≤ 16 ms |
| Cuộn PgUp (trung vị) | 11–14 ms | 14 ms | 40–49 ms | 15 ms | 7 ms | 8 ms | **7–8 ms** | ≤ 16 ms |
| CPU khi rảnh | ~4% | ~4% | ~4% | — | — | — | 1,9% | — |

Kết luận:
- Đạt: gõ phím và cuộn ≤ 16 ms; output giảm ~5 lần so với Ink; backend không còn chạy chung tiến trình UI;
  CPU UI khi stream giảm khoảng một nửa so với Ink.
- **Chưa đạt: CPU UI ≤ 5% khi stream.** Profile P4 (luồng JS): vòng vẽ OpenTUI ~1,3 ms/khung
  (`renderer.ts` loop), cập nhật Solid cho mỗi lượt publish ~1,2 ms (`stream-batch.ts`), adapter output
  (`frame-output.ts`), snapshot client. Ở ~24 khung/giây đây là chi phí cố hữu của OpenTUI 0.9.9 + Solid với
  cây transcript hiện tại. Muốn xuống ≤ 5% cần giảm nhịp khung khi stream (ví dụ ~10/s) hoặc thu nhỏ cây đang
  mount; chưa làm vì đổi trải nghiệm hiển thị. Needs verification: số đo trên Linux/Windows và terminal khác.

## Phase P5 — Giảm CPU khi stream

Baseline coordinator của `.superpowers/profile/bench.ts` tại PTY 120×40, 1.246
delta cách 25 ms, khoảng 15 KB Markdown, trung vị ba lượt. Cosmew P4 dùng
**20,1% CPU toàn cây**, **14,2% CPU UI**, khoảng **6% CPU backend**, 745 frame,
211 KB output, gõ phím **8 ms** và idle 1,6%. OpenCode v2.3.0 dùng **16,8% CPU
toàn cây**, **11,4% CPU UI**, 1.047 frame, 2,43 MB output và gõ phím **9 ms**.
Mục tiêu P5 của Cosmew là toàn cây ≤8%, UI ≤5% và gõ phím trung vị ≤10 ms.

Profile P4 cho thấy chi phí vòng vẽ OpenTUI khoảng 1,3 ms/frame, cập nhật Solid
khoảng 1,2 ms/lần publish, cùng samples ở frame output và snapshot publish.
Backend còn xử lý SSE, validation, journal và IPC cho từng delta. P5 giảm lượt
encode và gửi IPC, giảm publish khi tăng chữ trong dòng, đưa block Markdown
mở vào một text buffer native và chỉ truyền thay đổi snapshot tới đúng field.
Chi tiết ranh giới, định dạng tạm và phiên bản IPC nằm trong [ADR 0131](../../adr/0131-demand-driven-streaming-renderer.md).

| Phép đo socket-free | P4 (`b74034a`) | P5 |
| --- | ---: | ---: |
| IPC trong 25 giây với 1.000 delta | 1.000 (40/s) | 500 (20/s) |
| Thông báo activity cùng phase trong 25 giây | 1.000 | 1 |
| Publish chữ cùng dòng trong 1 giây, clock giả 40 delta | 20 | 10 |
| Frame đổi cell trong shell native 120×40, 1 giây tăng chữ cùng dòng | 23 (12 đổi chữ) | 9–10 (9–10 đổi chữ) |
| Frame echo phím | 1 | 1, có cả chữ đang chờ |
| Phép tính Solid được đo trong nhánh Markdown trên 20 delta paragraph | 140 | 20 |
| Append vào buffer native cùng fixture | 0 | 20 |
| Getter status trong 201 lượt gửi snapshot | 402 | 1 |
| Publish revision trong test snapshot | 201 | 1 |
| Cập nhật phase/session/project trong test snapshot | 201/201/201 | 0/1/0 |

Replay P4 dùng `git archive b74034a` trong thư mục tạm, dependency đã pin và
cùng fixture P5. Counter P4 bọc các memo parse, source key, row window, reconcile
block, token source, inline token và inline layout. P5 đo một projection và
zero lần chạy cây block Markdown trong lúc paragraph mở, tức **7 → 1** phép
tính Solid được đo mỗi delta. Kiểm tra cell buffer cho paragraph, heading, list
và fence khớp frame Markdown khi chốt. Các bài IPC xác minh thứ tự trước tool,
question và completion, text đầy đủ, cùng flush khi hủy, lỗi và shutdown.

Harness shell đếm mọi frame đổi cell trong OpenTUI, kể cả animation. Trước P5,
timer spinner và mascot có thể tạo frame riêng giữa hai lần publish chữ. Hai
animation dùng cùng nhịp với transcript trong khi stream, có heartbeat khi
provider tạm im lặng. Số frame theo đồng hồ thật phụ thuộc tải máy. Clock giả
xác minh nhịp 10 publish/giây với delta cách đúng 25 ms. Test shell xác minh
phím và tail đang chờ lên cùng frame, dòng mới, resize và cuộn không đợi timer.
Replay P4 trộn nhiều loại Markdown dùng budget theo cả câu trả lời (≤256 KiB
và ≤15% byte native) vì số frame của P5 giảm. Lượt P5 cuối đo **495 frame và
221.515 byte**, so với **915 frame và khoảng 236 KB** ở P4. Trung bình byte
mỗi frame tăng từ khoảng 257 lên 448 vì mỗi frame chứa nhiều chữ hơn.
Oracle vẫn so từng cell có style của output gốc và output qua bộ tối ưu.

CPU host, độ trễ gõ phím theo ms và nghiệm thu PTY P5 **Needs verification**.
Coordinator chạy các phép đo đó. Test host IPC kiểm toàn bộ 2.000 fragment
theo thứ tự sau khi ghép và mốc hủy theo số fragment nguồn của IPC v2.

### Quality checks P5 trong sandbox

`bun run typecheck`, `bun run format`, `bun run lint` và `git diff --check`
đều pass. Contract socket-free gồm 602 test trong suite đã lọc, ba test
provider-adapters và một test lifecycle proxy giả lập. Các ca cần loopback,
home thật hoặc quan sát tiến trình bằng `ps` chạy riêng trên host. App suite
giữ 407 snapshot và vẫn có cảnh báo `TerminalConsoleCache` đã ghi ở P4.

```text
typecheck / format / lint / diff-check: PASS
apps: 1318 pass, 0 fail, 407 snapshots / 136 files (196.22 s)
socket-free contracts: 606 pass, 0 fail / 83 files
IPC: 1000 -> 500 delta messages / 25 s; activity notifications 1000 -> 1
same-line: 23 -> 9 changed frames / 1 s in the final native replay; key echo frame 1
Markdown: 7 -> 1 measured Solid computations/delta; 20 native appends / 20 deltas
snapshots: 402 -> 1 status getter reads; 201 -> 1 revision publications / 201 deliveries
mixed Markdown: 495 frames, 221515 ANSI bytes/replay; styled VT equivalence true
host CPU / typing median / PTY acceptance: coordinator pending
```

## Phase P6

Baseline host sau P5 do coordinator đo bằng `.superpowers/profile/bench.ts`.
PTY 120×40 phát 1.246 delta Markdown cách nhau 25 ms. Các số dưới là trung vị
hai lượt.

| Chỉ số host | OpenCode | Cosmew P5 | Mục tiêu Cosmew P6 |
| --- | ---: | ---: | ---: |
| CPU toàn cây | 15,2% | 15,8% | ≤8% |
| CPU UI | 10,4% | 10,0% | ≤5% |
| CPU backend | — | khoảng 5,8% | ≤3% |
| Frame | 1.051 | 405 | — |
| Output terminal | 2,42 MB | 202 KB | — |
| Gõ phím | 9 ms | 6 ms | ≤10 ms |
| CPU idle | — | 1,9% | — |
| RSS sau stream | 635 MB | 381 MB | ≤250 MB |
| Màn hình đầu | — | — | ≤1,2 s |

### Vòng vẽ và transcript

Profile P5 có 779 samples trong vòng renderer, trong đó 483 ở
`sceneFrameStepWithMeasures`. Replay tái hiện renderer ở chế độ theo yêu cầu
nhưng vẫn chạy thêm lượt vẽ. `Text.content` và `onLayoutResize` gọi request
mới trong khi native scene đang áp dụng cùng thay đổi. Viewport cũng xin layout
lại mỗi khi snapshot transcript đổi identity. `solid/ui/primitives.tsx` gộp
các invalidation đồng bộ của node trong lượt đang vẽ. Viewport chỉ xin layout
khi phạm vi hiển thị đổi và đọc selection qua sự kiện/thao tác native.
Spinner tối đa 8 tick mỗi giây, dùng chung lượt vẽ với text khi đang publish.
Lượt spinner lúc provider im lặng chỉ đổi hàng trạng thái. Logo welcome của
shell đứng yên để không tạo lượt vẽ lúc idle.

Ở P5, mỗi publish tail đi qua store, presentation và Markdown của item. Trong
P6, `stream-batch.ts` và `use-transcript.ts` giữ bản đầy đủ để giao trực tiếp
cho Markdown theo item/part. `solid/ui/markdown.tsx` ghi vào native buffer khi
các token đã chốt giữ nguyên. Store đồng bộ sau tối đa 500 ms, ngay khi chốt
block Markdown hoặc chuyển part/lượt. Ctrl+O, search, cuộn và export có đường
đồng bộ trước khi cần bản đầy đủ. Dữ liệu nhận trước cancellation hoặc
completion được giữ theo thứ tự. Ước lượng nhịp theo chiều rộng cell đo phần
dòng chưa chốt cộng phần mới đến và chỉ gọi word wrap khi vượt chiều rộng.

| Phép đo socket-free | P5 | P6 |
| --- | ---: | ---: |
| Replay 400 delta trong khoảng 10 s, vòng vẽ / frame phát | 228 / 124 | 109 / 107 |
| Replay 10 s, lần gọi native frame step | 427 | 175 |
| Provider im lặng với spinner, vòng vẽ / frame phát trong 1 s | 20 / 10 | 8 / 8 |
| Idle không spinner, vòng vẽ / frame phát trong 1 s | 2 / 1 | 0 / 0 |
| Phép tính Solid được đo trên 20 publish cùng block | 80 | 0 |
| Ghi native tail trên 20 publish cùng block | 20 | 20 |
| Lần gọi word wrap trên 100 delta sau 2.000 dòng lịch sử | 100 | 4 |

Replay dùng renderer native và Writable trong bộ nhớ. P5 lấy từ
`3d065a2` với cùng fixture. Một lượt paint có thể qua nhiều lần
`sceneFrameStep` để hoàn thành đo layout và callback host. Lượt P6 có 2
paint ngoài số frame phát ra trong đoạn stream có chuyển block và layout.
Khi chỉ chạy spinner, số lượt loop, native paint, native step và frame
phát đều bằng 8. Test pacing phát 100 fragment sau 2.000 dòng đã nhận và giới
hạn input cho word wrap ở 84 ký tự.

### Biên dịch và bộ nhớ

`bun run build:tui` sinh 84 module trong cache riêng với `COSMEW_HOME`.
Chạy bước build sau cài đặt hoặc đổi nguồn TUI. Cache ưu tiên
`XDG_CACHE_HOME/cosmew/solid/.cosmew`, mặc định `~/.cache/cosmew/solid/.cosmew`.
Loader đọc module theo hash nguồn và fingerprint, chỉ nạp Babel khi cache
miss. Thư mục lá `.cosmew` dùng bảo vệ ghi có sẵn của tool và sandbox,
kể cả khi XDG đặt dưới workspace. Loader kiểm tra ownership và mode của
cache trên POSIX, đồng thời bỏ qua symlink ở thư mục lá và file module.
Test khởi động với hai state directory mới dùng 76 module cache và
0 Babel transform trong mỗi tiến trình. Code fence và diff dùng cùng
`highlight.js@10.7.3` đã có trong lock. Core và grammar được nạp khi có
ngôn ngữ cần tô màu. Bỏ `cli-highlight` cùng `parse5` ở đường tô màu runtime.

| Probe import app, trung vị 3 lượt | P5, state mới | P6, đã build |
| --- | ---: | ---: |
| CPU user + sys | 1.755 ms | 197 ms |
| Thời gian import | 926 ms | 189 ms |
| RSS khi import xong | 153,1 MiB | 50,1 MiB |
| Babel transform | 84 | 0 |

Probe chỉ import TUI trong tiến trình mới, gồm bước chuẩn bị module của P5.
Thời gian first screen và RSS toàn cây sau stream cần benchmark PTY host.

### Backend

Đặt `COSMEW_BACKEND_CPU_PROF=/đường/dẫn/profiles` khi chạy TUI để truyền
`--cpu-prof` và `--cpu-prof-dir` cho Bun chạy `__backend`. Đóng phiên theo
luồng bình thường để Bun ghi `.cpuprofile`. Fixture tạo rồi đọc được profile
của tiến trình con thật. Benchmark dùng SIGKILL khi dọn tiến trình nên cần
một lượt thoát bình thường riêng để lấy profile đầy đủ.

- `backend-host.ts` nối profiler. `bootstrap/provider-access.ts` kiểm revision
  SQLite tại từng chunk, bỏ việc serialize provider/account và parse Zod lặp
  khi quyền đã xác thực. Probe 40 lần kiểm cùng revision dùng 1 lần xác thực
  đầy đủ. Test thay quyền qua connection thứ hai chặn ngay lần kiểm sau.
- `models/src/adapter.ts` bỏ callback `onChunk` rỗng và chỉ cập nhật thời
  điểm activity ở mỗi lần đọc; timer mới được lên lịch khi cần kiểm deadline.
  Ajv chỉ khởi tạo cho dialect công cụ thực sự dùng. AI SDK vẫn phân tích
  SSE và validate wire payload. Fixture chia giữa byte UTF-8, gửi stream dài
  hơn idle deadline, ngừng gửi để kiểm timeout và kiểm schema công cụ sai.
- `sdk/src/remote/host.ts` gửi delta sau gộp theo chính hai trường string có
  sẵn, bỏ codec object tổng quát cho delta. IPC v2 giữ thứ tự, flush trước sự
  kiện ngữ nghĩa và khi hủy. `core/src/agent/turn.ts` bỏ hai bộ đếm byte
  không có consumer. Journal dùng một timer 100 ms cho mỗi buffer và flush
  sớm ở 32.768 đơn vị UTF-16, khi chốt hoặc bị hủy. Test recovery giữ
  nguyên text, thứ tự tool và text từ lúc stream gián đoạn.
- Usage trùng giữa `usage` và `completed` chỉ ghi receipt một lần thay vì hai.
  Usage thay đổi vẫn ghi cả hai quan sát và lưu số cuối cùng ở SQLite.

### Nghiệm thu

`bun run typecheck`, `bun run format`, `bun run lint` và `git diff --check`
được chạy trong workspace. Kết quả CPU toàn cây/UI/backend, first screen,
typing và RSS cuối trên host **Needs verification**. Coordinator chạy lại
benchmark P5 với cache đã build và bật profiler ở lượt riêng. Phase này dùng
schema hiện hành và IPC v2. [ADR 0131](../../adr/0131-demand-driven-streaming-renderer.md#p6--invalidation-theo-thay-đổi-thực-và-cache-biên-dịch-ngoài-state)

```text
typecheck / format / lint / diff-check: PASS
apps: 1324 pass, 0 fail, 407 snapshots / 137 files (147,88 s)
socket-free contracts: 586 pass, 0 fail / 76 files
native replay: loop 228 -> 109, native steps 427 -> 175, emitted frames 124 -> 107
spinner only: loop/frame 20/10 -> 8/8, one changed row; idle loop 2 -> 0 per second
same Markdown block: 80 -> 0 tracked Solid computations / 20 publishes, 20 native writes
fresh state with prebuild: 84 -> 0 Babel transforms, import RSS 153,1 -> 50,1 MiB
provider policy: 40 -> 1 full checks / 40 chunk authorizations with stable settings
host benchmark and backend CPU profile: coordinator pending
```

## Phase P7

Benchmark host sau P6 dùng `.superpowers/profile/bench.ts`, PTY 120×40,
1.246 delta Markdown cách nhau 25 ms, ba lượt mỗi ứng dụng, với cache Solid đã
biên dịch. Cosmew và OpenCode đều dùng 14,3% CPU toàn cây. Cosmew dùng 9,1%
ở UI và 5,2% ở backend, so với 9,8% và 4,5% của OpenCode. Cosmew phát 414
frame và khoảng 190 KB ANSI. Mục tiêu P7 là ≤8% toàn cây, ≤5,5% UI và ≤2,5%
backend. Coordinator đo lại trên host.

### Journal và xác thực provider

- DELETE + FULL ghi các trang cũ vào rollback journal, đồng bộ file, ghi lại
  các trang DB và đồng bộ lần nữa. Mỗi batch tạo hai wrapper transaction lồng
  nhau và chạy ba câu lệnh để kiểm chủ sở hữu, lấy sequence và insert. Cache
  câu lệnh của Bun đã hoạt động. Payload vốn chỉ chứa text tăng thêm. P7 dùng
  WAL + FULL, một câu lệnh chuẩn bị sẵn gộp kiểm quyền ghi với cấp sequence
  và insert, cùng nhịp gom 250 ms. Ranh giới công cụ, kết thúc, lỗi và hủy vẫn
  flush, với ngưỡng sớm 32.768 đơn vị UTF-16. Test mở lại sau khi tiến trình
  ghi text kết thúc và xác minh bằng chứng công cụ còn phục hồi được.
- Kết quả policy của transport từng mất hiệu lực sau mỗi commit journal vì
  token phiên bản dùng số thay đổi của cả DB. Ba trigger SQLite tăng revision
  trong cùng transaction khi settings thay đổi. Provider đọc một revision
  bằng câu lệnh chuẩn bị sẵn cho từng chunk. Fixture xác minh commit journal
  và các lần ghi khác giữ grant đã xác thực, trong khi update settings từ
  connection khác được kiểm ở lần đọc tiếp theo.
- Adapter Chat và Azure Chat kiểm cấu trúc nhanh cho frame text/reasoning
  đơn giản, sau khi JSON đi qua parser SSE của AI SDK. Tool calls, usage,
  finish, lỗi, nội dung nhiều phần và các shape khác đi qua schema đầy đủ
  của SDK. Hook phụ thuộc vào instance slot `chunkSchema` ở
  `@ai-sdk/openai-compatible@3.0.92`; adapter dùng schema gốc nếu version hoặc
  slot đổi. Các adapter provider khác tiếp tục dùng schema của từng SDK.
  Ajv kiểm JSON Schema công cụ ở lúc xây request. Journal parse đầy đủ các
  sự kiện ngữ nghĩa và vẫn kiểm bản ghi khi phục hồi.
- Wrapper HTTP dùng lại callback đọc, chuyển nguyên byte view theo demand
  và bỏ một chunk đọc trước. AI SDK giữ một decoder cho mỗi response. Các
  test chia giữa byte UTF-8, kiểm timeout, byte view, cancellation và thứ tự
  text. Snapshot provider/account vẫn được kiểm trước mỗi chunk.

### Output và nhịp stream

Viewport báo số hàng dịch cho adapter output. Frame đứng yên hoặc quá nhỏ
được chuyển nguyên byte, đồng thời cập nhật shadow đúng các cell được ghi.
Frame cuộn chỉ so các hàng ở độ dịch thực, với xác nhận toàn bộ cell và
style trước khi dùng DECSTBM/SU. Lệnh ghi phần sai khác dùng lại SGR và
cell đã biết. Oracle VT so từng cell đã định dạng qua mọi frame. Viewport
chỉ công bố tọa độ khi thay đổi và chỉ đọc kích thước các item đã thay đổi
trong layout thông thường. Resize, đổi chế độ hiển thị và thay đổi tập item
đang mount có thể yêu cầu đo lại phạm vi đang hiển thị.

Dòng mới và wrap cùng dùng cooldown 100 ms, tương ứng khoảng 10 lượt paint
do delta mỗi giây. Phím, cuộn, resize và ranh giới ngữ nghĩa vẫn flush ngay.
Test xác nhận phím hiện ở frame đầu tiên, spinner tĩnh giữ 8 frame/giây khi
stream im lặng và idle giữ 0 frame/giây.

### Số đo socket-free

Baseline mã nguồn `02eaf7c`, Bun 1.4.4 trên macOS arm64. Số CPU từng adapter
lấy từ replay cùng byte đầu vào. Số frame và byte đầu ra trong dòng Markdown
lấy từ các lượt chạy shell native riêng với cùng kịch bản.

| Phép đo | P6 | P7 |
| --- | ---: | ---: |
| Batch journal cho 1.000 delta, 10 cụm cách 115 ms | 10 | 4 |
| Câu lệnh append, chưa tính lệnh điều khiển transaction | 30 | 4 |
| Wrapper transaction khi append | 20 | 0 |
| Byte payload JSON UTF-8 trong journal | 5.240 | 5.030 |
| Byte SQLite VFS ghi trong các append | 259.432 | 45.320 |
| Lần SQLite VFS đồng bộ trong các append | 30 | 4 |
| Parse schema ghi journal / parse lại settings trong stream trên | 10 / 10 | 0 / 0 |
| Parse đầy đủ Chat schema cho 1.000 delta + 2 frame khác | 1.002 | 2 |
| CPU wrapper HTTP riêng, trung vị 30 lượt, ms/1.000 chunk | 2,68 | 2,24 |
| CPU HTTP → SSE → AI SDK → adapter Chat, trung vị 30 lượt, ms/1.000 delta | 31,29 | 25,33 |
| CPU encoder output, trung vị 13 lượt replay, ms/native write | 0,499 | 0,369 |
| Markdown replay 120×40, frame / byte ANSI | 474 / 210.686 | 318 / 177.652 |
| Delta xuống dòng liên tục, lượt publish/giây | 40 | khoảng 10 |

Probe byte vật lý đếm `xWrite` và `xSync` trong từng append bằng VFS của SQLite
3.54.1 có sẵn cục bộ. Phép đo loại IO khi tạo DB và checkpoint sau khi đóng
connection. Test tự động kiểm số câu lệnh, byte payload, redaction, thứ tự
và phục hồi. Các số CPU và byte trên chưa dùng PTY host.

Nguồn đối chiếu ngày 2026-11-29 gồm `dist/index.js` của
`@ai-sdk/openai-compatible@3.0.92` và `@ai-sdk/provider-utils@5.0.81` trong
artifact npm đã pin ở `bun.lock`, cùng `ScrollBox.d.ts` và
`chunk-bun-qkerj9a2.js` của `@opentui/core@0.9.9`. Git revision khớp artifact
npm **Needs verification**. [AI SDK](https://github.com/vercel/ai) ·
[OpenTUI](https://github.com/anomalyco/opentui) · [ADR 0129](../../adr/0129-solid-opentui-split-process.md#24-journal-stream-p7-2026-11-29)

CPU toàn cây, UI và backend theo benchmark PTY, cùng first screen, idle,
RSS và typing trên host **Needs verification**. Coordinator chạy host tests
và benchmark.

### Nghiệm thu trong sandbox

```text
bun run typecheck / bun run format / bun run lint / git diff --check: PASS
bun test apps: 1.326 pass, 0 fail, 407 snapshots / 137 file
Contract và fixture adapter socket-free: 623 pass, 0 fail / 85 file
Markdown replay cuối: 318 frame (9,64/s), 177.652 byte ANSI, oracle VT khớp từng cell
Replay xuống dòng: 312 lượt publish / 1.246 delta / 31,15 s; phím hiện ở frame đầu tiên
Benchmark PTY và suite host: coordinator pending
```

Cảnh báo listener `TerminalConsoleCache` đã ghi ở các pha trước vẫn xuất hiện.

## Phase P8

Baseline do coordinator đo sau P7 trên PTY 120×40, trung vị ba lượt với 1.246
delta Markdown cách 25 ms. CPU toàn cây Cosmew 12,8%, UI 9,4%, backend 3,4%,
315 frame và 167 KB ANSI. OpenCode dùng 15,5% CPU toàn cây. P8 nhắm UI ≤5,5% và
toàn cây ≤9%, giữ phản hồi phím ở khung kế tiếp và dòng mới trong 100 ms.

### Công việc trong mỗi lượt publish

`testing/publish-probe.ts` bọc `runComputation` của Solid production ở lúc nạp
module cho test. Probe ghi owner, loại computation và vị trí tạo, kể cả lần
chạy đầu tiên của node mới và checkpoint lồng trong publish. Harness chờ
sự kiện `frame` của native renderer suốt replay. Baseline `60bdd8f` dùng bản
sao nguồn trong thư mục tạm với cùng dependency và harness.

- **Markdown, Blocks, Box, Text, CodeBlock, Inline.** Counter P6 bao hàm cập
  nhật một block mở. Trong mixed Markdown, khi chốt block, Solid chạy thêm
  các memo chọn block, `For`, `Index`, `Show`, `Switch` và render effects dựng
  node. Nhiều block cũ vẫn giữ một cây Yoga riêng, kể cả khi đã cuộn khỏi
  viewport. `markdown-window.ts` giữ hàng đã định dạng theo identity token.
  Một native text buffer nhận phần viewport với hai hàng đệm mỗi phía. Một
  box giữ chiều cao logic phục vụ cuộn và nhảy trong lịch sử. Paragraph,
  heading, list phẳng, rule và fence mã thông thường dùng đường này. Bảng,
  quote, list lồng và diff Markdown tiếp tục đi qua renderer tổng quát.
  Native update bỏ qua height, top và content giữ nguyên. Cập nhật trong
  callback layout dùng chính frame đang vẽ.
- **Transcript, TranscriptItem, TranscriptViewport, SolidShell, ComposerView.**
  Việc chốt block và checkpoint 500 ms từng công bố lại snapshot và chạy
  projection item, trạng thái activity, tip, các getter composer và điều
  kiện dựng chỉ mục tìm kiếm. P8 mount phần trả lời đầu ở lúc bắt đầu lượt,
  ẩn cho đến khi có chữ. Nội dung đã được native nhận không công bố lại
  metadata. Ranh giới ngữ nghĩa, thao tác cần snapshot và citation mới vẫn
  đồng bộ. Tìm kiếm đang mở tiếp tục cập nhật khi stream. Kích thước item
  dùng callback layout. Cuộn thông thường dùng origin đã đo. Văn bản
  thường không có ký tự mở tag bỏ qua citation projection.
- **Spinner.** Shell chuyển accessor đồng hồ ổn định cho spinner. Mỗi tick
  chỉ chạy một render effect gán nội dung đã định dạng của thanh activity.
  Điều kiện chọn đồng hồ và tip nằm ngoài tick. Probe không
  thấy computation của footer, status, context meter hay viewport trong
  các publish delta P8 của replay. Pacing giữ cooldown 100 ms và dành 17 ms
  cho khung kế tiếp khi một dòng mới có nguy cơ chờ hết cả cửa sổ.
- **Keymap.** Dòng nguồn 11 là import `keyLabels`. Trong JS Babel của file
  này, dòng 11 là khai báo `listen`. Probe kiểm dương tính lúc mount và
  nhập prompt, sau đó thấy 0 lookup context, tính label, đăng ký, configure
  hay dispatch trong cả hai replay không phím. Cấu hình callback shell được
  thực hiện ngay khi mount, bỏ effect một lần. Attribution 48 sample của
  profile host **Needs verification** với stack và source map của build host.

### Output

`NativeSession.writeSink` đã gửi một copy mỗi lượt. Đường bọc stdout P7 có
`Writable` của adapter rồi gọi tiếp `process.stdout.write`. P8 dùng lại hai
bộ hàng shadow theo kích thước terminal, cache các SGR bắt đầu bằng reset,
và mã hóa ANSI tối ưu vào buffer byte dùng lại. Passthrough trả nguyên
native byte view. TTY thật trên POSIX dùng một `writeSync` cho copy nhỏ tới
4.096 byte khi stdout rảnh. Short write, cờ backpressure, copy lớn và sink
tùy chỉnh dùng callback của stream. NativeSession giữ thứ tự và nhận
completion sau khi sink nhận đủ byte. Oracle VT giữ đối chiếu từng styled
cell, kể cả sau khi cuộn.

OpenTUI chỉ bật stdout writer riêng khi sink chính là `process.stdout` với
fd 1. P7 gắn adapter nên không dùng nhánh đó trong cấu hình TTY thông
thường. Phép đo luồng từ trong tiến trình replay macOS qua
`THREAD_EXTENDED_INFO` thấy `JIT Worklist Helper Thread` dùng 2,42% (P7) và
1,86% (P8) ở cửa sổ 10 s giữa stream. Đây là ứng viên cho luồng 2,0% trong
profile host. Danh tính luồng host và mức giảm `internal:fs/streams` trên
PTY **Needs verification**. Probe không socket ghi vào sink bộ nhớ.

Nguồn đọc ngày 2026-11-29 gồm `solid-js@1.9.12/dist/solid.js` và các file
`NativeScene.d.ts`, `Renderable.d.ts`, `chunk-bun-qkerj9a2.js` trong
`@opentui/core@0.9.9`, cùng `setProp` trong `@opentui/solid@0.9.9/index.bun.js`.
Revision là artifact npm đã pin trong `bun.lock`. Git commit tương ứng
**Needs verification**. [Solid](https://github.com/solidjs/solid) ·
[OpenTUI](https://github.com/anomalyco/opentui)

### Số đo socket-free

| Chỉ số tại shell native 120×40 | P7 | P8 |
| --- | ---: | ---: |
| Solid computations mỗi publish delta, trung bình / tối đa | 163,98 / 635 | 0,49 / 1 |
| Computations ở delta đầu | 202 | 0 |
| Publish vượt hai computation / tổng publish delta | 221 / 322 | 0 / 324 |
| Lookup/cấu hình/dispatch keymap khi không gõ | 0 | 0 |
| Renderable mount đỉnh / node Yoga đỉnh | 1.029 / 1.029 | 52 / 52 |
| Lần gọi `sceneFrameStep` | 1.292 | 862 |
| Tổng node Yoga qua mọi lần `sceneFrameStep` | 722.296 | 44.824 |
| Frame phát ra / nhịp frame | 326 / 9,50 mỗi giây | 326 / 9,81 mỗi giây |
| ANSI byte cả replay / mỗi frame | 177.398 / 544,17 | 182.442 / 559,64 |
| Buffer byte cấp riêng / số frame cần mã hóa lại | 206 / 206 | 1 / 200 |
| Mảng hàng shadow cấp phát sau khởi tạo, trên cùng 334 copy P7 | 6.463 | 0 |
| Lần giao byte vào sink bộ nhớ mỗi native frame | 1 | 1 |
| Heading chậm nhất từ delta đến native frame, ms | 205,3 | 95,8 |
| CPU encoder trên cùng 334 native copy P7, trung vị 13 lượt, ms/copy | 0,380 | 0,183 |

Replay encoder trên cùng đầu vào giữ số byte đầu ra y hệt. Với đầu vào
P8, trung vị là 0,358 → 0,175 ms/copy. Phép đo mixed Markdown độc lập có
phân nhóm delta khác nhau giữa hai lượt nên số byte cả replay thay đổi.
Phép đo độ trễ chịu tải scheduler của sandbox. P8 quan sát đủ 40 heading
với độ trễ lớn nhất 95,8 ms từ delta tới native frame. Phím hiện ở frame đầu tiên. Test riêng so nội dung và style của
Markdown đóng gói với renderer tổng quát ở đầu, giữa và cuối lịch sử.

Lệnh in từng computation cùng owner và từng lượt publish:

```sh
COSMEW_TRACE_PUBLISH=1 COSMEW_TRACE_PUBLISH_SITES=1 bun test \
  --preload ./apps/tui/src/solid/testing/publish-probe.ts \
  apps/tui/src/solid/testing/frame-diff.test.tsx -t 'P4 real shell'
```

### Nghiệm thu trong sandbox

```text
typecheck / format / lint / diff-check: PASS
bun test apps: 1.328 pass, 0 fail, 407 snapshots / 137 file
Contract và fixture adapter socket-free: 595 pass, 0 fail / 76 file
Mixed replay: 324 publish delta, tối đa 1 computation, 52 node Yoga đỉnh
Native steps × node Yoga thực tế: 722.296 → 44.824
Encoder cùng đầu vào: 0,380 → 0,183 ms/copy, ANSI giống nhau
Key echo: frame 1. Heading chậm nhất trong replay: 95,8 ms
CPU UI ≤5,5%, CPU toàn cây ≤9%, thread attribution và suite PTY: coordinator pending
```

Cảnh báo listener `TerminalConsoleCache` có sẵn vẫn xuất hiện. Lượt contract
rộng hơn gặp các fixture cần loopback, HOME hoặc `ps` thực. Branding guard
báo dòng chỉ dẫn mới về thư mục checkout trong `AGENTS.md`. Phần này giữ
nguyên nội dung do phiên khác cập nhật. Không thêm dependency hoặc patch
package. [ADR 0130](../../adr/0130-streaming-terminal-frame-output.md) ·
[ADR 0131](../../adr/0131-demand-driven-streaming-renderer.md)

### Golden frames cho thiết lập MCP

`apps/tui/src/solid/features/mcp-manager/setup.test.tsx` kiểm tra khung trang trống, bản xem trước khi dán và danh sách nhập tại 40×15, 80×24 và 120×40. Các khung nằm trong `__snapshots__/setup.test.tsx.snap`. Khung trang trống và danh sách đã cấu hình của phiên TUI nằm trong `ux-audit/frames/u3/`. Các fixture dùng SDK giả và renderer OpenTUI, nên bằng chứng keychain hệ điều hành và MCP thật vẫn cần kiểm chứng trên host.
