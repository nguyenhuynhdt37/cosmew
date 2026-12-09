# ADR 0189: Linux `bwrap` & macOS Seatbelt Daemon Unix Socket Isolation + Linux CI Verification

- **Trạng thái:** Accepted (macOS live Seatbelt đã xác minh; live Linux host `bwrap` — **Needs verification** trên `ubuntu-latest` CI)
- **Ngày:** 2026-12-08
- **Liên quan:** [ADR 0035](0035-native-os-sandbox-execution.md), [ADR 0061](0061-claude-code-permissions-and-sandbox.md), [ADR 0081](0081-sandbox-defaults-like-claude-code.md), [ADR 0123](0123-cross-platform-bwrap-proxy-clipboard-packaging-windows.md)

## Bối cảnh & Bài học từ Codex

Trong kiến trúc backend daemon của Cosmew (`apps/cli/src/backend-daemon.ts`, `daemonPaths()`), daemon lắng nghe trên Unix Domain Socket (`AF_UNIX`) tại:

1. Đường dẫn ưu tiên: `<stateDir>/run/backend-<hash>.sock` (cùng metadata `.json`).
2. Đường dẫn fallback khi `sun_path` vượt giới hạn byte (`103` byte trên macOS/BSD, `107` byte trên Linux): `/tmp/cosmew-run-<uid>/b-<scopedHash>.sock` (cùng `b-<scopedHash>.json`).

Bài học bảo mật cốt lõi từ `codex-rs/linux-sandbox`: trên Linux, `--unshare-net` **KHÔNG** cô lập pathname Unix Domain Sockets (`AF_UNIX`), và `--ro-bind / /` **KHÔNG** ngăn tiến trình con `connect()` vào socket nằm trên mount read-only (chỉ cần quyền path traversal và quyền kết nối tới socket inode trên host). Kiểm toán 2 sandbox backend của Cosmew cho thấy 4 lỗ hổng/thiếu sót cụ thể:

1. **`BubblewrapSandbox` (`packages/tools/src/exec/bubblewrap.ts`) chưa cô lập host `/tmp`:** vì commit trước bỏ `--tmpfs /tmp` để tránh `/tmp` writable, tiến trình sandbox trên Linux vẫn nhìn thấy toàn bộ host `/tmp` (qua `--ro-bind / /`), bao gồm `/tmp/cosmew-run-<uid>/b-*.sock` và mọi socket hệ thống khác trong `/tmp`.
2. **`BubblewrapSandbox` chưa che `$XDG_RUNTIME_DIR` và thiếu `--remount-ro` cho `stateOutsideRoots`:** `$XDG_RUNTIME_DIR` (thường là `/run/user/<uid>` chứa các AF_UNIX socket của phiên người dùng) vẫn lộ qua `--ro-bind / /`; và `stateOutsideRoots` chỉ dùng `--tmpfs <state>` không kèm `--remount-ro <state>`, khiến tiến trình con có thể ghi dữ liệu tạm vào đường dẫn state bị mask.
3. **`SeatbeltSandbox` (`packages/tools/src/exec/seatbelt-profile.ts`) chưa deny tường minh `/tmp/cosmew-run-*`:** mặc dù `(deny network*)` hiện chặn kết nối `AF_UNIX`, `(allow file-read*)` vẫn cho phép tiến trình sandbox `stat()`, `readdir()` và đọc metadata trong `/tmp/cosmew-run-<uid>`, đồng thời chưa có luật `(deny network-outbound (remote unix-socket ...))` làm lớp phòng vệ chiều sâu cho `state`, `/tmp/cosmew-run-*`, và `$XDG_RUNTIME_DIR`.
4. **Thiếu bước kiểm chứng `bwrap` thật trong CI Linux (`.github/workflows/quality.yml`):** `BubblewrapSandbox` chưa có bước cài `bubblewrap` và chạy bộ kiểm chứng cô lập socket thật trên runner `ubuntu-latest`.

## Quyết định thiết kế

### 1. Gia cố Linux `BubblewrapSandbox` (`packages/tools/src/exec/bubblewrap.ts`)

Áp dụng thứ tự mount cô lập hoàn toàn host `/tmp` nhưng vẫn bảo toàn workspace/scratch/proxy trong `/tmp` và giữ `/tmp` **không ghi được** theo ADR 0061:

1. `--ro-bind / /`, `--dev /dev`, `--proc /proc`.
2. **`--tmpfs /tmp`** ngay sau `/proc`: thay toàn bộ host `/tmp` bằng một `tmpfs` rỗng riêng trong mount namespace của tiến trình con, làm biến mất hoàn toàn `/tmp/cosmew-run-<uid>` và mọi host socket khác trong `/tmp`.
3. **Submounts cần thiết đứng SAU `--tmpfs /tmp`:**
   - Nếu `home` nằm dưới `/tmp/` và nằm ngoài `workspace`/`extraRoots` (ví dụ `probeHome` trong `runSandboxSelfTest` trên Linux): gắn `--ro-bind <home> <home>` trước `workspace` để đọc file thường trong `home` vẫn hoạt động trong khi `sensitiveHome` vẫn mask `.ssh`, `.aws`, ...
   - `scratch/home`, `scratch/tmp` và `scratch/cargo` nếu có (`--bind` hoặc `--ro-bind` khi `readOnlyScratch`). Cargo home riêng chỉ liên kết đến `bin` và `registry` của toolchain. Các mount che đường dẫn nhạy cảm vẫn áp dụng sau các bind này.
   - `proxySocket` → `/tmp/cosmew-proxy.sock` (ADR 0123; đặt sau `workspace`/`extraRoots` nếu một root lộ `/tmp` để không bị che).
   - `workspace` (`--bind` ở `workspace-write`, `--ro-bind` ở `read-only`) và `extraRoots` (`--bind`).
4. **Defense-in-depth sau khi bind roots:**
   - `sensitiveHome`: `--tmpfs <path> --remount-ro <path>` (hoặc `--ro-bind /dev/null <path>` cho file).
   - `stateOutsideRoots`: đổi từ `--tmpfs <state>` thành **`--tmpfs <state> --remount-ro <state>`** (tránh trùng lặp với `sensitiveHome`).
   - `xdgRuntimeDirMask`: khi `$XDG_RUNTIME_DIR` (hoặc option `xdgRuntimeDir`) là đường dẫn tuyệt đối hợp lệ, tồn tại dưới dạng thư mục, không phải thư mục hệ thống gốc (`/`, `/tmp`, `/var`, `/run`, ...), và **không chứa** `workspace` / `extraRoots` / `scratch` / `home` / `proxySocket` → gắn **`--tmpfs <xdg> --remount-ro <xdg>`**.
   - `daemonTmpMasks` (edge case khi bản thân `workspace` hoặc `extraRoots` là `/tmp` hoặc `/`): ngoài việc `classify()` ẩn thư mục top-level `cosmew-run-*`, quét trực tiếp `/tmp` (gồm probe trực tiếp `cosmew-run-<currentUid>` và `cosmew-run-user` ngay cả khi `/tmp` bị hạn chế list, và bắt cả symlink mà `scanExecutionMasks` bỏ qua) để gắn `--tmpfs <entry> --remount-ro <entry>` (hoặc `--ro-bind /dev/null <entry>` cho non-directory) đứng sau root bind.
5. **`--remount-ro /tmp` ở cuối** (ngay trước `--chdir`, khi không có root nào là `/tmp` hoặc `/`): vì `bwrap --remount-ro` dùng non-recursive `MS_REMOUNT | MS_BIND | MS_RDONLY`, `/tmp` trở thành chỉ đọc (ngăn tiến trình con ghi trực tiếp vào `/tmp`, bảo toàn ADR 0061 và khiến `runSandboxSelfTest` pass), trong khi mọi submount đã gắn bên trong `/tmp` (`workspace`, `scratch/tmp`, `/tmp/cosmew-proxy.sock`) giữ nguyên quyền của chúng.
6. Bảo toàn 100% bất biến fail-closed (`SANDBOX_FAILED` / `SANDBOX_UNAVAILABLE`), không bao giờ tự fallback sang unsandboxed.

### 2. Gia cố macOS `SeatbeltSandbox` (`packages/tools/src/exec/seatbelt-profile.ts`)

1. **`protectedPathRules`:**
   - Giữ nguyên bảo vệ `state` (mở rộng thêm `realpath` của `state` khi khác đường dẫn logic).
   - Thêm luật chặn tường minh cho thư mục socket fallback của daemon (cả dạng chuẩn lẫn dạng case-insensitive phòng APFS case-insensitivity và fallback `cosmew-run-user`):
     ```scheme
     (deny file-read* file-write* (regex #"^(/private)?/tmp/cosmew-run-[0-9]+(/|$)") (regex #"^(/[pP][rR][iI][vV][aA][tT][eE])?/[tT][mM][pP]/[cC][oO][sS][mM][eE][wW]-[rR][uU][nN]-([0-9]+|[uU][sS][eE][rR])(/|$)"))
     ```
   - Chặn `file-read* file-write*` cho `$XDG_RUNTIME_DIR` (cùng `realpath`) khi trỏ tới đường dẫn hợp lệ không che `workspace`, `writableRoots`, `scratch`, hoặc `home`.
2. **`networkRules`:**
   - Đặt các luật chặn `AF_UNIX` tường minh SAU 3 luật TCP loopback (`(allow network-bind/inbound/outbound ... ip "localhost:*")`) để làm lớp phòng vệ chiều sâu:
     - `(deny network-outbound (remote unix-socket (regex #"^(/private)?/tmp/cosmew-run-[0-9]+(/|$)")))`
     - Bản case-insensitive tương ứng
     - `(deny network-outbound (remote unix-socket (subpath "<state>")))` (cùng `realpath` nếu khác)
     - `(deny network-outbound (remote unix-socket (subpath "<xdgRuntimeDir>")))` khi áp dụng
   - Giữ nguyên 100% hoạt động TCP loopback cho dev server và Cosmew HTTP/CONNECT sandbox proxy.

### 3. Linux `bwrap` CI Verification (`.github/workflows/quality.yml`)

Bổ sung bước `Verify Linux bubblewrap sandbox isolation` trên `matrix.os == 'ubuntu-latest'`:

- Cài đặt gói `bubblewrap` chính thức nếu chưa có (`sudo apt-get install -y --no-install-recommends bubblewrap`).
- In chẩn đoán `bwrap --version`, `kernel.unprivileged_userns_clone`, và `kernel.apparmor_restrict_unprivileged_userns`.
- Probe trung thực khả năng user namespace của kernel bằng `bwrap --ro-bind / / /bin/true`:
  - Nếu thành công: chạy với `COSMEW_REQUIRE_LIVE_BWRAP=1 bun test tests/security/linux-bwrap-socket-isolation.test.ts tests/security/linux-bwrap-proxy-and-windows.test.ts` — ép test `bwrap` thật PHẢI chạy và pass (không cho phép silent skip).
  - Nếu kernel/AppArmor của runner chặn unprivileged userns: ghi `::warning::` chẩn đoán rõ ràng và chạy bộ test contract/argv (live test trung thực skip, **không** dùng mock success).

## Kết quả xác minh

- **Đã xác minh trên macOS 15.8.1 (Build 24H32, arm64, Bun 1.4.4):**
  - Thực nghiệm trực tiếp cú pháp SBPL `(deny network-outbound (remote unix-socket (regex ...)))` và `(deny network-outbound (remote unix-socket (subpath ...)))` bằng `/usr/bin/sandbox-exec` đối chiếu với profile có `(allow network-outbound (remote unix-socket))`: xác nhận cú pháp hợp lệ, chặn cả `/tmp/...`, `/private/tmp/...`, và đường dẫn trộn hoa/thường APFS, trong khi TCP loopback `127.0.0.1` vẫn hoạt động.
  - Chạy `tests/security/linux-bwrap-socket-isolation.test.ts`:
    - Tất cả test argv & mount ordering của `BubblewrapSandbox` pass (workspace ngoài `/tmp`, workspace/home/scratch/proxy trong `/tmp`, `$XDG_RUNTIME_DIR` + điều kiện loại trừ, edge case `workspace`/`extraRoots` lộ `tmpRoot`, `stateOutsideRoots` kèm `--remount-ro`).
    - Test live `/usr/bin/sandbox-exec` trên macOS pass: tiến trình sandbox bị chặn `readdir`, `stat`, `readFile` (`EPERM`) và `net.connect()` (`ECONNREFUSED`) tới listener Unix domain socket thật trong `/tmp/cosmew-run-<uid>/probe.sock`, `/private/tmp/cosmew-run-<uid>/probe.sock`, `/tmp/Cosmew-Run-<uid>/probe.sock`, và `<stateDir>/run/probe.sock` (`0` kết nối đến listener), trong khi vẫn đọc/ghi workspace và kết nối TCP loopback thành công.
  - Chạy `tests/security/linux-bwrap-proxy-and-windows.test.ts`, `tests/security/claude-sandbox.test.ts`, `tests/security/exec-command.test.ts`, `tests/security/skills-seatbelt.test.ts`, `tests/security/audit-wave1-tools-security.test.ts`: pass toàn bộ.
- **Linux host thật (`bwrap` live kernel execution):** **Needs verification** trên Linux runner (`ubuntu-latest` CI với `COSMEW_REQUIRE_LIVE_BWRAP=1` sẽ chạy test live trong `tests/security/linux-bwrap-socket-isolation.test.ts`, bao gồm kiểm chứng `NativeCommandRuntime.availability()` self-test và chặn thật socket trong `/tmp/cosmew-run-<uid>`, `<stateDir>/run`, `$XDG_RUNTIME_DIR`).
