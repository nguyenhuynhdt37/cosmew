# Changelog

Mỗi bản phát hành của Cosmew có một mục ở đây: sửa gì, thêm gì, người dùng cần làm gì khi nâng cấp, và phần nào chưa kiểm chứng. Workflow release (`.github/workflows/release.yml`) lấy đúng mục `## [x.y.z]` của phiên bản đang phát hành làm ghi chú GitHub Release và dừng nếu mục đó thiếu hoặc rỗng (`scripts/release-notes.ts`). Thay đổi chưa phát hành ghi dưới `## [Unreleased]`; khi bump version, đổi tiêu đề đó thành `## [x.y.z] - YYYY-MM-DD` và mở một mục `[Unreleased]` mới.

Các bản v0.5.0 trở về trước: xem [GitHub Releases](https://github.com/nguyenhuynhdt37/cosmew/releases) và lịch sử commit.

## [Unreleased]

### Phát hành

- File nén release (`.tar.gz`, `.zip`) được đóng gói tất định (thứ tự entry, mtime theo commit, owner `0:0`, quyền chuẩn hoá, `gzip -n`, `zip -X`). Chạy lại job release cho cùng một commit giờ ra đúng SHA-256 đã đăng, nên không còn bị bước chống ghi đè chặn (ADR 0194).
- Ghi chú GitHub Release lấy từ `CHANGELOG.md`; release dừng ngay ở bước verify nếu phiên bản chưa có mục changelog.

## [0.5.1] - 2026-12-10

### Lưu ý khi nâng cấp

- **Windows:** `/update` của v0.5.0 lỗi `spawn npm.cmd EINVAL`, nên cần chạy tay một lần: `npm install -g cosmew@latest`. Từ 0.5.1 trở đi `/update` dùng được.

### Sửa lỗi

- **`/update` trên Windows:** không thể ghi đè file `.exe` đang chạy, nên lệnh nâng cấp (npm/pnpm/yarn/bun) được giao cho một tiến trình PowerShell tách riêng. Tiến trình này chờ Cosmew thoát rồi mới chạy. Trạng thái mới `scheduled` báo đường dẫn file log.
- **Sandbox Linux (bwrap):** `CARGO_HOME` không còn bị `--tmpfs /tmp` che mất, nên cargo trong sandbox giữ được cache registry và không lỗi EROFS (ADR 0189).
- **Sandbox Linux (bwrap):** lỗi `bwrap: can't chdir to …` (thư mục làm việc nằm ngoài các mount của sandbox) giờ báo đúng là `SANDBOX_DENIED` thay vì `ok`.
- **`cosmew web`:** workspace chưa được tin cậy khởi động ở chế độ chỉ chat. Người dùng cấp quyền thư mục qua `POST /api/trust` (`allow_session` / `allow_always`, có cookie + CSRF). Server bind cổng trước khi thay đổi client, nên bind lỗi không để lại trạng thái dở dang (ADR 0190).
- **Compaction hooks:** `PreModelRequest`/`PostModelRequest` nhận đúng model được route, chạy lại khi fallback, và usage được tính theo từng model (ADR 0193, contract 1.114).

### Bảo mật

- **Đọc file bí mật qua `git` không còn được tự cho phép:** các option `--pretty`/`--format`/`--sort` đứng riêng không còn "nuốt" token phía sau. Trước đây `git show --pretty HEAD:.env` được tự chạy mà không hỏi, dù đọc `.env`. Lỗi này chưa từng nằm trong bản đã phát hành.
- **File bí mật (ADR 0191):** checkpoint không còn lưu nội dung cũ của file bí mật (`unrestorable: 'secret-file'`). Rewind/undo báo file đó không khôi phục được; receipt và hộp duyệt chỉ hiện số dòng `+N −M`.
- **Release CI:** bỏ `--clobber`. Khi chạy lại, asset đã đăng phải khớp SHA-256, chỉ asset còn thiếu mới được upload.

### Chưa kiểm chứng

- Bộ cập nhật Windows trên máy Windows thật.
- bwrap live trên Linux ngoài CI.
- `/update` trên Linux (đang chờ thông báo lỗi để chẩn đoán).
