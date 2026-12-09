# ADR 0192: Gia cố Bảo mật Đợt 1 & Các Bất biến Tin cậy cho `v0.5.0`

- **Trạng thái:** Accepted (đang hoàn thiện xác minh toàn bộ đợt Phase 1; hành vi live Linux `bwrap` và Windows — **Needs verification** trên runner/host tương ứng)
- **Ngày:** 2026-12-09
- **Phiên bản Contract:** Giữ nguyên `1.112` (không thay đổi public wire/SDK contract, không thay đổi schema SQLite, không thêm dependency npm mới)
- **Liên quan:** [ADR 0017](0017-sensitive-files-and-redaction.md), [ADR 0038](0038-claude-style-file-tools.md), [ADR 0057](0057-user-scoped-project-memories.md), [ADR 0061](0061-claude-code-permissions-and-sandbox.md), [ADR 0068](0068-user-mcp-servers.md), [ADR 0081](0081-sandbox-defaults-like-claude-code.md), [ADR 0092](0092-outside-workspace-approval.md), [ADR 0102](0102-mcp-server-management.md), [ADR 0123](0123-cross-platform-bwrap-proxy-clipboard-packaging-windows.md), [ADR 0124](0124-exec-cicd-context-rules-auto-memory-and-lsp.md), [ADR 0125](0125-plugin-host-and-in-session-automation.md), [ADR 0164](0164-full-lifecycle-hooks-parity.md), [ADR 0167](0167-universal-plugin-format-and-remote-marketplace.md), [ADR 0169](0169-mcp-sampling-and-elicitation.md), [ADR 0184](0184-plugin-and-hooks-studio-parity.md), [ADR 0185](0185-opencode-full-viewport-dialog-ux.md), [ADR 0189](0189-sandbox-daemon-socket-isolation.md), [ADR 0191](0191-secret-file-writes-ask.md)

## Bối cảnh

Trong đợt kiểm toán bảo mật chuyên sâu chuẩn bị cho bản phát hành Cosmew `v0.5.0`, chúng tôi rà soát toàn diện các ranh giới tin cậy (trust boundaries) xuyên suốt `ToolDispatcher`, hệ thống file tools, hooks, plugin installer, OS sandbox (macOS Seatbelt & Linux `bwrap`), MCP elicitation, TUI/CLI approval UX, redaction/persistence và thao tác Git. Kiểm toán phát hiện 3 lỗ hổng mức **P0** có thể rò rỉ dữ liệu bí mật hoặc thực thi mã chưa được tin cậy, cùng chuỗi điểm yếu phòng vệ chiều sâu mức **P1/P2** và một điểm không nhất quán trong tài liệu `plan` mode của [ADR 0061](0061-claude-code-permissions-and-sandbox.md).

ADR này ghi nhận toàn bộ tập quyết định gia cố bảo mật **Phase 1** để giữ chặt bất biến cốt lõi của Cosmew: mọi tool đều đi qua `ToolDispatcher`, dữ liệu repository/plugin là dữ liệu không tin cậy, sandbox fail-closed, và mọi thao tác cấp quyền đều an toàn theo mặc định (safe-by-default).

## Quyết định

### Nhóm P0 — Bít chặt các lỗ hổng ranh giới tin cậy nghiêm trọng

1. **P0-1 — Chặn content-matching & hash oracle trong `apply_patch` / `edit` / `write` trước policy/mode gate (`packages/tools/src/handlers/file-edit.ts`, `apply-patch.ts`, `packages/tools/src/runtimes/apply-patch.ts`):**
   - Trước khi `ToolDispatcher` hoàn tất bước kiểm tra mode (`plan`), deny rule, secret-file gate và duyệt quyền từ người dùng, các file tool **tuyệt đối không** được đọc nội dung tệp đích để so khớp `old_string` / hunk context hay tính/trả về thông báo lỗi tiết lộ nội dung/hash của tệp nhạy cảm hoặc tệp bị từ chối.
   - Truyền danh sách/ràng buộc `writable` tường minh vào cả `ApplyPatchRuntime.checkLocated` và `ApplyPatchRuntime.revalidate` để đảm bảo mọi đích patch (kể cả sau khi người dùng duyệt hoặc khi symlink/file thay đổi giữa `authorize` và `execute`) đều được tái kiểm tra trên đúng tập thư mục ghi hợp lệ.

2. **P0-2 — Chặn `live: true` hook test đối với mọi hook repo/plugin chưa được duyệt SHA-256 trust (`packages/tools/src/hooks/executor.ts`, `apps/cli/src/bootstrap/hooks-manager.ts`):**
   - Chức năng kiểm thử hook trực tiếp (`HookExecutor.testHook(..., {live: true})` từ Hooks Studio hoặc `cosmew hooks test`) không bao giờ được bỏ qua hàng rào SHA-256 trust.
   - Mọi hook có nguồn từ repository (`.cosmew/settings.json`, `.cosmew/settings.local.json`) hoặc từ plugin chưa có trạng thái `trusted` khớp đúng mã băm SHA-256 hiện hành phải bị từ chối chạy live (chỉ cho phép dry-run/validation cấu trúc, tuyệt đối không spawn tiến trình).

3. **P0-3 — Tự phân tích header `tar` (ustar/pax), cấm hardlink/symlink/device và fail-closed `dist.integrity` trong npm plugin installer (`apps/cli/src/bootstrap/plugin-remote.ts`):**
   - Thay thế việc giải nén phụ thuộc hành vi mặc định bằng bộ phân tích header `tar` (ustar/pax) nội bộ do Cosmew kiểm soát trực tiếp.
   - Từ chối tuyệt đối các mục không an toàn trong gói nén: `symlink`, `hardlink` (`link`), block/character device, FIFO, đường dẫn tuyệt đối hoặc path traversal (`..`).
   - Áp dụng **fail-closed `dist.integrity`**: mọi gói npm plugin tải từ registry bắt buộc phải có trường `dist.integrity` hợp lệ (SRI `sha512-...` / `sha256-...`) và khớp byte-by-byte với tarball đã tải; thiếu integrity hoặc sai hash phải hủy cài đặt ngay, không fallback bỏ qua kiểm tra.

### Nhóm P1/P2 — Gia cố phòng vệ chiều sâu trên toàn bộ bề mặt thực thi

4. **Khớp rule `Read`/`Edit` không phân biệt hoa/thường & canonical prefix trên `darwin`/`win32` (`packages/contracts/src/permissions.ts`, `packages/workspace/src/paths.ts`, `packages/tools/src/authorizers/fs-auth.ts`):**
   - Trên các hệ điều hành có hệ thống tệp case-insensitive mặc định (`darwin`, `win32`), quy tắc `Read(...)` / `Edit(...)` so khớp case-insensitive kết hợp chuẩn hóa on-disk casing tiền tố trong `locateWriteTarget`, tránh vượt rào deny/ask rule bằng biến thể chữ hoa/thường (`SECRETS/...`, `src/Config.ts`).
   - Hỗ trợ mảng `targets?: readonly string[]` trên `PermissionRuleRequest` và giữ nguyên bản `request.target` trong tập kiểm tra `deny`/`ask` để tệp có `", "` trong tên vẫn khớp rule.

5. **Chống symlink thư mục `<project>/.cosmew` / `.futryn` / `.hannes` & chặn `.GIT`/`.cosmew` trong `additionalDirectories` (`apps/cli/src/bootstrap/permission-settings.ts`, `apps/cli/src/bootstrap/paths.ts`):**
   - Xác thực `lstatSync` (`!isSymbolicLink() && isDirectory()`) + `realpathSync.native` nằm trong workspace cho thư mục `.cosmew` (và `.futryn`/`.hannes` trước migration), mở file settings bằng `O_NOFOLLOW`, ngăn untrusted repo lợi dụng symlink để ghi `settings.local.json` ra ngoài dự án khi người dùng bấm "Always".
   - Chặn case-insensitive `.git`, `.cosmew`, `.futryn`, `.hannes` và đường dẫn trong `stateDirectory` khi thêm `additionalDirectories` cũng như tại tầng Seatbelt/Bubblewrap `writableRoots`.

6. **Sửa traversal mặc định & Git revspec trong `known-safe` allowlist (`packages/tools/src/exec/known-safe.ts`):**
   - Các lệnh đọc nội dung đệ quy ngoài `SAFE_GIT` (`grep -r`/`--recursive`, `rg` không chứng minh được file-only hoặc kèm `--hidden`/`--no-ignore`, `git diff --no-index` với thư mục) luôn yêu cầu hỏi quyền kể cả ở cấu hình mặc định (ADR 0081), không để đọc im lặng `.git/config` và `.env`/`*.key`.
   - Sửa bộ tách Git revspec/pathspec (`:0:.env`, `:.env`, `refs/heads/main:.env`, `origin/main:.env`, `:(literal)...`) và thêm `-c core.fsmonitor=false -c core.hooksPath=/dev/null -c safe.bareRepository=explicit` cho các lệnh `git rev-parse` trong `SAFE_GIT`.
   - Bản sửa sau v0.5.1: `--pretty`/`--format`/`--sort` viết tách (không dùng `=`) không còn nuốt token tiếp theo. Git coi `--pretty` đứng riêng là cờ, nên `git show --pretty HEAD:.env` vẫn đọc revspec. Token đó giờ vẫn được kiểm tra như operand và sẽ hỏi quyền; chỉ một `--` ngay sau option mới được coi là giá trị (`tests/contracts/known-safe-commands.test.ts`).

7. **Escape regex an toàn trong macOS Seatbelt SBPL (`packages/tools/src/exec/seatbelt-profile.ts`):**
   - Bổ sung `encodeSbplString` và `sbplRegexLiteral`: giữ nguyên raw `#"..."` cho regex sạch và tự động chuyển sang Scheme string literal `(regex "...")` (escape `\"`, `\\`, `\n`, `\r`, `\t`, `\xNN`) khi chứa `"` hoặc ký tự điều khiển, loại bỏ hoàn toàn lỗ hổng SBPL syntax injection từ untrusted `denyRead`/`denyWrite` hoặc tên thư mục chứa `"` (đã kiểm chứng live trên `/usr/bin/sandbox-exec`).

8. **Gia cố Linux `bwrap` sandbox (`packages/tools/src/exec/bubblewrap.ts`):**
   - Mở rộng lớp che chắn trên Linux `bubblewrap` đồng bộ với macOS Seatbelt: áp dụng mặt nạ cho tệp khớp `SECRET_FILE_RULES` và danh sách `deniedFiles` (từ `Read(...)` deny rules), đồng thời đảm bảo cô lập chắc chắn `$XDG_RUNTIME_DIR` và tách biệt/kiểm soát chặt `$TMPDIR` của phiên sandbox (bổ sung cho nền tảng cô lập `/tmp` của [ADR 0189](0189-sandbox-daemon-socket-isolation.md)).

9. **Hoán đổi nguyên tử 2 bước cho vòng đời plugin (`packages/workspace/src/plugins.ts`):**
   - Nâng cấp thao tác cài đặt, cập nhật và rollback plugin sang mô hình **atomic 2-step swap** (dựng vào thư mục staging cùng filesystem, xác thực hoàn chỉnh và tính SHA-256 trước khi đổi tên hoán đổi và sao lưu rollback), ngăn trạng thái nửa vời trên đĩa hoặc cửa sổ race khi tải plugin đang hoạt động.

10. **MCP URL Elicitation gắn phạm vi URL-pinned & chặn IP private cho `https:` (`packages/mcp/src/sampling-elicitation.ts`, `apps/cli/src/bootstrap/mcp-interactions.ts`):**
    - Quyền duyệt cho URL elicitation từ MCP server được ghim chặt theo URL/origin cụ thể (`URL-pinned scope`), không cấp tràn sang các đích URL khác của cùng server.
    - Mở rộng kiểm tra chống SSRF / kết nối nội bộ để chặn địa chỉ IP private, loopback, link-local và CGNAT đối với cả lược đồ `https:` (không chỉ `http:`).

11. **Safe Default Focus cho hộp thoại xác nhận tin cậy TUI (`apps/tui/src/solid/features/panels/plugin-detail.tsx`, `apps/tui/src/solid/ui/open-dialog-confirm.tsx`):**
    - Đổi `PluginTrustConfirmDialog` từ `defaultFocus="confirm"` sang **`defaultFocus="cancel"`** (`Keep Paused`), khớp toàn bộ các hộp thoại nguy hiểm/phá hủy khác theo [ADR 0185](0185-opencode-full-viewport-dialog-ux.md) và [ADR 0061](0061-claude-code-permissions-and-sandbox.md): nhấn `Enter` vô ý ngay sau khi hộp thoại bật lên luôn giữ plugin ở trạng thái tạm dừng an toàn; người dùng phải chủ động chuyển tiêu điểm (`→` / `Tab` + `Enter`), bấm `y` hoặc click nút `Approve Trust`.
    - Gia cố `OpenDialogConfirm` để khi caller không truyền `defaultFocus` tường minh nhưng dùng `confirmTone` mang sắc thái nguy hiểm/cảnh báo (`'error'`, `'warning'`, `'bypass'`), tiêu điểm mặc định tự động là `'cancel'`.

12. **Cảnh báo tường minh `NO SANDBOX` & `OUTSIDE WORKSPACE` trong `cosmew exec` (`apps/cli/src/exec.ts`):**
    - Khi phiên `cosmew exec` có TTY hỏi duyệt quyền tương tác cho lệnh vượt sandbox hoặc thao tác ngoài thư mục làm việc, lời nhắc bắt buộc hiển thị nổi bật nhãn cảnh báo **`NO SANDBOX`** và/hoặc **`OUTSIDE WORKSPACE`** (đồng nhất với TUI và Local Web Companion).

13. **Gia cố `Redactor`, lọc bí mật trong `FileMemories` & chống TOCTOU cho auto-memory (`packages/security/src/{secrets,stream-redaction}.ts`, `packages/persistence/src/memories.ts`, `packages/core/src/context/memory-extraction.ts`, `apps/cli/src/bootstrap/ephemeral-tasks.ts`):**
    - Mở rộng độ phủ nhận diện tự động của `Redactor` và `streamRedaction` (`ghp_`, `github_pat_`, `glpat-`, `xox[abprs]-`, `npm_`, `pypi-AgEI`, `AIza`, `AKIA`/`ASIA`, PEM private key, JWT 3 phần) và áp dụng lọc bí mật (gồm DB URL credentials, `Basic`, `Cookie`) trước khi ghi `FileMemories` (cả `name`, `description`, `content`).
    - Bổ sung kiểm tra chống TOCTOU trong `ephemeral-tasks.ts` (`afterTurnCompleted`): tái kiểm tra `!signal?.aborted`, `toolsEnabled()`, `mode` không phải `plan`/`review`, `permissionMode !== 'plan'` và deny rule `Tool(memory)` ngay trước mỗi lần gọi `memories().write()`.

14. **An toàn Git worktree & ép `trustedGit` (`packages/workspace/src/worktrees.ts`, `packages/workspace/src/files.ts`, `trusted-git.ts`):**
    - Thêm `-c submodule.recurse=false` và `-c protocol.allow=never` vào `SAFE_GIT_ARGS` của `worktrees.ts` (do `git worktree add` không hỗ trợ cờ `--no-recurse-submodules`, cờ CLI `-c` ghi đè tuyệt đối `.git/config`) và đổi kiểm tra `.git`/`.cosmew` trong `handoff()` sang case-insensitive.
    - Chuyển mọi lệnh gọi Git đọc dữ liệu trong `packages/workspace/src/files.ts` đi qua `trustedGitExecutable` / `gitEnvironment` / `gitArgs` (vô hiệu hóa `core.fsmonitor`, `core.hooksPath`, filter, alias từ repo config) đúng bất biến không để dữ liệu repository thực thi chương trình ngoài sandbox.

15. **Sàng lọc biến môi trường thực thi (`hostEnv`, `allowedEnvVars` & sandboxed hook env — `packages/tools/src/exec/native.ts`, `packages/tools/src/hooks/executor.ts`):**
    - Mở rộng `HOST_ENV_EXCLUDED` trong `native.ts` loại bỏ thêm các biến nhạy cảm/tiêm mã (`PGPASSWORD`, `MYSQL_PWD`, `DATABASE_URL`, `REDIS_*`, `MONGO*`, `DSN`, `CREDENTIAL`, `AUTH`, `COOKIE`, `GITHUB_PAT`, `NPM_CONFIG__AUTH*`, `NODE_OPTIONS`, `BUN_OPTIONS`, `LD_PRELOAD`, `LD_LIBRARY_PATH`, `DYLD_*`).
    - Chặn prefix `^(COSMEW|FUTRYN|HANNES)_` trong `expandHttpHeaderEnvVars` (HTTP hook `allowedEnvVars`), chuyển tiếp các biến ngữ cảnh hook hợp lệ (`CLAUDE_PROJECT_DIR`, `PLUGIN_ROOT`, `PLUGIN_DATA`, `COSMEW_HOOK_EVENT`, ...) vào `runSandboxed` với giới hạn byte `stdout`/`stderr` O(1).

16. **Đồng bộ đặc tả chế độ `plan` với [ADR 0061](0061-claude-code-permissions-and-sandbox.md) và `AGENTS.md`:**
    - Chốt thống nhất: chế độ `plan` là chế độ **chỉ đọc cục bộ** — từ chối cứng toàn bộ mạng (`web_fetch`, `web_search`, sandbox network proxy), sửa tệp, lệnh shell, `dangerouslyDisableSandbox`, và công cụ MCP bất kể allow rule; chỉ giữ lại các thao tác đọc cục bộ (đọc tệp có tên bí mật vẫn hỏi).

## Hệ quả & Xác minh

- **Bảo toàn kiến trúc & hiệu năng:** Không thêm edge phụ thuộc mới giữa các package (tuân thủ `docs/architecture/dependency-rules.md`), không thay đổi wire contract `1.112`, không thêm dependency npm mới.
- **Tác động UX có chủ đích:** Trong Plugin Studio (`/plugin`), hộp thoại `Approve SHA-256 Trust` nay đặt tiêu điểm mặc định ở `Keep Paused` (`cancel`) thay vì `Approve Trust`, ngăn thao tác nhấn `Enter` liên tiếp vô tình cấp quyền thực thi hook/MCP/LSP.
- **Xác minh:**
  - Bộ test đơn vị và hồi quy cho từng nhóm P0/P1/P2 chạy trên host macOS (`bun test apps`, `bun test tests`, `bun run typecheck`, `bun run lint`), bao gồm regression test trực tiếp cho `OpenDialogConfirm` (`apps/tui/src/solid/ui/open-dialog-select.test.tsx`) và `PluginTrustConfirmDialog` (`apps/tui/src/solid/features/panels/plugins-studio.test.tsx`).
  - **Needs verification:** Thực thi kernel live của các lớp gia cố `bwrap` (`SECRET_FILE_RULES`, `deniedFiles`, `$XDG_RUNTIME_DIR`, `$TMPDIR`) trên runner Linux thật (`ubuntu-latest` CI với `COSMEW_REQUIRE_LIVE_BWRAP=1`) và đối chiếu hành vi chuẩn hóa đường dẫn/case-insensitive thực tế trên host Windows (`win32`).
