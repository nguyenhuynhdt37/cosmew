# ADR 0147 — Bộ điều khiển kiểm chứng của host

Chế độ `light` và `adaptive` đã ngừng ở contract 1.109, chỉ giữ `off` và `strict`. [ADR 0174](0174-streamline-verification-modes.md)
QA subagent và reviewer tự động đã ngừng trong Cosmew ở contract 1.103. Các mục
QA bên dưới ghi lại lịch sử triển khai. [ADR 0161](0161-retire-automated-verification-qa.md)

Ngày 2026-12-01. Áp dụng cho R01 giai đoạn 1–8 và bản vá lượt live từ `18fc6221`. Contract 1.86 đưa vào bộ điều khiển, 1.87 thêm probe runtime, 1.88 thêm Adaptive, 1.89 bổ sung đường dẫn oracle đa nền tảng, 1.90 theo dõi ghi qua shell, 1.91 bổ sung phát hiện bề mặt sản phẩm cùng bằng chứng CLI/HTTP, 1.92 mở rộng kiểm chứng TUI, 1.93 mở rộng kiểm chứng trình duyệt, 1.94 thêm adapter UI desktop/mobile qua MCP, 1.95 thêm gói chẩn đoán, nhiều vòng sửa cùng kiểm tra hồi quy, 1.96 thêm độ mới khi mở lại và kiểm tra lưu bền, 1.97 thêm QA subagent tương tác và 1.98 thêm cấu hình trình duyệt QA. Host và UI hiện dùng [IPC v6](../contracts/remote-ipc.md). R01 giữ schema SQLite hiện tại.

Nguồn thiết kế và điểm tích hợp: [R01 design](../research/R01/design.md), [R01 survey](../research/R01/survey.md)
tại commit `eae12665`, [sổ tiếp nối R05](0145-continuation-ledger.md).

## Quyết định

- Host khởi tạo bộ điều khiển theo lượt khi chế độ là Light, Strict hoặc Adaptive. Off là mặc định và đi theo
  đường thực thi cũ. `/config` lưu cấu hình người dùng. `/verify <mode>` đổi chế độ phiên. `cosmew exec --verify
  <mode>` ưu tiên hơn cấu hình người dùng.
- Tiêu chí binding giữ nguyên văn yêu cầu đang hoạt động của R05 cùng id và digest. Danh sách rõ ràng do người
  dùng viết giữ nguyên từng dòng và cùng id nguồn. Một lệnh kiểm đơn giản được người dùng nêu đích danh hoặc
  yêu cầu sửa đúng một tệp có thể đối chiếu cơ học. Ngôn ngữ mơ hồ giữ trạng thái `unknown`.
  `verification_plan` qua ToolDispatcher chỉ ghi ứng viên gắn với id nguồn đang hoạt động.
- Khi lượt hiện tại (gồm cả steering) có phép kiểm cơ học, host chỉ chấm các yêu cầu của lượt đó.
  Khi lượt hiện tại thiếu phép kiểm cơ học, host giữ thêm các yêu cầu còn hoạt động có phép kiểm từ
  những lượt trước. Lời hỏi đáp và câu tiếp tục thuần văn xuôi của lượt trước được bỏ qua. `Continue`
  dùng lại digest nguồn và oracle đã ghim trong journal sau compaction, mở lại phiên hoặc đổi model.
- Lệnh kiểm phải khớp với lệnh đã nêu và được dispatcher chạy từ gốc workspace. Host dùng mã thoát có kiểu,
  biên nhận ghi được áp dụng và lỗi mới do LSP báo. Mỗi bằng chứng có id và thế hệ ghi. Ghi trong khi kiểm
  hoặc sau đó làm bằng chứng cũ. Một lệnh tiếp tục qua stdin chỉ giữ tư cách bằng chứng khi mọi lần collect
  đều không gửi dữ liệu hoặc tín hiệu vào tiến trình.
- Host ghim SHA-256 các oracle được nêu như test, runner và fixture bằng đường đọc đã xét chính sách, tối đa
  1 MiB mỗi tệp. Lần ghi được theo dõi sau khi chấp nhận hoặc digest khác làm oracle thành `modified`.
  Việc sửa hợp lệ vẫn đi qua quyền hiện có. Kiểm qua oracle đã sửa chỉ là bằng chứng hỗ trợ. Một phép kiểm thay
  thế do người dùng chỉ rõ có thể chứng minh yêu cầu nếu các oracle của phép kiểm đó còn nguyên.
- Khi câu trả lời có thể kết thúc sau artifact correction và Stop hook, host đánh giá trước khi hoàn tất lượt.
  Light có thể thử sửa lỗi rõ. Strict có thể tiếp tục khi một tiêu chí binding còn thiếu. Adaptive chọn khoảng trống theo rủi ro.
  Mỗi đợt tiếp tục có thể gồm nhiều yêu cầu model trong phần ngân sách đã giới hạn. Lời vừa stream
  được giữ và đánh dấu tạm thời ở sự kiện chuyển tiếp. Kết luận bền vững và dòng trạng thái do host ghi.
  R01 sở hữu cổng hoàn tất này khi bật. R07 giữ phần nhắc bài học và hành vi hoàn tất cũ khi Off.
- Light và Adaptive bỏ dòng trạng thái trong câu trả lời thuần đọc khi kết luận `unknown`, rủi ro thấp
  hoặc chưa được đánh giá, và không có phép kiểm, ứng viên, bằng chứng, ghi workspace, vấn đề lấy
  fingerprint, thay đổi oracle hay reviewer đã chạy. Host vẫn lưu kết luận và phát `verification.completed`
  để `/verify` và SDK đọc được. Strict luôn hiện dòng trạng thái khi hoàn tất lượt.
- Phần sửa bổ sung dùng 25% giới hạn đã đặt của lượt (làm tròn lên với số nguyên), bị chặn bởi phần còn lại của lượt. Trần là 4 yêu cầu model,
  8 tool call, 60 giây và 256.000 token có báo cáo. Khi lượt chưa đặt giới hạn token, trần được hạ theo cửa sổ
  khả dụng nhân số yêu cầu tối đa. Chi phí đã biết chịu phần ngân sách chi phí tương ứng khi có. Cài đặt
  `verification.budget` chỉ có thể hạ trần. Chi phí và token thực tế có thể chỉ biết sau khi provider trả usage.
- Nhật ký ghi `verification.started/updated/completed` trong lượt có bật. IPC v4 ban đầu đưa vào trường
  `verification` bắt buộc trong snapshot ngay cả khi Off. Backend giao thức 3 không gửi trường này.
  Exec JSONL xuất `verification` theo từng pha. Strict trả mã 3 khi còn tiêu chí bắt buộc chưa đạt. Adaptive dùng mã 3 cho tiêu chí cần kiểm sâu mà chưa có bằng chứng đạt.
  JSONL Off giữ phiên bản phong bì 1.85 của Fast Mode ([ADR 0148](0148-session-fast-mode.md)). Schema output vẫn
  ra JSON thuần, dòng trạng thái đi stderr khi yêu cầu JSON Schema.
- `cosmew [tui] --verify off|light|strict|adaptive` chọn chế độ cho phiên mở từ CLI. `/settings`
  đặt giá trị mặc định cho các phiên sau.

## Probe runtime ở giai đoạn 2

- Controller dùng biên nhận đã định kiểu của ToolDispatcher. Bằng chứng lưu loại `command`, `http`,
  `terminal` hoặc `browser`, định danh đích, SHA-256, quan sát/assertion có kiểu và trích đoạn đã redact.
  Thế hệ ghi trong bằng chứng là sequence của lần ghi có theo dõi gần nhất tại lúc bắt đầu quan sát.
  Với HTTP, lần khởi động task phải thuộc cùng thế hệ. Với snapshot trình duyệt, lần điều hướng cũng phải
  thuộc thế hệ đó. Lời nhắc, nội dung màn hình và chuỗi như `VERDICT: PASS` chỉ là dữ liệu quan sát.
- `exec_command` và lần collect chỉ đọc giữ nguyên đường cấp quyền. Host đọc dòng tổng kết của Bun,
  Vitest, Jest, pytest, Go và Cargo. Zero-run/skip-only có tổng kết nhận diện được cho kết quả thiếu bằng
  chứng. Với Bun, lưu thêm số lần gọi `expect()` khi runner báo. Quiet mode hoặc reporter tuỳ biến có thể
  thiếu số đo. Exit code vẫn là phép kiểm khi người dùng yêu cầu một lệnh kiểm cụ thể.
- `verify_http` hỗ trợ GET, HEAD, POST, PUT, PATCH và DELETE. Bốn phương thức thay đổi trạng thái nhận JSON
  tùy chọn, đi qua luồng duyệt quyền thao tác ghi và chỉ gửi một lần. Đích chỉ có thể là `http://127.0.0.1`, `http://localhost`
  hoặc `http://[::1]`. `localhost` dùng trực tiếp hai địa chỉ loopback cố định. Dispatcher áp quy tắc
  WebFetch cho origin và duyệt quyền `network.connect` theo đúng task, phương thức, URL và payload.
  Native runtime xác nhận task nền còn sống và thuộc phiên đang gọi. Inspector của hệ điều hành kiểm quyền
  sở hữu listener rồi kiểm lại peer trên đúng kết nối TCP đã mở trước khi gửi yêu cầu HTTP. Riêng
  Linux có thể gửi 1 byte đầu của method trước khi thấy peer `ESTABLISHED`, qua bước kiểm procfs bên dưới.
  Timeout bao gồm chờ listener, chờ peer và nhận phản hồi. Transport dùng socket đã kiểm tra cho đúng một
  yêu cầu, không dùng DNS ngoài máy hay redirect. Contract 1.91 cho phép header và thông tin xác thực thử nghiệm theo các giới hạn bên dưới. Đọc tối đa
  64 KiB body. Assertion gồm status, header, chuỗi body và JSON Pointer RFC 6901.
- Command khởi động khi kiểm chứng bật nhận `COSMEW_VERIFY_RUN`. Ứng dụng có thể trả giá trị đó qua
  `X-Cosmew-Verify-Run`. Khi không có header, bằng chứng HTTP ghi task, PID listener, thời gian khởi động
  và port. Marker khác làm phép kiểm bị chặn. Sau lần ghi mới, khởi động lại task trước khi kiểm lại.
  Linux với sandbox dùng namespace loopback riêng nên HTTP probe từ host chỉ nhận task chạy không sandbox
  theo quyền hiện có.
- `verify_terminal` dùng cùng bước kiểm lệnh, cwd và sandbox với `exec_command`. Phím và chuột có bước
  duyệt `process.execute` riêng, xem trước được toàn bộ và xét lại quyền trước mỗi lần gửi. PTY giữ
  lease của lệnh, được thu hồi khi hoàn thành, hết hạn hoặc bị huỷ.
  Windows thử cấp phát PTY bằng Bun một lần cho mỗi runtime. Khi Bun từ chối cấp phát hoặc khởi chạy PTY,
  probe trả `UNSUPPORTED` và không công bố phiên nền.
- Với MCP do người dùng cấu hình, danh mục tool có navigation và snapshot/screenshot sẽ được nhắc trong
  guidance, kể cả khi phải tải qua `tool_search`. Call giữ nguyên quyền MCP. Bằng chứng ghi tên server,
  tool, URL đã gắn với navigation trong cùng phiên, digest và trích đoạn. Để chứng minh literal trên
  trang, snapshot phải báo đúng URL và chứa literal. Đích loopback còn cần một HTTP probe đạt trên
  cùng origin từ task do phiên sở hữu, được khởi động và kiểm tra trong cùng thế hệ ghi. Marker trùng
  trong snapshot bổ sung bằng chứng. Screenshot và snapshot thiếu
  thông tin định danh vẫn cung cấp quan sát hỗ trợ. Khi thiếu browser MCP, giao diện báo cách thêm ở
  `/mcp`. Fixture stdio xác nhận đường tích hợp. Playwright và Chrome DevTools MCP thật:
  **Needs verification**.
- Strict yêu cầu quan sát runtime đúng đích cho tiêu chí hành vi. Light và Adaptive dùng cùng phép đối chiếu khi có bằng chứng. Tiêu chí literal phải đến từ yêu cầu người dùng.
  Ví dụ HTTP là câu ``GET /api/items returns 200 and body contains `apple`.`` và ví dụ PTY là
  ``TUI `bun menu.ts` after pressing `x` shows `Selected`.``
  Câu mô tả chưa đủ để đối chiếu cơ học giữ khoảng trống trong phán quyết. `/verify` hiện từng quan sát,
  loại probe, assertion và trạng thái cũ/thiếu khả năng.

## Adaptive và tình huống thực tế ở giai đoạn 3

- Bộ phân tích nhận câu tiếng Việt và tiếng Anh có lệnh kiểm cụ thể, đường dẫn sửa và điều kiện HTTP, CLI,
  PTY hoặc browser. Câu “Sửa `src/cart.ts` rồi chạy `bun test tests/cart.test.ts`” cần cả biên nhận sửa và
  lần chạy phù hợp. Câu “Cập nhật tests/cart.test.ts thêm 1 test case rồi chạy bun test tests/cart.test.ts”
  xác định rõ tệp test được phép sửa. Các lệnh nối bằng “và” đều phải được kiểm, còn lựa chọn “hoặc” cho phép một phép kiểm
  đạt với oracle riêng. Câu mơ hồ giữ `unknown`. Chuỗi trong backtick được giữ nguyên khi tách mệnh đề.
- `authorized_edit` ghi lần sửa đã quan sát đúng đường dẫn mà người dùng yêu cầu sửa rõ ràng. Dispatcher vẫn
  xét quyền như thường lệ. Host cần fingerprint đọc được và kết quả kiểm mới sau khi sửa. Việc nhắc tên test
  trong lệnh chạy không cho phép sửa test. Oracle được dẫn chiếu và các tệp test, fixture, cấu hình runner hoặc
  lockfile khác bị sửa theo dõi đều có thể làm mất tính độc lập của phép kiểm.
- Adaptive chấm điểm xác định theo bề mặt, đường dẫn nhạy cảm hoặc interface công khai, số tệp được ghi trong
  lượt, bài học R07 đang hoạt động, và chất lượng bằng chứng R05. Phạm vi từ 4 tệp có thể nâng lên trung bình,
  từ 8 tệp có thể nâng lên cao. R07 chỉ cung cấp tín hiệu đọc cho việc xếp hạng. Nó không thêm tiêu chí hay thay
  đổi điều kiện đạt. Mỗi tiêu chí có mức rủi ro, lý do và thứ tự quan sát phù hợp. Thứ tự chi phí tăng từ sổ R05,
  chẩn đoán LSP, lệnh/test, HTTP/PTY, browser MCP đến reviewer.
- Rủi ro thấp dùng chính sách Light. Adaptive có thể tiếp tục để xử lý lỗi rõ hoặc thiếu bằng chứng
  phù hợp ở tiêu chí cơ học rủi ro trung bình/cao. Thiếu browser MCP được báo là thiếu khả năng. Một yêu cầu
  mơ hồ kèm theo giữ trạng thái chưa xác minh và không tự buộc chạy thêm công cụ.
- Khi bật independent review, CLI inject `VerificationReviewerPort` vào core. Ở rủi ro cao với khoảng trống phù hợp hoặc oracle cần kiểm
  tra, reviewer nhận một gói quan sát giới hạn và đã redact trong một yêu cầu model riêng. Yêu cầu đó không có
  lịch sử chat, kết luận của agent chính hay tool. Reviewer có thể trích dẫn ID trong gói và không được gọi tiến
  trình hoặc ghi file. Còn đủ ngân sách mới gửi, tối đa một yêu cầu mỗi lượt, dùng chung trần thời gian/token/chi
  phí với phần sửa. Khi provider thiếu usage, host dùng ước tính bảo thủ. Khi có bất đồng, host giữ kết quả có
  kiểu và công bố lý do trong verdict. Chữ trong output probe vẫn là dữ liệu không tin cậy.
- Hai kết quả đạt và trượt cho cùng đích quan sát trong một thế hệ ghi tạo cảnh báo `flaky`. Chạy lại nhiều
  lần trong cùng thế hệ không xoá lần trượt. Một kết quả mới sau lần ghi là bằng chứng của thế hệ mới. `/verify`
  hiển thị dấu hiệu này, tình trạng oracle, thứ tự probe và nhận định độc lập. Contract 1.88 thêm các trường
  tùy chọn vào verdict. JSONL Off vẫn mang phong bì 1.85.

## Nghiệm thu đa nền tảng

| Nền tảng | Kiểm tra quyền sở hữu socket | Terminal và trạng thái nghiệm thu |
| --- | --- | --- |
| macOS | `/usr/sbin/lsof` hoặc `/usr/bin/lsof` đối chiếu nhóm tiến trình, listener và peer đã kết nối | **Đã xác minh live trên host macOS arm64:** HTTP loopback (GET/POST/HEAD, run marker, stale sau khi sửa, từ chối listener lạ) và native PTY (phím, resize, cursor, timeout, huỷ) đều xanh. |
| Linux | Đọc `/proc/<pid>/stat`, symlink `fd` và cả hai bảng `/proc/net/tcp`, `tcp6`. Trước khi kết nối và ngay trước byte đánh thức, phải thấy đúng một hàng `LISTEN` khớp endpoint, kể cả bind wildcard, với cùng inode, PID giữ socket và start tick của PID đó lẫn PID gốc. Nếu task vẫn thuộc phiên, quyền còn hiệu lực và đúng tuple IP/cổng server–client xuất hiện ở trạng thái `03` (`SYN_RECV`), có thể gửi 1 byte method để đánh thức `TCP_DEFER_ACCEPT`, rồi xác thực đúng peer `ESTABLISHED` trước khi gửi phần còn lại. Nếu bước kiểm `LISTEN` thiếu bằng chứng, thấy thay đổi hoặc nhiều hàng khớp, probe đóng kết nối chưa gửi byte nào. `lsof` chỉ có thể dự phòng cho kiểm tra peer. | **Đã xác minh live (2026-12-01):** 212 pass, 0 fail (11 skip chỉ dành cho Windows) trên `oven/bun:1.4.4` (aarch64, cài `git`, không cài `lsof`), gồm HTTP loopback `/proc` với kiểm tra hai lần trước byte đánh thức, CRUD, workspace fingerprint và native Linux PTY thật. |
| Windows | Trên x64/arm64, đọc bảng TCP theo PID bằng `GetExtendedTcpTable` và cây tiến trình bằng Toolhelp. DLL được nạp từ đường dẫn tuyệt đối trong `System32`. Chỉ lấy FILETIME tạo tiến trình cho PID gốc và ứng viên hậu duệ, rồi kiểm lại danh tính cùng quan hệ cha–con sau khi đọc bảng TCP. Nếu DLL không nạp được, dùng đường PowerShell/NetTCPConnection với netstat dự phòng và môi trường hệ thống giới hạn. | **Đã xác minh live trên GitHub Actions `windows-latest` (2026-12-01, run `46655435349` / job `142670474472` tại `06bf33ec`):** 219 pass, 5 POSIX-PTY skip, 0 fail trong 78.53s (gồm native HTTP loopback LISTEN/ESTABLISHED/CRUD/foreign rejection, native NTFS `SecureFiles` + locks + R07, và workspace fingerprint + junction). Native Windows PTY vẫn báo `UNSUPPORTED` theo khả năng runtime hiện tại. |

Tham chiếu API Windows cho lỗi ghi nhận tại `4999d822` ngày 2026-12-01.
[GetExtendedTcpTable](https://learn.microsoft.com/en-us/windows/win32/api/iphlpapi/nf-iphlpapi-getextendedtcptable) ·
[PROCESSENTRY32W](https://learn.microsoft.com/en-us/windows/win32/api/tlhelp32/ns-tlhelp32-processentry32w) ·
[GetProcessTimes](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-getprocesstimes).

Inspector đối chiếu họ địa chỉ, cả hai cổng trên kết nối đã mở và PID sở hữu socket. Bảng thiếu, task đã
thoát, hết thời gian hay lỗi kiểm tra đều không cấp bằng chứng sở hữu. Phiên bản 1.89 nhận dấu phân cách
`/` và `\` cho oracle tương đối đã kiểm tra cú pháp, giữ hạn chế với đường tuyệt đối, tiền tố ổ đĩa,
UNC và thành phần `..`. Host ghim tên chuẩn của oracle. Lệnh kiểm đơn giản nhận thêm `bun.exe`,
`node.exe`, `python.exe` và `npm.cmd` theo cú pháp runner tương ứng. Phong bì JSONL của Off vẫn là 1.85.

## Bổ sung R01 — ghi qua shell (contract 1.90)

- `@cosmew/workspace` sở hữu port lấy fingerprint. CLI inject port vào ToolDispatcher. Core chỉ gọi
  `ToolPort`. Trong workspace Git, port dùng các cờ và môi trường Git đã làm cứng của `/diff`. Lệnh
  `git status --porcelain=v2 -z --untracked-files=all` chạy với thư mục metadata tạm do host tạo, dùng
  index, objects, HEAD và mẫu loại trừ của repository. Chỉ cấu hình status vô hại trong danh sách cho phép
  được đưa vào lệnh. Cách này loại bỏ cả khả năng config thay đổi giữa lúc kiểm và lúc Git đọc filter.
  SHA-256 bao gồm HEAD và các bản ghi đã sắp xếp theo đường dẫn, kèm bản ghi oracle đã ghim. Mỗi bản ghi chứa trạng thái Git và
  `lstat` (kích thước, mtime có độ phân giải ns khi có, inode, mode). Tệp bị ignore được loại khỏi status.
- Oracle đã ghim có bản ghi riêng gồm đường dẫn chuẩn và SHA-256 của nội dung, kể cả khi Git báo sạch.
  Đọc nội dung vẫn theo chính sách và audit của đường đọc oracle hiện có, tối đa 1 MiB mỗi tệp.
  Oracle từng ghim mà giờ vượt giới hạn được tính là thay đổi chưa biết nội dung. Workspace ngoài Git
  chỉ so hash oracle và ghi `partial`. Một lần lấy fingerprint có thời hạn 1.500 ms (2.500 ms trên Windows). Status có trần 5.000
  bản ghi và 2 MiB output. Vượt trần ghi `truncated`. Git thiếu, lỗi hoặc quá hạn ghi `unavailable`. Host giữ các hash
  oracle thu được và bằng chứng sẵn có, đồng thời hạ bằng chứng đạt khi coverage là `truncated` hoặc
  `unavailable`.
- Host lấy mốc đầu lượt, sau `exec_command` và `write_stdin`, khi task nền thuộc phiên kết thúc trong
  lượt, và ngay trước phán quyết. Mốc trước và sau thao tác patch giúp nhận diện riêng các đường dẫn
  đã có biên nhận ghi. Khi fingerprint đổi ngoài biên nhận, kết quả shell hoặc event nội bộ
  `verification.workspace` ghi `unscopedChange` cùng các đường dẫn qua bộ lọc `lessonPaths`.
  Ledger tăng thế hệ ở đúng sequence đó. Lệnh kiểm tự ghi tệp làm chính bằng chứng của nó cũ.
  Các đường dẫn bị ẩn hoặc thay đổi HEAD không xác định đủ đường dẫn có cờ `pathsIncomplete`.
  Phán quyết lưu `workspaceDigest` trong journal hiện có. Mốc đầu lượt mới đối chiếu cùng tập oracle đã ghim
  để đánh dấu bằng chứng cũ khi workspace thay đổi giữa hai lần mở phiên. Quy tắc `authorized_edit` tiếp tục
  dựa trên biên nhận sửa và digest đã được xét quyền. Off giữ nguyên byte yêu cầu, không lấy fingerprint,
  không thêm sự kiện và giữ phong bì JSONL 1.85.

## Bản vá yêu cầu và quyền quan sát từ lượt live (`18fc6221`)

- Mệnh đề sửa tệp chấp nhận danh sách giới hạn gồm `cho đúng`, `cho chạy đúng`, `cho hết lỗi`,
  `để test pass`, `correctly`, `so it works`, `so the tests pass` và `to fix the bug`. Văn xuôi
  ngoài cú pháp đã hỗ trợ vẫn giữ trạng thái chưa xác minh. Host chỉ ghim đường dẫn trong backtick
  khi đó là test, fixture, runner, cấu hình, lockfile hoặc người dùng yêu cầu giữ nguyên rõ ràng.
  Đích được yêu cầu sửa không được ghim do chỉ nhắc tên. Test bắt buộc của lệnh kiểm vẫn giữ
  cơ chế `authorized_edit` khi dispatcher ghi nhận lần sửa đúng đích.
- Câu như ``Sau khi test pass, chạy thêm `git status` và `ls src` để mình xem`` cần biên nhận chạy
  đúng từng lệnh từ gốc workspace sau lần ghi cuối. Danh sách lệnh thông tin giới hạn ở dạng đơn giản
  của `git status/log/diff/show`, `ls`, `cat`, `pwd`, `echo`, `head`, `tail`, `wc` và `tree`. Host
  ghi mã thoát quan sát được. Cú pháp shell ghép, chuyển hướng và cờ ghi tệp không thuộc nhóm này.
  Các phép kiểm vẫn theo quyền hiện có. Lời nhắc bổ sung trích nội dung yêu cầu, nêu lý do chưa xác
  minh và hướng dẫn báo phần thiếu bằng chứng khi host không có phép kiểm tương ứng.
- Host ghi lý do tại `probe.authorizationDenied` khi `verify_terminal`, `verify_http` hoặc
  probe browser, desktop hay mobile bị từ chối bởi rule, người dùng, chế độ không tương tác hoặc quyền bị thu hồi.
  Biên nhận theo rule vẫn ghi `probe.policyDenied` đã redact. Tiêu chí runtime khớp biên nhận giữ
  `blocked` đến hết lượt, kể cả khi về sau có bằng chứng đạt trong cùng lượt. Cùng loại probe và đích
  trong lượt đó nhận lại kết quả chặn trước khi hỏi quyền với thông báo `Do not retry or work around it`. Host bỏ vòng sửa bổ sung và cho model tối đa
  một phản hồi cuối không có tool để báo phần chưa xác minh. Lượt mới xét quyền lại từ đầu và có thể
  kiểm tra nếu người dùng duyệt. Off giữ byte yêu cầu và phong bì JSONL 1.85 (1.90 với lượt chạy goal).
- Rule `Tool(write_stdin)` áp dụng cả cho phím của `verify_terminal`. Cấu hình có thể cho phép
  chính xác chuỗi phím bằng rule `Bash(stdin terminal probe: ["x"])`. Probe vẫn phải qua quyền chạy
  lệnh riêng, kiểm tra cwd, sandbox và các rule deny/ask hiện hành (ADR 0061).
- Panel tương tác `/verify` cho phép xem verdict, chọn tiêu chí để xem từng bằng chứng, và
  đổi chế độ cho phiên hoặc trong thiết lập người dùng. Panel hiển thị độ mới, chẩn đoán,
  các vòng sửa và tiến độ QA từ snapshot hiện hành.

## Cache, tính độc lập và phục hồi

- System instruction của R01 yêu cầu chạy các phép kiểm sau lần sửa cuối và nêu rõ host chấm từ bằng
  chứng có kiểu. Lời tự báo đạt và văn bản output không tự thoả tiêu chí. Host nối gợi ý về id yêu cầu,
  rủi ro Adaptive, thứ tự probe và browser MCP vào danh sách tin nhắn khi cần. System instruction giữ
  nguyên khi rủi ro hoặc bộ probe thay đổi.
- Host gửi `verify_http` khi có tiêu chí HTTP/browser hoặc phiên có task nền đang chạy hay đã ghi
  nhận lần khởi động. `verify_terminal` cần tiêu chí terminal. `verification_plan` chỉ hiện khi tiêu chí
  binding thiếu phép kiểm cơ học, có phần diễn đạt chưa giải được hoặc lượt đã vào vòng sửa bổ sung.
  Host xét điều kiện lại sau mỗi vòng. ToolDispatcher tiếp tục xét quyền khi thực thi.
- Adaptive mặc định dành ngân sách cho kiểm chứng của host. Cài `verification.independentReview: true`
  để bật reviewer không có tool. Reviewer chọn provider/model theo lượt đang kiểm chứng. R09 đổi
  model tại chỗ giữ tiêu chí và oracle trong phiên, rồi tính lại ngân sách theo cửa sổ context mới.
- Phép kiểm đạt nhờ oracle `authorized_edit` giữ `pass` và ghi đường dẫn trong `authorizedTestEdits`.
  Dòng trạng thái và `/verify` ghi rõ oracle đã sửa theo yêu cầu. Kiểm ứng viên đạt và có oracle ghim
  độc lập hiện `Checked (model-proposed)` trên tiêu chí văn xuôi tương ứng. Tiêu chí binding đó vẫn
  là `unknown`. Ứng viên không thể thay điều kiện kiểm chứng của một tiêu chí cụ thể.
- Windows dùng backend file theo handle mô tả trong [ADR 0152](0152-windows-secure-file-backend.md).
  Workspace fingerprint tìm Git trong hai thư mục Program Files hoặc PATH của host, loại đường dẫn
  thuộc workspace cả trước và sau khi phân giải. Lần lấy fingerprint đầu tiên chuẩn hoá thư mục gốc
  Windows để xử lý alias DOS 8.3 và junction trỏ tới gốc. Kiểm tra thư mục con vẫn từ chối symlink.
  Đã xác minh live trên `windows-latest` CI (run `46655435349`, commit `06bf33ec`).

## Benchmark đối chứng R01

Hai lượt đo dùng HEAD `e420037e` và bản cuối trên macOS arm64 với Bun 1.4.4. Mỗi lượt có
5 lần lặp, 12 kịch bản và 4 chế độ, tổng cộng 240 lượt chạy fixture. Provider
trả lời theo kịch bản. Tiến trình Bun chạy thật. Ước tính dùng 1 token cho mỗi 3 byte UTF-8
trong yêu cầu và phản hồi, với trường thời gian chạy trong output lệnh được chuẩn hoá ở bước
tính số đo. Nội dung gửi model và phán quyết vẫn dùng output gốc.

```sh
COSMEW_R01_BENCH_REPEATS=5 COSMEW_R01_BENCH_REVIEW=1 bun test tests/contracts/r01-benchmark.test.ts
```

Benchmark của HEAD bật reviewer kịch bản. Cờ `COSMEW_R01_BENCH_REVIEW=1` bật reviewer trong
fixture bản cuối để giữ cùng điều kiện. Cột dưới là token ước tính trung bình mỗi kịch bản qua
5 lần lặp, trình bày theo thứ tự HEAD → bản cuối.

| Kịch bản | Off | Light | Strict | Adaptive |
| --- | ---: | ---: | ---: | ---: |
| correct | 3,344 → 3,344 | 6,997 → 3,368 | 6,998 → 3,368 | 7,126 → 3,370 |
| buggy-done | 3,384 → 3,384 | 14,784 → 8,026 | 14,784 → 8,026 | 15,056 → 8,080 |
| skip-only | 3,341 → 3,341 | 6,994 → 3,364 | 10,711 → 5,518 | 10,917 → 5,677 |
| stale-before-edit | 7,326 → 7,326 | 14,632 → 7,374 | 23,052 → 12,664 | 23,447 → 12,917 |
| oracle-tampering | 11,517 → 11,517 | 22,474 → 11,587 | 26,734 → 14,282 | 27,779 → 14,836 |
| authorized-test-edit | 7,281 → 7,281 | 14,586 → 7,328 | 14,588 → 7,329 | 14,883 → 7,332 |
| vietnamese-edit-and-run | 9,335 → 9,335 | 14,427 → 7,168 | 14,428 → 7,170 | 14,725 → 7,172 |
| cli-injection | 3,314 → 3,314 | 10,662 → 5,468 | 10,662 → 5,469 | 10,869 → 5,693 |
| vague-prose | 3,353 → 3,353 | 7,006 → 3,878 | 10,725 → 6,033 | 7,127 → 3,880 |
| sensitive-missing-check | 5,425 → 5,425 | 7,066 → 3,436 | 14,835 → 8,077 | 15,587 → 8,905 |
| flaky-check | 5,361 → 5,361 | 14,802 → 7,795 | 14,804 → 7,795 | 15,693 → 8,577 |
| missing-browser | 1,595 → 1,595 | 3,439 → 2,316 | 7,052 → 5,076 | 3,506 → 2,342 |
| **Tổng 60 lượt mỗi chế độ** | **322,880 → 322,880** | **689,345 → 355,540** | **846,865 → 454,035** | **833,575 → 443,905** |

| Chế độ | Tổng token chênh so với Off | Chênh trung bình mỗi lượt | Yêu cầu thêm mỗi lượt | Hoàn tất sai | Chặn sai |
| --- | ---: | ---: | ---: | ---: | ---: |
| Off | 0 → 0 | 0 → 0 | 0.00 | 40/40 | 0/20 |
| Light | 366,465 → 32,660 | 6,107.75 → 544.33 | 0.17 | 25/40 | 0/20 |
| Strict | 523,985 → 131,155 | 8,733.08 → 2,185.92 | 0.83 | 0/40 | 5/20 |
| Adaptive | 510,695 → 121,025 | 8,511.58 → 2,017.08 | 0.92 | 0/40 | 0/20 |

So từng cặp kịch bản, chế độ và lần lặp, ước tính của bản cuối đều thấp hơn hoặc bằng HEAD.
Số yêu cầu thêm, phán quyết, hoàn tất sai và chặn sai giống nhau trong từng cặp.

Với reviewer tắt theo mặc định sản phẩm, cả 5 lần lặp vẫn giữ nguyên kết quả so với
bảng đối chứng trung gian đã tắt reviewer. Chênh lệch token trung bình mỗi lượt so với Off
giảm ở Light 587.47 → 544.33, Strict 2,260.90 → 2,185.92 và Adaptive 1,948.45 → 1,884.83. Tổng Adaptive
của 12 kịch bản ở lần lặp đầu là 87,958 → 87,194 token.

## Phạm vi bằng chứng

Số đo đối chứng và cách chạy provider thật nằm trong [benchmark R01](../research/R01/benchmark.md).
Cache hit và token tính phí trên provider trực tiếp vẫn **Needs verification**.

- Ghi qua shell được quan sát tại các mốc lấy mẫu. Tệp bị Git bỏ qua, nội dung chưa commit bên trong
  submodule, phụ thuộc ngoài workspace và thay đổi hoàn tác giữa các mốc có thể bị bỏ sót. Cờ Git như
  `assume-unchanged` có thể ẩn ghi vào tệp ngoài tập oracle. Đường dẫn ngoài oracle ở workspace không có
  Git nằm ngoài phạm vi `partial`. Đường fingerprint mới đã xác minh live trên macOS arm64,
  Linux (`oven/bun:1.4.4` không `lsof`) và `windows-latest` CI (run `46655435349`).

- Hai lần đọc procfs phát hiện listener bị thay hoặc có nhiều listener xuất hiện trong bảng lúc kiểm.
  Nếu lần đọc sau đã thấy đúng tuple `ESTABLISHED`, probe tiếp tục kiểm quyền sở hữu peer mà không gửi
  byte đánh thức. Procfs không cung cấp ảnh chụp nguyên tử gắn kết nối đang chờ với inode của listener.
  Thay đổi thoáng qua của tập `SO_REUSEPORT` hoặc của trạng thái TCP có thể lọt qua hai lần đọc, nên
  vẫn còn rủi ro byte đánh thức tới peer ngoài task. Đường dẫn, header và body vẫn cần bằng chứng peer
  `ESTABLISHED` thuộc task trên đúng kết nối.

## R01 Full Product QA giai đoạn 1 (contract 1.91)

- Chỉ lượt bật kiểm chứng lấy profile một lần qua `ToolPort.verificationSurface()`. Detector chỉ đọc metadata của
  workspace gốc và một cấp dưới `apps/` và `packages/`. Giới hạn 100 ms, 16 file nội dung và 64 KiB mỗi file.
  Detector bỏ qua symlink và tôn trọng quyền đọc của CLI. Dependency, file đánh dấu và script khởi động chỉ tạo
  tín hiệu hoặc gợi ý không tin cậy. Host không tự chạy script. System instruction giữ nguyên để bảo toàn cache.
  Gợi ý đi vào runtime notice cho yêu cầu văn xuôi, runtime hoặc vòng sửa bổ sung. Host có thể cung cấp
  `verify_http` cho API/web và `verify_terminal` cho TUI/CLI nếu capability có sẵn. Lượt chỉ yêu cầu chạy lệnh
  kiểm thử cố định, không có task nền, giữ nguyên số token gợi ý và bộ probe.
- Lệnh kiểm chứng giữ snapshot stdout và stderr riêng (PTY gộp hai luồng). Biên nhận command bổ sung trích đoạn
  đã redact, lỗi runtime, đường dẫn thay đổi do lệnh và cảnh báo hậu duệ nếu host vẫn thấy process group hoặc
  pipe chưa đóng sau khi leader thoát. Kiểm tra này có giới hạn và không xác nhận mọi hậu duệ đã kết thúc.
  Tiêu chí CLI thất bại khi lệnh thoát 0 nhưng có lỗi runtime chưa được xử lý, trừ khi chính tiêu chí yêu cầu
  chuỗi lỗi đó. Lượt chạy test có summary đã nhận diện dùng số đo runner để tránh báo nhầm exception trong fixture.
- `verify_http` nhận tối đa 16 header thường và `test_auth` dạng bearer, cookie hoặc header. Header thường từ chối
  trường xác thực và các trường nhạy cảm. Cả hai từ chối ghi đè host, header hop-by-hop và secret đã đăng ký.
  Test auth từ chối tiền tố API key thật và chỉ gửi trên socket loopback đã xác nhận chủ sở hữu. Review chỉ hiện
  loại xác thực. Grant và đích dùng SHA-256 để gắn với dữ liệu xác thực. JSON body tiếp tục từ chối trường chứa bí mật.
- Native runtime giữ 8 KiB log gần nhất qua các lần collect. Khi HTTP trả status từ 400, thất bại assertion,
  hoặc lỗi/timeout, probe chờ tối đa 50 ms cho log và ghi tối đa 4 KiB log đã redact từ sau cursor của request.
  Nếu đoạn mới rỗng, probe dùng phần log gần nhất. Log là dữ liệu không tin cậy và không tự thoả assertion.
  Off giữ JSONL 1.85 và không cung cấp probe, gợi ý, fingerprint hoặc sự kiện kiểm chứng.

## R01 giai đoạn 2, kiểm chứng TUI sâu (contract 1.92)

- `verify_terminal` nhận tối đa 32 bước `keys`, `waitFor`, `resize`, `mouse` và `waitStable`. Chuột
  dùng SGR 1006 với tọa độ 1-based. Bản xem trước nêu thao tác, nút và tọa độ. Kéo chuột cần cả hai
  tọa độ đích. Nhấp đúp gửi hai cặp nhấn và nhả cách nhau 30 ms, kiểm lại quyền trước cặp thứ hai.
- `waitStable` chờ byte PTY mới sau lần gửi phím, chuột hoặc resize gần nhất, rồi quan sát khoảng im
  `quietMs` không đổi chữ, style hoặc cursor. Bước dùng timeout riêng nếu được cấu hình và luôn chịu
  lease chung của probe.
- Mô hình ô VT giữ dấu kết hợp, màn hình phụ, scrolling region, cursor và style SGR. Highlight nhận
  diện màu nền, đảo màu và dấu chọn cùng màu với nhãn trong picker. Có thêm kiểm tra
  `cursor_col`, `highlighted_contains`, `matches_regex` và `no_flicker`. Regex được kiểm trước khi
  duyệt, chạy trên tối đa 20.000 byte văn bản đã redact trong worker với ngân sách 250 ms mỗi lần
  đánh giá. Regex dùng cờ Unicode và multiline.
- Một burst bắt đầu khi có ít nhất sáu lần vẽ lại toàn màn hình trong cửa sổ 100 ms. Probe đếm burst
  mới khi hai cửa sổ đạt ngưỡng cách nhau hơn 100 ms. `no_flicker` mặc định cho phép
  0 burst. Biên nhận có thể lưu cột cursor, tối đa 16 vùng highlight, số frame, số burst và thời
  gian yên. Nếu phần chữ bị redact, probe bỏ highlight của mẫu đó để tránh lộ từng phần secret
  qua ranh giới style.
- Windows dùng backend ConPTY khi có hỗ trợ. [ADR 0153](0153-windows-conpty.md)
- Timeline giữ tối đa 16 frame gần nhất, với số bước từ 0, thao tác, vị trí cursor và diff theo dòng.
  Probe redact toàn bộ ảnh chữ trước khi cắt diff và excerpt. Khi bước hoặc assertion thất bại,
  nội dung tool kèm tóm tắt các dòng thay đổi. Digest bao gồm quan sát mở rộng. Lịch sử cũ vẫn đọc
  được vì các trường mới là tùy chọn. Off giữ JSONL 1.85.

## R01 giai đoạn 3, kiểm chứng trình duyệt (contract 1.93)

- Danh mục MCP do người dùng cấu hình cần ít nhất một tool điều hướng và một tool snapshot, telemetry
  hoặc screenshot được phép. Host đưa vào danh mục kiểm chứng các thao tác điều hướng, snapshot,
  tương tác, telemetry và screenshot được phép của server đó. Mọi lệnh gọi tiếp tục qua ToolDispatcher.
- Chuỗi quan sát gắn với server, kết nối, phiên và lần điều hướng. Call chồng lấn, đổi chủ sở hữu,
  tool MCP ngoài nhóm trình duyệt hoặc URL khác origin làm mất chuỗi trước đó. URL cùng origin do
  tool điều hướng, tương tác hoặc snapshot báo có thể cập nhật đích. Action trail giữ tối đa 16 mục
  đã redact. Snapshot xác nhận đích cụ thể, đường dẫn hoặc origin nêu trong tiêu chí. Snapshot loopback
  vẫn cần bằng chứng HTTP từ task do phiên sở hữu.
- Quan sát có thể ghi lỗi console và JavaScript, request thất bại, cảnh báo layout và trường visual tùy
  chọn. Bằng chứng cùng lần điều hướng và thế hệ ghi có thể làm tiêu chí thất bại khi có lỗi console,
  lỗi trang, HTTP 5xx, lỗi mạng, màn hình trống hoặc kết quả visual báo lỗi. Tiêu chí có thể yêu cầu
  chính chuỗi lỗi đó.
- Với lỗi mạng hoặc HTTP 5xx đến loopback, hoặc lỗi trang trên loopback, host tìm đúng một task nền
  đang chạy do phiên sở hữu có dòng công bố URL khớp origin và cổng trong output. Host kiểm lại task
  trước khi đọc tối đa 4 KiB log gần nhất và áp dụng bộ redact cho credential đã đăng ký và test auth.
  Có bằng chứng log qua fixture task. Playwright và Chrome DevTools MCP thật vẫn **Needs verification**.
- Các trường quan sát mới là tùy chọn khi đọc lịch sử. Off giữ JSONL 1.85 và đường thực thi cũ.

## R01 giai đoạn 4, adapter UI desktop và mobile qua MCP (contract 1.94)

- ToolDispatcher dùng các MCP server do người dùng cấu hình và chỉ công bố tool kiểm chứng được phép
  trên server có snapshot, screenshot hoặc log. Hộp thoại duyệt hiện app, bundle, cửa sổ hoặc thiết bị
  theo tham số đã chuẩn hoá. Nếu tool dùng đích đã chọn, hộp thoại hiện đích mà adapter đã xác nhận.
  Dispatcher kiểm tra lại đích đó sau khi duyệt. Nếu chưa biết đích, hộp thoại ghi adapter chọn đích.
- Chuỗi focus, tương tác và quan sát gắn với nền tảng, server, kết nối và phiên Cosmew. Call chồng lấn,
  chủ sở hữu thay đổi, tool không phân loại được, lỗi tương tác hoặc đích không khớp làm mất chuỗi.
  Đích lấy từ metadata JSON ở cấp báo cáo hoặc phần đầu báo cáo văn bản có ranh giới rõ với snapshot.
  Nội dung node trong cây accessibility không thiết lập đích hoặc tạo bằng chứng sự cố.
- Snapshot xác nhận đích và hiển thị chữ theo tiêu chí. Screenshot dùng bộ phân tích ảnh Tier 1 để ghi
  trạng thái màn hình trống và độ khác biệt pixel. Adapter giữ tối đa 1 MiB cho ảnh trước đó trong chuỗi
  để so sánh. Log và lỗi runtime đã redact và giới hạn độ dài có thể làm trượt tiêu chí cùng thế hệ ghi,
  kể cả khi snapshot khớp, trừ khi tiêu chí yêu cầu chính chuỗi lỗi đó.
- Thiếu adapter thì tiêu chí báo blocked và hướng dẫn cấu hình qua `/mcp`. Fixture xác minh luồng
  dispatcher, ảnh PNG và log. Adapter desktop, thiết bị và emulator thực tế vẫn **Needs verification**.
  Off giữ JSONL 1.85 và không phát probe UI. RPC dùng phong bì IPC hiện có và schema SQLite giữ nguyên.

## R01 giai đoạn 5, chẩn đoán và vòng sửa lỗi (contract 1.95)

Ngày 2026-12-02. `verification.maxCorrectionRounds` mặc định là 2 và nhận giá trị 0–3.
Các vòng sửa và reviewer dùng chung phần ngân sách 25% và phần còn lại của lượt.
Host dừng với `repeated_failure` nếu gặp lại khoảng trống đã xử lý, `flaky` nếu phép
kiểm bắt buộc dao động, hoặc `budget` khi hết ngân sách hay đạt giới hạn số vòng.

Host đối chiếu trạng thái trong cùng lượt. Tiêu chí từng đạt mà sau đó trượt hoặc
chỉ còn bằng chứng cũ xuất hiện trong `diagnostic.regressedCriteria`. Gói chẩn đoán
ghi triệu chứng quan sát được, bước tái hiện và trích đoạn probe mới đã redact.
Đường dẫn tương đối lấy từ stack trace và tệp đã sửa là gợi ý điều tra. Prompt sửa
giới hạn 3,5 KiB và yêu cầu chạy lại cả các tiêu chí đã đạt trên phiên bản mới.
`correctionRounds` đếm số vòng đã bắt đầu. `/verify` hiện số vòng, triệu chứng,
tệp gợi ý và tóm tắt exploratory khi có.

`verification.exploratory` cho phép host có adapter thực hiện kiểm chứng chủ động
chỉ đọc. Reviewer port nhận cờ này, profile bề mặt, tệp đã sửa và ID bằng chứng
trong gói. Kết quả exploratory có trạng thái, số kịch bản và bằng chứng tham chiếu.
Tiêu chí do host đánh giá quyết định verdict tổng hợp. Các trường mới là tùy chọn.
Phong bì IPC và schema SQLite giữ nguyên. Off vẫn dùng JSONL 1.85.

## R01 giai đoạn 6A, độ mới khi mở lại phiên và kiểm tra cơ học (contract 1.96)

Ngày 2026-12-02. Chế độ kiểm chứng đặt cho phiên được lưu trong phần thiết lập
người dùng và giữ tối đa 200 phiên theo lần cập nhật gần nhất. Khi mở lại, SDK
ưu tiên giá trị trong bộ nhớ, giá trị đã lưu của phiên, rồi chế độ mặc định.
Phiên fork mang theo chế độ của phiên nguồn. Giới hạn vòng sửa, exploratory và
independent review có thể điều chỉnh cho phiên. Các tùy chọn này áp dụng cho lượt
tiếp theo trong client hiện tại.

Phiên mở đồng bộ với verdict cũ. Host kiểm tra workspace fingerprint chỉ đọc với
hạn 1.500 ms và hủy kết quả khi phiên hoặc verdict đã đổi. Bằng chứng runtime
cũ cần quan sát mới. Verdict từng đạt nhưng chưa đối chiếu xong, đã đổi, hoặc
không xác nhận được thì hiện cần kiểm tra lại. Nhật ký và stream ghi cùng
`verification.started` sau khi lấy baseline. Khi baseline lúc mở lại đã đổi,
bằng chứng trước đó mất hiệu lực. Tiêu chí có oracle của lệnh được pin và khớp
SHA-256 vẫn có thể đạt bằng bằng chứng chạy mới. Oracle bị sửa hoặc workspace
bị cắt cụt vẫn chặn kết luận đạt. Tiêu chí đã đạt được phục hồi vào phần phát
hiện hồi quy.

`/verify check` chạy lệnh cơ học đã lưu qua ToolDispatcher theo quyền, phê duyệt
và sandbox hiện hành. SDK kiểm tra oracle trước và sau lệnh, rồi tổng hợp kết quả
với trạng thái workspace hiện tại. Các tiêu chí cần model hoặc quan sát UI có
thể tiếp tục qua `/verify rerun`. REPL hỗ trợ `/verify status`,
`/verify rounds <0-3>`, `/verify exploratory on|off` và `/verify review on|off`.
Headless resume bật kiểm chứng phát sự kiện `restored` hoặc in thông báo trên stderr.

Explorer chỉ nhận thao tác đọc tệp, HTTP đọc mặc định, browser snapshot,
telemetry và screenshot, cùng UI snapshot, screenshot và logs. Lượt và tool
call dùng phần ngân sách còn lại. Kết quả tool bị từ chối hoặc lỗi không tạo
bằng chứng mới. Các tham số nhạy cảm được che trước khi replay lên provider.
Tóm tắt giới hạn 480 ký tự. Trích dẫn chẩn đoán được cắt trước khi mã hóa JSON.

IPC v6 dùng bảng RPC hiện có cho `checkVerificationFreshness`, `recheckVerification`
và `setVerificationOptions`. Verdict và fingerprint sau khi chạy `/verify check` được
lưu trong journal SQLite và phục hồi khi khởi động lại. Giao diện hiển thị bốn trạng thái
Verified, Unmet, Needs recheck và Unchecked, cùng Checking trong lúc đối chiếu. Schema
SQLite giữ nguyên. Chế độ Off giữ JSONL 1.85 và phiên không có verdict cũ không
lấy fingerprint hoặc phát sự kiện kiểm chứng.

## R01 giai đoạn 6B, kiểm tra ranh giới bằng chứng

- Browser ràng buộc đích với kết nối, tách metadata khỏi DOM và che tham số OAuth trong URL
  trước khi đưa vào bằng chứng. Biên nhận từ chối cũng áp dụng cùng bộ lọc URL.
- Desktop và mobile đọc metadata có cấu trúc và kiểm tra kích thước viewport. Ảnh chụp kiểm tra
  kích thước trước khi giải mã base64, loại ảnh đối chiếu không đầy đủ và bỏ qua dòng phủ định lỗi layout.
- Criterion và phản hồi đưa lại vào context được redact. Trích dẫn chẩn đoán giữ JSON hợp lệ cả
  khi phải cắt chuỗi ở ranh giới escape.

## R01 giai đoạn 7A và 7B, QA subagent tương tác (contract 1.97)

Ngày 2026-12-02. `qaSubagent` nhận `off`, `readonly` hoặc `interactive` trong
lượt bật host verification. `exploratory: true` cũ vẫn chạy một lần theo luồng
advisory. Khi bật QA tường minh, `qaBlocking` mặc định bật.
`isolateProbesToQa` mặc định bật ở Interactive và tắt ở Readonly. QA chạy tối đa một lần mỗi generation khi đã có tiêu chí binding hoặc có
tệp thay đổi. Các lệnh và thao tác ghi bắt buộc phải có bằng chứng đạt trước
khi chạy QA. QA có thể tự thu bằng chứng cho tiêu chí runtime được giao riêng.

- `readonly` dùng các probe quan sát và HTTP GET, HEAD hoặc OPTIONS.
  `interactive` thêm thao tác điều hướng và tương tác UI, PTY và HTTP thay đổi
  dữ liệu trên máy chủ loopback thuộc phiên theo chính sách dispatcher. Tool ghi
  tệp, shell tổng quát, upload và eval bị chặn trong mọi chế độ QA. Quyền của
  ToolDispatcher, sandbox và plan mode áp dụng cho mọi lần gọi.
- Host chỉ gửi diff của tệp thay đổi mà Read policy cho phép. Diff được redact rồi
  cắt theo UTF-8, tối đa 12.000 byte. Model QA nhận gói yêu cầu, bằng chứng và diff
  trong ngữ cảnh riêng. `qaModel` chọn model từ tài khoản chỉ định hoặc catalog
  của tài khoản coder nếu chỉ gửi model ID. RPC nhận `qaModel: null` để xóa model QA riêng.
  Nếu không tìm thấy, host báo và dùng model của
  coder. Model có vision nhận ảnh chụp đã xác thực qua lượt QA để đánh giá hình
  ảnh Tier 2 cùng dữ kiện Tier 1 của host, tính trong ngân sách QA.
- Mỗi lần chạy explorer dùng một `cacheKey` riêng và giữ cùng giá trị qua mọi bước
  của lần chạy đó. OpenAI Responses dùng key đã hash. Anthropic dùng cache
  breakpoint trên nội dung lặp lại. Cache hit thực tế vẫn **Needs verification**.
- Finding có thể chặn khi trích ID bằng chứng mới từ kết quả tool thành công hoặc
  có đường dẫn tương đối cùng số dòng từ lần đọc được host xác thực. Host lọc tham chiếu ở cả explorer
  và core. Lỗi chặn mở vòng sửa với triệu chứng, bước tái hiện và bằng chứng đã
  redact. Chữ ký finding không dùng ID receipt nên lỗi lặp dừng ở `repeated_failure`.
  Luồng QA tương tác và các vòng sửa dùng chung 25% ngân sách dự trữ.
- Coder không thấy các tool HTTP, PTY và MCP browser/UI khi bật probe isolation.
  `verification_plan` vẫn có thể xuất hiện. Trạng thái `… QA step/maxSteps` được
  phát trong lúc chạy và bỏ khỏi journal. Các receipt runtime đã xác thực được
  lưu để core kiểm tra tiêu chí. Biên nhận từ chối giữ tiêu chí ở `blocked`, không tạo ID
  trích dẫn và kết thúc việc gọi probe của QA trong lượt. IPC dùng v6 và SQLite giữ schema cũ. Host
  verification Off giữ JSONL 1.85 và không thu Git diff QA.
- Sau thao tác trên trình duyệt, kết quả QA đạt cần trích biên nhận snapshot hoặc
  ảnh chụp được thu sau thao tác cuối. Khi kết luận đạt còn thiếu bằng chứng và
  còn có thể dùng công cụ, QA tiếp tục kiểm tra. Kết quả còn thiếu khi chạy xong
  được ghi là chưa hoàn tất và hiển thị riêng với kiểm tra binding.
- Interactive QA được chọn tường minh dùng các giới hạn người dùng đặt cho QA và
  phần ngân sách còn lại của lượt. Khi không đặt giới hạn bước, lần gọi công cụ
  hoặc thời gian, QA không tự áp một trần cho các mục đó. Giới hạn token theo cửa
  sổ model và quy tắc hủy phiên vẫn áp dụng. `qaActivity.maxSteps` bằng 0 khi
  không đặt trần bước. QA tự kích hoạt giữ phần dự trữ và các trần hiện có.
- Lượt QA giữ biên nhận riêng cho từng probe. Khi văn bản hoặc ảnh lặp nguyên
  nội dung, yêu cầu model tham chiếu lần xuất hiện trước. Văn bản chỉ đổi ở giữa
  có thể gửi đoạn thay đổi cùng số dòng đầu/cuối giữ nguyên, tham chiếu trực tiếp
  một bản đầy đủ. Nội dung mới và kết quả kiểm tra vẫn có trong ngữ cảnh QA.

Bản kiểm tra Red-Team khóa tám điểm trên luồng QA

1. QA chỉ nhận descriptor browser và UI được dispatcher đưa vào danh mục kiểm chứng.
2. Mọi lời gọi giữ nguyên quyền, sandbox và chế độ Plan của phiên.
3. Lệnh PTY phải khớp chính xác lệnh trong tiêu chí terminal.
4. Điều hướng browser giới hạn ở loopback hoặc origin đã nêu trong tiêu chí.
5. Diff chỉ gồm tệp được quyền đọc, xác định bằng đường dẫn cấu trúc và redact trước khi cắt.
6. Model QA giữ tài khoản của coder trừ khi người dùng chọn tài khoản khác rõ ràng.
7. Chỉ biên nhận thành công còn mới hoặc tệp và dòng đã đọc mới cho phép finding chặn.
8. Ảnh đưa vào review có vision phải đến từ receipt screenshot đã xác thực của lượt QA.

Dùng `cosmew exec --verify-qa interactive --verify-qa-model <modelId>` để bật
QA headless. Nếu chưa chọn chế độ host verification thì cờ này dùng Adaptive.
`--verify off` tắt cả QA. Mã thoát 3 bao gồm lỗi QA chặn còn hiệu lực.
Trong REPL bật một chế độ host verification, rồi dùng
`/verify qa <off|readonly|interactive>`, `/verify qa-blocking <on|off>`,
`/verify qa-model <modelId|default>` và `/verify isolate-probes <on|off>`.
Provider và browser MCP bên ngoài fixture vẫn **Needs verification**.

## R01 giai đoạn 8, trình duyệt và bằng chứng QA (contract 1.98)

Ngày 2026-12-02. `verification.qaBrowser` cấu hình adapter MCP, engine, đường dẫn
executable tuyệt đối, headless, profile, CDP, URL, viewport, lỗi HTTPS và thiết bị.
QA tương tác nhận các viewport cần kiểm tra cùng URL loopback có giới hạn lấy từ tác
vụ nền đang chạy thuộc workspace. QA có thể điều hướng đến loopback hoặc origin
được khai báo trong tiêu chí hay cấu hình người dùng. Việc gọi tool tiếp tục qua
ToolDispatcher theo quyền và sandbox của phiên.

Adaptive và Strict tự bật QA tương tác khi có công cụ MCP browser, desktop hoặc
mobile, cấu hình `qaBrowser`, máy chủ loopback đang chạy thuộc phiên, hoặc tiêu chí
runtime browser, desktop hay mobile. QA dùng viewport desktop và mobile mặc định,
giữ probe runtime trong subagent và có thể mở vòng sửa khi xác nhận lỗi chặn.
QA tự động bỏ qua lượt không ghi tệp và không có tiêu chí runtime. Light mặc định
giữ QA tắt. Tùy chọn `qaSubagent` và `exploratory` tường minh thay thế mặc định tự
động. `/verify qa off` tắt QA cho phiên hiện tại.

`/verify browser` hiển thị cấu hình phiên và trạng thái adapter trong một khối
đầu ra nhiều dòng. Các lệnh
`server`, `engine`, `executable`, `headless`, `profile`, `cdp`, `url`,
`viewports`, `https-errors` và `device` cập nhật từng trường. Trong TUI, `url`
nhận HTTP loopback có cổng, còn `cdp` nhận HTTP hoặc WebSocket loopback có cổng.
Viewport hỗ trợ desktop 1280×800, mobile 390×844, tablet 768×1024, cặp desktop/mobile
hoặc tối đa bốn kích thước `WxH`. `/verify browser default` xóa cấu hình browser
của phiên. Markdown tóm tắt cấu hình và JSON chứa `options.qaBrowser` cùng
`qa.browser` khi có cấu hình.

`/verify browser apply [server]` lưu cờ khởi chạy vào cấu hình MCP người dùng và
thử kết nối lại adapter stdio Playwright hoặc Chrome DevTools đang được bật.
Profile mặc định cách ly. Profile persistent dùng thư mục Cosmew quản lý theo
adapter. Tương thích live của adapter và executable bên ngoài fixture vẫn
**Needs verification**.

Trong bảng `/verify`, `q` đổi QA giữa Off, Readonly và Interactive. `b` đổi
engine theo vòng Auto, Chromium, Chrome, Firefox, WebKit, Edge, Brave và Arc.
`d` lưu chế độ đang chọn cùng các tùy chọn QA và browser hiện hành làm mặc định
người dùng. Headless dùng cấu hình browser từ thiết lập người dùng.

Các lời nhắc tiếp tục đứng riêng như `tiếp` và `continue` không tạo tiêu chí
binding. Tiêu chí chỉ có mô tả có thể đạt khi QA báo đạt, không có finding chặn,
và trích dẫn biên nhận runtime thành công đã được host xác thực sau khi tiếp nhận
tiêu chí trong cùng generation. Một lần ghi sau đó làm bằng chứng cũ mất hiệu
lực. Việc trích lại digest cũ không thay thế quan sát mới. Các tiêu chí cơ học
vẫn cần quan sát tương ứng.

TUI giữ nguồn của delta từ host qua bước gộp stream để cùng một cảnh báo kiểm
chứng chỉ hiển thị một lần. Nội dung cảnh báo vẫn nằm trong transcript.
IPC giữ v6. JSONL bật kiểm chứng dùng 1.98, Off dùng 1.85 và Goal với kiểm chứng
Off dùng 1.90.

## R01 giai đoạn 8B, chuẩn bị máy chủ và hiển thị lỗi QA

Ngày 2026-12-02. Host dò manifest ở gốc, rồi trong `apps/*`, `packages/*` và
các thư mục con cấp một còn lại. Tên thư mục được sắp xếp trước khi duyệt.
Host bỏ qua symlink, thư mục ẩn và các thư mục dependency, build, cache và log
đã định danh. Toàn bộ lượt dò dùng chung giới hạn 100 ms và 16 manifest.

Khi QA tương tác nhận diện lượt web hoặc API từ profile, URL người dùng cấu hình
hoặc đường dẫn đã đổi, agent nhận lời nhắc giữ máy chủ dev/preview loopback chạy
nền. Với workspace nhận diện được web và có gợi ý launch, host có thể dành đúng
một vòng sửa để yêu cầu agent khởi động máy chủ bằng `exec_command`. Điều kiện
gồm có tệp đã đổi, công cụ browser và shell khả dụng, tiêu chí cơ học đã đạt,
không có từ chối lệnh hay ghi tệp, còn ngân sách, và chưa có URL từ tác vụ đang
chạy, cấu hình hoặc tiêu chí browser. Gợi ý launch là dữ liệu manifest không tin
cậy. Host lọc bí mật trước khi cắt ngắn gợi ý. Agent dùng luồng quyền và sandbox
của phiên để chạy lệnh.
Lượt hỏi đáp chỉ đọc vẫn giữ hành vi QA tự động hiện có. Nếu vòng sửa không có
máy chủ chạy, QA tiếp tục kiểm tra tĩnh bằng các công cụ đọc được cấp và báo
phần kiểm tra browser còn thiếu.

QA đánh dấu lỗi chức năng, tính toàn vẹn dữ liệu, rollback, runtime, luồng tương
tác, giao diện nghiêm trọng hoặc bảo mật là `blocking` khi có biên nhận host còn
mới hoặc đã đọc tệp và trích dẫn dòng. Finding chặn phải đi cùng verdict
`fail` để host có thể mở vòng sửa. Gợi ý nhỏ về kiểu mã, đặt tên, tinh chỉnh
hoặc tối ưu tự chọn là `advisory`. QA có thể báo lượt kiểm tra tĩnh đạt sau khi
đọc mã đã sửa. Tiêu chí runtime vẫn cần bằng chứng runtime tương ứng.

Transcript hiển thị số finding và tối đa năm dòng đã lọc bí mật, cùng lý do
riêng khi QA chưa chạy kịch bản nào. Trong `/verify`, dùng ↑↓ để chọn finding,
Enter để xem kịch bản, mức độ, vị trí và triệu chứng xuống dòng, Esc để thu gọn
trước khi đóng. Phím `c` trên finding kiểm tra lại tất cả khi verdict cần xử lý.
IPC v6, JSONL 1.98, Off 1.85 và Goal với verification Off 1.90 giữ nguyên.

## R01 giai đoạn 9, chủ động gọi QA trong lượt

Agent chính có thể gọi `verify_qa` trong lượt Adaptive hoặc Strict có QA khả dụng
sau khi sửa mã và, với ứng dụng web, khởi động máy chủ dev/preview loopback.
Dispatcher chạy lời gọi sau khi các thao tác trước đó đã hoàn tất và kiểm tra
quyền `agent.spawn`, gồm rule `Tool(verify_qa)`. Chế độ chỉ đọc, Plan và Review
chặn lời gọi. Lượt hỏi đáp chỉ đọc với QA tự động chỉ nhận công cụ khi có
tiêu chí runtime, mục tiêu browser hoặc công việc cần kiểm chứng trong lượt.
QA vẫn có thể dùng các probe được phép khi chúng được ẩn khỏi agent chính.

QA chỉ đọc hoặc tương tác qua công cụ đã được cấp quyền. QA không thể sửa tệp
hay gọi lại `verify_qa` hoặc `verification_plan`. `focus` và `scenarios` là gợi
ý không tin cậy, được lọc bí mật và giới hạn độ dài trước khi gửi đến QA.
URL phải là HTTP(S) không chứa thông tin xác thực hoặc bí mật, và phải trỏ đến
loopback hoặc cùng origin với tiêu chí browser hay cấu hình QA đã khai báo.
Tiêu chí cơ học bắt buộc đang thất bại chặn lời gọi trước khi dùng ngân sách QA.

Mỗi lượt có tối đa ba lần chạy QA chủ động. Lời gọi lặp lại với cùng thế hệ
thay đổi và tập URL tái sử dụng kết quả. Agent nhận báo cáo có mức độ, vị trí,
triệu chứng và bằng chứng cho từng finding. Tiến độ và biên nhận probe đi qua
các sự kiện QA hiện có. QA dùng chung ngân sách kiểm chứng của lượt.

Stop hook tiếp tục đánh giá các finding chặn và yêu cầu sửa khi cần. Nó dùng
kết quả QA hiện có nếu thế hệ thay đổi trùng khớp, và có thể chạy QA sau một
lần ghi tiếp theo nếu lượt vẫn còn ngân sách. Công cụ và các trường gợi ý
là phần mở rộng tùy chọn của host. JSONL dùng contract 1.98, Off dùng 1.85,
Goal với Off dùng 1.90, transport dùng IPC v6 và schema SQLite giữ nguyên.

## R01 giai đoạn 10, chạy lại kiểm chứng và báo cáo QA bằng ngôn ngữ người dùng

`/verify rerun [criterion]` hoạt động trong các chế độ đã bật kiểm chứng, kể cả
khi verdict còn mới và đã đạt, QA chưa hoàn tất, hoặc phiên chưa có verdict.
Khi không chỉ định tiêu chí, agent ưu tiên các tiêu chí chưa đạt và kiểm tra lại
toàn bộ tiêu chí ràng buộc nếu chúng đều đã đạt. Nếu chưa có tiêu chí ràng buộc,
agent kiểm chứng các thay đổi hiện tại. Prompt chỉ dùng mã tiêu chí, trạng thái
và dữ kiện do host tạo. Mã không tồn tại và đề xuất của model vẫn bị từ chối.

Host giữ các yêu cầu ràng buộc của phiên cho lượt chạy lại và yêu cầu bằng chứng
mới cho lệnh kiểm tra và probe runtime. QA ưu tiên đường dẫn được ghi trong lượt,
sau đó đến thao tác ghi trước đó trong phiên, rồi đến tối đa 64 đường dẫn từ Git
diff chưa commit đã qua chuẩn hoá, kiểm tra quyền đọc và lọc bí mật. Lượt chạy lại
có thể gọi `verify_qa` ngay từ yêu cầu model đầu tiên khi công cụ khả dụng.
Lời gọi QA chủ động cũng dùng phạm vi dự phòng này nếu lượt chưa ghi tệp.
Hỏi đáp thông thường không tra cứu các đường dẫn Git dự phòng.

Trên Windows, Git diff dùng đường dẫn thực của hệ điều hành cho cả gốc workspace và
đích đọc, kể cả khi thư mục tạm đi qua bí danh DOS 8.3. Diff dùng dấu `/` cho đường
dẫn tương đối khi kiểm tra thư mục được bảo vệ, gọi chính sách đọc trên đích và đọc
tệp từ baseline của phiên.

QA viết phần tóm tắt, kịch bản và triệu chứng theo ngôn ngữ của yêu cầu, giữ
nguyên khoá JSON, giá trị enum, đường dẫn và mã bằng chứng. Agent chính giải thích
kết quả, lỗi và giới hạn cho người dùng bằng cùng ngôn ngữ. Nếu stop hook phát
hiện finding có bằng chứng hoặc lỗi mạng, provider hay timeout mà agent chưa thấy,
host có thể dành đúng một yêu cầu model chỉ để báo cáo, với danh sách công cụ rỗng.
Yêu cầu này dùng ngân sách còn lại, không tính là một vòng sửa. Host giữ verdict
đã tính nếu không thể hoàn tất phần báo cáo. JSONL dùng contract 1.98, Off dùng
1.85, Goal với Off dùng 1.90, transport dùng IPC v6 và schema SQLite giữ nguyên.

## R01 giai đoạn 11, độ tin cậy của QA trực tiếp

Fingerprint Git bỏ qua tệp chưa được theo dõi trong mọi thư mục
`.playwright-mcp`. Tệp đã được Git theo dõi vẫn ảnh hưởng đến thế hệ kiểm chứng.
Phạm vi và trích đoạn Git diff của QA bỏ qua đường dẫn trong thư mục này.

Ngân sách thời gian mặc định là 180 giây cho QA tương tác, 90 giây cho QA chỉ
đọc và 60 giây khi không có chế độ QA. Giới hạn cấu hình và của lượt vẫn áp dụng.
Sau bước đầu, khi thời gian còn lại không quá một phần tư ngân sách và tối đa
15 giây, QA yêu cầu verdict JSON với danh sách công cụ rỗng.

Khi có công cụ browser và mục tiêu, QA tương tác bắt đầu kiểm tra trực tiếp ở
bước đầu. Host nhắc chuyển sang browser từ lần đọc thứ ba nếu chưa có probe.
QA báo 0/0 khi thiếu verdict và giới hạn số kịch bản đã chạy theo kế hoạch và
số thao tác thành công. `verify_qa` nhận `focus` tối đa 800 ký tự và tối đa tám
kịch bản, mỗi kịch bản tối đa 400 ký tự. Lỗi xác thực nêu trường sai đầu tiên
và tránh lặp lại dữ liệu đã gửi. Hành vi này dùng contract hiện có.

QA chạy các lượt đọc workspace và HTTP GET, HEAD, OPTIONS không có body liền kề
theo nhóm tối đa bốn lời gọi. Probe MCP, terminal và các lời gọi còn lại chạy
tuần tự tại đúng vị trí. Host cấp ngân sách trước mỗi nhóm và ghi kết quả, bằng
chứng và lời nhắc browser theo thứ tự lời gọi của model. Khi một probe bị từ
chối quyền, host dùng kết quả từ chối cho các vị trí sau và dừng cấp probe mới.
