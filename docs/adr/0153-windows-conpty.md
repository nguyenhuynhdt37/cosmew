# ADR 0153 — Backend ConPTY native trên Windows

Ngày: 2026-12-02. Trạng thái: đã viết backend và test; chưa nối vào `NativeCommandRuntime`; chưa
xác minh trên `windows-latest` ("Needs verification").

## Bối cảnh

Trên Windows, `NativeCommandRuntime` chỉ có PTY khi `Bun.Terminal` dựng được terminal
(`probeWindowsPty`). Nếu không dựng được, `capabilities().tty` là `false` và mọi lệnh
`tty: true` trả `UNSUPPORTED`. Lệnh cần TTY thật (prompt tương tác, chương trình kiểm
`isTTY`, TUI, probe xác minh R01) vì thế không chạy được trên Windows. Dừng lệnh hiện dùng
`taskkill /T`, và lệnh này không bắt được tiến trình đã tách khỏi cây cha.
[ADR 0147](0147-host-verification.md) · [ADR 0152](0152-windows-secure-file-backend.md)

## Quyết định

- Thêm `packages/tools/src/exec/windows-conpty.ts`. Module chỉ dùng `bun:ffi` gọi
  `kernel32.dll`. Không dùng PowerShell, binary phụ hay native addon bên thứ ba. Module chỉ
  kích hoạt khi `process.platform === 'win32'` và `process.arch` là `x64` hoặc `arm64`.
  Đường dẫn DLL luôn là `%SystemRoot%\System32\kernel32.dll`. `SystemRoot` phải là đường dẫn
  tuyệt đối có ký tự ổ đĩa và gồm các thành phần bình thường; giá trị tương đối, UNC, device,
  rỗng hoặc chứa `..` đều bị từ chối. Như ADR 0152, module không bao giờ dựa vào thứ tự tìm
  DLL. `dlopen` phân giải mọi symbol ngay khi nạp, gồm `CreatePseudoConsole`,
  `ResizePseudoConsole` và `ClosePseudoConsole`. Thiếu một symbol thì
  `isWindowsConPtyAvailable()` trả `false` (kết quả được cache) và runtime giữ `UNSUPPORTED`.
- `spawnWindowsConPty(argv, options)` kiểm tra và mã hoá mọi dữ liệu trước khi tạo handle
  native đầu tiên:
  - `argv[0]` phải là đường dẫn tuyệt đối có ổ đĩa. `CreateProcessW` với `lpApplicationName = NULL`
    sẽ tìm tên trần trong thư mục của tiến trình cha, cwd và `PATH`, nên tên tương đối có thể
    chọn trúng một file thực thi bị cài sẵn trong repository.
  - `quoteWindowsArgv` dựng command line theo đúng luật `CommandLineToArgvW`/MSVC. Backslash
    đứng trước dấu nháy và backslash cuối chuỗi được nhân đôi. Dấu nháy được escape. Đối số
    rỗng thành `""`. Đối số có space, tab, `\n` hoặc `\v` được đặt trong nháy. `argv[0]` theo
    luật riêng (không có escape) nên không được chứa `"`. NUL và command line dài từ 32767 ký
    tự trở lên bị từ chối.
  - `encodeWindowsEnvBlock` dựng khối `KEY=VALUE\0…\0\0` dạng UTF-16LE cho
    `CREATE_UNICODE_ENVIRONMENT`, sắp xếp tên không phân biệt hoa thường. Hàm từ chối tên
    rỗng, tên chứa `=` hoặc NUL, giá trị chứa NUL, và hai tên chỉ khác nhau về hoa thường
    (trường hợp này làm giá trị con nhận được không rõ ràng).
  - Command line là buffer UTF-16 có thể ghi, vì `CreateProcessW` được phép sửa
    `lpCommandLine` tại chỗ.
- Vòng đời ConPTY:
  1. Gọi `CreatePipe` hai lần với `SECURITY_ATTRIBUTES.bInheritHandle = FALSE` và buffer 64 KiB:
     một pipe input (host → ConPTY), một pipe output (ConPTY → host).
  2. Gọi `CreatePseudoConsole(COORD, inputRead, outputWrite, 0, &hPC)`. `COORD` truyền theo
     giá trị là một DWORD `(rows << 16) | cols`, với mỗi chiều kẹp trong `[1, 32767]`
     (`packCoord`). Đầu ghi input được chuyển sang `PIPE_NOWAIT` theo kiểu best effort.
  3. Tạo Job Object với `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` qua
     `JOBOBJECT_EXTENDED_LIMIT_INFORMATION` (144 byte).
  4. Dựng `PROC_THREAD_ATTRIBUTE_LIST` theo hai bước:
     `InitializeProcThreadAttributeList(NULL, 1, 0, &size)` để lấy kích thước, cấp buffer,
     rồi gọi lại. Tiếp theo gọi
     `UpdateProcThreadAttribute(list, 0, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, hPC, sizeof(HPCON), NULL, NULL)`.
     **Lưu ý Win32:** với `PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE`, `lpValue` là chính giá trị
     `HPCON` ép kiểu sang `PVOID`, không phải con trỏ tới biến chứa `HPCON`, và `cbSize` là 8
     trên Windows 64 bit. Mẫu chính thức của Microsoft truyền `hpc`, không truyền `&hpc`. FFI
     khai báo tham số này là `u64` để giá trị handle được truyền trong thanh ghi.
  5. Gọi `CreateProcessW(NULL, cmdline, NULL, NULL, FALSE, EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED, env, cwd, &STARTUPINFOEXW, &pi)`.
     `bInheritHandles = FALSE` nên không handle nào của host lọt sang tiến trình con.
     `STARTUPINFOEXW` đặt `STARTF_USESTDHANDLES` với ba std handle null, giống cách Alacritty
     làm. Đây là điểm khác mẫu của Microsoft: mục đích là ngăn tiến trình con dùng stdio đã bị
     chuyển hướng của host (pipe của CI, file log) thay cho pseudoconsole. Cần xác minh trên
     `windows-latest`.
  6. Ngay sau `CreateProcessW`, dù thành công hay lỗi (trong `finally`): gọi
     `DeleteProcThreadAttributeList` và đóng `inputRead`/`outputWrite` của host. Tài liệu
     Microsoft dặn giải phóng hai handle này sau `CreateProcess`, vì ConPTY giữ bản duplicate
     của nó. Nếu host còn giữ, host sẽ không bao giờ thấy broken pipe.
  7. Gọi `AssignProcessToJobObject` khi tiến trình còn treo, rồi `ResumeThread` và đóng
     `hThread`. Tiến trình được gán vào job trước khi chạy lệnh đầu tiên, nên không hậu duệ
     nào khởi động ngoài job, kể cả tiến trình `detached`. Gán job lỗi thì đóng theo hướng an
     toàn: kết thúc tiến trình đang treo, giải phóng mọi handle và ném `WindowsConPtyError`.
     Không có chế độ chạy tiếp mà không có job.
- I/O không chặn event loop của Bun: luồng chính không bao giờ gọi `ReadFile` khi pipe chưa
  có byte.
  - Một pump chạy bằng timer gọi `PeekNamedPipe`. Khi `TotalBytesAvail > 0`, pump `ReadFile`
    tối đa `min(avail, 64 KiB)` byte, tối đa 16 lần mỗi tick, và mỗi chunk là bản sao riêng
    giao cho `onData`. `PeekNamedPipe` trả lỗi (`ERROR_BROKEN_PIPE` 109,
    `ERROR_PIPE_NOT_CONNECTED` 233 hoặc lỗi khác) thì stream kết thúc. Lỗi của callback
    `onData` bị nuốt để không làm kẹt vòng đời.
  - Nhịp pump là 4 ms khi đang nhận byte, trong 100 ms sau một lần `write()` và trong lúc
    drain sau khi tiến trình thoát. Khi rảnh, nhịp giãn ra 16 ms.
  - Mỗi tick gọi `WaitForSingleObject(hProcess, 0)` để kiểm tra tiến trình đã thoát chưa.
    `WAIT_FAILED` được tính là đã thoát để pump luôn dừng. ConPTY vẫn giữ pipe output sau khi
    client thoát, nên pump drain tiếp đến khi pipe im lặng 24 ms, tối đa 250 ms. Sau đó pump
    đóng terminal, đọc `GetExitCodeProcess`, giải phóng tài nguyên rồi mới resolve `exited`.
  - `write()` mã hoá UTF-8, sao chép dữ liệu, ghi `WriteFile` theo chunk 4 KiB và trả số byte
    đã nhận. Với pipe `PIPE_NOWAIT`, phần còn lại khi pipe đầy được xếp hàng và ghi tiếp ở tick
    sau. Nếu không bật được non-blocking, mỗi chunk ghi xong sẽ drain output để ConPTY không
    kẹt. Terminal đã đóng thì `write()` trả 0.
  - `resize()` gọi `ResizePseudoConsole(hPC, packCoord(cols, rows))` và không làm gì khi
    terminal đã đóng.
  - Mọi out-parameter (`count`, `avail`, kích thước attribute list) và buffer có địa chỉ lưu
    trong struct (`attributes`, command line, env, cwd) đều được giữ tham chiếu suốt lời gọi FFI.
- Thứ tự tắt (không deadlock ConPTY):
  - Trên Windows trước 11 24H2 (build 26100), `ClosePseudoConsole` chờ vô hạn nếu output chưa
    được drain hoặc chưa đóng. Tài liệu yêu cầu đóng pipe output trước khi gọi, hoặc tiếp tục
    đọc nó trên một luồng khác. Backend luôn đóng `hInputWrite` và `hOutputRead` trước khi gọi
    `ClosePseudoConsole`. ConPTY khi đó gửi `CTRL_CLOSE_EVENT` cho các client còn gắn vào.
  - `kill(signal)`: gọi `TerminateJobObject(hJob, 1)` trước để tiến trình đầu không kịp tạo
    tiến trình mới, rồi `TerminateProcess(hProcess, 1)` nếu tiến trình còn sống. Sau đó drain
    phần output đang có, đóng terminal theo thứ tự trên và để pump ghi nhận lúc tiến trình
    thoát. `signalCode` ghi tên tín hiệu được yêu cầu (mặc định `SIGTERM`, số được đổi sang
    tên). `exitCode` là mã Win32 thật, ở đây là 1.
  - `terminal.close()`: drain, đóng `hInputWrite` và `hOutputRead`, gọi `ClosePseudoConsole`
    (idempotent). Pump tiếp tục cho đến khi tiến trình thoát.
  - Khi xong: `TerminateJobObject` và đóng `hJob` (`KILL_ON_JOB_CLOSE`, nên không gì chạy trong
    phiên sống lâu hơn phiên), rồi đóng `hThread`/`hProcess`. Lớp `Resources` đặt mỗi handle về
    0 khi đóng, nên mỗi handle chỉ được giải phóng đúng một lần, kể cả khi spawn lỗi giữa
    chừng.
- Lỗi được báo bằng `WindowsConPtyError`, có kèm mã `GetLastError` hoặc HRESULT. Thông điệp
  lỗi không chứa đối số, env hay đường dẫn. `NativeCommandRuntime` sẽ bắt lỗi này và trả
  `UNSUPPORTED`, không fallback sang pipe. Việc nối vào runtime là bước riêng, làm sau khi
  review.
- Layout x64 và arm64 (đều LLP64) được công bố trong `WINDOWS_CONPTY_LAYOUT` để test kiểm
  trên mọi hệ điều hành: `SECURITY_ATTRIBUTES` 24, `STARTUPINFOW` 104, `STARTUPINFOEXW` 112
  (`lpAttributeList` @104), `PROCESS_INFORMATION` 24, `JOBOBJECT_BASIC_LIMIT_INFORMATION` 64
  (`LimitFlags` @16), `JOBOBJECT_EXTENDED_LIMIT_INFORMATION` 144. Hằng số:
  `PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE = 0x00020016`, `EXTENDED_STARTUPINFO_PRESENT = 0x00080000`,
  `CREATE_UNICODE_ENVIRONMENT = 0x00000400`, `CREATE_SUSPENDED = 0x4`,
  `STARTF_USESTDHANDLES = 0x100`, `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000`,
  `JobObjectExtendedLimitInformation = 9`.

## Bảo mật

- Chỉ nạp DLL hệ thống qua đường dẫn tuyệt đối đã kiểm tra. Đường dẫn chương trình phải tuyệt
  đối. Không handle nào kế thừa được. Tiến trình con chỉ nhận env được truyền tường minh, không
  nhận env của host.
- Job Object với `KILL_ON_JOB_CLOSE` và tiến trình tạo ở trạng thái treo bảo đảm cây tiến
  trình bị dừng khi `kill()`, khi phiên kết thúc, và cả khi chính Cosmew chết (handle job đóng
  theo tiến trình). Job không bật `BREAKAWAY_OK`. Quyền hạn của lệnh không đổi: sandbox, policy
  và `ToolDispatcher` vẫn quyết định trước khi spawn.
- Đóng theo hướng an toàn: thiếu symbol, sai kiến trúc hoặc API Win32 lỗi đều dẫn tới
  unavailable hoặc `WindowsConPtyError`, kèm giải phóng tài nguyên đã tạo, không chạy lệnh
  một nửa.

## Nghiệm thu

`tests/contracts/windows-conpty.test.ts`:

- Test chạy trên mọi hệ điều hành: `packCoord` (bit-pack và kẹp, gồm NaN/Infinity).
  `quoteWindowsArgv` (space, tab, đối số rỗng, nháy, backslash trước nháy, backslash cuối,
  NUL, độ dài) cùng 2000 vòng round-trip qua bộ tách tham chiếu theo luật `CommandLineToArgvW`.
  `encodeWindowsEnvBlock` (UTF-16LE, double NUL, env rỗng, sắp xếp, tên trùng khác hoa thường,
  tên/giá trị không hợp lệ). Byte layout x64/arm64. `canLoadWindowsConPty` (platform, arch,
  `SystemRoot` thiếu/tương đối/UNC/device/`..`, đường dẫn kernel32 chính xác). Ngoài Windows,
  `spawnWindowsConPty` ném `WindowsConPtyError`.
- Test live chỉ chạy trên Windows: `isWindowsConPtyAvailable()`. Chương trình/cwd tương đối bị
  từ chối. `bun` trong ConPTY thấy `stdout.isTTY`/`stdin.isTTY`, phát VT, nhận input qua
  `terminal.write`, thấy kích thước đổi sau `resize(80, 24)` (cả `getWindowSize()` lẫn
  `columns`/`rows`) và thoát mã 0. Mã thoát 7 được giữ nguyên. `kill()` dừng tiến trình con và
  tiến trình cháu `detached` trong 5 giây. `terminal.close()` kết thúc phiên.
- Chưa chạy trong phiên viết code này: `bun run typecheck`, `prettier --check` và
  `bun test tests/contracts/windows-conpty.test.ts`, vì công cụ bị chặn trong môi trường viết.
  Kế hoạch xác minh: chạy ba lệnh đó trên host macOS/Linux, rồi chạy job `windows-verification`
  trên GitHub Actions `windows-latest` (Windows Server 2022/2025, có ConPTY) và ghi run/job/commit
  vào ADR này. Ba điểm cần xác minh trên Windows: `STARTF_USESTDHANDLES` với std handle null khi
  stdio của host bị chuyển hướng, `PIPE_NOWAIT` trên đầu ghi của anonymous pipe, và việc Bun
  cập nhật `process.stdout.columns` sau `ResizePseudoConsole`.

Đối chiếu tài liệu ngày 2026-12-02:

- Microsoft Learn "Creating a Pseudoconsole session" (cập nhật 2025-08-05): mẫu truyền `hpc` và
  `sizeof(hpc)`; giải phóng các handle sau `CreateProcess`; `bInheritHandles = FALSE`.
- `ClosePseudoConsole` (cập nhật 2025-07-09): đóng pipe output trước, hoặc drain trên luồng
  khác; từ 11 24H2 lời gọi trả về ngay.
- `CreatePseudoConsole` (cập nhật 2024-02-23).
- Chưa đọc lại trong phiên này ("Needs verification"): trang `JOBOBJECT_EXTENDED_LIMIT_INFORMATION`,
  `PeekNamedPipe`, `SetNamedPipeHandleState` và luật tách đối số của MSVC.

[Creating a Pseudoconsole session](https://learn.microsoft.com/en-us/windows/console/creating-a-pseudoconsole-session) ·
[ClosePseudoConsole](https://learn.microsoft.com/en-us/windows/console/closepseudoconsole) ·
[CreatePseudoConsole](https://learn.microsoft.com/en-us/windows/console/createpseudoconsole) ·
[UpdateProcThreadAttribute](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-updateprocthreadattribute) ·
[JOBOBJECT_EXTENDED_LIMIT_INFORMATION](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_extended_limit_information) ·
[PeekNamedPipe](https://learn.microsoft.com/en-us/windows/win32/api/namedpipeapi/nf-namedpipeapi-peeknamedpipe) ·
[SetNamedPipeHandleState](https://learn.microsoft.com/en-us/windows/win32/api/namedpipeapi/nf-namedpipeapi-setnamedpipehandlestate) ·
[Parsing C command-line arguments](https://learn.microsoft.com/en-us/cpp/c-language/parsing-c-command-line-arguments) ·
[Test](../../tests/contracts/windows-conpty.test.ts) · [Backend](../../packages/tools/src/exec/windows-conpty.ts)
