# ADR 0191 — Ghi vào file có tên bí mật: hỏi thay vì từ chối cứng

Ngày: 2026-12-09. Trạng thái: accepted (người dùng duyệt). Sửa đổi một dòng của [ADR 0038](0038-claude-style-file-tools.md): "`evaluateWrite` (secrets, `.git`, Futryn state, `.futryn`/`.hannes` denied)".

## Bối cảnh

`evaluateWrite` biến mọi kết quả không phải `allow` của `evaluateRead` thành `deny`, nên `write`/`edit`/`apply_patch` tới `.npmrc`, `.env`, `*.pem`... bị từ chối cứng (`PROTECTED_PATH`) kể cả khi người dùng muốn tạo `.npmrc` chỉ chứa `include=dev`. Đọc cùng các file đó chỉ là `ask` (ADR 0017).

## Quyết định

- Trong workspace hoặc thư mục bổ sung đã tin cậy, một file khớp `SECRET_FILE_RULES` (không thuộc `SECRET_FILE_EXCEPTIONS`) trả `ask` với lý do `secret-file-write` thay vì `deny`. Bảng tên giữ nguyên, không đọc nội dung.
- Vẫn `deny` cứng: `.git`, thư mục state Cosmew/Futryn/Hannes, `.cosmew`/`.futryn`/`.hannes` (kể cả `.cosmew/.env`), file tạm `*-patch-*`, deny rule, và file bí mật nằm ngoài các root ghi được. Che bí mật trong sandbox lệnh và hành vi đọc không đổi.
- Luồng hỏi: `fs-auth` -> `gateway.permission` -> `CosmewClient.requestPermission` với `requiresApproval` và `ignoreAllowRules`. Kết quả:
  - `default` và `acceptEdits`: luôn hỏi (acceptEdits KHÔNG tự duyệt); allow rule `Edit(...)` không bỏ qua câu hỏi.
  - `plan`: từ chối như mọi lần ghi (`kind = edit`).
  - `bypassPermissions`: cho phép không hỏi, giống đọc file bí mật (ADR 0061); ask/deny rule vẫn thắng.
  - Trong patch nhiều file, lý do `secret-file-write` được ưu tiên để một file thường không che câu hỏi.
- Grant "session" của `fs.write` gắn với `scopeKey` (hash chính xác nội dung và đường dẫn patch), nên không bao giờ phủ lên patch/file khác. Dialog không đề nghị "Always" cho lý do này.
- `ApplyPatchRuntime.verifyFile` chỉ ném `PROTECTED_PATH` khi `deny`; `revalidate` sau khi duyệt dùng cùng hàm nên đích còn bị deny (hoặc `writePolicy` deny mới) vẫn bị chặn.

## Checkpoint và diff

- Từ contract `1.114`, checkpoint của file bí mật chỉ chứa metadata và cờ `unrestorable: "secret-file"`. Trường `before` vắng mặt. Giá trị `null` trong checkpoint thông thường vẫn biểu thị file chưa tồn tại.
- Diff preview và receipt chỉ hiển thị metadata thay đổi của file bí mật. Quy tắc này cũng áp dụng cho đích khi chuyển nội dung từ file bí mật.
- Khi tập file cần khôi phục có file bí mật, code rewind và undo báo lý do trước khi ghi file. Người dùng có thể chọn chỉ khôi phục hội thoại. Checkpoint cũ vẫn đọc được và các mục có tên bí mật trong đó cũng bị chặn khi khôi phục. Quy tắc này có hiệu lực cho checkpoint mới và không xóa dữ liệu SQLite đã lưu từ trước.

## Kiểm thử

`tests/contracts/checkpoints.test.ts` kiểm tra hàng SQLite, receipt và rewind của bản vá `.env` đã duyệt. `tests/security/permission-modes.test.ts` (nhóm `secret-named file writes`), `tests/security/file-edit.test.ts`, `tests/security/apply-patch.test.ts`, `tests/contracts/project-branding.test.ts`.
