# ADR 0198: Kho thông tin xác thực gộp (một khoá master trong Keychain)

> **Cập nhật (ADR 0199):** Mặc định trên macOS đã chuyển sang khoá file `0600` (`~/.cosmew/vault.key` + `vault.v1.enc`) với circuit-breaker và tắt auto-quét legacy lúc khởi động để chấm dứt hoàn toàn hộp thoại mật khẩu Apple trên CLI đa binary (`cosmew` / `cosmew-dev` / `bun`). Chế độ một khoá master trong Keychain của ADR này vẫn được giữ nguyên qua `COSMEW_VAULT_BACKEND=keychain`. Xem [ADR 0199](0199-file-key-credential-vault-macos.md).

## Bối cảnh

`SecureVault` lưu mỗi secret thành một mục Keychain riêng (`hannes.provider-auth.v1`). macOS cấp quyền theo **từng mục** và theo **từng chương trình**. Một profile có nhiều tài khoản và 13 MCP server (token OAuth, header, env; khoá dài còn bị chia thành nhiều mảnh) có hơn 50 mục, nên mỗi lần mở Cosmew macOS hiện khoảng 20 hộp thoại mật khẩu. "Always Allow" không giữ được qua các lần chạy (mục bị tạo lại khi token làm mới, hoặc `bun` đổi danh tính khi nâng cấp). Codex và OpenCode lưu token trong file nên không gặp vấn đề này.

## Quyết định

Trên macOS, mọi secret nằm trong một file `vault.v1.enc` (AES-256-GCM, thẻ xác thực 16 byte được ép độ dài, AAD cố định, quyền `0600`, ghi nguyên tử qua file tạm). Chỉ khoá master 32 byte nằm trong Keychain (một mục `vault-master-key-v1`): một mục, một hộp thoại, và "Always Allow" có hiệu lực vì mục này không bị tạo lại.

- Mục Keychain cũ được **di trú khi đọc lần đầu**: ghi vào file rồi xoá mục cũ. Lần di trú đầu vẫn hiện prompt cho từng mục cũ, một lần duy nhất.
- Thất bại theo hướng đóng: file bị sửa, thẻ sai độ dài hoặc **mất khoá master khi file còn tồn tại** đều báo lỗi, không bao giờ ghi đè hay trả dữ liệu rỗng.
- Linux và Windows giữ nguyên backend cũ (không có vấn đề prompt theo mục). `COSMEW_VAULT_BACKEND=keyring` quay lại Keychain từng mục trên macOS.
- Bất biến quyền không đổi: `SecureVault` vẫn là cổng duy nhất; chỉ thay nơi lưu bên dưới.

## Đánh đổi

Tiến trình cùng người dùng đã được phép đọc khoá master thì giải mã được file; mức bảo vệ tương đương việc đã cho phép một chương trình đọc mục Keychain. File chép sang máy khác không đọc được nếu thiếu khoá master. Ghi đồng thời từ nhiều tiến trình Cosmew là "ghi sau thắng" (đọc lại trước mỗi lần ghi, nhưng không có khoá liên tiến trình). Chưa kiểm chứng trên macOS thật với Keychain thật.
