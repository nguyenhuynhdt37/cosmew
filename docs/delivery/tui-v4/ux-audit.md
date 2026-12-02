# Rà soát UX và hệ thiết kế TUI · U1

## Bằng chứng

Baseline là Solid + OpenTUI trên nhánh `dev`, revision `56eb35c`, chụp ngày 2026-11-29. [Thư mục frame](ux-audit/frames/u1/) có 42 trạng thái ở mỗi kích thước 40×15, 80×24 và 120×40. Harness dùng renderer cell-buffer thật, `SolidShell`, SDK và phím thật qua mock terminal input. Dữ liệu tài khoản, filesystem, phản hồi provider, kết quả tool và task đến từ fixture. Những frame duyệt quyền hiển thị các yêu cầu SDK đã được dựng theo payload của sản phẩm. Bằng chứng chính sách vẫn thuộc về test của ToolDispatcher và SDK. Khi backend thoát, runtime khôi phục terminal rồi ghi stderr. Harness phát sự kiện thoát qua remote client, kiểm tra shell đã đóng và để bộ giả lập terminal xuống dòng thông báo stderr thật. [ADR 0129](../../adr/0129-solid-opentui-split-process.md) · [Harness](../../../apps/tui/src/solid/testing/ux-audit.test.ts)

```sh
UPDATE_UX_AUDIT=1 bun test apps/tui/src/solid/testing/ux-audit.test.ts
bun test apps/tui/src/solid/testing/ux-audit.test.ts
```

Hai lệnh hiện ghi và kiểm bộ frame U3 trong `frames/u3/`. Frame giữ thứ tự dòng và khoảng trắng bên trong terminal, bỏ khoảng trắng cuối dòng và các dòng trống cuối. Harness dùng `NO_COLOR`, Reduce motion, nhãn trình soạn plan cố định `vi` và đồng hồ fixture cho lượt chat. Giờ hiển thị trong transcript được chuẩn hoá để giữ cột của model và có cùng baseline ở các múi giờ. Dấu, nhãn, khoảng cách và cắt dòng trong frame là bằng chứng thị giác. Màu, độ tương phản thật, terminal ngoài macOS và provider đã xác thực cần phép thử riêng.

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
| O04 | [Welcome / first run](ux-audit/frames/u1/welcome-40x15.txt) | Biết app sẵn sàng tới đâu và cách bắt đầu sau khi bỏ qua đăng nhập. | **Trung bình.** `No model selected · no accou…` bị cắt, trong khi composer gợi prompt ngay. Hiện `No account connected` với lệnh `/login` hoặc hành động chọn model phù hợp theo trạng thái. |
| O05 | [Onboarding · theme](ux-audit/frames/u1/onboarding-theme-40x15.txt) | Chọn theme xem được và biết cách đổi sau. | **Trung bình.** Tiêu đề đầu và dòng `/theme` biến mất ở 40×15, danh sách và diff mẫu chiếm phần lớn chiều cao. Giữ tiêu đề `Choose a theme`, hàng chọn và `Enter select`; rút mẫu còn hai dòng. |
| O06 | [Onboarding · auth](ux-audit/frames/u1/onboarding-auth-40x15.txt) | Chọn provider hoặc chủ động bỏ qua. | **Trung bình.** Hai nhãn Esc khác nhau, `Ctrl+A providers / accounts` chen trước lựa chọn và dòng custom provider bị cắt. Đưa phím xuống một footer, giữ `Skip for now` và nhãn `Custom provider` đủ chữ. |
| O07 | [Onboarding · security](ux-audit/frames/u1/onboarding-security-40x15.txt) | Hiểu giới hạn an toàn, đọc xong và tiếp tục. | **Thấp.** Hai đoạn và các hàng trống dùng gần hết nửa trên khung. Dùng hai câu ngắn về kiểm tra thao tác và chỉ mở workspace tin cậy, giữ `Enter to continue` ở footer. |
| O01 | [Folder consent](ux-audit/frames/u1/startup-gate-40x15.txt) | Xác nhận đúng thư mục, hiểu app có thể làm gì và phạm vi của consent. | **Cao.** Bản hẹp chỉ giữ lời khuyên tin cậy chung. Khôi phục phần đọc/sửa/chạy và thông tin quyền từng tool vẫn theo policy bằng hai dòng gọn. Giữ đường dẫn, mặc định `No, exit` và phím chọn. |
| S03 | [Empty prompt](ux-audit/frames/u1/empty-prompt-40x15.txt) | Phân biệt gợi ý với draft, tìm cách nhập và hiểu mode hiện tại. | **Trung bình.** `❯ Explain this codebase` trông như draft thật trong frame không màu. Footer chỉ còn Tab và `?`, còn effort/context chia đôi điểm nhìn. Đánh dấu gợi ý bằng chữ, ưu tiên `?` và nhóm mode/context ở một vị trí ổn định. |
| S04 | [Autocomplete `/`](ux-audit/frames/u1/autocomplete-slash-40x15.txt) | Quét tên lệnh và biết Tab hoàn tất, Enter chạy. | **Trung bình.** Cột mô tả rộng cố định làm cả hai mô tả quấn rồi cắt. Giới hạn tên và mô tả theo độ rộng đo bằng cell, với mô tả ngắn trên dòng kế của hàng đang chọn khi hẹp. |
| S05 | [Autocomplete `@`](ux-audit/frames/u1/autocomplete-at-40x15.txt) | Chọn đúng đường dẫn và biết thao tác sẽ chèn tham chiếu. | **Thấp.** Dấu `+` trên mọi file gợi trạng thái thay đổi và footer thiếu phím di chuyển vốn hiện trong menu `/`. Dùng nhãn `Files` một lần, giữ đuôi đường dẫn, hiển thị `↑/↓ select · Enter insert`. |
| S01 | [Turn streaming](ux-audit/frames/u1/turn-streaming-40x15.txt) | Biết Cosmew đang tạo trả lời, cách ngắt và Enter sẽ xếp hàng. | **Trung bình.** Động từ spinner có thể nghe như đang kết nối trong khi đã có chữ. Tip chiếm một dòng và `esc to interrupt` bị cắt cạnh context meter. Gắn nhãn theo activity đã có, giữ hành động ngắt nguyên chữ, nhường tip trước ở khung hẹp. |
| S02 | [Help qua `?`](ux-audit/frames/u1/help-40x15.txt) | Tra phím theo tác vụ và quay lại soạn. | **Trung bình.** Các cột va nhau như `toctrl+z`, dòng cuối bị cắt, `esc esc to clear input` dễ che tác dụng rewind khi prompt rỗng. Dùng nhóm ngắn xếp dọc với khoảng cách tối thiểu một cell, thu gọn mô tả theo trạng thái. |
| O02 | [Provider failure](ux-audit/frames/u1/provider-failure-40x15.txt) | Biết lượt thất bại vì gì và còn có thể làm gì. | **Cao.** `Request failed [RATE_LIMIT].` có mã nhưng thiếu bước phục hồi, và gợi ý prompt phía dưới lấy lại trọng tâm ngay. Giữ mã làm meta, dùng chẩn đoán an toàn `Rate limit reached` và gợi đợi trước khi gửi lại hoặc chọn tài khoản. |
| O03 | [Backend exited](ux-audit/frames/u1/backend-exited-40x15.txt) | Phân biệt backend hỏng với lỗi request và biết cách mở lại. | **Cao.** Sau khi UI đóng, stderr tách giữa từ `unexpectedly` và `session` ở 40 cột. Tách câu ngắn `Cosmew backend exited.` khỏi hướng dẫn restart/resume. Hiện lệnh resume khi runtime còn ID hợp lệ, giữ nguyên exit code. |
| O08 | [Notice](ux-audit/frames/u1/notice-40x15.txt) | Biết tác vụ nào báo lỗi và tra kết quả ở đâu. | **Trung bình.** `parser-check: Warning: Scheduled…` đặt ID trước ý chính, từ khoá tự do quyết định màu. Hiện `Warning · Scheduled check failed` trước, thêm ID và lối tới task/command thích hợp nếu có. |
| O09 | [Toast](ux-audit/frames/u1/toast-40x15.txt) | Xác nhận phím Ctrl+B có tác dụng gì. | **Thấp.** Cùng thông báo xuất hiện trên transcript và dưới prompt; bản hẹp lặp bốn dòng. Rút thông báo, ưu tiên phản hồi ở vùng focus và tránh lặp câu khi cả hai vùng đang hiện. |
| O10 | [Ctrl+C xác nhận thoát](ux-audit/frames/u1/exit-confirmation-40x15.txt) | Hiểu lần nhấn đầu đang chờ xác nhận thoát, thấy chính xác phím cần nhấn tiếp. | **Trung bình.** Lời xác nhận dùng chung khe với thông báo tác vụ và có thể nằm dưới nhiều gợi ý. Ưu tiên lời xác nhận trong khe footer riêng khi đang chờ nhấn lần hai, giữ nguyên cửa sổ thời gian và quy tắc khi prompt có draft. |

### Transcript và diff

| ID | Frame | Người dùng cần | Vấn đề, mức độ và thay đổi đề xuất |
| --- | --- | --- | --- |
| T02 | [Turn finished](ux-audit/frames/u1/turn-finished-80x24.txt) | Thấy câu trả lời, tool đã chạy, file đã đổi và cách mở chi tiết. | **Trung bình.** `(click or ctrl+o to expand)` kéo dài hàng tool, còn bản 40×15 có thể mở đầu bằng phần cuối của hàng do scroll. Dùng nhóm `Read` / `Edited` có tệp và số thay đổi thẳng cột, đặt phím mở vào hint chung; giữ dấu `+`/`-` trong diff. |
| T03 | [Ctrl+O chi tiết](ux-audit/frames/u1/transcript-detailed-40x15.txt) | Phân biệt chế độ chi tiết, xem args/kết quả, biết cách về composer. | **Trung bình.** Dòng `Showing detailed transcript` cắt ngay trước phím thoát rồi ghép `verbose`; mốc giờ và vùng tool dùng nhiều không gian. Ghim `Detailed transcript · Ctrl+O back`, giữ time/model làm meta và ưu tiên tệp, trạng thái, output. |
| T01 | [`/context`](ux-audit/frames/u1/context-40x15.txt) | Hiểu lượng context đã dùng, dung lượng còn và dữ liệu nào là ước tính. | **Trung bình.** Grid cố định đẩy legend qua chiều rộng, viewport hẹp chỉ còn metadata MCP/agents/skills và dòng ghi chú. Dùng tóm tắt số trước, theo sau là nhóm gọn theo chiều dọc; ở rộng giữ grid, legend và số phần trăm đọc được khi không màu. |
| T04 | [Diff panel](ux-audit/frames/u1/diff-120x40.txt) · [hẹp](ux-audit/frames/u1/diff-40x15.txt) | Biết nguồn so sánh, tệp đang chọn, dấu thêm/xoá và phím chuyển focus. | **Trung bình.** `[ ask ]` và mã `M` thiếu nghĩa ngay cạnh tệp; phím focus và source nằm xa nhau. Ở 40×15, thông báo resize kết thúc ở `110`. Hiện `Diff needs 110 columns`; ở rộng nhóm base, tệp, số thay đổi và focus. Giữ ngưỡng 110 cột. |

### Tương tác và picker

| ID | Frame | Người dùng cần | Vấn đề, mức độ và thay đổi đề xuất |
| --- | --- | --- | --- |
| D05 | [Permission · Bash](ux-audit/frames/u1/permission-bash-40x15.txt) | Đọc câu lệnh, biết sandbox và phân biệt các phạm vi duyệt. | **Cao.** `sandbox off` nằm sau các lựa chọn và hint Esc, trong khi `Yes` đứng một mình. Đưa `Sandbox off` vào body ngay dưới lệnh; dùng `Allow once`, `Allow for this session`, `Deny` trên đúng các mục đã có. |
| D02 | [Permission · edit](ux-audit/frames/u1/permission-edit-40x15.txt) · [diff ở 80 cột](ux-audit/frames/u1/permission-edit-80x24.txt) | Thấy sẽ sửa file nào, diff và hiệu lực của từng lựa chọn. | **Cao.** Hai lựa chọn dài lấy chỗ của toàn bộ diff. Ghim tệp, giữ một dòng thêm và một dòng xoá có số dòng, ghi rõ còn nội dung nếu preview bị cắt. Rút nhãn accept-edits kèm mô tả phạm vi và giữ số lựa chọn hiện có. |
| D01 | [Permission · web](ux-audit/frames/u1/permission-web-40x15.txt) · [URL ở 80 cột](ux-audit/frames/u1/permission-web-80x24.txt) | Xác minh URL/host thật và rule nào được lưu. | **Cao.** Khung hẹp chỉ để lại tiêu đề `Fetch` và rule, mất URL và lý do. Ghim host cùng đường dẫn, dành dòng riêng cho rule và cho thấy phạm vi/đích đã rút gọn. |
| D08 | [Permission · MCP](ux-audit/frames/u1/permission-mcp-40x15.txt) | Xác minh server, tool và lý do gọi. | **Trung bình.** Tên wire `mcp__catalog__search` phải tự phân tích và lựa chọn session chỉ nói `this scope`. Hiện server và tool theo hai nhãn tường minh, giữ nguyên tên đầy đủ khi cần nhận diện và nhãn phạm vi duyệt. |
| D09 | [Permission · file ngoài workspace](ux-audit/frames/u1/permission-outside-workspace-40x15.txt) | Nhận ra file nằm ngoài thư mục làm việc trước khi duyệt. | **Trung bình.** Có đường dẫn và lý do nhưng chữ `Outside` nằm trong câu giải thích sau tiêu đề chung `Read file`. Đưa `Outside working directories` lên cùng tiêu đề, giữ đường dẫn tuyệt đối và một dấu cảnh báo đọc được khi không màu. |
| D07 | [Permission · CWD ngoài workspace](ux-audit/frames/u1/permission-outside-cwd-40x15.txt) | Đối chiếu lệnh, CWD hiệu lực và giới hạn cấp quyền. | **Trung bình.** `exec_command (outside the working directories)` quấn hai dòng, CWD lẫn trong lý do. Tách nhãn `Outside working directories` và `Working directory` khỏi command, dùng hàng riêng khi hẹp. |
| D06 | [Permission · sandbox escape](ux-audit/frames/u1/permission-sandbox-escape-40x15.txt) · [rộng hơn](ux-audit/frames/u1/permission-sandbox-escape-80x24.txt) | Thấy đây là lệnh ngoài sandbox và vì sao cần thoát, rồi quyết định. | **Cao.** `NO SANDBOX` và con trỏ mặc định `No` còn nguyên, justification bị lược. Dùng cảnh báo chữ đậm, kề lệnh và lý do ngắn; giữ mặc định từ chối, giới hạn phạm vi và các quyết định SDK đã đưa. |
| D03 | [Question](ux-audit/frames/u1/question-40x15.txt) · [câu hỏi ở 80 cột](ux-audit/frames/u1/question-80x24.txt) | Đọc câu hỏi hiện tại, biết tab đã trả lời và phân biệt chọn với gửi. | **Cao.** 40×15 mất câu hỏi nhưng giữ các đáp án. Dấu check cạnh `Submit` có thể bị đọc thành đã gửi. Ghim câu hỏi và tab hiện tại, cho mô tả đáp án dùng phần còn lại và dùng nhãn chữ cho tiến độ/gửi. |
| D04 | [Plan approval](ux-audit/frames/u1/plan-approval-40x15.txt) | Đọc bước thực hiện, biết lựa chọn nào đổi chế độ, tìm sửa plan và phân biệt duyệt với góp ý. | **Cao.** Ba đường kẻ, dòng artifact và key hint chiếm chỗ; chỉ tiêu đề plan lọt vào body. Dành ít nhất một dòng bước và chỉ báo còn nội dung, giữ `PgUp/PgDn`, gom nhãn editor/artifact. |
| D10 | [`/model`](ux-audit/frames/u1/model-40x15.txt) | Biết model đang hoạt động, account, effort và phạm vi áp dụng lựa chọn. | **Trung bình.** Ba dòng phím đứng trước hàng model, còn `s session only` gãy đôi. Đặt model hiện tại, effort và phạm vi cạnh nhau, tách `s session only` nguyên cụm khỏi các phím phụ. |
| D11 | [`/theme`](ux-audit/frames/u1/theme-40x15.txt) | Phân biệt preview với theme đã lưu, chọn theme và biết khả năng màu. | **Trung bình.** Hẹp chỉ thấy một theme giữa hai bộ đếm, `Code colors` và khả năng terminal nằm ngoài frame, hint chỉ còn tên phím. Giữ ít nhất hai hàng chọn khi còn chỗ, ưu tiên `Enter select · Esc cancel` và thông tin màu trước mẫu. |
| D12 | [Rewind · Esc Esc](ux-audit/frames/u1/rewind-40x15.txt) | Chọn checkpoint theo prompt và tệp, biết `(current)` có nghĩa gì và Enter mở bước nào. | **Trung bình.** Dòng hiện tại giống checkpoint có thể khôi phục, footer chỉ nói `continue`. Gắn `Current state` và trạng thái khôi phục rõ, mô tả `Enter review restore options` trên đúng bước. |

### Panels và managers

| ID | Frame | Người dùng cần | Vấn đề, mức độ và thay đổi đề xuất |
| --- | --- | --- | --- |
| P02 | [`/config`](ux-audit/frames/u1/config-40x15.txt) | Biết tab hiện tại, giá trị và phạm vi chỉnh. | **Trung bình.** 40×15 chỉ thấy tên các toggle, không thấy `ON/OFF`; scope quấn thành dòng riêng cuối footer. Giữ state ngắn sát tên, đặt scope làm meta dưới header, giữ cuộn tab bằng phím cũ. |
| P03 | [`/permissions`](ux-audit/frames/u1/permissions-40x15.txt) | Thấy tab rule đang hoạt động, rule rỗng hoặc có nội dung, thao tác sẽ thêm hay xoá. | **Trung bình.** Tab kéo hai dòng, hint chung nói Enter xoá khi lựa chọn là `Add a new rule…`. Đặt nhãn tab đang chọn có dấu chữ và đổi mô tả Enter theo hàng đang focus. |
| P04 | [`/mcp`](ux-audit/frames/u1/mcp-40x15.txt) | Nhận diện server cần đăng nhập và tìm thao tác tiếp. | **Trung bình.** Bộ đếm, danh sách thao tác và hai nhóm phím chiếm gần toàn bộ 15 hàng. Gom `1 server · 1 needs sign-in`, dùng dấu + chữ cho tình trạng và hiện hint Enter theo đối tượng hiện tại. |
| P05 | [`/agents`](ux-audit/frames/u1/agents-40x15.txt) | Phân biệt loại agent với trạng thái của từng phiên con để chọn đúng đối tượng. | **Trung bình.** `Refresh` được đặt trước dữ liệu, loại và phiên con chung danh sách và mô tả bị cắt. Dùng nhóm `Types` và `Child runs` trong cùng thứ tự điều hướng, tách trạng thái chữ khỏi mô tả. |
| P06 | [`/tasks`](ux-audit/frames/u1/tasks-40x15.txt) | Quét trạng thái rồi mở output hoặc dừng task còn chạy. | **Trung bình.** Hint `x stop` vẫn hiện trên task đã `done`, mô tả và ID cạnh tranh cùng hàng. Ưu tiên tên và state, dùng ID làm meta, chỉ hiện lời dừng như thao tác khả dụng khi hàng chọn đang chạy. |
| P07 | [Background task output](ux-audit/frames/u1/background-task-40x15.txt) | Đọc output, hiểu exit code và biết đang theo dõi cuối log hay xem đoạn cũ. | **Thấp.** `done` lặp ở title và meta, `end follow` có thể đọc thành dừng follow. Dùng title cho tên task, meta `Done · Exit 0` và hint `End follow latest`. |
| P08 | [`/resume`](ux-audit/frames/u1/resume-40x15.txt) · [rộng hơn](ux-audit/frames/u1/resume-80x24.txt) | Tìm đúng session và phân biệt tiếp tục với tạo mới. | **Trung bình.** Khung hẹp giấu search và mọi metadata của hàng; tên giống nhau sẽ khó chọn. Dành marker lọc ngắn, giữ một meta phân biệt cho hàng đang focus như model hoặc preview. |
| P09 | [`/memory`](ux-audit/frames/u1/memory-40x15.txt) · [rộng hơn](ux-audit/frames/u1/memory-80x24.txt) | Nhận ra từng mục, loại và cách xem mục hay mở thư mục. | **Thấp.** Ở hẹp chỉ còn tên; metadata lượt dùng ở rộng đang lẫn tiếng Việt. Giữ type ngắn cho hàng chọn, dùng `used 2 times` hoặc `unused` trên UI tiếng Anh, tách mục mở thư mục khỏi tên bộ nhớ bằng khoảng cách và ngữ nghĩa. |
| P10 | [`/skills`](ux-audit/frames/u1/skills-40x15.txt) | Biết nguồn, trạng thái visibility và thời điểm lưu. | **Trung bình.** `[on]` thiếu nghĩa với các mức khác, search bị ẩn và `Esc save` dễ bị đọc như thoát không lưu theo thói quen. Dùng nhãn visibility rõ, giữ đầu mối lọc khi hẹp và ghi `Esc save and close`. |
| P11 | [`/usage`](ux-audit/frames/u1/usage-40x15.txt) | Phân biệt chưa có lượt dùng với provider không báo quota. | **Trung bình.** `Quota not r…` cắt mất lý do, ba hàng phím dài hơn nội dung. Ghim `No session usage yet` và `Quota not reported` thành hai hàng có nhãn, chỉ hiện hint quota liên quan. |
| P01 | [`/status`](ux-audit/frames/u1/status-40x15.txt) · [rộng hơn](ux-audit/frames/u1/status-80x24.txt) | Xác minh model/provider, permission mode, sandbox và workspace trước khi thao tác. | **Cao.** Cột label rộng và giới hạn chiều cao khiến `default · sandbox` mất `OFF`. Tách `Permissions: default` và `Sandbox: OFF`, ưu tiên hai dòng cạnh workspace và dùng nhãn chữ cho trạng thái. |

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


## U4 · Hộp thoại duyệt và các bảng chọn

Bộ U1 có 126 frame đã đối chiếu byte với bản gốc. Bộ U4 có 159 frame, chụp lại tất cả trạng thái U1 và bổ sung các ca Write, Apply patch, sửa ngoài workspace, Web Search, domain proxy, lệnh trong danh sách loại trừ, trust settings và nội dung dài. Harness kiểm các mốc xuất hiện đồng thời ở 40×15, 80×24 và 120×40 với NO_COLOR và Reduce motion. Test màu chạy riêng cho NO_COLOR, 16 màu, 256 màu và truecolor. [Frame U1](ux-audit/frames/u1/) · [Frame U4](ux-audit/frames/u4/) · [Harness](../../../apps/tui/src/solid/testing/ux-audit.test.ts)

| ID | Trạng thái | Thay đổi và phép kiểm |
| --- | --- | --- |
| D01 | Đã xử lý | Ghim URL gửi đi, hiển thị rule theo origin và domain của proxy. Web Search có dòng query. Frame `permission-web`, `permission-web-search`, `permission-network-domain` kiểm đích, lựa chọn và Esc. |
| D02 | Đã xử lý | Ghim đường dẫn có dấu lược ở giữa, dành chỗ cho diff có số dòng và dấu thêm/xoá. Frame `permission-edit`, `permission-write`, `permission-patch`; test quyền kiểm cuộn diff và chuyển acceptEdits. |
| D03 | Đã xử lý | Ghim câu hỏi và vị trí tab, tách mô tả vào vùng đọc, giữ hành động gửi ở tab riêng. Frame `question`, `question-long-review` kiểm cả sáu đáp án, nhập tự do, Next, Chat và Esc. |
| D04 | Đã xử lý | Đặt nội dung Markdown trước ba lựa chọn, hiện số dòng ẩn và phím cuộn khi cần. Frame `plan-approval`, `plan-approval-long`; test plan kiểm cuộn, Esc, chỉnh qua editor và hai chế độ duyệt. |
| D05 | Đã xử lý | Đặt sandbox và CWD cạnh lệnh. Frame `permission-bash` kiểm mặc định Yes khi sandbox tắt, CWD và phạm vi duyệt. |
| D06 | Đã xử lý | Ghim cảnh báo đầy đủ quyền người dùng và lý do thoát hoặc loại trừ. Frame `permission-sandbox-escape`, `permission-excluded`, `permission-long-review` kiểm mặc định No, hai phạm vi duyệt và cuộn giữ nguyên focus. Lệnh chạy khi sandbox tắt theo cài đặt vẫn theo luồng rule thông thường. |
| D07 | Đã xử lý | CWD hiệu lực có dòng riêng và cảnh báo ngoài working directories. Frame `permission-outside-cwd` kiểm cảnh báo, đường dẫn và hai lựa chọn. |
| D08 | Đã xử lý | Hiển thị server, tool và bản xem trước arguments đã che bí mật. Frame `permission-mcp`; test dispatcher kiểm arguments được che và quyết định từ chối trước khi gọi server. |
| D09 | Đã xử lý | Ghim phạm vi đọc/sửa ngoài workspace và giữ phần cuối đường dẫn. Frame `permission-outside-workspace`, `permission-outside-edit`. |
| D10 | Đã xử lý | Account, effort và phím `s session only` nằm trên các dòng riêng. Frame `model` kiểm các dòng này cùng model đã chọn. |
| D11, O05 | Đã xử lý | Ưu tiên hai hàng theme, trạng thái màu và phím chọn khi hẹp. Theme onboarding ghim tiêu đề và hướng dẫn. Frame `theme`, `onboarding-theme`; test duyệt theme kiểm preview, sync và cách lưu. |
| D12 | Đã xử lý | Đổi nhãn thành `Current state` và ghi rõ Enter mở bước kiểm tra trước khôi phục. Frame `rewind`, `rewind-confirm`; test điều hướng và hủy rewind. |
| O01 | Đã xử lý | Giữ đường dẫn, quyền đọc/sửa/chạy và câu giải thích quyền của từng tool. Frame `startup-gate` kiểm mặc định thoát. Frame `permission-settings-trust` kiểm grant theo nội dung file và mặc định bỏ qua. |
| P01 | Đã xử lý | Ghim workspace, permission mode, sandbox và model lên đầu. Frame `status` kiểm dòng `Sandbox: OFF`. |
| P02 | Đã xử lý | Tách phạm vi appearance khỏi footer. Cột giá trị giữ ON/OFF khi hẹp. Frame `config`; test đổi tab, tìm và chuyển giá trị. |
| P03 | Đã xử lý | Đánh dấu tab và mô tả Enter theo hàng đang chọn. Frame `permissions`; test thêm/xoá rule và chuyển mode. |
| P04 | Đã xử lý | Gộp số server và số cần đăng nhập, mô tả Enter theo mục. Frame `mcp`; test manager kiểm thao tác và bước xác nhận. |
| P05 | Đã xử lý | Tách loại agent và phiên con, giữ trạng thái dưới dạng chữ. Frame `agents`; test mở transcript và dừng agent. |
| P06, P07 | Đã xử lý | Hàng task ưu tiên trạng thái và tên, chỉ gợi phím dừng cho task đang chạy. Dòng output ghi exit code và phím theo dõi cuối log. Frame `tasks`, `background-task`; test follow, đổi phiên và dừng. |
| P08 | Đã xử lý | Giữ ô lọc và metadata của mục đang chọn, nêu phím tạo phiên mới. Frame `resume`; test resume và Ctrl+N. |
| P09 | Đã xử lý | Metadata loại và lịch sử dùng viết bằng tiếng Anh. Frame `memory`; test xem chi tiết và từ chối xoá. |
| P10 | Đã xử lý | Giữ ô lọc, dùng nhãn visibility và ghi `Esc save and close`. Frame `skills`; test Enter, Space và tìm theo nguồn. |
| P11 | Đã xử lý | Tách trường hợp chưa có lượt dùng khỏi quota không được báo. Frame `usage`; test chuyển chi tiết quota. |
| S02 | Đã xử lý | Bảng `?` dành khoảng cách tối thiểu giữa cột, có cuộn nếu nhiều phím. Frame `help` kiểm các cụm phím. Test tham chiếu kiểm bố cục rộng. |
| T01 | Đã xử lý | Đặt tổng token và cửa sổ lên đầu, xếp legend theo chiều dọc khi hẹp. Frame `context`; test kiểm grid rộng và số liệu từ SDK. |

Các mục shell chrome, transcript, lỗi và onboarding ngoài bảng tiếp tục theo U2, U3 và U5. Coordinator chạy `bun test tests` và benchmark PTY trước/sau trên host. [ADR 0132](../../adr/0132-approval-review-details.md)

Kết quả kiểm tra U4 ngày 2026-11-29. Typecheck, format và lint đạt. `bun test apps` đạt 1.443 test, 407 snapshot, gồm kiểm tra frame-diff và native-tail. Harness audit đạt 111 test. Nhóm 13 test quyền chọn lọc xác minh mặc định từ chối, đường dẫn và bản xem trước đã che bí mật. Test mở editor thật hết thời gian ở lượt đầu, rồi đạt khi chạy riêng và trong lượt chạy lại toàn bộ app.

## U5 · Onboarding, recovery and notifications

The U5 capture contains 198 frames at 40×15, 80×24 and 120×40. It uses the same Solid shell and native cell-buffer renderer as U4, with NO_COLOR, Reduce motion and synthetic provider and backend fixtures. The U4 frames remain available for comparison. [U5 frames](ux-audit/frames/u5/) · [U4 frames](ux-audit/frames/u4/) · [Capture tests](../../../apps/tui/src/solid/testing/ux-audit.test.ts)

| Finding | Change verified |
| --- | --- |
| O01 / finding 5 | Folder consent states that trust enables workspace tools, lists read/edit/run, and says that trust grants no tool permissions. The folder path, default **No, exit**, confirmation and Esc remain visible at 40×15. |
| O02 | Failed turns show a plain-English cause, a recovery command or retry keys, and the original code on a secondary line. Fixtures cover RATE_LIMIT with Retry-After, AUTH, TRANSPORT, POLICY, PROVIDER_BILLING and NOT_FOUND. |
| O02 · Startup | Fatal interactive startup errors show the cause, recovery step and original code on separate lines. STORAGE identifies the state directory and includes the database and supported schema versions when known. Headless errors retain JSON. The PTY regression checks terminal resets and watches for output for 500 ms after exit. |
| O03 | After terminal restoration, stderr shows BACKEND_EXITED, the exit status and signal, and the disconnect reason when available. The reason is sanitized and capped at 200 characters before wrapping. A known session gets its exact resume command. At 40 columns a shell continuation keeps the session ID intact. The diagnostic identifies stderr as the log destination. |
| O04 | Welcome after skipped sign-in shows **No account connected** and **/login to connect an account**. A connected account without a model gets a **/model** hint. |
| O05–O07 | Theme, sign-in and security use the shared dialog frame with a setup step count. The count includes folder consent when required. Theme keeps preview, **Enter to select** and **/theme**. Auth explains sign-in and skipping, and security keeps the precaution and continuation key together. |
| O08–O09 | Notices and transient toasts share informational, success, warning and error glyphs and semantic colours. At the live edge they appear together above the composer, with one copy of transient feedback. Toast timers retain their existing durations. |
| Empty managers and exit | Empty Resume, Agents, Tasks, Memory, Skills and MCP views explain their purpose or show the action that gets started. Ctrl+C exit confirmation and Ctrl+Y draft recovery use KeyHint. Their existing key sequences and confirmation window are preserved. |
| U4 regressions | The skill flow checks the renamed visibility states, Esc save, rejection of the disabled command and persistence after reopening. The fresh-home PTY checks the visible theme controls, sign-in skip, security and folder trust. The running agent menu reserves the three actions and the capture test verifies Stop through a child progress notification. |

Changes are in the TUI onboarding, startup-gate, theme and connect dialogs, the Welcome and empty manager views, the submission and transcript presentation, the runtime diagnostic, and the shared notices and composer. The frame-diff and native-tail checks cover the streaming renderer. Colour tests cover NO_COLOR, 16 colours, 256 colours and truecolor. [Colour tests](../../../apps/tui/src/solid/testing/semantic-colors.test.tsx) · [Native tail test](../../../apps/tui/src/solid/testing/native-tail-publish.test.tsx)

Host verification is still required for PTY and backend tests whose fixtures bind loopback, and for the before/after PTY benchmark. In the Codex sandbox the loopback fixtures and benchmark fail at `Bun.serve` with `EADDRINUSE`. The fresh-home PTY, synthetic streaming PTY and backend-exit renderer fixture ran locally.

Local verification on 2026-11-29 passed typecheck, format and lint. `bun test apps` reported 1,468 pass, 0 fail and 407 snapshots. The U5 audit reported 132 pass, 0 fail. The dedicated frame-diff, native-tail and colour run reported 25 pass, 0 fail. Skills, subagents, onboarding and synthetic PTY reported 16 pass, 0 fail, and the fresh-home PTY passed separately. The running-agent end-to-end case passed five consecutive runs.

## U2 · Shell chrome

The capture contains 210 frames, with 70 states at each of 40×15, 80×24 and 120×40. It includes completions for commands, files and skills, the multiline composer, queued input and the invalid-request recovery message. The NO_COLOR captures use Reduce motion and a fixture SDK. [U2 frames](ux-audit/frames/u2/) · [Capture tests](../../../apps/tui/src/solid/testing/ux-audit.test.ts)

| Finding | Resolution |
| --- | --- |
| S01 · Streaming and status | One line shows permission mode, model, effort, context, known cost and available hints. The width budget reserves permission mode and the full interrupt hint before choosing the model label and optional metadata. The activity row shows the current phase and adds a tip when it fits. |
| S02 · Shortcut discovery | `? help` appears in the idle footer when the shortcut is available. At compact widths the shared dialog frame gives the list a heading and pagination hint. |
| S03 · Composer | Startup examples carry a `Suggestion` label. The composer identifies the active line in a multiline draft and shows a labelled queue preview with the applicable send-now binding. |
| S04–S05 · Completion menus | Match counts appear above aligned command and skill names and descriptions. File matches show paths with their final component preserved when space permits. The pointer identifies the current match in NO_COLOR. The action row distinguishes running a command from inserting a completion. |
| O02 and O10 · U5 regressions | Invalid provider requests show the recovery steps and confirm that tool access was preserved. The 20×8 renderer test clears a draft, arms exit and checks the compact Ctrl+C confirmation. |

The status row uses `KeyHint`, and the composer menus and welcome use `SectionHeader`. The spinner uses the existing animation clock. The fixture tests exercise the keymap, SDK and native renderer, including the 20×8 exit case. [Composer](../../../apps/tui/src/solid/features/composer/index.tsx) · [Status line](../../../apps/tui/src/solid/features/composer/status.tsx) · [Spinner](../../../apps/tui/src/solid/ui/spinner.tsx)

Typecheck, formatting and lint passed. `bun test apps` reported 1,474 pass, 0 fail and 407 snapshots.

The sandbox renderer checks reported 135 audit passes, 56 permission and color passes, and 4 passes in the dedicated native frame-diff and tail run. In the final app replay the one-second frame-diff sample recorded 9 changed frames with streamed text and key echo on the first frame. The ten-second stream recorded 110 paints and 106 emitted frames. A quiet active turn painted 8 times on one row in one second. Idle recorded zero paints. The tail received 20 native writes and triggered zero tracked Solid computations. The existing scroll-output diagnostic reported a mean of 1,188 ANSI bytes per appended frame on both local runs against a target below 500.

Host verification remains open for the before-and-after PTY benchmark and the three loopback-dependent regressions. Both benchmark attempts and the three fixtures stop during `Bun.serve` with `EADDRINUSE` in this sandbox. The synthetic streaming PTY and fresh-home onboarding PTY each passed locally.

## U3 · Transcript, Ctrl+O detailed view, /context and diff

The U3 capture contains 213 frames, with 71 states at each of 40×15, 80×24 and 120×40, including the new `transcript-detailed-bash` capture for structured shell tool sections under Ctrl+O. [U3 frames](ux-audit/frames/u3/) · [U2 frames](ux-audit/frames/u2/) · [Capture tests](../../../apps/tui/src/solid/testing/ux-audit.test.ts)

| Finding | Resolution |
| --- | --- |
| T02 · Transcript hierarchy | User prompts (`❯`), assistant answers (`⏺`), tool summaries, standalone edits (`⏺ Update(path)` + diff), turn errors (`✕`) and turn footers (`✻ … for Ns · done …`) keep consistent 2-cell indentation and distinct quiet roles. Completed short edits no longer append a redundant `(click or ctrl+o to expand)` suffix while remaining clickable; narrow tool summaries shorten the hint to `(ctrl+o)`. Failed tool counts in summaries (`· N failed`), failed tool exits/denials and turn-level errors use `statusRoles.error`. |
| T03 · Ctrl+O detailed view | Expanded shell tools parse structured `Command:`, `Cwd:`, `Exit N · <duration>` and `Output:` sections (with head/tail preview and `… +N lines`) without altering compact `toolDisplay` contracts or streaming paths. Right-aligned `<time> <model>` headers clip long model names before wrapping so timestamps stay aligned on one row across widths. `DetailedFooter` uses `KeyHint` styling, guarantees spacing before right badges, keeps `Showing detailed transcript · ctrl+o to toggle` intact at 66 columns beside the diff panel, and switches to `Detailed transcript · ctrl+o back` at 40 columns. |
| T01 · `/context` | Key figures (`Used ~… / … tokens (…%)`) appear first on every width. At 40×15 `/context` renders a compact vertical summary with glyphs (`⛁`, `⛶`, `⛝`); at 80×24 and 120×40 it aligns to the 2-cell transcript indent and keeps the full grid and legend percentages unclipped (including `Autocompact buffer: 15k (15%)` at 80 columns). |
| T04 · Diff panel and dialog | `DiffSidePanel` and `Diff` use `SectionHeader` and `KeyHint`. The side panel retains the 110-column threshold, reports a single-line `Diff needs 110 columns (resize).` message below 110 columns, replaces the inert `[ ask ]` label with the file's actual status (`modified`, `added`, `deleted`, `renamed`, `untracked`), and groups focus and source keys cleanly on the first footer row. `DiffFileList` aligns status letters and `+N`/`-N` count columns across files; `DiffView` renders hunk headers bold instead of dim for readability across NO_COLOR and color modes. |

The streaming path (native tail, single-computation publish and frame output) was not modified. Verification on 2026-11-29 passed `bun run format`, `bun run typecheck` and `bun run lint`. `bun test apps` reported 1,487 pass, 0 fail and 407 snapshots across 138 files (including 138 pass in `ux-audit.test.ts`). `bun test tests/end-to-end/tui-ink-pty.test.ts` reported 8 pass, 0 fail.

Streaming, native-tail and node-count metrics recorded in the full run:
- `frame-diff.test.tsx`: `mountedPeak: 46`, `yogaPeak: 46`, `outputBuffers: 1`, `headings: 40`, `maxHeadingMs: 115.6`; `120x40: 335 Markdown frames (9.70/s); native 6787.32 -> 531.99 bytes/frame; 178217 bytes/replay; adapter 0.786 ms/frame; 213 viewport shifts; same-line 30 frames, max 2 changed rows; styled VT equivalence true`; `P5 native frame diff: 8 changed frames (text in 8) in 1 s; key echo frame 1`; `P6 demand replay`: streaming `loops 105 / paints 105 / nativeSteps 171 / emitted 104`, spinner `loops 8 / paints 8 / emitted 8`, idle `0 / 0 / 0`.
- `native-tail-publish.test.tsx`: `0 tracked Solid computations, 20 native writes / 20 publishes`.
- `performance.test.tsx`: `0 scene nodes / 200 deltas` (both `tools: false` and `tools: true`), `PgUp: 803 scene nodes / 10 keys` (`100 newly visible items`), `Markdown: 214 nodes; 0 answer remounts / 200 deltas`.
- `measure-work.test.tsx`: `0..0/frame; total 0 / 50 deltas / 200 mounted items`, `lifecycle: 0..0/frame; layout reads 0..0/frame`.
- `scroll-output.test.tsx`: `first 1171; mean 1188; range 1170..1262 ANSI bytes/frame / 50 appends at 120×40` (unchanged).

Host verification remains with the coordinator for the full `bun test tests` suite and the before/after PTY benchmark.
