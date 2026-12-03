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

- `cat`, `cd`, `echo`, `false`, `grep`, `head`, `id`, `ls`, `nl`,
  `paste`, `pwd`, `rev`, `seq`, `stat`, `tail`, `tr`, `true`,
  `uname`, `uniq`, `wc`, `which`, `whoami`. `cd` cần một đích literal.
  `grep` và `ls` loại các cờ dereference có thể đi qua symlink khi duyệt.
- `find` loại `-exec`, `-execdir`, `-ok`, `-okdir`, `-delete`, `-fls`,
  `-fprint*`, `-fprintf`, `-files0-from`, `-L` và `-follow`.
- `rg` loại `--pre`, `--hostname-bin`, `--search-zip` / `-z`,
  `--follow` / `-L`.
- `git status|log|diff|show|branch` với cờ chỉ đọc đã biết. `branch` chỉ
  liệt kê. `--output`, `--ext-diff`, `-c`, `--exec-path` và các cờ
  chưa biết đi theo luồng thường.
- `sed -n Np` hoặc `sed -n M,Np`, với file đầu vào tùy chọn.
- `base64` loại `-o` / `--output`.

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

Shell và REPL không có script vẫn hỏi. Danh sách gồm `bash`, `sh`, `zsh`,
`fish`, `dash`, `ksh`, `csh`, `tcsh`, `pwsh`, `powershell`, `cmd`,
`nu`, `python`, `python3`, `ipython`, `node`, `bun`, `deno`, `irb`,
`ruby`, `perl`, `php`, `lua`, `R`, `psql`, `mysql`, `sqlite3`,
`redis-cli`, `mongo`, `mongosh`, `ssh`, `telnet`, `nc`, `ftp`,
`sftp`, `su`, `sudo`, `doas`, Docker `exec` / `run` tương tác và
`kubectl exec`. Wrapper và lệnh ghép hoặc opaque vẫn hỏi. Poll và tín hiệu
đến terminal do phiên sở hữu tiếp tục được phép. Nếu bật lại sandbox thì
stdin thường vào phiên đã chạy ngoài sandbox vẫn bị từ chối. Phiên chạy trong
sandbox tiếp tục theo policy launch hiện có.

## Upstream

Tham chiếu Codex `is_known_safe_command` và `is_safe_to_call_with_exec` trong
`codex-rs/shell-command/src/command_safety/is_safe_command.rs` và
`codex-rs/core/src/tools/handlers/unified_exec/write_stdin.rs`. Revision dự kiến
cho classifier là `090be4df0724cdef5758e6a0934ba557af8b6bbe`, cùng revision với
parser và classifier hiện có. Ngày tra cứu 2026-12-04. **Needs verification**
cho parity chính xác tại revision đó và hành vi stdin upstream.
[Codex source](https://github.com/openai/codex/tree/090be4df0724cdef5758e6a0934ba557af8b6bbe/codex-rs)
