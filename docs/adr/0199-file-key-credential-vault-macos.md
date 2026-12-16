# ADR 0199: Khoá file 0600 mặc định cho vault mã hoá trên macOS và circuit-breaker chống bão hộp thoại Keychain

## Trạng thái

Đã chấp nhận (thay thế mặc định macOS của [ADR 0198](0198-consolidated-credential-vault.md); giữ `COSMEW_VAULT_BACKEND=keychain` và `COSMEW_VAULT_BACKEND=keyring` làm tuỳ chọn tường minh).

## Bối cảnh & Bằng chứng thực tế trên macOS

Kiểm chứng thực tế khi chạy `cosmew-dev` (`bun`) trên macOS với profile có nhiều tài khoản và 13 MCP server cho thấy mô hình lưu khoá master trong Apple Keychain của ADR 0198 vẫn gây bão hộp thoại nhập mật khẩu liên tục do 4 nguyên nhân chồng chéo:

1. **Bản chất `SecKeychain` với CLI đa binary:** `@napi-rs/keyring` dùng API Keychain gắn ACL theo chữ ký nhị phân thực thi. `cosmew` (compiled `cosmew-darwin-arm64`) và `cosmew-dev` (`/Users/huynh/.bun/bin/bun`, `Info.plist=not bound`) có danh tính ký khác nhau; mỗi lần chuyển giữa hai bản hoặc nâng cấp `bun`/`cosmew`, macOS đều yêu cầu nhập mật khẩu lại.
2. **Tự động quét legacy Keychain lúc khởi động (`--connect-mcp`):** `EncryptedFileVault.get()` tự động gọi `openLegacy(key).getPassword()` mỗi khi key chưa có trong `vault.v1.enc`. Khi 5 HTTP MCP server (mỗi OAuth token bị chia 3–4 mảnh multipart) + 1 tài khoản còn tham chiếu item Keychain do phiên bản cũ tạo ra, một lần mở ứng dụng kích hoạt hơn 20 hộp thoại mật khẩu nối tiếp.
3. **Thiếu circuit-breaker khi người dùng bấm Cancel/Deny:** Khi lời gọi `vault-master-key-v1` (hoặc legacy item) bị từ chối, `EncryptedFileVault` không ghi nhớ lỗi; 15–20 tác vụ đang xếp hàng trong `serial()` cùng các lượt snapshot/reconnect lặp lại yêu cầu Keychain không dừng.
4. **Truy vấn Keychain thừa khi xóa:** `EncryptedFileVault.remove()` luôn gọi `openLegacy(key).deleteCredential()` xuống Keychain kể cả khi chạy chế độ file mã hoá.

## Quyết định

1. **Mặc định macOS (`COSMEW_VAULT_BACKEND=file` hoặc bỏ trống):**
   - Toàn bộ secret tiếp tục được mã hoá AES-256-GCM (thẻ 16 byte, AAD cố định) trong `~/.cosmew/vault.v1.enc` (`0600`, ghi nguyên tử qua file tạm `O_CREAT | O_EXCL`).
   - Khoá master 32 byte lưu tại `~/.cosmew/vault.key` (mode `0600`, trong `~/.cosmew` mode `0700`, tạo nguyên tử `flag: 'wx'` xử lý race `EEXIST`, từ chối cứng symlink / quyền mở POSIX `0o077` / nội dung sai độ dài). `vault.key` vừa nằm trong `SENSITIVE_HOME_PATHS` (`.cosmew`) vừa khớp `SECRET_FILE_RULES` (`.key`).
   - Tương đương mức bảo vệ thực tế của Codex CLI (`~/.codex/auth.json`), OpenCode (`auth.json`) và khoá SSH (`~/.ssh/id_*`), đảm bảo **0 hộp thoại mật khẩu Apple** trên mọi binary (`cosmew`, `cosmew-dev`, `bun`, nâng cấp, SSH/background).
2. **Nâng cấp mượt 1 lần từ ADR 0198 (fail-closed):**
   - Nếu `vault.v1.enc` đã tồn tại nhưng `vault.key` chưa có, lần mở đầu đọc `vault-master-key-v1` từ Keychain tối đa 1 lần (qua circuit-breaker), xác thực 32 byte và ghi nguyên tử ra `vault.key` (`0600`). Nếu thiếu khoá hoặc bị từ chối, báo lỗi đóng — tuyệt đối không ghi đè `vault.v1.enc`.
3. **Circuit-breaker chống bão hộp thoại & tắt auto-quét legacy khi khởi động:**
   - Lỗi đọc master key được cache cho toàn phiên (`masterKeyFailure`) để 20 lời gọi đồng thời chỉ chạm Keychain tối đa 1 lần.
   - `fileKeyEncryptedEntryOpener` và `encryptedFileEntryOpener` mặc định đặt `migrateLegacyOnRead: false` và `deleteLegacyOnRemove: false` — không bao giờ tự động quét legacy Keychain lúc khởi động.
   - Bổ sung lệnh tường minh `cosmew auth migrate-vault [--dry-run] [--delete-legacy] [--json]` để người dùng chủ động di trú credential cũ (gồm cả multipart chunks) từ Keychain sang `vault.v1.enc` khi cần; `--dry-run` không chạm Keychain.
4. **Tương thích ngược & nền tảng khác:**
   - `COSMEW_VAULT_BACKEND=keychain` bật lại ADR 0198 (một master key trong Keychain, đã có circuit-breaker và tắt auto-quét legacy).
   - `COSMEW_VAULT_BACKEND=keyring` bật lại Keychain từng mục cũ.
   - Linux (Secret Service) và Windows (Credential Manager) giữ nguyên mặc định, có thể opt-in `COSMEW_VAULT_BACKEND=file`.

## Đánh đổi

Bất kỳ tiến trình nào chạy cùng tài khoản macOS có quyền đọc `~/.cosmew/` đều có thể đọc cả `vault.key` và `vault.v1.enc` (tương đương mức bảo vệ sau khi bấm "Always Allow" cho `bun` ở ADR 0198 và tương đương `~/.ssh` / Codex / OpenCode). Sandbox của Cosmew luôn khoá đọc và khoá ghi `~/.cosmew` và mọi file `.key`.
