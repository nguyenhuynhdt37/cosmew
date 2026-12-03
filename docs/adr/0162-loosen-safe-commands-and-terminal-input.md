# ADR 0162 — Bỏ prompt cho lệnh đọc an toàn và stdin của chương trình đã duyệt

- Đã triển khai quyết định ngày 2026-12-04.
- Bổ sung [ADR 0061](0061-claude-code-permissions-and-sandbox.md) và [ADR 0081](0081-sandbox-defaults-like-claude-code.md). Giữ nguyên phiên bản contract.

So sánh cùng model ghi nhận `cosmew exec` ở `acceptEdits` đã từ chối
`git status --short; ls -a` và phím `x` gửi vào TUI chạy bằng `bun src/menu.ts`.
Agent vì vậy thiếu kết quả xác minh. [Báo cáo ngày 2026-12-03](../delivery/agent-compare-report-2026-12-03.md)

## Lệnh đọc an toàn

Trên POSIX, dispatcher tự duyệt lệnh đọc đã nhận diện trong `default`,
`acceptEdits`, chế độ quyền `plan`, `bypassPermissions` và exec không TTY.
Tất cả lệnh thành phần phải đạt, kể cả khi nối bằng `&&`, `||`, `;` hoặc
`|`. Dùng cùng parser tree-sitter cho argv literal. Chuyển hướng, phép thế,
subshell, glob không parse được, wrapper shell, login shell và tên executable
có đường dẫn vẫn theo luồng quyền thông thường. Windows giữ luồng hiện có
do shell có thể là PowerShell hoặc cmd.

Danh sách tên và các dạng được xét:

- `cat`, `head`, `nl`, `paste`, `rev`, `stat`, `tail`, `wc` nhận file đầu vào
  và xuất ra stdout. `tail` với cờ follow cần duyệt vì có thể mở lại đường dẫn
  sau khi dispatcher đã kiểm tra file. `wc --files0-from` của GNU cần duyệt
  vì danh sách file đầu vào được đọc gián tiếp.
- `echo`, `false`, `id`, `pwd`, `seq`, `tr`, `true`, `uname`, `which`,
  `whoami` không có đối số file đầu ra. `cd` chỉ chuyển thư mục của shell
  đang chạy lệnh và cần một đích literal.
- `uniq` chỉ được tự duyệt khi có tối đa một toán hạng đầu vào. Toán hạng
  thứ hai của `uniq` là file đầu ra.
- `grep` và `ls` xuất ra stdout. Các cờ có thể đi theo symlink khi duyệt
  cây thư mục, gồm `grep -R`, `grep -S` trên BSD và `ls -L`, cần duyệt.
- `find` loại `-exec`, `-execdir`, `-ok`, `-okdir`, `-delete`, `-fls`,
  `-fprint*`, `-fprintf`, `-files0-from`, `-L` và `-follow`.
- `rg` loại `--pre`, `--hostname-bin`, `--search-zip` / `-z`,
  `--follow` / `-L`.
- `git status|log|diff|show|branch` với cờ chỉ đọc đã biết. `branch` chỉ
  liệt kê. `--output`, `--ext-diff`, `-c`, `--exec-path` và các cờ
  chưa biết đi theo luồng thường. Kiểm tra cả các đối số sau `--` vì cờ
  có đối số có thể nhận `--` làm giá trị.
- `sed -n Np` hoặc `sed -n M,Np`, với file đầu vào tùy chọn.
- `base64` chỉ cho phép xuất ra stdout. `-o` và `--output` của BSD,
  kể cả dạng gộp hoặc viết tắt, cần duyệt.

Rà soát ngày 2026-12-04 dựa trên `man(1)` của các tiện ích BSD/macOS,
Git 2.39.3 và cú pháp tiện ích GNU tương ứng. Các dạng trên dùng stdout
cho kết quả, trừ các toán hạng và cờ ghi đã được loại khỏi luồng tự duyệt.

`find`, `ls -R` / `--recursive`, `grep` đệ quy và các truy vấn cây Git
cần duyệt khi policy hiện hành có bất kỳ Read deny/ask rule nào hoặc khi
`COSMEW_SANDBOX_HIDE_SECRETS` được đặt. `rg` cũng cần duyệt trong các điều
kiện đó nếu tìm từ cwd, có đích là thư mục hoặc không xác định được mọi đích
tìm là file. Đích file tường minh vẫn qua Read deny/ask và kiểm tra tên bí mật.

Deny rule thắng cả với lệnh trong danh sách. Ask rule tường minh, đối số
đường dẫn ngoài các thư mục làm việc, file cần duyệt và
`dangerouslyDisableSandbox` vẫn yêu cầu người dùng. Dispatcher chuẩn hóa
và kiểm tra lại các đường dẫn trước khi chạy. Cwd ngoài workspace, lệnh
thuộc sandbox exclusion, workflow Plan/Review, subagent chỉ đọc, dữ liệu
settings chưa được tin cậy và lệnh không đủ điều kiện giữ policy tương ứng.
Sandbox đang bật vẫn áp dụng giới hạn OS và từ chối khi backend không hoạt
động. Các quyết định tự duyệt đi vào audit với lý do `known-safe-command`.

Hướng dẫn `exec_command` gửi cho model nêu rõ lệnh đọc đã nhận diện chạy được
trong chế độ `plan`. Thay đổi câu hướng dẫn này làm đổi SHA-256 của request
trong `tests/contracts/r01-verification.test.ts` ở cả hai trạng thái Fast Mode.
SHA-256 của chuỗi sự kiện vẫn giữ nguyên.

Runtime POSIX chạy lệnh tự duyệt với môi trường đã lọc và ưu tiên tiện ích
hệ thống. Git đọc metadata từ repo qua common dir tạm có config do host
kiểm soát. Cách này chặn fsmonitor, filter, hook, external diff và lazy fetch
do repo cấu hình. Git chạy ở dạng này bỏ qua cấu hình tùy biến của repo/người
dùng và không kiểm tra thay đổi trong submodule. Repo thật giữ index, objects
và refs gốc.

## Terminal đã duyệt

Dispatcher lưu bằng chứng trong bộ nhớ khi một launch đã được phép thực sự
trả về session ID. Bằng chứng gắn với dispatcher, conversation, runtime, cwd,
lệnh và sandbox lúc chạy, mất hiệu lực khi thu hồi quyền. Sau một launch
ngoài sandbox, stdin cho chương trình đơn như `bun src/menu.ts`,
`python app.py` và `node x.js` được tự duyệt và ghi audit với lý do
`stdin-approved-program`. Phiên do đường khác tạo vẫn theo luồng quyền cũ.

Danh sách tự duyệt gồm `node`, `bun` (gồm `bun run`), `deno run`, `python`,
`python3`, `python3.x`, `ruby`, `perl`, `php` (gồm `-f`), `Rscript`, `tsx`
và `ts-node` khi có đối số trỏ đến file script thường chỉ có một hard link,
với đích sau khi phân giải symlink nằm trong workspace hoặc thư mục bổ sung
đã tin cậy. Cả `bun <script>` lẫn `bun run <script>` cần duyệt từng lần nhập
nếu bất kỳ `package.json` nào từ cwd đến gốc workspace (hoặc gốc hệ thống
tệp) không đọc hoặc parse được, hoặc có mục trong `scripts` với tên trùng
chính xác đối số. Executable gọi trực tiếp như `./app` hay `bin/tool` cũng
cần duyệt từng lần nhập.

Cờ tương tác hoặc inspect, editor, pager, debugger, shell, REPL, wrapper
và lệnh ghép hoặc opaque đều qua luồng duyệt stdin thông thường. Poll và
tín hiệu đến terminal do phiên sở hữu tiếp tục được phép. Khi bật lại sandbox,
stdin thường vào phiên chạy ngoài sandbox bị từ chối. Phiên chạy trong sandbox
tiếp tục theo policy launch hiện có.

## Upstream

Tham chiếu Codex `is_known_safe_command` và `is_safe_to_call_with_exec` trong
`codex-rs/shell-command/src/command_safety/is_safe_command.rs` và
`codex-rs/core/src/tools/handlers/unified_exec/write_stdin.rs`. Revision dự kiến
cho classifier là `090be4df0724cdef5758e6a0934ba557af8b6bbe`, cùng revision với
parser và classifier hiện có. Ngày tra cứu 2026-12-04. **Needs verification**
cho parity chính xác tại revision đó và hành vi stdin upstream.
[Codex source](https://github.com/openai/codex/tree/090be4df0724cdef5758e6a0934ba557af8b6bbe/codex-rs)
