# ADR 0152 — Backend ghi file an toàn trên Windows

Ngày: 2026-12-01. Trạng thái: đã triển khai và xác minh xanh trên `windows-latest` CI.

## Bối cảnh

`SecureFiles` dùng các hàm libc như `openat` và `renameat` trên macOS/Linux. Trên
Windows, thiếu backend này làm `write`, `edit` và `apply_patch` trả `WRITE_UNAVAILABLE`
trong job R01. Kho riêng của người dùng dùng cùng kiểu duyệt theo descriptor và
`flock`. Memory và R07 lessons trên Windows vì thế trả `STORAGE`.
[ADR 0147](0147-host-verification.md) · [ADR 0057](0057-user-scoped-project-memories.md) · [ADR 0146](0146-lessons-from-mistakes.md)

## Quyết định

- Giữ điểm vào và luồng kiểm quyền hiện có. `workspace` và `persistence` chọn backend
  riêng theo hệ điều hành. Hai bản sao của module Win32 giữ nguyên từng byte để
  tránh thêm cạnh phụ thuộc giữa hai package. Backend Windows x64 và arm64 dùng
  `bun:ffi` sẵn có, với hai tên DLL cố định `ntdll.dll` và `kernel32.dll` dưới
  `System32` của `SystemRoot` trong môi trường host. `SystemRoot` phải là đường dẫn
  tuyệt đối có ký tự ổ đĩa. FFI mở hai DLL bằng đường dẫn đầy đủ.
- Mở gốc ổ đĩa rồi duyệt từng thành phần qua `NtCreateFile` với handle thư mục cha
  trong `RootDirectory`. Giữ cả chuỗi handle đến khi thao tác kết thúc và bỏ
  `FILE_SHARE_DELETE` để ngăn đổi tên hoặc xoá thư mục tổ tiên trong thời gian đó.
  Mở với `FILE_OPEN_REPARSE_POINT` và kiểm `FileAttributeTagInfo` trên handle.
  Từ chối mọi reparse point, gồm junction, symlink và mount point. Thành phần tên
  đặc biệt của Windows bị từ chối trước khi mở, gồm tên thiết bị có đuôi file,
  dấu chấm/khoảng trắng ở cuối và cú pháp alternate data stream. Kiểm thêm tên thực
  của mục workspace trên handle để tránh alias DOS 8.3 che tên được bảo vệ.
- Dùng toàn bộ volume serial 64 bit và file ID 128 bit từ `FileIdInfo` dưới dạng
  chuỗi hex trong `dev` và `ino`, giữ kiểu số hiện có trên POSIX. So sánh ID của
  các thư mục đã chụp, ID và nội dung file trước khi ghi. File nhiều hardlink
  bị từ chối.
- Tạo file tạm bằng `FILE_CREATE` trong thư mục cha, ghi và flush nội dung,
  kiểm tra lại đích rồi gọi `NtSetInformationFile` để đổi tên tương đối theo handle
  thư mục cha. Khi thay thế, dùng `FileRenameInformationEx` (65) với cờ replace
  và POSIX semantics. Với NTSTATUS báo lớp không hợp lệ, tham số không hợp lệ
  hoặc không hỗ trợ, thử lại bằng `FileRenameInformation` (10) với `ReplaceIfExists`.
  Thêm mới luôn dùng đổi tên độc quyền và báo lỗi khi tên đích xuất hiện đồng thời.
  Dùng `FileDispositionInfoEx` để xoá theo handle, với fallback
  `FileDispositionInfo` khi lớp mở rộng không được hỗ trợ. API cũ có thể từ
  chối thay thế khi đích đang mở hoặc trì hoãn việc xoá đến lúc đóng handle
  cuối cùng. Việc flush bảo đảm gọi API ghi bền cho dữ liệu file tạm trước khi
  đổi tên. Chưa xác minh độ bền của metadata thư mục khi mất điện.
- Memory và lessons dùng byte-range lock độc quyền `LockFileEx` trên file khoá
  tồn tại lâu dài. Giữ kiểm tra tranh chấp trong tiến trình, chờ theo hạn hiện
  có và giải phóng lock khi đóng handle. Việc liệt kê đọc trực tiếp từ handle
  thư mục. ACL kế thừa của hồ sơ người dùng bảo vệ dữ liệu riêng thay cho mode
  `0700`/`0600`, theo cùng quy ước với SQLite. State root do người dùng chỉ định
  kế thừa ACL tại vị trí đó.
- Lỗi FFI hoặc lỗi hệ điều hành dừng thao tác với mã lỗi của ranh giới tương ứng,
  gồm `WRITE_UNAVAILABLE`, `WRITE_FAILED`, `STALE_CONTENT` và `STORAGE`.
  Tên không an toàn trả lỗi trước khi mở. Mọi thao tác ghi đi qua handle native.

## Nghiệm thu

Unit test độc lập hệ điều hành kiểm tên, phân loại NTSTATUS và byte layout
x64/arm64. Job `windows-verification` chạy thêm test native cho ghi, thay thế, xoá,
liệt kê, junction/symlink, hardlink, thư mục bị đổi sau snapshot, lock giữa hai
tiến trình và round trip R07. Đã xác minh xanh trên GitHub Actions `windows-latest`
(run `46655435349`, job `142670474472`, commit `06bf33ec`, ngày 2026-12-01: 219 pass, 5 POSIX-PTY skip,
0 fail; toàn bộ 7/7 test native Windows trong `windows-secure-files.test.ts` pass).
[Test](../../tests/contracts/windows-secure-files.test.ts) · [Workflow](../../.github/workflows/quality.yml)

Đối chiếu API ngày 2026-12-01. Tài liệu Microsoft Learn `FILE_RENAME_INFO` có
bản cập nhật 2026-05-15. Dùng Bun v1.4.4 (revision `38afee6c8`). Giao diện, ABI và
thực thi native đã được xác minh trên `windows-latest`.
[NtCreateFile](https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/wdm/nf-wdm-zwcreatefile) ·
[NtSetInformationFile](https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/ntifs/nf-ntifs-ntsetinformationfile) ·
[FILE_RENAME_INFO](https://learn.microsoft.com/en-us/windows/win32/api/winbase/ns-winbase-file_rename_info) ·
[FILE_FULL_DIR_INFO](https://learn.microsoft.com/en-us/windows/win32/api/winbase/ns-winbase-file_full_dir_info) ·
[NTSTATUS](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-erref/596a1078-e883-4972-9bbc-49e60bebca55) ·
[Bun v1.4.4](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.4)
