# ADR 0143 — Format tệp đã sửa trước khi ghi

Ngày 2026-12-01. Trạng thái Đã triển khai. Hợp đồng 1.81.

## Quyết định

`edit`, `multiedit`, `write` và `apply_patch` đi qua cùng pipeline ở ToolDispatcher. Sau khi lập patch plan và chạy `PreToolUse`, dispatcher chọn formatter cho đích có nội dung mới. Formatter nhận chuỗi dự kiến qua stdin và trả UTF-8 qua stdout. Dispatcher cập nhật nội dung, diff và khóa duyệt trên cùng plan. Prompt ghi tệp hiển thị diff cuối cùng. Checkpoint, apply và ReadLedger dùng cùng nội dung đã duyệt. `/undo` và `/redo` khôi phục snapshot qua luồng của ADR 0141. Xóa tệp, LSP rename và khôi phục checkpoint bỏ qua formatter.

Các formatter được phát hiện lười một lần cho mỗi phiên và workspace, bằng kiểm tra tệp ở gốc dự án và đọc marker có giới hạn. Chọn cấu hình người dùng trước preset, sau đó chọn formatter có chương trình khả dụng theo thứ tự preset. Prettier dùng dependency hoặc config cùng binary cục bộ. Biome cần `biome.json` hoặc `biome.jsonc` cùng binary cục bộ. Gofmt dùng PATH, còn rustfmt cần `Cargo.toml` và dùng edition khai báo hoặc 2021. Ruff dùng `pyproject.toml`, `ruff.toml` hoặc `.ruff.toml`. Black dùng `[tool.black]` khi dự án chưa cấu hình Ruff. Clang-format dùng `.clang-format` và shfmt dùng `.editorconfig` hoặc `.shfmt.conf`. Các formatter trên PATH dùng thư mục tuyệt đối ngoài workspace.

Trong `~/.cosmew/settings.json`, `autoFormat` mặc định true và có thể đổi tại **Format edited files** trong `/config`. TOML được đọc từ `~/.cosmew/config.toml` cùng loader với LSP. Ví dụ người dùng đặt:

```toml
[formatter]
enabled = true

[formatter.custom]
command = ["/usr/local/bin/custom-format", "--stdin", "{path}"]
extensions = [".txt"]

[formatter.prettier]
disabled = true
```

`{path}` là đường dẫn tương đối của đích. Mỗi phần tử trong `command` là một đối số riêng. `enabled = false` tắt toàn bộ formatter. Các tệp cấu hình của dự án dùng để nhận diện preset và được chương trình formatter đọc khi thực thi. Override lệnh chỉ lấy từ cấu hình cấp người dùng.

## Quyền và lỗi

Formatter dùng quyền `process.execute` và các rule Bash/Tool đã có. Formatter từ `node_modules/.bin` của dự án cần người dùng duyệt rõ ràng một lần hoặc cả phiên cho từng dấu vân tay, kể cả khi bật `sandbox.autoAllowBashIfSandboxed`, có rule allow hoặc đang ở chế độ `bypassPermissions`. Prompt hiển thị tệp, formatter và argv, đồng thời giải thích rằng chương trình sẽ chạy mã của dự án trong cấu hình và plugin. Formatter từ PATH và override trong cấu hình người dùng vẫn theo chính sách duyệt lệnh hiện có. Từ chối được ghi nhớ theo mã formatter trong phiên của workspace và tiếp tục áp dụng khi cấu hình thay đổi.

Quyền duyệt cả phiên gắn với formatter, root của workspace, phiên, binary, chính sách sandbox và dấu vân tay SHA-256. Với mỗi tệp đích, dispatcher tính dấu vân tay từ nội dung các tệp cấu hình đã biết của formatter trên đường từ thư mục chứa tệp đích đến gốc workspace, gồm cả `package.json` với formatter JavaScript. Giới hạn độ sâu là 32 cấp dưới gốc và mỗi tệp cấu hình được đọc tối đa 1 MiB. Với formatter cục bộ, dấu vân tay còn bao gồm đường dẫn thực và thông tin `stat` của `package.json` trong package và tệp thực thi. Dispatcher tính dấu vân tay trước khi xét quyền và kiểm tra lại cùng chính sách, binary, quyền đọc nguồn và preimage ngay trước khi chạy. Nếu vượt giới hạn, không thể xác minh đầy đủ hoặc dấu vân tay thay đổi trong lúc chờ duyệt, dispatcher bỏ qua bước format của lần gọi đó. Lần format sau cần quyết định mới cho dấu vân tay mới.

Khi biên nhận ghi tệp xác nhận thay đổi vào bất kỳ thư mục `node_modules/` nào hoặc vào tệp có tên cấu hình formatter đã biết ở bất kỳ cấp nào, dispatcher thu hồi mọi quyền duyệt formatter cả phiên của workspace. Nếu thay đổi xảy ra trong lúc chờ duyệt, lần gọi đó bỏ qua format. Quyết định từ chối đã ghi nhớ vẫn có hiệu lực.

Plan, luồng phân tích, agent chỉ đọc và subagent bị profile chặn `exec_command` bỏ qua formatter. Headless sử dụng quyết định tự động hiện có và bỏ qua bước format khi cần prompt. `COSMEW_COMMAND_BACKEND=none` tắt bước thực thi.

Native runtime chạy argv tuyệt đối trực tiếp qua bộ giám sát tiến trình. Sandbox bật dùng profile dịch vụ chỉ đọc, khóa cả HOME/TMPDIR riêng và tắt mạng, kể cả proxy và loopback. Rule deny hiện tại vẫn áp dụng. Exclusion và escape dành cho lệnh Bash của model không cấp đường thoát cho formatter tự động. Khi sandbox tắt, quyền chạy áp dụng theo thiết lập lệnh thông thường và prompt nêu rõ formatter cùng config dự án chạy với quyền của người dùng. Cả hai chế độ dùng môi trường tối thiểu. Dữ liệu stdout chỉ đi vào patch plan. Thông báo và diff đi qua redaction hiện có.

Lease tối đa 10 giây, tổng stdout/stderr tối đa 2 MiB, và giới hạn 1 MiB cho nội dung UTF-8 được chấp nhận để snapshot và undo luôn đọc được kết quả. Output rỗng, NUL, sai UTF-8, quá cỡ, lỗi launch, timeout, mã thoát khác 0 và từ chối giữ nội dung trước bước format. Receipt JSON thêm tối đa một trường `format` ngắn. Nếu nhiều tệp có trạng thái khác nhau, receipt ưu tiên lỗi đầu tiên. Diff riêng của nội dung đã format chỉ hiện ở prompt ghi. Receipt giữ thống kê dòng của các tệp đó.

Phạm vi đợt này là root của workspace đang chạy tool. Đích ngoài root và nguồn move ngoài root giữ luồng patch thông thường vì formatter chạy trước bước cấp quyền theo thao tác cho đường dẫn ngoài workspace. Formatter tự nạp các tệp được import và mã plugin theo cách của từng chương trình. Rủi ro còn lại là lệnh shell đã được người dùng duyệt có thể sửa các tệp nội bộ sâu trong `node_modules/` ngoài manifest và tệp thực thi. Những tệp nội bộ đó nằm ngoài dấu vân tay, nên thay đổi có thể tiếp tục chạy dưới quyền duyệt cũ. Trên Windows, shim `.cmd` của npm được bỏ qua để giữ luồng argv trực tiếp.

## Bằng chứng

Test fixture dùng Bun qua stdin/stdout, bao gồm checkpoint/undo/redo và các trường hợp từ chối, timeout, dữ liệu vượt giới hạn hoặc sai mã hóa. Test Prettier chạy khi binary của repository có sẵn. Test Seatbelt có điều kiện theo kết quả probe sandbox. Linux bubblewrap và Windows: Needs verification trên host tương ứng. Đây là hành vi parity theo yêu cầu F1, phiên bản upstream cần kiểm tra trực tiếp (Needs verification). [OpenCode Formatters](https://opencode.ai/docs/formatters/).
