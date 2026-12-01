# ADR 0147 — Bộ điều khiển kiểm chứng của host

Ngày 2026-12-01. Áp dụng cho R01 giai đoạn 1–3. Contract 1.86 đưa vào bộ điều khiển, 1.87 thêm probe runtime, 1.88 thêm Adaptive và 1.89 bổ sung đường dẫn oracle đa nền tảng. Giữ schema SQLite hiện tại.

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
- Lệnh kiểm phải khớp với lệnh đã nêu và được dispatcher chạy từ gốc workspace. Host dùng mã thoát có kiểu,
  biên nhận ghi được áp dụng và lỗi mới do LSP báo. Mỗi bằng chứng có id và thế hệ ghi. Ghi trong khi kiểm
  hoặc sau đó làm bằng chứng cũ. Một lệnh tiếp tục qua stdin chỉ giữ tư cách bằng chứng khi mọi lần collect
  đều không gửi dữ liệu hoặc tín hiệu vào tiến trình.
- Host ghim SHA-256 các oracle được nêu như test, runner và fixture bằng đường đọc đã xét chính sách, tối đa
  1 MiB mỗi tệp. Lần ghi được theo dõi sau khi chấp nhận hoặc digest khác làm oracle thành `modified`.
  Việc sửa hợp lệ vẫn đi qua quyền hiện có. Kiểm qua oracle đã sửa chỉ là bằng chứng hỗ trợ. Một phép kiểm thay
  thế do người dùng chỉ rõ có thể chứng minh yêu cầu nếu các oracle của phép kiểm đó còn nguyên.
- Khi câu trả lời có thể kết thúc sau artifact correction và Stop hook, host đánh giá trước khi hoàn tất lượt.
  Light có thể thử sửa một lỗi rõ. Strict có thể tiếp tục khi một tiêu chí binding còn thiếu. Adaptive chọn khoảng trống theo rủi ro.
  Tối đa một đợt tiếp tục, có thể gồm nhiều yêu cầu model trong phần ngân sách đã giới hạn. Lời vừa stream
  được giữ và đánh dấu tạm thời ở sự kiện chuyển tiếp. Kết luận bền vững và dòng trạng thái do host ghi.
  R01 sở hữu cổng hoàn tất này khi bật. R07 giữ phần nhắc bài học và hành vi hoàn tất cũ khi Off.
- Phần sửa bổ sung dùng 25% giới hạn đã đặt của lượt (làm tròn lên với số nguyên), bị chặn bởi phần còn lại của lượt. Trần là 4 yêu cầu model,
  8 tool call, 60 giây và 256.000 token có báo cáo. Khi lượt chưa đặt giới hạn token, trần được hạ theo cửa sổ
  khả dụng nhân số yêu cầu tối đa. Chi phí đã biết chịu phần ngân sách chi phí tương ứng khi có. Cài đặt
  `verification.budget` chỉ có thể hạ trần. Chi phí và token thực tế có thể chỉ biết sau khi provider trả usage.
- Nhật ký ghi `verification.started/updated/completed` trong lượt có bật. IPC tăng lên 4 vì UI đọc trường
  `verification` bắt buộc trong snapshot ngay cả khi Off. Backend giao thức 3 không gửi trường này.
  Exec JSONL xuất `verification` theo từng pha. Strict trả mã 3 khi còn tiêu chí bắt buộc chưa đạt. Adaptive dùng mã 3 cho tiêu chí cần kiểm sâu mà chưa có bằng chứng đạt.
  JSONL Off giữ phiên bản phong bì 1.85 của Fast Mode ([ADR 0148](0148-session-fast-mode.md)). Schema output vẫn
  ra JSON thuần, dòng trạng thái đi stderr khi yêu cầu JSON Schema.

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
- `verify_http` hỗ trợ GET, HEAD và POST JSON. Đích chỉ có thể là `http://127.0.0.1`, `http://localhost`
  hoặc `http://[::1]`. `localhost` dùng trực tiếp hai địa chỉ loopback cố định. Dispatcher áp quy tắc
  WebFetch cho origin và duyệt quyền `network.connect` theo đúng task, phương thức, URL và payload.
  Native runtime xác nhận task nền còn sống và thuộc phiên đang gọi. Inspector của hệ điều hành kiểm quyền
  sở hữu listener rồi kiểm lại peer trên đúng kết nối TCP đã mở trước khi gửi byte HTTP.
  Timeout bao gồm chờ listener, chờ peer và nhận phản hồi. Transport dùng socket đã kiểm tra cho đúng một
  yêu cầu, với header nội bộ, không cookie, thông tin đăng nhập, DNS ngoài máy hay redirect. Đọc tối đa
  64 KiB body. Assertion gồm status, header, chuỗi body và JSON Pointer RFC 6901.
- Command khởi động khi kiểm chứng bật nhận `COSMEW_VERIFY_RUN`. Ứng dụng có thể trả giá trị đó qua
  `X-Cosmew-Verify-Run`. Khi không có header, bằng chứng HTTP ghi task, PID listener, thời gian khởi động
  và port. Marker khác làm phép kiểm bị chặn. Sau lần ghi mới, khởi động lại task trước khi kiểm lại.
  Linux với sandbox dùng namespace loopback riêng nên HTTP probe từ host chỉ nhận task chạy không sandbox
  theo quyền hiện có.
- `verify_terminal` dùng cùng bước kiểm lệnh, cwd và sandbox với `exec_command`. Phím có bước duyệt
  `process.execute` riêng, xem trước được toàn bộ và xét lại quyền trước khi gửi. PTY riêng dùng script
  wait, keys, resize, sau đó kiểm chữ hiện/vắng hoặc hàng cursor (1-based). Dùng mô hình ô VT giới hạn
  từ bộ fixture của sản phẩm. PTY giữ lease của lệnh, được thu hồi khi hoàn thành, hết hạn hoặc bị huỷ.
  Windows thử cấp phát PTY bằng Bun một lần cho mỗi runtime. Khi Bun từ chối cấp phát hoặc khởi chạy PTY,
  probe trả `UNSUPPORTED` và không công bố phiên nền.
- Với MCP do người dùng cấu hình, danh mục tool có navigation và snapshot/screenshot sẽ được nhắc trong
  guidance, kể cả khi phải tải qua `tool_search`. Call giữ nguyên quyền MCP. Bằng chứng ghi tên server,
  tool, URL đã gắn với navigation trong cùng phiên, digest và trích đoạn. Để chứng minh literal trên
  trang, snapshot phải báo đúng URL và chứa literal. Đích loopback còn cần marker của một HTTP probe
  đã xác nhận quyền sở hữu và marker đó phải xuất hiện trong snapshot. Screenshot và snapshot thiếu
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
  lần chạy phù hợp. Các lệnh nối bằng “và” đều phải được kiểm, còn lựa chọn “hoặc” cho phép một phép kiểm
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
- Rủi ro thấp dùng chính sách Light. Adaptive có thể tiếp tục một lần để xử lý lỗi rõ hoặc thiếu bằng chứng
  phù hợp ở tiêu chí cơ học rủi ro trung bình/cao. Thiếu browser MCP được báo là thiếu khả năng. Một yêu cầu
  mơ hồ kèm theo giữ trạng thái chưa xác minh và không tự buộc chạy thêm công cụ.
- CLI inject `VerificationReviewerPort` vào core. Ở rủi ro cao với khoảng trống phù hợp hoặc oracle cần kiểm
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
| Linux | Đọc `/proc/<pid>/stat`, symlink `fd`, `/proc/net/tcp` và `tcp6` (gửi đúng 1 byte method đầu tiên nếu listener dùng `TCP_DEFER_ACCEPT` như `Bun.serve` để đánh thức `accept()` trước khi gửi đường dẫn/header/body, sau đó xác thực đúng peer `ESTABLISHED`). Chỉ dùng `lsof` cố định khi không đọc được procfs. | **Đã xác minh live trong container Linux `oven/bun:1.4.4` (aarch64, không cài `lsof`):** 139 pass, 0 fail (2 skip chỉ dành cho Windows), gồm HTTP loopback qua `/proc` thuần và native Linux PTY thật. |
| Windows | PowerShell từ đường dẫn cố định dưới `SystemRoot`, nhận PID và tham số đích qua môi trường giới hạn. Một lần gọi lấy cây `Win32_Process` và bảng TCP. Khi cmdlet vắng mặt, dùng `System32\netstat.exe` cho TCP/TCPv6. | Đã kiểm script dựng lệnh, cây PID và parser bằng fixture. Job `windows-verification` chạy bộ R01 trên `windows-latest`. HTTP, PTY và hành vi shell trực tiếp trên Windows còn chờ kết quả CI hoặc host Windows thật (**Needs verification**). |

Inspector đối chiếu họ địa chỉ, cả hai cổng trên kết nối đã mở và PID sở hữu socket. Bảng thiếu, task đã
thoát, hết thời gian hay lỗi kiểm tra đều không cấp bằng chứng sở hữu. Phiên bản 1.89 nhận dấu phân cách
`/` và `\` cho oracle tương đối đã kiểm tra cú pháp, giữ hạn chế với đường tuyệt đối, tiền tố ổ đĩa,
UNC và thành phần `..`. Host ghim tên chuẩn của oracle. Lệnh kiểm đơn giản nhận thêm `bun.exe`,
`node.exe`, `python.exe` và `npm.cmd` theo cú pháp runner tương ứng. Phong bì JSONL của Off vẫn là 1.85.

## Phạm vi bằng chứng

Mức chứng minh phụ thuộc oracle được ghim, lần ghi được theo dõi và phép quan sát có kiểu. Host có thể bỏ sót
ghi qua shell hoặc phụ thuộc ngầm. Kích thước input và giá của provider được ước tính trước khi gửi. Các ca chạy
có provider kịch bản và tiến trình thật được ghi ở [benchmark đối chứng](../research/R01/benchmark.md).
Reviewer trên provider trực tiếp và browser MCP thực tế vẫn **Needs verification**.
