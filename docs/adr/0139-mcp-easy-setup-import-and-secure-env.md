# ADR 0139 — Thiết lập MCP từ snippet, nhập cấu hình và lưu bí mật

Hợp đồng chung 1.79. Schema SQLite giữ nguyên. Dựa trên [ADR 0068](0068-user-mcp-connect.md) và [ADR 0102](0102-mcp-manager.md).

## Bối cảnh

Người dùng thường nhận URL, lệnh hoặc đoạn cấu hình MCP từ README. Trước đây CLI nhận lệnh và URL nhưng thiếu chỗ nhập biến môi trường. Khi sửa một server stdio mà không gửi lại `env`, manager làm mất các biến đã lưu. Cấu hình cũ cũng có thể chứa API key hoặc HTTP header ở dạng văn bản thuần.

## Quyết định

- Parser thuần nhận URL HTTP(S), lệnh argv có dấu trích dẫn, một số lệnh `mcp add`, JSON/JSONC và TOML Codex. Giới hạn 64 KiB UTF-8 và tối đa 32 mục. Lệnh có toán tử shell ngoài dấu trích dẫn hoặc có nhiều dòng bị từ chối. Stdio nhận executable và argv riêng. Endpoint SSE đời cũ được đánh dấu để người dùng biết Cosmew sẽ thử Streamable HTTP.
- `import-scan` đọc danh sách hữu hạn các tệp cấu hình **cấp người dùng** của Claude Code, Claude Desktop, Cursor, Codex, VS Code, Gemini CLI và OpenCode. Dùng `CODEX_HOME` nếu đã đặt. Bỏ qua cấu hình trong workspace, cả khi thư mục cha là liên kết trỏ vào workspace. Chỉ đọc tệp thường, từ chối liên kết ở thành phần cuối và giới hạn từng tệp 1 MiB. Với Claude Code, chỉ đọc mục MCP cấp cao nhất. Kết quả đánh dấu mục trùng tên, URL hoặc executable kèm argv. Quá trình xem trước không kết nối, cài đặt hoặc khởi chạy server.
- CLI cho xem tên, nguồn và đích trước khi xác nhận. `mcp import --from ID` giới hạn nguồn. `--all` xác nhận chung, còn mặc định trên terminal xác nhận từng mục khi có nhiều mục. `--yes` cho phép lưu các mục đủ điều kiện, kể cả qua pipe. `mcp add --from-stdin` nhận snippet qua stdin, dùng nhập ẩn với Ctrl+D trên terminal, và hỗ trợ `--yes` để xác nhận khi dùng pipe. `mcp env NAME` xem các biến đã cấu hình, `KEY=` xóa biến và `KEY --secret` mở lời nhắc nhập ẩn.
- `parse`, `import-scan`, `set-env`, `set-headers` và `secure-env` là thao tác quản lý của người dùng trên `manageMcp` qua SDK/IPC. `add` và `edit` nhận map bí mật riêng khi cần. Cập nhật stdio giữ lại môi trường nếu thao tác sửa bỏ qua trường đó. Header tự giữ lại khi URL không đổi. Snapshot chỉ hiện kiểu giá trị và văn bản thuần đã lọc của mục không giống bí mật.

## Lưu và giải tham chiếu

- Giá trị giống bí mật trong env/header đi qua `FileMcpAuthStore` và `CredentialVault`. Ví dụ, `"API_KEY": "cosmew-keyring:<uuid>"` trong `mcp.json` chỉ lưu ID ngẫu nhiên. ID được ràng buộc với thư mục trạng thái, tên server, trường env/header và tên biến. Bản ghi riêng với OAuth và thông tin xác thực model. Lỗi keyring làm thao tác lưu thất bại, với hướng dẫn dùng `${VAR}` nếu thích hợp.
- Khi xem trước, backend giữ giá trị trong bộ nhớ tối đa 10 phút và trả `cosmew-import:<uuid>` cho mục cần bảo mật. Tham chiếu xem trước gắn với tên server, executable và argv hoặc URL, cùng tên trường. Lần xem trước mới cùng loại thay thế lần trước. Chỉ dùng tham chiếu để lưu cấu hình đã xem và chuyển sang tham chiếu keyring. Tệp cấu hình không ghi tham chiếu xem trước.
- Manager ghi bản ghi vault mới trước khi cập nhật tệp nguyên tử theo phiên bản đọc. Nếu cập nhật thất bại, manager dọn các bản ghi vừa tạo. Khi thay hoặc xóa mục cấu hình, manager xóa bí mật cũ sau khi cập nhật tệp. Nếu thao tác xóa trong keyring thất bại sau khi đã cập nhật tệp, manager báo lỗi lưu trữ.
- Ngay trước khi khởi chạy stdio hoặc kết nối HTTP, backend giải tham chiếu keyring và `${VAR}` / `${VAR:-default}` từ môi trường host cho `mcp.json` cấp người dùng. Phần mặc định giống bí mật cũng được đưa vào vault. Chuỗi kết quả không được đánh giá lại hay mở rộng bằng shell. Mục thiếu giá trị chặn lần kết nối và báo `Missing value for <tên biến>`. Backend đăng ký giá trị đã giải với redactor trước khi mở transport.
- Cấu hình văn bản thuần hiện có tiếp tục được đọc. `secure-env` chuyển giá trị giống bí mật sang keyring. Cấu hình workspace không cấp quyền chạy hoặc quyền dùng bí mật. Các call của model tiếp tục qua ToolDispatcher.

## Trải nghiệm `/mcp` trong TUI

- Trang trống dẫn người dùng dán URL, lệnh hoặc đoạn JSON, nhập cấu hình từ công cụ được phát hiện, xem server đề xuất hoặc thiết lập thủ công. Khi đã có server, `Add server…` và `/mcp add` mở cùng màn hình dán. Mỗi lần mở dialog gọi `import-scan` một lần, song song với tải danh sách. Nguồn trống và không có lỗi được ẩn. Dòng nhập chỉ xuất hiện khi tìm được cấu hình mới.
- Ô dán giữ nguyên xuống dòng và che nội dung trước khi phân tích vì snippet có thể chứa token. Người dùng xem đích kết nối hoặc lệnh, sửa tên và giá trị thiếu, rồi xác nhận. Esc quay một bước hoặc hỏi trước khi bỏ bản nháp. Với giá trị bí mật đã phân tích, đổi tên server cần nhập lại giá trị vì tham chiếu tạm ràng buộc với tên cũ.
- Danh sách nhập nhóm theo tệp nguồn, bỏ chọn và vô hiệu hóa mục đã có. Space hoặc phím trái/phải đổi lựa chọn. Phím `a` chọn tất cả hoặc bỏ hết. TUI hỏi các giá trị cần bổ sung trước khi xác nhận. Mỗi lần lưu có kết quả riêng, do đó lỗi ở một mục không làm mất các mục đã thêm.
- Luồng dán và nhập lưu server ở trạng thái tắt. Hành động `Connect` bật server và mới bắt đầu chạy lệnh hoặc kết nối HTTP. Chi tiết server ghi trạng thái và bước tiếp theo, kèm ước tính token metadata khi có tên và mô tả tool. Snapshot hiện tại chưa có thông tin nạp tool theo nhu cầu.
- Chi tiết server cho xem, thêm, sửa, xóa biến môi trường hoặc HTTP header. Giá trị nhập được che. Tham chiếu môi trường chỉ hiển thị tên biến, giữ kín giá trị và giá trị mặc định. Chuỗi rỗng của mục thường vẫn là giá trị hợp lệ. `Move secrets to keychain` xuất hiện khi snapshot còn giá trị bí mật dạng văn bản thuần. Sửa lệnh giữ các biến hiện có.
- Chẩn đoán và phím tắt đưa người dùng tới đăng nhập, nhập giá trị thiếu, sửa URL hoặc thử kết nối lại. Stdio phân biệt không tìm thấy executable và exit code trước initialize. Chỉ quan sát sự kiện đóng của tiến trình đã do SDK tạo. Kiểm tra nguồn cục bộ ngày 2026-12-01 tại `@modelcontextprotocol/sdk@1.32.2/dist/esm/client/stdio.js` theo `bun.lock`. Với HTTP, chỉ chuyển tiếp mã trạng thái chọn lọc và nhãn lỗi chứng chỉ cố định. Nội dung phản hồi và stderr không đi vào chẩn đoán.

## Nguồn định dạng và phạm vi kiểm chứng

Mốc tham chiếu 2026-11-30. Trang tài liệu rolling không có revision cố định trong bằng chứng của đợt này.

| Nguồn                                                                                                                | Phần định dạng tham chiếu                                                      |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| [Claude Code MCP](https://code.claude.com/docs/en/mcp)                                                               | Scope user, `mcpServers`, các wrapper và biến môi trường                       |
| [Claude Desktop, MCP docs 2026-07-28](https://modelcontextprotocol.io/docs/2026-07-28/develop/connect-local-servers) | `claude_desktop_config.json` và `mcpServers`                                   |
| [Cursor MCP](https://cursor.com/docs/mcp)                                                                            | `~/.cursor/mcp.json` và `mcpServers`                                           |
| [Codex MCP](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)                                                   | `mcp_servers`, `env` và `bearer_token_env_var` và vị trí tùy biến `CODEX_HOME` |
| [VS Code MCP configuration](https://code.visualstudio.com/docs/copilot/reference/mcp-configuration)                  | `servers` và `${input:…}`                                                      |
| [Gemini CLI MCP](https://geminicli.com/docs/tools/mcp-server/)                                                       | `mcpServers`, `httpUrl` và lệnh thêm server                                    |
| [OpenCode MCP servers](https://opencode.ai/docs/mcp-servers/)                                                        | `mcp`, `type`, argv `command` và `environment`                                 |

### Needs verification

Cần kiểm chứng đường dẫn và hành vi filesystem trên Windows/Linux, biến thể VS Code lưu trong `settings.json`, các trường tương thích ngoài tài liệu và kết nối với server thật. Fixture kiểm tra parser, tệp user, dữ liệu ghi sau xác nhận, dọn vault, chặn startup khi thiếu bí mật và hành vi khi keyring lỗi. Vault fixture không chứng minh tương thích keyring hệ điều hành.

### Bằng chứng PTY và keychain thật (2026-12-01)

TUI thật trong PTY 100×34: `/mcp` → Import từ config Codex giả (`CODEX_HOME`) → Confirm →
Connect → Advanced → Remove, và Paste JSON README qua bracketed paste. Keychain macOS thật
(`SecureVault`): `mcp.json` chỉ giữ `cosmew-keyring:<id>`, server fixture nhận giá trị từ
`${VAR}` và giá trị thường, Remove để lại 0 giá trị (đọc lại qua `FileMcpAuthStore`). Lần chạy
phát hiện và đã sửa: nút Confirm mặc định là "Back to review" (Enter lặp vô hạn), nhãn
"stdio/HTTP", "Disabled" cho server vừa thêm, câu xoá khó hiểu. `HOME` giả làm keychain macOS
không truy cập được: đây là giới hạn của môi trường test, không phải của sản phẩm.
