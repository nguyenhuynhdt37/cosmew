# Rà soát UX và hệ thiết kế TUI · U1

## Bằng chứng

Baseline là Solid + OpenTUI trên nhánh `dev`, revision `56eb35c`, chụp ngày 2026-11-29. [Thư mục frame](ux-audit/frames/) có 42 trạng thái ở mỗi kích thước 40×15, 80×24 và 120×40. Harness dùng renderer cell-buffer thật, `SolidShell`, SDK và phím thật qua mock terminal input. Dữ liệu tài khoản, filesystem, phản hồi provider, kết quả tool và task đến từ fixture. Những frame duyệt quyền hiển thị các yêu cầu SDK đã được dựng theo payload của sản phẩm. Bằng chứng chính sách vẫn thuộc về test của ToolDispatcher và SDK. Khi backend thoát, runtime khôi phục terminal rồi ghi stderr. Harness phát sự kiện thoát qua remote client, kiểm tra shell đã đóng và để bộ giả lập terminal xuống dòng thông báo stderr thật. [ADR 0129](../../adr/0129-solid-opentui-split-process.md) · [Harness](../../../apps/tui/src/solid/testing/ux-audit.test.ts)

```sh
UPDATE_UX_AUDIT=1 bun test apps/tui/src/solid/testing/ux-audit.test.ts
bun test apps/tui/src/solid/testing/ux-audit.test.ts
```

Lệnh đầu ghi frame, lệnh sau kiểm lại baseline. Frame giữ thứ tự dòng và khoảng trắng bên trong terminal, bỏ khoảng trắng cuối dòng và các dòng trống cuối. Harness dùng `NO_COLOR`, Reduce motion, nhãn trình soạn plan cố định `vi` và đồng hồ fixture cho lượt chat. Giờ hiển thị trong transcript được chuẩn hoá để giữ cột của model và có cùng baseline ở các múi giờ. Dấu, nhãn, khoảng cách và cắt dòng trong frame là bằng chứng thị giác. Màu, độ tương phản thật, terminal ngoài macOS và provider đã xác thực cần phép thử riêng.

**Mức độ.** Cao khi mục tiêu, nội dung, phạm vi hoặc đường phục hồi cần cho quyết định bị mất hay dễ hiểu sai. Trung bình khi người dùng vẫn hoàn thành được nhưng phải suy đoán, cuộn hoặc đọc lại. Thấp khi ảnh hưởng chủ yếu đến nhịp đọc hay cách trình bày. Các bảng đối chiếu thứ bậc, khả năng quét, cấu trúc hộp thoại, phím, phản hồi, lỗi/trạng thái trống, mật độ, tín hiệu ngoài màu, ngắt dòng và căn cột. Đường dẫn trong cột frame dùng kích thước thể hiện vấn đề rõ nhất.

## 15 vấn đề cần xử lý trước

| Hạng | Mức | ID | Vấn đề và đích sửa |
| --- | --- | --- | --- |
| 1 | Cao | D01 | Fetch 40×15 mất toàn bộ URL. Ghim đích mạng cạnh lựa chọn. |
| 2 | Cao | D02 | Edit 40×15 mất toàn bộ diff. Giữ tệp và hai dòng thay đổi tối thiểu hoặc chỉ rõ phần xem tiếp. |
| 3 | Cao | D03 | Question 40×15 mất câu hỏi trong khi lựa chọn vẫn hoạt động. Ghim câu hỏi và tab hiện tại. |
| 4 | Cao | D04 | Plan 40×15 chỉ còn tên plan. Dành chỗ cho bước đầu và chỉ báo còn nội dung. |
| 5 | Cao | O01 | Folder consent 40×15 mất hệ quả và giới hạn của trust. Giữ cả hai trong bản ngắn. |
| 6 | Cao | D05 | Bash thường đẩy trạng thái sandbox xuống footer. Đặt nhãn sandbox cạnh lệnh và trước lựa chọn. |
| 7 | Cao | D06 | Sandbox escape 40×15 giữ cảnh báo và mặc định từ chối nhưng mất lý do. Đặt lý do ngắn cạnh cảnh báo. |
| 8 | Cao | P01 | `/status` 40×15 cắt mất `OFF`. Tách mode và sandbox thành hai hàng. |
| 9 | Cao | O02 | Lỗi provider chỉ có mã `RATE_LIMIT`. Hiển thị chẩn đoán an toàn và bước phục hồi. |
| 10 | Cao | O03 | Backend exit mất UI và chỉ còn một đoạn văn dễ bị ngắt giữa từ. Giữ thông báo hai dòng và đường resume sẵn có. |
| 11 | Trung bình | D07 | CWD ngoài workspace nằm trong action dài. Ghim đường dẫn CWD ngay dưới lệnh. |
| 12 | Trung bình | S01 | Footer lượt chạy cắt `esc to interrupt` cạnh context meter. Ưu tiên chỉ dẫn đang dùng được. |
| 13 | Trung bình | S02 | `?` ở 40 cột làm ba cột dính nhau và mất phần cuối. Dùng bố cục xếp dọc với nhãn phím tách rõ. |
| 14 | Trung bình | T01 | `/context` 40×15 đẩy số liệu chính và legend khỏi frame. Đưa tổng và nhóm quan trọng lên trước. |
| 15 | Trung bình | O04 | Welcome sau khi bỏ qua đăng nhập gợi gửi prompt nhưng thiếu bước chọn tài khoản/model. Gắn phím hoặc lệnh hiện có vào trạng thái trống. |

## Rà soát theo màn hình

### Khởi động, prompt và trạng thái hệ thống

| ID | Frame | Người dùng cần | Vấn đề, mức độ và thay đổi đề xuất |
| --- | --- | --- | --- |
| O04 | [Welcome / first run](ux-audit/frames/welcome-40x15.txt) | Biết app sẵn sàng tới đâu và cách bắt đầu sau khi bỏ qua đăng nhập. | **Trung bình.** `No model selected · no accou…` bị cắt, trong khi composer gợi prompt ngay. Hiện `No account connected` với lệnh `/login` hoặc hành động chọn model phù hợp theo trạng thái. |
| O05 | [Onboarding · theme](ux-audit/frames/onboarding-theme-40x15.txt) | Chọn theme xem được và biết cách đổi sau. | **Trung bình.** Tiêu đề đầu và dòng `/theme` biến mất ở 40×15, danh sách và diff mẫu chiếm phần lớn chiều cao. Giữ tiêu đề `Choose a theme`, hàng chọn và `Enter select`; rút mẫu còn hai dòng. |
| O06 | [Onboarding · auth](ux-audit/frames/onboarding-auth-40x15.txt) | Chọn provider hoặc chủ động bỏ qua. | **Trung bình.** Hai nhãn Esc khác nhau, `Ctrl+A providers / accounts` chen trước lựa chọn và dòng custom provider bị cắt. Đưa phím xuống một footer, giữ `Skip for now` và nhãn `Custom provider` đủ chữ. |
| O07 | [Onboarding · security](ux-audit/frames/onboarding-security-40x15.txt) | Hiểu giới hạn an toàn, đọc xong và tiếp tục. | **Thấp.** Hai đoạn và các hàng trống dùng gần hết nửa trên khung. Dùng hai câu ngắn về kiểm tra thao tác và chỉ mở workspace tin cậy, giữ `Enter to continue` ở footer. |
| O01 | [Folder consent](ux-audit/frames/startup-gate-40x15.txt) | Xác nhận đúng thư mục, hiểu app có thể làm gì và phạm vi của consent. | **Cao.** Bản hẹp chỉ giữ lời khuyên tin cậy chung. Khôi phục phần đọc/sửa/chạy và thông tin quyền từng tool vẫn theo policy bằng hai dòng gọn. Giữ đường dẫn, mặc định `No, exit` và phím chọn. |
| S03 | [Empty prompt](ux-audit/frames/empty-prompt-40x15.txt) | Phân biệt gợi ý với draft, tìm cách nhập và hiểu mode hiện tại. | **Trung bình.** `❯ Explain this codebase` trông như draft thật trong frame không màu. Footer chỉ còn Tab và `?`, còn effort/context chia đôi điểm nhìn. Đánh dấu gợi ý bằng chữ, ưu tiên `?` và nhóm mode/context ở một vị trí ổn định. |
| S04 | [Autocomplete `/`](ux-audit/frames/autocomplete-slash-40x15.txt) | Quét tên lệnh và biết Tab hoàn tất, Enter chạy. | **Trung bình.** Cột mô tả rộng cố định làm cả hai mô tả quấn rồi cắt. Giới hạn tên và mô tả theo độ rộng đo bằng cell, với mô tả ngắn trên dòng kế của hàng đang chọn khi hẹp. |
| S05 | [Autocomplete `@`](ux-audit/frames/autocomplete-at-40x15.txt) | Chọn đúng đường dẫn và biết thao tác sẽ chèn tham chiếu. | **Thấp.** Dấu `+` trên mọi file gợi trạng thái thay đổi và footer thiếu phím di chuyển vốn hiện trong menu `/`. Dùng nhãn `Files` một lần, giữ đuôi đường dẫn, hiển thị `↑/↓ select · Enter insert`. |
| S01 | [Turn streaming](ux-audit/frames/turn-streaming-40x15.txt) | Biết Cosmew đang tạo trả lời, cách ngắt và Enter sẽ xếp hàng. | **Trung bình.** Động từ spinner có thể nghe như đang kết nối trong khi đã có chữ. Tip chiếm một dòng và `esc to interrupt` bị cắt cạnh context meter. Gắn nhãn theo activity đã có, giữ hành động ngắt nguyên chữ, nhường tip trước ở khung hẹp. |
| S02 | [Help qua `?`](ux-audit/frames/help-40x15.txt) | Tra phím theo tác vụ và quay lại soạn. | **Trung bình.** Các cột va nhau như `toctrl+z`, dòng cuối bị cắt, `esc esc to clear input` dễ che tác dụng rewind khi prompt rỗng. Dùng nhóm ngắn xếp dọc với khoảng cách tối thiểu một cell, thu gọn mô tả theo trạng thái. |
| O02 | [Provider failure](ux-audit/frames/provider-failure-40x15.txt) | Biết lượt thất bại vì gì và còn có thể làm gì. | **Cao.** `Request failed [RATE_LIMIT].` có mã nhưng thiếu bước phục hồi, và gợi ý prompt phía dưới lấy lại trọng tâm ngay. Giữ mã làm meta, dùng chẩn đoán an toàn `Rate limit reached` và gợi đợi trước khi gửi lại hoặc chọn tài khoản. |
| O03 | [Backend exited](ux-audit/frames/backend-exited-40x15.txt) | Phân biệt backend hỏng với lỗi request và biết cách mở lại. | **Cao.** Sau khi UI đóng, stderr tách giữa từ `unexpectedly` và `session` ở 40 cột. Tách câu ngắn `Cosmew backend exited.` khỏi hướng dẫn restart/resume. Hiện lệnh resume khi runtime còn ID hợp lệ, giữ nguyên exit code. |
| O08 | [Notice](ux-audit/frames/notice-40x15.txt) | Biết tác vụ nào báo lỗi và tra kết quả ở đâu. | **Trung bình.** `parser-check: Warning: Scheduled…` đặt ID trước ý chính, từ khoá tự do quyết định màu. Hiện `Warning · Scheduled check failed` trước, thêm ID và lối tới task/command thích hợp nếu có. |
| O09 | [Toast](ux-audit/frames/toast-40x15.txt) | Xác nhận phím Ctrl+B có tác dụng gì. | **Thấp.** Cùng thông báo xuất hiện trên transcript và dưới prompt; bản hẹp lặp bốn dòng. Rút thông báo, ưu tiên phản hồi ở vùng focus và tránh lặp câu khi cả hai vùng đang hiện. |
| O10 | [Ctrl+C xác nhận thoát](ux-audit/frames/exit-confirmation-40x15.txt) | Hiểu lần nhấn đầu đang chờ xác nhận thoát, thấy chính xác phím cần nhấn tiếp. | **Trung bình.** Lời xác nhận dùng chung khe với thông báo tác vụ và có thể nằm dưới nhiều gợi ý. Ưu tiên lời xác nhận trong khe footer riêng khi đang chờ nhấn lần hai, giữ nguyên cửa sổ thời gian và quy tắc khi prompt có draft. |

### Transcript và diff

| ID | Frame | Người dùng cần | Vấn đề, mức độ và thay đổi đề xuất |
| --- | --- | --- | --- |
| T02 | [Turn finished](ux-audit/frames/turn-finished-80x24.txt) | Thấy câu trả lời, tool đã chạy, file đã đổi và cách mở chi tiết. | **Trung bình.** `(click or ctrl+o to expand)` kéo dài hàng tool, còn bản 40×15 có thể mở đầu bằng phần cuối của hàng do scroll. Dùng nhóm `Read` / `Edited` có tệp và số thay đổi thẳng cột, đặt phím mở vào hint chung; giữ dấu `+`/`-` trong diff. |
| T03 | [Ctrl+O chi tiết](ux-audit/frames/transcript-detailed-40x15.txt) | Phân biệt chế độ chi tiết, xem args/kết quả, biết cách về composer. | **Trung bình.** Dòng `Showing detailed transcript` cắt ngay trước phím thoát rồi ghép `verbose`; mốc giờ và vùng tool dùng nhiều không gian. Ghim `Detailed transcript · Ctrl+O back`, giữ time/model làm meta và ưu tiên tệp, trạng thái, output. |
| T01 | [`/context`](ux-audit/frames/context-40x15.txt) | Hiểu lượng context đã dùng, dung lượng còn và dữ liệu nào là ước tính. | **Trung bình.** Grid cố định đẩy legend qua chiều rộng, viewport hẹp chỉ còn metadata MCP/agents/skills và dòng ghi chú. Dùng tóm tắt số trước, theo sau là nhóm gọn theo chiều dọc; ở rộng giữ grid, legend và số phần trăm đọc được khi không màu. |
| T04 | [Diff panel](ux-audit/frames/diff-120x40.txt) · [hẹp](ux-audit/frames/diff-40x15.txt) | Biết nguồn so sánh, tệp đang chọn, dấu thêm/xoá và phím chuyển focus. | **Trung bình.** `[ ask ]` và mã `M` thiếu nghĩa ngay cạnh tệp; phím focus và source nằm xa nhau. Ở 40×15, thông báo resize kết thúc ở `110`. Hiện `Diff needs 110 columns`; ở rộng nhóm base, tệp, số thay đổi và focus. Giữ ngưỡng 110 cột. |

### Tương tác và picker

| ID | Frame | Người dùng cần | Vấn đề, mức độ và thay đổi đề xuất |
| --- | --- | --- | --- |
| D05 | [Permission · Bash](ux-audit/frames/permission-bash-40x15.txt) | Đọc câu lệnh, biết sandbox và phân biệt các phạm vi duyệt. | **Cao.** `sandbox off` nằm sau các lựa chọn và hint Esc, trong khi `Yes` đứng một mình. Đưa `Sandbox off` vào body ngay dưới lệnh; dùng `Allow once`, `Allow for this session`, `Deny` trên đúng các mục đã có. |
| D02 | [Permission · edit](ux-audit/frames/permission-edit-40x15.txt) · [diff ở 80 cột](ux-audit/frames/permission-edit-80x24.txt) | Thấy sẽ sửa file nào, diff và hiệu lực của từng lựa chọn. | **Cao.** Hai lựa chọn dài lấy chỗ của toàn bộ diff. Ghim tệp, giữ một dòng thêm và một dòng xoá có số dòng, ghi rõ còn nội dung nếu preview bị cắt. Rút nhãn accept-edits kèm mô tả phạm vi và giữ số lựa chọn hiện có. |
| D01 | [Permission · web](ux-audit/frames/permission-web-40x15.txt) · [URL ở 80 cột](ux-audit/frames/permission-web-80x24.txt) | Xác minh URL/host thật và rule nào được lưu. | **Cao.** Khung hẹp chỉ để lại tiêu đề `Fetch` và rule, mất URL và lý do. Ghim host cùng đường dẫn, dành dòng riêng cho rule và cho thấy phạm vi/đích đã rút gọn. |
| D08 | [Permission · MCP](ux-audit/frames/permission-mcp-40x15.txt) | Xác minh server, tool và lý do gọi. | **Trung bình.** Tên wire `mcp__catalog__search` phải tự phân tích và lựa chọn session chỉ nói `this scope`. Hiện server và tool theo hai nhãn tường minh, giữ nguyên tên đầy đủ khi cần nhận diện và nhãn phạm vi duyệt. |
| D09 | [Permission · file ngoài workspace](ux-audit/frames/permission-outside-workspace-40x15.txt) | Nhận ra file nằm ngoài thư mục làm việc trước khi duyệt. | **Trung bình.** Có đường dẫn và lý do nhưng chữ `Outside` nằm trong câu giải thích sau tiêu đề chung `Read file`. Đưa `Outside working directories` lên cùng tiêu đề, giữ đường dẫn tuyệt đối và một dấu cảnh báo đọc được khi không màu. |
| D07 | [Permission · CWD ngoài workspace](ux-audit/frames/permission-outside-cwd-40x15.txt) | Đối chiếu lệnh, CWD hiệu lực và giới hạn cấp quyền. | **Trung bình.** `exec_command (outside the working directories)` quấn hai dòng, CWD lẫn trong lý do. Tách nhãn `Outside working directories` và `Working directory` khỏi command, dùng hàng riêng khi hẹp. |
| D06 | [Permission · sandbox escape](ux-audit/frames/permission-sandbox-escape-40x15.txt) · [rộng hơn](ux-audit/frames/permission-sandbox-escape-80x24.txt) | Thấy đây là lệnh ngoài sandbox và vì sao cần thoát, rồi quyết định. | **Cao.** `NO SANDBOX` và con trỏ mặc định `No` còn nguyên, justification bị lược. Dùng cảnh báo chữ đậm, kề lệnh và lý do ngắn; giữ mặc định từ chối, giới hạn phạm vi và các quyết định SDK đã đưa. |
| D03 | [Question](ux-audit/frames/question-40x15.txt) · [câu hỏi ở 80 cột](ux-audit/frames/question-80x24.txt) | Đọc câu hỏi hiện tại, biết tab đã trả lời và phân biệt chọn với gửi. | **Cao.** 40×15 mất câu hỏi nhưng giữ các đáp án. Dấu check cạnh `Submit` có thể bị đọc thành đã gửi. Ghim câu hỏi và tab hiện tại, cho mô tả đáp án dùng phần còn lại và dùng nhãn chữ cho tiến độ/gửi. |
| D04 | [Plan approval](ux-audit/frames/plan-approval-40x15.txt) | Đọc bước thực hiện, biết lựa chọn nào đổi chế độ, tìm sửa plan và phân biệt duyệt với góp ý. | **Cao.** Ba đường kẻ, dòng artifact và key hint chiếm chỗ; chỉ tiêu đề plan lọt vào body. Dành ít nhất một dòng bước và chỉ báo còn nội dung, giữ `PgUp/PgDn`, gom nhãn editor/artifact. |
| D10 | [`/model`](ux-audit/frames/model-40x15.txt) | Biết model đang hoạt động, account, effort và phạm vi áp dụng lựa chọn. | **Trung bình.** Ba dòng phím đứng trước hàng model, còn `s session only` gãy đôi. Đặt model hiện tại, effort và phạm vi cạnh nhau, tách `s session only` nguyên cụm khỏi các phím phụ. |
| D11 | [`/theme`](ux-audit/frames/theme-40x15.txt) | Phân biệt preview với theme đã lưu, chọn theme và biết khả năng màu. | **Trung bình.** Hẹp chỉ thấy một theme giữa hai bộ đếm, `Code colors` và khả năng terminal nằm ngoài frame, hint chỉ còn tên phím. Giữ ít nhất hai hàng chọn khi còn chỗ, ưu tiên `Enter select · Esc cancel` và thông tin màu trước mẫu. |
| D12 | [Rewind · Esc Esc](ux-audit/frames/rewind-40x15.txt) | Chọn checkpoint theo prompt và tệp, biết `(current)` có nghĩa gì và Enter mở bước nào. | **Trung bình.** Dòng hiện tại giống checkpoint có thể khôi phục, footer chỉ nói `continue`. Gắn `Current state` và trạng thái khôi phục rõ, mô tả `Enter review restore options` trên đúng bước. |

### Panels và managers

| ID | Frame | Người dùng cần | Vấn đề, mức độ và thay đổi đề xuất |
| --- | --- | --- | --- |
| P02 | [`/config`](ux-audit/frames/config-40x15.txt) | Biết tab hiện tại, giá trị và phạm vi chỉnh. | **Trung bình.** 40×15 chỉ thấy tên các toggle, không thấy `ON/OFF`; scope quấn thành dòng riêng cuối footer. Giữ state ngắn sát tên, đặt scope làm meta dưới header, giữ cuộn tab bằng phím cũ. |
| P03 | [`/permissions`](ux-audit/frames/permissions-40x15.txt) | Thấy tab rule đang hoạt động, rule rỗng hoặc có nội dung, thao tác sẽ thêm hay xoá. | **Trung bình.** Tab kéo hai dòng, hint chung nói Enter xoá khi lựa chọn là `Add a new rule…`. Đặt nhãn tab đang chọn có dấu chữ và đổi mô tả Enter theo hàng đang focus. |
| P04 | [`/mcp`](ux-audit/frames/mcp-40x15.txt) | Nhận diện server cần đăng nhập và tìm thao tác tiếp. | **Trung bình.** Bộ đếm, danh sách thao tác và hai nhóm phím chiếm gần toàn bộ 15 hàng. Gom `1 server · 1 needs sign-in`, dùng dấu + chữ cho tình trạng và hiện hint Enter theo đối tượng hiện tại. |
| P05 | [`/agents`](ux-audit/frames/agents-40x15.txt) | Phân biệt loại agent với trạng thái của từng phiên con để chọn đúng đối tượng. | **Trung bình.** `Refresh` được đặt trước dữ liệu, loại và phiên con chung danh sách và mô tả bị cắt. Dùng nhóm `Types` và `Child runs` trong cùng thứ tự điều hướng, tách trạng thái chữ khỏi mô tả. |
| P06 | [`/tasks`](ux-audit/frames/tasks-40x15.txt) | Quét trạng thái rồi mở output hoặc dừng task còn chạy. | **Trung bình.** Hint `x stop` vẫn hiện trên task đã `done`, mô tả và ID cạnh tranh cùng hàng. Ưu tiên tên và state, dùng ID làm meta, chỉ hiện lời dừng như thao tác khả dụng khi hàng chọn đang chạy. |
| P07 | [Background task output](ux-audit/frames/background-task-40x15.txt) | Đọc output, hiểu exit code và biết đang theo dõi cuối log hay xem đoạn cũ. | **Thấp.** `done` lặp ở title và meta, `end follow` có thể đọc thành dừng follow. Dùng title cho tên task, meta `Done · Exit 0` và hint `End follow latest`. |
| P08 | [`/resume`](ux-audit/frames/resume-40x15.txt) · [rộng hơn](ux-audit/frames/resume-80x24.txt) | Tìm đúng session và phân biệt tiếp tục với tạo mới. | **Trung bình.** Khung hẹp giấu search và mọi metadata của hàng; tên giống nhau sẽ khó chọn. Dành marker lọc ngắn, giữ một meta phân biệt cho hàng đang focus như model hoặc preview. |
| P09 | [`/memory`](ux-audit/frames/memory-40x15.txt) · [rộng hơn](ux-audit/frames/memory-80x24.txt) | Nhận ra từng mục, loại và cách xem mục hay mở thư mục. | **Thấp.** Ở hẹp chỉ còn tên; metadata lượt dùng ở rộng đang lẫn tiếng Việt. Giữ type ngắn cho hàng chọn, dùng `used 2 times` hoặc `unused` trên UI tiếng Anh, tách mục mở thư mục khỏi tên bộ nhớ bằng khoảng cách và ngữ nghĩa. |
| P10 | [`/skills`](ux-audit/frames/skills-40x15.txt) | Biết nguồn, trạng thái visibility và thời điểm lưu. | **Trung bình.** `[on]` thiếu nghĩa với các mức khác, search bị ẩn và `Esc save` dễ bị đọc như thoát không lưu theo thói quen. Dùng nhãn visibility rõ, giữ đầu mối lọc khi hẹp và ghi `Esc save and close`. |
| P11 | [`/usage`](ux-audit/frames/usage-40x15.txt) | Phân biệt chưa có lượt dùng với provider không báo quota. | **Trung bình.** `Quota not r…` cắt mất lý do, ba hàng phím dài hơn nội dung. Ghim `No session usage yet` và `Quota not reported` thành hai hàng có nhãn, chỉ hiện hint quota liên quan. |
| P01 | [`/status`](ux-audit/frames/status-40x15.txt) · [rộng hơn](ux-audit/frames/status-80x24.txt) | Xác minh model/provider, permission mode, sandbox và workspace trước khi thao tác. | **Cao.** Cột label rộng và giới hạn chiều cao khiến `default · sandbox` mất `OFF`. Tách `Permissions: default` và `Sandbox: OFF`, ưu tiên hai dòng cạnh workspace và dùng nhãn chữ cho trạng thái. |

## Đối chiếu quy ước

- Claude Code 2.1.328, macOS, PTY sạch chụp 2026-11-19. Giữ mô hình alternate screen, transcript cuộn và composer ghim dưới, hộp thoại thay composer, lựa chọn quyền đánh số và `Ctrl+O` mở chi tiết. Frame edit, question, plan, rewind và Ctrl+C cho thấy thông tin nên nằm sát quyết định. Mọi thay đổi trình bày phải giữ thứ tự, mặc định, phạm vi cấp quyền, hành vi phím và nguồn chính sách theo ADR 0061/0066. [Spec và bộ frame tham chiếu](spec.md) · [Edit](reference/live-120x36/L02-edit-permission.txt) · [Question](reference/live-120x36/L03-question-dialog.txt) · [Plan](reference/live-120x36/L12-plan-approval.txt) · [ADR 0061](../../adr/0061-claude-code-permissions-and-sandbox.md) · [ADR 0066](../../adr/0066-claude-code-fullscreen-layout.md)
- Tài liệu OpenCode đọc ngày 2026-11-29 mô tả `/` để lọc lệnh, `@` để lọc tệp, panel model, session và command palette theo ngữ cảnh. Có thể dùng cách gom phím theo tác vụ và chuẩn hoá tên/hành động giữa các picker. Cosmew giữ `Ctrl+O` cho transcript, `/model`, `/resume` và `Esc Esc` theo các binding hiện tại. Revision của trang docs không công bố, giao diện và hành vi live của OpenCode ở 40×15 **Needs verification**. [OpenCode TUI](https://opencode.ai/docs/cli/tui/)

## Hệ thiết kế đề xuất

`design.ts` là module nội bộ với token và kiểu props. Các màn hình hiện tại tiếp tục dùng thành phần hiện hữu trong U1. [Mã nguồn](../../../apps/tui/src/solid/ui/design.ts)

| Nhóm | Quy ước |
| --- | --- |
| Khoảng cách theo cell | `none=0` giữa các hàng ngắn, `inset=1` cho lề ngang, `section=2` cho khoảng tách nhóm khi đủ hàng, `column=4` cho cột rộng. Ở 40×15 dùng lề một cell, bỏ hàng trắng trước khi cắt nội dung. |
| Vai trò chữ | `title` và `subtitle` dùng `foreground`, đậm. Subtitle đặt sau tiêu đề với ngữ cảnh ngắn. `body` dùng `foreground`; `hint` và `meta` dùng `foregroundMuted`; `code` dùng `syntaxString` cho đoạn mã ngắn, và dùng tô cú pháp hiện có khi bật. Hint mô tả hành động, meta mô tả trạng thái hay nguồn. |
| Vai trò trạng thái | `success`, `warning`, `error`, `info`, `accent` ánh xạ token trùng tên. `muted` dùng `foregroundMuted`. Phân giải qua ThemeEngine để tôn trọng theme sáng/tối, `NO_COLOR`, 16/256/truecolor và nền terminal. Nhãn chữ đi cùng dấu ở trạng thái ảnh hưởng quyết định, gồm `Done`, `Warning`, `Error`, `NO SANDBOX` và trạng thái lựa chọn. |
| Glyph | Bullet `•` / `*`, con trỏ `❯` / `>`, check `✓` / `[x]`, unchecked `☐` / `[ ]`, mũi tên `↑ ↓ ← →` / `^ v < >`. Đo chiều rộng cell của biến thể trước khi căn cột. Chế độ glyph độc lập với màu. Dấu diff `+` và `-` giữ nguyên. |
| `SectionHeader` | Nhận `title`, `subtitle?`, `status?` có role và nhãn. Ghim title, giữ status chữ cho trạng thái nhạy cảm. Khi thiếu cột, xuống dòng ở ranh giới cụm, nhường subtitle nếu nó trùng body. |
| `KeyHint` | Nhận `keys`, `label`, `essential?`. Lấy nhãn từ keymap, giữ cụm phím/hành động liền nhau. Phím xác nhận, quay lại hoặc huỷ đang khả dụng được ưu tiên. Kiểu mới có thể dùng để mở rộng `KeyHint` hiện hành. |
| `DialogFrame` | `header → body → options → footer`. Ghim tiêu đề, đích và cảnh báo có ảnh hưởng quyết định. Tiếp theo giữ các lựa chọn (số, thứ tự, dấu focus, mặc định) và footer thiết yếu. Cấp phần hàng còn lại cho preview/danh sách có windowing. Chỉ báo phần bị cắt và dùng phím cuộn hiện có. Giữ đường phân cách kiểu modal/panel theo ADR 0066, lấy kích thước từ terminal context hiện có. |

Mẫu nhỏ cho cảnh báo dùng chữ và dấu, vẫn đủ nghĩa khi màu tắt. Các dòng bên dưới làm mẫu về bố cục, bộ lựa chọn lấy theo từng yêu cầu SDK.

```text
Bash command
! NO SANDBOX · Full user permissions
bun test apps/tui
Reason: Host diagnostic
  1. Allow once
  2. Allow for this session
> 3. Deny
Enter select · Esc cancel
```

Tính layout theo thay đổi kích thước, dữ liệu hoặc focus. Đo/cắt chuỗi theo cell bằng helper hiện có, không chạy lại theo từng frame. Resolve token qua context hiện tại. Reduce motion giữ tín hiệu chữ trong khi bỏ chuyển động, dùng nhịp cập nhật hiện có. Với palette 16 màu và NO_COLOR, kiểm tra focus, quyền và lỗi vẫn hiểu được nhờ dấu + chữ. Kiểm màu trên nền chính, panel và composer bằng test màu hiện có. [Spec màu](spec.md#9-bảng-màu-sáng-và-tối) · [Test màu](../../../apps/tui/src/solid/testing/semantic-colors.test.tsx)

## Kế hoạch triển khai U2–U5

Bốn batch dưới đây chỉ đụng presentation. Mỗi batch cập nhật các frame liệt kê ở cả ba kích thước. Khi shell chrome đổi, rà lại các frame có composer hoặc footer chung. Chỉ cập nhật baseline sau khi kiểm diff text. Giữ toàn bộ command, alias, binding, focus, cách huỷ, semantics quyền theo ADR 0061/0066, và đường dispatch hiện tại. TUI dùng tiếng Anh. Không thêm dependency.

| Batch | Thay đổi và file bị ảnh hưởng | Test và frame phải rà lại |
| --- | --- | --- |
| **U2 · Shell chrome** | Ưu tiên composer và các phím thực sự có thể dùng. Gộp mode/context/effort theo breakpoint, phân biệt gợi ý với draft. Spinner ưu tiên trạng thái đã biết, giảm tip khi thiếu hàng. Làm menu `/`, `@` dễ quét và `?` thành nhóm hẹp. File dưới `src/solid/` gồm `shell.tsx`, `features/composer/index.tsx`, `features/composer/use-composer.ts`, `features/status/index.tsx`, `features/autocomplete/index.tsx`, `ui/spinner.tsx`, `ui/key-hint.tsx`. Dùng helper ở `src/core/features/status/logic.ts` và `src/core/ui/spinner-logic.ts`. | `testing/fullscreen.test.tsx`, `testing/keys.test.tsx`, `features/composer/reference-frames.test.tsx`, `features/autocomplete/autocomplete.test.tsx`, `features/status/footer.test.tsx`, `testing/mascot-golden.test.tsx`. Frame `empty-prompt`, `autocomplete-*`, `turn-streaming`, `help` và composer/footer dùng chung. |
| **U3 · Transcript và diff** | Làm nhóm tool và diff đọc theo trạng thái/tệp, rút footer Ctrl+O, đưa số liệu context lên đầu khi hẹp, gom nguồn và focus diff. Giữ khung transcript/scroll anchor, các cache, đường native tail và ngưỡng diff. File `features/transcript/{index,viewport,detailed-footer}.tsx`, `features/diff/index.tsx`, `features/usage/index.tsx` và khi cần các helper trình bày trong `src/core/features/transcript/`. | `testing/frame-diff.test.tsx`, `testing/native-tail-publish.test.tsx`, `testing/transcript-performance.test.tsx`, `testing/scroll-output.test.tsx`, `features/diff/shell.test.tsx`, `features/usage/usage.test.tsx`. Frame `turn-streaming`, `turn-finished`, `transcript-detailed`, `context`, `diff`. |
| **U4 · Dialog, picker, panel và manager** | Làm `DialogFrame`/`SectionHeader` trên `LiveDialog` và picker hiện có. Ghim đích/cảnh báo/câu hỏi/plan trong hộp quyết định. Làm model/theme/rewind dùng chung anatomy. Giữ giá trị cài đặt, scope và trạng thái manager khi hẹp. File `ui/{dialog-layout,panel,picker-dialog,list-picker,option-list,panel-tabs,key-hint}.tsx`, `features/{picker,permissions,question,plan-approval,models,themes,panels,settings,mcp-manager,agents,background-tasks,sessions,memory,skills}/`. | `features/{permissions/permissions,question/question,plan-approval/plan-approval,picker/shell-dialogs,picker/remote-features,settings/settings,mcp-manager/manager}.test.tsx`, `testing/{plan-editor,background-tasks,composition-golden,semantic-colors}.test.tsx` và các snapshot picker/manager hiện có. Frame `permission-*`, `question`, `plan-approval`, `model`, `theme`, `rewind`, `config`, `permissions`, `mcp`, `agents`, `tasks`, `background-task`, `resume`, `memory`, `skills`, `usage`, `status`. |
| **U5 · Onboarding, lỗi và thông báo** | Ghim label bước và hành động tiếp theo, tóm tắt trust đủ phạm vi, làm empty state và lỗi provider có bước phục hồi, rút stderr khi backend thoát và ưu tiên xác nhận Ctrl+C. File `features/{welcome,onboarding,startup-gate,connect}/`, `features/composer/use-composer.ts`, `ui/notices.tsx`, `features/transcript/index.tsx`, `shell.tsx`, `runtime.tsx`. | `features/onboarding/onboarding.test.tsx`, `features/composer/keys.test.tsx`, `testing/integration.test.tsx`, `testing/task-notifications.test.tsx`, `runtime.test.ts`, `features/picker/remote-features.test.tsx`, `tests/end-to-end/{backend-process,tui-native-synthetic-pty}.test.ts` trên host. Frame `welcome`, `onboarding-*`, `startup-gate`, `provider-failure`, `backend-exited`, `notice`, `toast`, `exit-confirmation`. |

Kiểm lại ở mỗi batch với `bun run typecheck`, `bun run format`, `bun run lint`, `bun test apps`, frame-diff và native-tail. Khi thay đổi đường render, chạy benchmark host trước/sau bằng `bun .superpowers/profile/bench.ts cosmew|opencode` theo quy tắc repo, cùng PTY 120×40 và provider fixture. U1 thử lệnh benchmark Cosmew trước và sau trong sandbox, cả hai dừng ở khởi tạo loopback `Bun.serve` với `EADDRINUSE`. Đối chiếu số đo host **Needs verification**. [ADR 0131](../../adr/0131-demand-driven-streaming-renderer.md) · [Lịch sử benchmark](native-renderer.md)

Trong U4 xử lý D01–D06 trước picker/manager. Các test cần giữ đúng URL, diff, câu hỏi, ít nhất một dòng kế hoạch, nhãn sandbox và lý do ngay trong frame 40×15. Chạy cùng fixture với `NO_COLOR` và test token màu hiện có, đồng thời tiếp tục kiểm số/thứ tự lựa chọn, mặc định từ chối khi thoát sandbox và huỷ qua Esc. Trong U5 làm O01–O03 trước các notice và thay đổi copy. Kiểm trust vẫn mặc định thoát, draft còn nguyên khi xác minh tài khoản trước lượt thất bại, và runtime giữ exit code hiện có sau khi khôi phục terminal.
