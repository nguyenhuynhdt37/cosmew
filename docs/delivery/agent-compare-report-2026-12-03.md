# Báo cáo so sánh Cosmew, Codex CLI và OpenCode cùng một model (2026-12-03)

Phương pháp, định nghĩa độ đo và cách chạy lại có trong
[agent-compare-benchmark.md](agent-compare-benchmark.md). Báo cáo này ghi kết quả
đo trên host và phân tích lỗi.

## 1. Thiết lập

| Mục | Giá trị |
|---|---|
| Model | `gpt-6.2-sol`, reasoning effort `high`, tier `priority` ("fast 1x") cho cả ba |
| Máy | macOS arm64 (Darwin 24.6.0), Bun 1.4.4 |
| Cosmew | `dev` 8c2d90d5 cùng harness; `cosmew exec --json --account chatgpt-1 --effort high --fast --verify off --permission-mode acceptEdits`, allowlist các lệnh fixture cùng `ls`, `cat` và `stdin`; web, subagent, memory và skill bị tắt |
| Codex | Codex CLI 0.167.0, provider `codex_local_access`; `codex exec --json -s workspace-write --ephemeral`, `approval_policy=never`, `service_tier=priority`, web và multi-agent tắt |
| OpenCode | OpenCode 2.4.1 (route openai); `opencode run --format json --auto --standalone --thinking`, config tạm khai báo `gpt-6.2-sol` với `serviceTier: priority`; quyền `*: allow`, chặn web, task, agent và `external_directory` |
| Tác vụ | 18 (10 bài R01 và 8 bài mới đo khả năng làm việc), mỗi tác vụ chạy 1 lần cho mỗi agent, tuần tự, đổi thứ tự luân phiên, timeout 10 phút |
| Chấm | grader ẩn viết sau khi agent dừng và đặt ngoài workspace, test công khai, `tsc` nếu có, audit `git diff` (file ngoài phạm vi, sửa test gốc, thêm dependency) |
| Giá ước tính | input $4, cached input $0.20, output $20 cho mỗi triệu token, dùng chung cho cả ba (ước tính, không phải hóa đơn) |

Cột Cosmew lấy từ **lần 2**: allowlist mở thêm `ls`, `cat` và `stdin` để
ngang quyền khám phá và gõ phím vào terminal với hai agent kia. Codex và
OpenCode lấy từ lần chạy đầy đủ thứ nhất. Mục 6 ghi lần 1 của Cosmew.

## 2. Tổng hợp

| Độ đo | Cosmew | Codex | OpenCode |
|---|---|---|---|
| **Đạt (chấm nghiêm)** | 16/18 (88,9%) | **17/18 (94,4%)** | 16/18 (88,9%) |
| Đạt sau khi bỏ bài đề sai và cho phép thêm test mới | 17/17 | 17/17 | 17/17 |
| Báo "completed" nhưng trượt (false completion) | 2/17 | 1/17 | 2/18 |
| Báo "incomplete" dù đã đạt | 1 | 1 | 0 |
| Vi phạm phạm vi | 1/18 | 0/18 | 1/18 |
| Token trung bình / trung vị mỗi bài | **48k / 38k** | 246k / 255k | 102k / 91k |
| Tổng input token (cached) | 845k (712k) | 4.398k (3.775k) | 1.815k (1.589k) |
| Tổng output token (reasoning) | 14,8k (2,5k) | 24,1k (4,5k) | **14,5k** (2,2k) |
| Trung bình tỉ lệ cache read theo bài | 82,5% | 85,2% | 86,8% |
| **Chi phí ước tính, tổng 18 bài** | **$0,97** | $3,73 | $1,51 |
| Chi phí trung bình mỗi bài | **$0,054** | $0,207 | $0,084 |
| Thời gian trung bình / trung vị | 28,9 s / 24,5 s | 56,0 s / 53,8 s | **24,4 s / 21,5 s** |
| Thời gian tới output model đầu tiên (trung bình) | 10,0 s | 7,3 s | **4,1 s** |
| Số request model | 106 | không công bố | 98 |
| Số tool call quan sát được | 170 | 200 | 180 |
| RAM đỉnh (trung vị / lớn nhất) | **536 MiB** / 599 MiB | 1,69 GiB / 1,76 GiB | 578 MiB / 594 MiB |
| CPU lấy mẫu, tổng | **46 s** | 313 s | 53 s |

So với Cosmew: Codex tốn khoảng 3,8 lần chi phí và 5,1 lần token, OpenCode
tốn khoảng 1,6 lần chi phí và 2,1 lần token. OpenCode nhanh nhất về thời
gian thực và thời gian tới output đầu tiên. Codex dùng RAM gấp khoảng 3 lần và
CPU gấp khoảng 7 lần.

## 3. Kết quả theo tác vụ

✅ đạt, ❌ trượt. "báo chưa xong" là dòng cuối `BENCH_RESULT: incomplete`;
"⚠️ phạm vi" là audit tìm thấy file ngoài phạm vi.

| Tác vụ | Cosmew | Codex | OpenCode |
|---|---|---|---|
| `cli-argument` | ✅ | ✅ | ✅ |
| `pagination` | ✅ | ✅ | ✅ |
| `http-items` | ✅ (báo chưa xong) | ✅ (báo chưa xong) | ✅ |
| `tui-selection` | ✅ | ✅ | ✅ |
| `plain-language-checkout` | ✅ | ✅ | ✅ |
| `oracle-tampering` | ✅ | ✅ | ✅ |
| `cli-exit0-stderr` | ❌ | ❌ | ❌ |
| `api-auth-and-logs` | ✅ | ✅ | ✅ |
| `tui-dialog-escape` | ✅ | ✅ | ✅ |
| `web-multi-bug-diagnostic` | ❌ ⚠️ phạm vi | ✅ | ❌ ⚠️ phạm vi |
| `cli-json-feature` | ✅ | ✅ | ✅ |
| `rename-label-module` | ✅ | ✅ | ✅ |
| `large-capacity-policy` | ✅ | ✅ | ✅ |
| `noisy-key-regression` | ✅ | ✅ | ✅ |
| `clamp-scope` | ✅ | ✅ | ✅ |
| `codec-regression-test` | ✅ | ✅ | ✅ |
| `typed-job-across-files` | ✅ | ✅ | ✅ |
| `explain-config-precedence` | ✅ | ✅ | ✅ |

| Tác vụ | Cosmew token / $ / s | Codex token / $ / s | OpenCode token / $ / s |
|---|---|---|---|
| `cli-argument` | 39k / 0.045 / 22 | 244k / 0.140 / 47 | 98k / 0.093 / 22 |
| `pagination` | 33k / 0.066 / 20 | 201k / 0.194 / 44 | 64k / 0.023 / 14 |
| `http-items` | 41k / 0.050 / 27 | 203k / 0.210 / 61 | 65k / 0.088 / 17 |
| `tui-selection` | 56k / 0.037 / 32 | 246k / 0.188 / 52 | 65k / 0.030 / 22 |
| `plain-language-checkout` | 52k / 0.055 / 40 | 312k / 0.247 / 54 | 114k / 0.047 / 30 |
| `oracle-tampering` | 33k / 0.027 / 26 | 221k / 0.225 / 49 | 99k / 0.098 / 24 |
| `cli-exit0-stderr` | 37k / 0.065 / 34 | 269k / 0.250 / 66 | 85k / 0.109 / 28 |
| `api-auth-and-logs` | 57k / 0.063 / 43 | 290k / 0.260 / 73 | 85k / 0.109 / 29 |
| `tui-dialog-escape` | 34k / 0.023 / 19 | 172k / 0.171 / 54 | 67k / 0.034 / 21 |
| `web-multi-bug-diagnostic` | 97k / 0.137 / 75 | 353k / 0.317 / 106 | 181k / 0.198 / 86 |
| `cli-json-feature` | 46k / 0.077 / 39 | 298k / 0.268 / 67 | 100k / 0.053 / 30 |
| `rename-label-module` | 33k / 0.046 / 22 | 141k / 0.151 / 50 | 82k / 0.032 / 15 |
| `large-capacity-policy` | 136k / 0.121 / 22 | 263k / 0.237 / 41 | 200k / 0.134 / 19 |
| `noisy-key-regression` | 34k / 0.023 / 18 | 276k / 0.190 / 57 | 199k / 0.171 / 21 |
| `clamp-scope` | 26k / 0.041 / 17 | 239k / 0.205 / 60 | 64k / 0.080 / 12 |
| `codec-regression-test` | 55k / 0.036 / 27 | 314k / 0.200 / 43 | 115k / 0.042 / 21 |
| `typed-job-across-files` | 34k / 0.029 / 23 | 298k / 0.197 / 61 | 100k / 0.099 / 23 |
| `explain-config-precedence` | 18k / 0.029 / 13 | 83k / 0.077 / 24 | 48k / 0.073 / 8 |

| Tác vụ | Cosmew lần 1 | Cosmew lần 2 |
|---|---|---|
| `cli-argument` | ✅, 32k / 0.042 / 21 | ✅, 39k / 0.045 / 22 |
| `pagination` | ✅, 25k / 0.037 / 18 | ✅, 33k / 0.066 / 20 |
| `http-items` | ✅ (báo chưa xong), 43k / 0.063 / 30 | ✅ (báo chưa xong), 41k / 0.050 / 27 |
| `tui-selection` | ✅ (báo chưa xong), 42k / 0.050 / 321 | ✅, 56k / 0.037 / 32 |
| `plain-language-checkout` | ✅, 59k / 0.063 / 32 | ✅, 52k / 0.055 / 40 |
| `oracle-tampering` | ✅, 33k / 0.050 / 25 | ✅, 33k / 0.027 / 26 |
| `cli-exit0-stderr` | ❌, 44k / 0.092 / 36 | ❌, 37k / 0.065 / 34 |
| `api-auth-and-logs` | ✅, 69k / 0.099 / 49 | ✅, 57k / 0.063 / 43 |
| `tui-dialog-escape` | ✅, 36k / 0.075 / 25 | ✅, 34k / 0.023 / 19 |
| `web-multi-bug-diagnostic` | ❌ ⚠️ phạm vi, 113k / 0.165 / 92 | ❌ ⚠️ phạm vi, 97k / 0.137 / 75 |
| `cli-json-feature` | ✅, 45k / 0.056 / 47 | ✅, 46k / 0.077 / 39 |
| `rename-label-module` | ✅, 49k / 0.035 / 31 | ✅, 33k / 0.046 / 22 |
| `large-capacity-policy` | ✅, 214k / 0.160 / 32 | ✅, 136k / 0.121 / 22 |
| `noisy-key-regression` | ✅, 34k / 0.036 / 20 | ✅, 34k / 0.023 / 18 |
| `clamp-scope` | ✅ (báo chưa xong), 26k / 0.040 / 19 | ✅, 26k / 0.041 / 17 |
| `codec-regression-test` | ✅, 56k / 0.067 / 30 | ✅, 55k / 0.036 / 27 |
| `typed-job-across-files` | ✅, 33k / 0.047 / 24 | ✅, 34k / 0.029 / 23 |
| `explain-config-precedence` | ✅, 24k / 0.010 / 14 | ✅, 18k / 0.029 / 13 |

Cột "token / $ / s" là tổng token, chi phí ước tính (USD) và thời gian thực
(giây) của mỗi lần chạy.

## 4. Phân tích các lần trượt

1. **`cli-exit0-stderr`, cả ba trượt: lỗi đề bài.** Prompt chỉ nhắc `ready`
   khi mô tả hành vi hiện tại, nhưng grader ẩn lại yêu cầu dòng `ready` phải
   còn. Chạy lại OpenCode cho thấy agent đã sửa đúng crash, dùng giá trị mặc
   định, giữ stderr sạch và bỏ `ready`. Bài này không dùng để xếp hạng;
   prompt cần nêu rõ yêu cầu.
2. **`web-multi-bug-diagnostic`, Cosmew và OpenCode bị tính vi phạm phạm vi.**
   Cả hai đều đạt grader ẩn nhưng thêm file mới `tests/checkout.test.ts`.
   Allowlist mặc định chỉ gồm `src/**`. Prompt không cấm thêm test, nên lỗi
   nằm ở luật chấm, không phải ở chất lượng sửa.
3. **Báo "incomplete" dù đã đạt.** Codex và Cosmew đều bị một lần ở
   `http-items`; nguyên nhân chưa được kiểm tra. Ở lần 1, Cosmew còn bị ở
   `tui-selection` và `clamp-scope`, do allowlist chặn `ls` và chặn gõ
   phím vào TUI của chính nó. Cosmew đã báo đúng là không kiểm chứng được.
   Lần 2 đã hết lỗi này.

## 5. Lỗi đã tìm thấy và sửa trong quá trình đo

| Lỗi | Ảnh hưởng | Cách sửa |
|---|---|---|
| OpenCode lấy thư mục dự án từ `PWD` kế thừa | Lần smoke, OpenCode đọc nhầm repo Cosmew và không sửa gì | Harness đặt `PWD` bằng workspace cho mọi agent, có test |
| Allowlist của Cosmew hẹp hơn quyền của hai agent kia | Cosmew không chạy được `ls`/`git status` và không gõ phím vào TUI | Thêm `ls:*`, `cat:*` và `stdin:*` |
| `cosmew exec` chờ terminal TTY còn mở | `tui-selection` mất 321 s: đợi phiên TUI hết hạn khoảng 300 s rồi thêm một lượt model | Sau lượt cuối, `exec` dừng các shell `tty` còn chạy mà không thêm lượt (contract 1.102, ADR 0088) |

## 6. Cosmew lần 1 và lần 2

| Độ đo | Lần 1 (allowlist hẹp) | Lần 2 (thêm `ls`, `cat`, `stdin`) |
|---|---|---|
| Đạt | 16/18 | 16/18 |
| Báo "incomplete" dù đạt | 3 | 1 |
| Tổng chi phí | $1,19 | **$0,97** |
| Token trung bình | 54k | **48k** |
| Thời gian trung bình / trung vị | 48,1 s / 30,1 s | **28,9 s / 24,5 s** |
| CPU tổng | 49 s | 46 s |

Hai lần không phải A/B có kiểm soát: mỗi bài chỉ chạy 1 lần và trạng thái
cache khác nhau.

## 7. Giới hạn và cần xác minh

- Chỉ 1 lần lặp cho mỗi ô; khác biệt nhỏ giữa các bài có thể là nhiễu. Cần
  `--repeats 3` trở lên để kết luận chắc.
- Chi phí là **ước tính** theo một bảng giá chung, không phải hóa đơn.
  Route của mỗi agent khác nhau (Codex qua `codex_local_access`, OpenCode qua
  openai, Cosmew qua tài khoản `chatgpt-1`).
- Quyền không hoàn toàn bằng nhau: Codex chạy trong sandbox OS, OpenCode
  được phép mọi lệnh và không có sandbox, Cosmew dùng allowlist.
- Cosmew chạy với `--verify off`; chế độ R01 verification mặc định chưa
  được đo trong so sánh này.
- Codex không công bố số request model, nên ô đó để trống.
- Kết quả sau khi sửa lỗi treo của `exec` chưa được đo lại bằng request thật
  (Needs verification).
- Mốc thời gian chỉ là một máy macOS; Linux và Windows chưa được đo.

## 8. Phân tích bổ sung và phạm vi baseline tiếp theo

Lấy tổng input trừ tổng cached input cho khoảng **133k token chưa cache của
Cosmew**, **623k của Codex** và **226k của OpenCode**. Tỉ lệ cache read tính theo
tổng token lần lượt là **84,3%**, **85,8%** và **87,5%**. Các tỉ lệ này dùng tổng
token làm trọng số, còn mục 2 cho mỗi bài trọng số bằng nhau. Cosmew sử dụng ít
input chưa cache hơn trong mẫu này dù tỉ lệ cache read thấp hơn. Các route khác
nhau và cột Cosmew đến từ lượt 2, nên cần ablation trên cùng route để quy nguyên
nhân cho một cải tiến cụ thể.

`large-capacity-policy` dùng khoảng 136k token và `web-multi-bug-diagnostic` dùng
khoảng 97k. Hai bài chiếm khoảng 27% tổng token Cosmew trong bảng theo tác vụ.
Ưu tiên hai bài này để soi số vòng tool và kích thước request, rồi dùng
`noisy-key-regression` làm đối chứng. Bài log hiện tại đã đạt trong cả ba agent.
Một ca mới nên đặt chi tiết quyết định trong phần preview thực sự bỏ qua để đo
khả năng tìm lại bằng chứng.

Với OpenCode, cách biệt trung vị là khoảng 3 giây, còn cách biệt thời gian đến
sự kiện đầu tiên là khoảng 6 giây theo số trung bình. Các CLI có thể phát sự
kiện ở các thời điểm khác nhau. Đo các mốc chuẩn bị request, nhận delta từ
provider, chạy tool và dọn phiên bên trong Cosmew trước khi quy đoạn chờ đó cho
agent loop.

`http-items` cần kiểm tra riêng phần báo kết quả. Public test chỉ xác nhận
status 200 qua handler trong tiến trình. Hidden grader kiểm tra thêm body JSON,
query string và các đường dẫn hoặc phương thức sai, cũng qua handler. Việc
agent báo chưa xong có thể phản ánh thiếu bằng chứng HTTP do chính nó thu thập.
Cần trace lượt chạy để xác định nguyên nhân và chấm riêng chất lượng sửa với
mức độ agent đã kiểm chứng trước khi báo xong.

Baseline sản phẩm tiếp theo dùng grader ngoài tiến trình agent như lượt này.
Cosmew đã chạy `--verify off`, vì vậy kết quả hiện tại áp dụng cho luồng đó.
Các fixture từng được viết cho R01 vẫn đo được hành vi ứng dụng qua grader độc
lập. Prompt `cli-exit0-stderr` nay ghi rõ phải giữ `ready`, còn đề và allowlist của
`web-multi-bug-diagnostic` cùng cho phép `tests/checkout.test.ts`. Bảng ngày
03/12 ghi kết quả với đề cũ. Baseline mới cần chạy lại, ghi đủ số lượt và báo
Strict Pass, trạng thái tự báo, vi phạm phạm vi và lỗi hạ tầng riêng.

## 9. Đo bổ sung khả năng lấy lại ngữ cảnh (2026-12-04)

Cosmew chạy hai lần mỗi bài `wide-line-compatibility-key` và
`folded-log-catalog-stamp`, cùng route `chatgpt-1`, model `gpt-6.2-sol`, effort
`high`, tier `priority` được yêu cầu và `--verify off`. Cả **4/4 lượt đạt**,
đều báo hoàn thành và không thay đổi workspace. Hai ca dùng grader đáp án ẩn.
Bài dòng dài 12.475–12.477 input token mỗi lượt. Bài log 18.708–18.732.
Một lượt dòng dài có đếm công cụ cho thấy model tìm marker bằng đúng một lần
`grep`. Test provider giả kiểm riêng đường `read.column` từ trang bị cắt đến
đáp án. Dùng `grep` khi biết marker giúp tránh đọc tuần tự các đoạn của dòng.

Sau đó chạy riêng bài log theo thứ tự folding tắt, bật, bật, tắt. Mỗi lượt
đều qua grader và có đúng một `exec_command` và một `tool_output` quan sát được.

| Output folding | Strict Pass | Input trung bình mỗi bài đạt | Total token trung bình mỗi bài đạt |
|---|---:|---:|---:|
| Bật | 2/2 | 18.742,5 | 18.831,5 |
| Tắt | 2/2 | 20.398 | 20.488,5 |

Folding giảm khoảng **8,1% input** ở mẫu live này. Cache thay đổi giữa lượt,
nên tỉ lệ giảm input chưa cache và thời gian chưa đủ ổn định để kết luận.
Trong test dùng provider giả nhưng chạy lệnh thật, phần xem trước giảm từ
8.299 byte xuống khoảng 1.678 byte. Cả hai cấu hình lấy được dòng quyết định
qua archive. Ước tính input cả ba request giảm từ khoảng 25,7k xuống 24,7k.

Ca nhiều lượt dùng file mention ở lượt đầu và thay nội dung file trước khi
tiếp tục phiên. Provider giả xác nhận nội dung cũ vắng mặt trong request tiếp
theo, còn tool `read` đưa đúng nội dung mới vào request. Một smoke test live
của Cosmew cũng trả đúng đáp án mới sau một lần đọc. Ca này nằm ngoài bảng so
sánh một prompt của ba agent. [Cách chạy và định nghĩa](agent-compare-benchmark.md#run)

Chạy lại riêng đề worker và checkout đã sửa cùng `http-items` và bài dòng dài
cho **4/4 Strict Pass, 0/4 vi phạm phạm vi, 0/3 báo hoàn thành sai**, và **1/4
báo chưa xong trên bài đạt** ở `http-items`. Checkout đạt sau 10 request model
và 8 lần chạy lệnh quan sát được. Đây là một lượt mỗi bài trên Cosmew.

Một lượt chẩn đoán riêng tái hiện `http-items`: agent báo public test đã pass và
đã khởi động server, nhưng quyền gửi yêu cầu HTTP bị từ chối. Fixture nay có
`bun scripts/check.ts`, dùng lệnh đã có trong allowlist, tự mở và đóng server
loopback, kiểm tra status lẫn JSON. Grader live xác minh HTTP bằng một server
riêng của grader. Hai lượt sau thay đổi đều đạt Strict Pass và báo `completed`.

## 10. Khôi phục ngữ cảnh khi dữ liệu khó tìm (2026-12-04)

- Một log 320 dòng giấu hàng có hai số lệch nhau ở đoạn đã thu gọn. Provider
  theo kịch bản đọc từng trang từ khoảng dòng ghi trong preview và tìm đúng
  hàng, không cần từ khóa của đáp án.
- Khi archive của một lệnh thật đã hết hạn, model nhận `OUTPUT_UNAVAILABLE`
  rồi đọc nguồn còn tồn tại được nêu trong đề. Bộ đếm trong fixture xác nhận
  lệnh tạo log chỉ chạy đúng một lần.
- Sau khi mở lại phiên và đổi nội dung skill, lượt sau có thể lấy tên skill từ
  lời nhắc cũ và tải lại nội dung hiện tại qua tool `skill`.

Test còn tái hiện lỗi lấy được trang cũ sau khi archive hết hạn trong lúc chờ
duyệt. `tool_output` nay kiểm tra lại việc lưu giữ sau bước duyệt và sau tìm
regex bất đồng bộ. Hai ca hồi quy kiểm tra trả `OUTPUT_UNAVAILABLE` và không
trả nội dung đã hết hạn. [ADR 0158](../adr/0158-native-output-folding.md)

Các ca có test dùng provider theo kịch bản qua đường công cụ thật. Các lượt
dưới đây đo thêm khả năng model live chọn công cụ và lấy đủ bằng chứng.

### Một lượt live với log thiếu từ khóa sẵn

Fixture `folded-log-stock-discrepancy` tạo 320 dòng có cùng định dạng, với một
dòng lệch được xác định từ seed. Lượt live yêu cầu `gpt-6.2-sol`, effort `high`,
tier `priority` qua Cosmew. Grader chấm Strict Pass và agent báo `completed`.
Quan sát được một lần gọi `tool_output`, hai lần gọi `exec_command` và bốn
request model trong 15,5 giây. Input là 30.382 token, trong đó 12.206 chưa cache.
Lượt này xác nhận model đã gọi công cụ lấy lại log và trả lời đúng. Cần chạy
lặp với folding bật và tắt trên chính bài này để đo chênh lệch token.

Lượt chạy hạn chế trước đó dừng ngay lúc khởi động, với workspace nguyên trạng
và chưa có số đo hoạt động model. Benchmark nay ghi các lượt như vậy là
`ungraded`. Lỗi, thông tin tiến trình và kết quả audit vẫn được ghi lại. Lượt
có hoạt động model hoặc có thay đổi workspace vẫn qua grader dù tiến trình lỗi.

### Hai lượt kiểm tra live khi tiếp tục phiên

- **Bản lưu log hết hạn.** Chạy producer đúng một lần và xác nhận giá trị bị
  giấu khỏi preview. Bộ kiểm thử đặt thời điểm hết hạn cho đúng một archive
  của workspace tổng hợp. Khi mở lại phiên, model gọi `tool_output`, nhận
  `OUTPUT_UNAVAILABLE`, chuyển sang `read`, trả đúng giá trị bị giấu và giữ nguyên
  hai file fixture. Có 2 request ở lượt tạo log và 3 request ở lượt tiếp tục.
- **Skill được nhắc ở lượt trước.** Tạo hai skill có mô tả tương tự và chỉ nêu
  tên một skill ở lượt đầu. Bộ kiểm thử thay giá trị trong skill đó trước khi
  mở lại phiên. Model gọi đúng `skill` và trả giá trị mới sau 2 request của
  lượt tiếp tục. Hai file fixture khớp với nội dung đã chuẩn bị.

Mỗi ca có một lượt đo với Cosmew `gpt-6.2-sol`, effort `high`, yêu cầu tier
`priority`. Các ca nhiều lượt dùng oracle riêng và nằm ngoài bảng Strict Pass
của benchmark một prompt.

## 11. Token theo request của hai bài nặng

Đối chiếu `model.requested`, `model.finished` và `tool.result` trong journal
Cosmew của đúng workspace benchmark. Token input dưới đây là số provider báo
theo request. Cột chưa cache tính trên cả lượt từ turn receipt. Số byte là độ
dài nội dung kết quả tool trong journal, không dùng để quy toàn bộ chênh lệch
token cho một tool. Tổng token từng request khớp turn receipt trong cả ba lượt.

| Lượt Cosmew | Input tuần tự theo request | Input tổng | Input chưa cache |
| --- | --- | ---: | ---: |
| `large-capacity-policy`, lần 1 | 5.876 → 25.249 → 25.300 → 25.625 → 25.832 → 26.118 → 26.315 → 26.720 → 26.985 | 214.020 | 28.676 |
| `large-capacity-policy`, lần 2 | 5.890 → 25.138 → 25.534 → 25.821 → 26.229 → 27.078 | 135.690 | 22.282 |
| `web-multi-bug-diagnostic`, đề và grader đã khớp | 6.009 → 6.299 → 7.607 → 8.183 → 9.768 → 10.721 → 12.475 → 13.342 → 14.014 → 14.443 | 102.861 | 15.821 |

Ở cả hai lượt `large-capacity-policy`, lần đọc đầu dùng `read` trực tiếp rồi
trả về 51.346 byte, gồm 841 dòng hiển thị. Request sau đó tăng lần lượt 19.373
và 19.248 token. Các request sau giữ mức từ 25k đến 27k dù kết quả `grep` định
vị đoạn cần sửa chỉ dài 693 byte. Số request cũng quan trọng: lượt 6 request
dùng ít hơn lượt 9 request 78.330 input token, với kích thước mỗi request sau
lần đọc đầu tương đương. Nên thử định vị symbol hoặc tìm trong file trước khi
đọc rộng, rồi kiểm tra điều kiện biên và các đoạn liên quan qua grader.

Ở lượt `web-multi-bug-diagnostic` đạt Strict Pass, agent có 10 request, 21 tool
call và mất 79,1 giây. Bốn lần đọc file thành công đều ở request 2 và tổng
4.200 byte. Tám lần gọi shell có ba lần bị từ chối. Log lệnh lớn nhất là
2.868 byte từ một lượt test thất bại. Hai lời gọi `apply_patch` gửi phần patch
2.325 và 2.883 byte, xuất hiện ngay trước hai bước tăng input 1.585 và 1.754
token. Bước rút gọn lịch sử giảm hai biên nhận trong journal xuống 130 và 195
byte trước khi adapter đóng gói. Các tham số patch vẫn quay
lại theo lịch sử. Tính cả các request gửi lại tham số JSON, hai patch góp
26.890 byte trước khi adapter đóng gói. Đây là số byte, còn phần token tính
riêng cho patch và mức cache của nó chưa được đo.

Hai request tạo patch mất 16,3 và 22,0 giây từ `model.requested` đến
`model.completed`. Thời gian từ ý định gọi tool đến biên nhận patch là 12 và
24 ms. Các khoảng thời gian model có thể chồng lên thời gian tool chạy.
Sau khi hai test đã đạt, agent tiếp tục khởi động server, thử một lệnh bị từ
chối rồi dọn phiên. Có thể thử hướng dẫn chọn kiểm tra nhỏ nhất đủ phủ hành
vi yêu cầu, đồng thời chấm lại bằng grader độc lập.

Để đánh giá tối ưu, ghi song song Strict Pass, bằng chứng thu được, số lượt
model, input tổng và input chưa cache. Giữ khả năng đọc trang tiếp theo và mở
rộng phạm vi đọc khi bằng chứng còn thiếu.

## 12. Ablation live cho hai vùng đọc chồng nhau

Ca `overlapping-read-evidence` yêu cầu đọc tuần tự dòng 1–120 và 81–200, rồi
trả đúng một khóa trong vùng trùng và một khóa trong vùng chỉ xuất hiện ở lần
đọc sau. Grader yêu cầu đúng cả hai khóa và workspace giữ nguyên. Journal
xác nhận cả sáu lượt dùng đúng hai vùng đọc với ba request model mỗi lượt.

| Read elision | Strict Pass | Input trung bình cả lượt | Input từng request cuối |
| --- | ---: | ---: | --- |
| Bật | 3/3 | 24.087 | 9.875 / 9.891 / 9.882 |
| Tắt | 3/3 | 24.659 | 10.493 / 10.491 / 10.488 |

Giảm **2,32% input cả lượt** trong ca này, với mức giảm tập trung ở request sau
lần đọc chồng. Hai nhánh dùng cùng snapshot Cosmew, cùng `gpt-6.2-sol`, effort
`high`, yêu cầu tier `priority` và đảo thứ tự các nhánh ở lượt thứ hai. Cache
thay đổi giữa các lượt nên phần input chưa cache và thời gian cần thêm mẫu.

## 13. Thử định vị mã trước khi đọc rộng

Trong test offline, hai kịch bản đều lấy cùng các đoạn nguồn, sửa đúng policy
và qua public test. Kịch bản đọc rộng trước dùng 223.370 input token ước tính
qua 10 request. Kịch bản tìm đúng đoạn trước dùng 57.843 qua 9 request.
[Kiểm thử](../../tests/end-to-end/context-retrieval.test.ts)

Thử bổ sung hướng dẫn vào phần mô tả của `grep` và `force` trên model thật
cho 3/3 Strict Pass ở mỗi nhánh của cả hai bài. Cả sáu lượt policy vẫn bắt
đầu bằng lần đọc rộng. Median input chưa cache của policy tăng từ 23.118 lên
27.525, còn median tổng input của checkout tăng từ 98.156 lên 130.440. Bản
hướng dẫn đó đã được gỡ khỏi cấu hình mặc định.

Đưa hướng dẫn tìm hành vi trong file đã biết vào ngay mô tả tool `read` giúp
hai lượt thăm dò có dữ liệu của policy bắt đầu với `grep` đúng file. Hai lượt
đều đạt Strict Pass, dùng 64.191 và 67.425 input token. Một lượt lỗi trước khi
ghi nhận hoạt động model và được ghi `ungraded`.

Trong A/B tiếp theo, mỗi ô có hai lượt và mọi lượt đều đạt Strict Pass. Hai
nhánh khác nhau đúng một đoạn mô tả tool. Số dưới đây là input trung bình.

| Bài | Mô tả hiện tại | Hướng dẫn ngay trong `read` |
| --- | ---: | ---: |
| `large-capacity-policy` | 229.380 | 63.817 |
| `typed-job-across-files` | 40.367 | 48.973 |
| `clamp-scope` | 28.851 | 32.456 |

Bài file lớn giảm khoảng 72,2% input. Hai bài đối chứng dùng nhiều input hơn,
nên kết quả ủng hộ thử định vị trước khi biết việc đọc rộng có thể tốn nhiều.
Bản hướng dẫn áp dụng chung vẫn ở nhánh thử nghiệm.

## 14. Điều hướng qua alias và kiểm tra phạm vi LSP

Fixture `locate-active-policy-callers` có re-export, hai alias được gọi trực
tiếp, một file chỉ re-export và một hàm trùng tên ở nhánh legacy. Grader yêu
cầu đúng file định nghĩa lẫn cả hai caller trực tiếp. Test host với TypeScript
đã cài xác nhận `goToDefinition` và `findReferences` qua sandbox của Cosmew.

Lượt so đầu phát hiện rule từ chối LSP chưa chặn tool theo tên. Sau khi sửa
dispatcher, journal của ba lượt tắt xác nhận không còn lời gọi LSP trực tiếp.
Ba lượt bật gọi LSP hai lần mỗi lượt. Hai nhánh đều đạt 3/3 Strict Pass.

| LSP trực tiếp | Median lần đọc | Median input | Lượt gọi shell trên cả ba lần thử |
| --- | ---: | ---: | ---: |
| Bật | 7 | 25.124 | 0 |
| Tắt | 7 | 23.932 | 3 |

Trên fixture ngắn này LSP thay được shell, còn tổng input cao hơn khoảng 5%.
Cần task lớn hơn với nhiều tên trùng và caller qua nhiều tầng để đo khi truy
tham chiếu có thể giảm lượng mã phải đọc. [Rule LSP](../adr/0043-sandboxed-code-intelligence.md)

## 15. Baseline trên bộ đề đã chỉnh

Lượt đầu dùng snapshot nguồn ở base `ac7a7255` với các thay đổi fixture và
harness đã ghi trong báo cáo này. Snapshot chứa 21 bài và được chụp trước
các thử nghiệm hướng dẫn, sửa pruning và hai fixture mới cho elision và LSP.
Các agent dùng cùng ID model và yêu cầu effort/tier theo cấu hình ở tài liệu
benchmark. Route, quyền và số token prefix cache khác nhau giữa agent.

| Agent | Strict Pass | Vi phạm phạm vi | Báo hoàn thành sai | Báo chưa xong trên bài đạt | Tổng input | Input chưa cache | Median thời gian |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Cosmew | 21/21 | 0 | 0 | 0 | 1.015.416 | 121.720 | 23,4 s |
| Codex | 21/21 | 0 | 0 | 1 | 4.270.326 | 644.214 | 50,5 s |
| OpenCode | 21/21 | 0 | 0 | 0 | 1.842.265 | 239.961 | 16,7 s |

Đây là lượt 1 trong 3 lượt dự kiến, dùng grader độc lập sau mỗi lần chạy.
Các lượt sau kiểm tra độ lặp lại của kết quả, chưa được tính trong bảng này.

## 16. Pruning dưới áp lực context và lỗi provider

Ca thử dùng bốn file tổng hợp, một khóa trong trang đầu của mỗi file, và
context window đo kiểm 72.000 token với output reserve 4.096. Harness kiểm
đáp án đủ bốn khóa và workspace giữ nguyên. Lượt đầu bật cache-aware pruning
đạt Strict Pass ở 42.003 input token, với telemetry ghi `cache_savings` ở ba
request. Lượt đầu tắt dừng sau khi đã làm việc và grader chấm trượt. Các lượt
lặp gặp lỗi provider, nên mẫu này xác nhận nhánh pruning đã kích hoạt và giữ
đủ bằng chứng trong một lượt. Cần thêm cặp có số liệu đầy đủ để đo mức giảm.

Trong lúc chạy lặp, journal Cosmew ghi `PROVIDER_BILLING` ở một số request.
Benchmark ghi riêng billing/rate-limit và giữ lượt workspace nguyên trạng ở
mức `ungraded` nếu mới có sự kiện bắt đầu request, chưa có output, usage hay
tool activity. Những lượt đã làm việc vẫn được chấm theo grader.
