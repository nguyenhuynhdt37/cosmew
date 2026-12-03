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
| Tỉ lệ cache read | 82,5% | 85,2% | 86,8% |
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
