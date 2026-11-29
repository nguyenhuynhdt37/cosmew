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
