# ADR 0194: Control Plane Tương tác (Web/ACP), Hàng rào Kiến trúc Zero-Cycle & Gia cố Phát hành `v0.5.0`

- **Trạng thái:** Accepted (đợt hoàn thiện Phase 4 & Phase 5 cho Cosmew `v0.5.0`; trải nghiệm live trên trình duyệt thật với `cosmew web`, IDE thật với `cosmew acp`, kernel Linux `bwrap` live và host Windows — **Needs verification** trên môi trường/runner tương ứng)
- **Ngày:** 2026-12-09
- **Phiên bản Contract:** Giữ nguyên `1.113` (không phá vỡ public wire/SDK contract của [ADR 0193](0193-core-models-persistence-and-provider-parity.md)), `REMOTE_IPC_PROTOCOL_VERSION = 6`, SQLite `user_version = 17`
- **Liên quan:** [ADR 0002](0002-contracts-first.md), [ADR 0004](0004-security-boundary.md), [ADR 0061](0061-claude-code-permissions-and-sandbox.md), [ADR 0129](0129-solid-opentui-split-process.md), [ADR 0142](0142-acp-agent-server.md), [ADR 0171](0171-npm-distribution-and-self-update.md), [ADR 0172](0172-public-website-and-bilingual-docs.md), [ADR 0181](0181-gui-level-native-terminal-inline-and-fullscreen.md), [ADR 0185](0185-opencode-full-viewport-dialog-ux.md), [ADR 0189](0189-sandbox-daemon-socket-isolation.md), [ADR 0190](0190-local-web-companion-and-acp-control-plane.md), [ADR 0192](0192-security-hardening-and-trust-invariants.md), [ADR 0193](0193-core-models-persistence-and-provider-parity.md)

## Bối cảnh

Sau các đợt gia cố bảo mật ([ADR 0192](0192-security-hardening-and-trust-invariants.md)), chuẩn hóa lõi thực thi/provider/SQLite `v17` ([ADR 0193](0193-core-models-persistence-and-provider-parity.md)) và nâng cấp tầng Code-Intel, MCP, UTF-16 BOM cùng Hooks runtime (Phase 3), quá trình chuẩn bị phát hành `v0.5.0` bộc lộ 5 khoảng trống ở tầng Control Plane, kiến trúc monorepo và chuỗi phân phối:

1. **Local Web Companion (`cosmew web`, [ADR 0190](0190-local-web-companion-and-acp-control-plane.md)) còn ở mức mỏng:**
   - Phiên bản đầu dùng `script-src 'unsafe-inline'` / `style-src 'unsafe-inline'`, chỉ giữ Bearer token trong RAM trình duyệt (mất khi reload), chưa có SSE replay (`Last-Event-ID`) hay backpressure, thiếu tương tác Question/Plan/Tasks/Mode/Model/Compact/Attachments/Session CRUD, và cần tuần tự hóa chặt chẽ hơn trước các race TOCTOU khi gửi prompt song song.
2. **ACP Server (`cosmew acp`) cần hoàn thiện độ tương đương Control Plane cho IDE:**
   - Thiếu các RPC quản lý phiên và cấu hình (`session/list`, `session/set_model`, `session/set_config_option`), thiếu lệnh slash `/usage`, `/context`, `/trust` và tham số base cho `/diff`, thiếu `$/cancel_request` & phản hồi câu hỏi/duyệt kế hoạch theo capability, cùng các điểm cần gia cố như stateful stream redaction cắt ngang chunk và rollback nguyên tử khi `session/load` thất bại.
3. **Độ tin cậy vận hành CLI, Backend Daemon, `cosmew exec`, Self-Updater & SDK/TUI:**
   - Cần ngân sách timeout tắt tiến trình gắn với caller + dọn sạch tiến trình con MCP trước khi thoát/ack, thu hồi socket daemon cũ (`0700`/`0755`), gia cố `cosmew exec --json-schema` (`O_NOFOLLOW | O_NONBLOCK`, chặn non-regular file và giới hạn 256 KiB), tích lũy `--max-turns`/`--max-budget-usd` với mã thoát 4, hoàn thiện tự cập nhật (Homebrew/source/prerelease/`--registry`/Windows `ComSpec`/manual HTTPS redirect), và gia cố `RemoteCosmewClient`, `/extensions` hub cùng chế độ Inline TUI.
4. **Hàng rào kiến trúc trước đây chỉ kiểm tra bằng review thủ công:**
   - `docs/architecture/dependency-rules.md` thiếu cập nhật cho `apps/web` và `@cosmew/agents`, chưa có công cụ tự động kiểm tra 0 circular dependencies, 0 cross-package `src/` deep-imports trong mã nguồn production, 0 import từ `apps/`/`packages/` sang `tests/`, và chưa đối chiếu tự động mọi runtime dependency với `docs/delivery/dependency-catalog.md`.
5. **Chuẩn bị phát hành mã nguồn mở & CI:**
   - Repository cần giấy phép tường minh `MIT` (`LICENSE`), nâng cấp `highlight.js` từ nhánh `10.x` cũ lên `^11.11.1` (`11.12.0`, BSD-3-Clause), tách `@types/*` của `apps/web` về `devDependencies`, và siết chặt workflow CI chất lượng/phát hành (`.github/workflows/quality.yml`, `.github/workflows/release.yml`) cùng đồng bộ toàn bộ tài liệu hợp đồng.

## Quyết định

### 1. Local Web Companion — Interactive Control Plane & Hardening (`apps/cli/src/web-companion/`)

Nâng cấp `cosmew web` giữ nguyên bất biến loopback-only (`127.0.0.1`), zero external CDN, mọi tool đi qua `ToolDispatcher` và cấm tuyệt đối `bypassPermissions`:

- **Dynamic CSP Nonces:** Mỗi phiên máy chủ sinh cặp nonce mật mã 128-bit cho `<script>` và `<style>` (`script-src 'nonce-...'`, `style-src 'nonce-...'`), loại bỏ hoàn toàn `'unsafe-inline'` trong `Content-Security-Policy`.
- **HttpOnly Cookie Auth + Bearer Constant-Time & CSRF Guards:**
  - Bổ sung `POST /api/auth/session` đổi Bearer token 256-bit sang cookie phiên `__cosmew_web_session` (`HttpOnly; SameSite=Strict; Path=/`, giới hạn tối đa `32` phiên cookie hoạt động) và `POST /api/auth/logout` thu hồi ngay.
  - Mọi route `/api/*` chấp nhận constant-time Bearer token hoặc session cookie hợp lệ; với yêu cầu dùng cookie, áp dụng thêm lớp bảo vệ CSRF `Sec-Fetch-Site` (`same-origin` hoặc `none`, chặn `cross-site` và cross-port same-site bằng `403`) song song kiểm tra `Host` và `Origin`.
- **TOCTOU Serialization & SSE Resilience:**
  - Tuần tự hóa đồng bộ việc giữ chỗ `activeTurn` và các thao tác thay đổi phiên trước điểm `await`, bảo đảm hủy lượt và đóng server không bao giờ để lượt "mồ côi".
  - Nâng cấp `GET /api/events` với ring buffer 256 sự kiện, hỗ trợ nối lại `Last-Event-ID`, giới hạn `MAX_SSE_CLIENTS = 16` + backpressure, và đồng bộ `responseDiscarded`, `userMessage`, `permissionExpired`, `questionResolved`.
- **Bề mặt Control Plane tương tác đầy đủ:**
  - `GET /api/plan`, `POST /api/plan/approval`, `POST /api/questions/:id`, `GET /api/tasks`, `POST /api/mode` (`default | acceptEdits | plan`, cấm `bypassPermissions`), `GET /api/models`, `POST /api/model`, `POST /api/compact`, `POST /api/attachments` & `DELETE /api/attachments/:id` (chỉ ảnh `png/jpeg/gif/webp`, trần upload `2 MiB` / body `3 MiB`), `GET /api/diff?base=session|uncommitted|branch`, `PATCH /api/sessions/:id`, `DELETE /api/sessions/:id`.
  - `POST /api/permissions/:id` tiếp tục chỉ chấp nhận `once | session | deny` trong tập `decisions` hợp lệ (không hỗ trợ `always` và không duyệt `settings.trust` qua trình duyệt).
  - Giao diện thuần DOM (renderer Markdown chỉ dùng nút DOM/textContent, không `innerHTML`), bố cục responsive hỗ trợ tab trên màn hình hẹp.

### 2. ACP Control Plane Parity (`apps/cli/src/acp/`)

Hoàn thiện `cosmew acp` (ACP v1 qua stdio) thành control plane chuẩn cho editor (Zed, VS Code và client ACP tương thích):

- **Mở rộng RPC Methods & Cancellation:** Hỗ trợ `session/list` (tối đa `100` phiên), `session/set_model`, `session/set_config_option` (từ chối mọi cấu hình dẫn tới `bypassPermissions`), xử lý thông báo `$/cancel_request` để hủy request đang xử lý, bỏ qua các dòng trống trên stdio, và rollback nguyên tử khi `session/load` gặp lỗi.
- **Slash Commands & Workspace Trust:** Hỗ trợ đầy đủ `/help`, `/status`, `/model`, `/diff [uncommitted|session|branch]` (tách cờ ngân sách 32 KiB độc lập khỏi `report.truncated`, chuẩn hóa header `/dev/null`), `/usage`, `/context` (dùng `effectiveAutoCompactThreshold`), `/compact`, và `/trust` (kèm luồng `workspaceConsent` hỗ trợ `allow_session`/`allow_always`).
- **Capability-Gated Interactive Prompts & Redaction:** Chỉ chuyển tiếp câu hỏi (`request_user_input`) và duyệt kế hoạch (`exit_plan_mode`) khi client ACP công bố `sessionCapabilities.questions` / `planApproval`; áp dụng `app.redactor.stream()` có trạng thái xuyên suốt chunk text, reasoning và discard; bảo vệ `expiresAt` trước giá trị `NaN`.

### 3. CLI, Backend Daemon, `cosmew exec`, Self-Updater & SDK/TUI Hardening

- **Lifecycle & Daemon:** Ngân sách timeout tắt tiến trình nhận biết caller, chạy song song `shutdownCommands` và luôn thu dọn `killMcpChildren()` trước khi thoát/ack; thu hồi socket daemon cũ (`0700`/`0755`); xử lý `-p` trước nhánh `web` và bảo toàn `displayMode` ở chế độ in-process.
- **Headless `cosmew exec`:** Đọc `--json-schema` với `O_NOFOLLOW | O_NONBLOCK`, xác thực `fstat` regular file và giới hạn 256 KiB; cộng dồn `--max-turns` và `--max-budget-usd` qua nhiều lượt (trả mã thoát `4` khi vượt ngưỡng); hỗ trợ `--fallback-model` trên cả luồng `--goal`.
- **Self-Updater ([ADR 0171](0171-npm-distribution-and-self-update.md)):** Nhận diện đúng bản cài Homebrew/source/prerelease, hỗ trợ `--registry`, gọi qua `ComSpec` trên `win32`, chuyển hướng HTTPS thủ công an toàn và giới hạn kích thước đọc `SHA256SUMS.txt`.
- **SDK & TUI ([ADR 0129](0129-solid-opentui-split-process.md), [ADR 0181](0181-gui-level-native-terminal-inline-and-fullscreen.md), [ADR 0185](0185-opencode-full-viewport-dialog-ux.md)):** `RemoteCosmewClient.disposeLocal()` dọn sạch stream; hỗ trợ `Ctrl+B` chạy nền bất đồng bộ trong split-process (`backgroundCurrentTaskAsync`); đồng bộ `autoCompactThresholdTokens`; cô lập `AbortSignal`/teardown/retry/disconnect trên reverse-RPC; nối hoàn chỉnh `/extensions` hub tới 5 Studios; hỗ trợ OSC 52 clipboard ở Inline mode, giải phóng kitty keyboard protocol + `SIGHUP` + resize `stdout`.

### 4. Kiến trúc Zero-Cycle & Hàng rào Tự động (`scripts/check-architecture.ts`)

Chốt chuẩn kiến trúc monorepo trong [docs/architecture/dependency-rules.md](../architecture/dependency-rules.md) và chuyển từ kiểm tra thủ công sang kiểm tra tự động bắt buộc qua `scripts/check-architecture.ts`:

- **DAG Đầy đủ 14 Workspace Packages:** Bổ sung chính thức `@cosmew/agents` (chỉ phụ thuộc `@cosmew/contracts`, nhận `runChildTurn` từ composition root `apps/cli`) và `apps/web` (trang web & tài liệu song ngữ Astro/Starlight độc lập, 0 Cosmew dependencies và không bị bất kỳ package/app nào import).
- **Ngoại lệ tường minh trên `@cosmew/contracts`:** Không phụ thuộc package Cosmew nào; ngoại lệ external runtime dependency duy nhất được phép là `zod` (thuần JS/TS cho runtime schema validation, không xuất kiểu của provider/SDK/Bun).
- **4 Bất biến Thực thi Tự động:**
  1. **0 circular dependencies** ở cả cấp workspace package lẫn đồ thị module nội bộ trong mã nguồn production.
  2. **0 cross-package `src/` deep-imports** trong mã nguồn production (`packages/*/src/**`, `apps/*/src/**`) — bắt buộc import qua public entrypoint `@cosmew/<pkg>`.
  3. **0 imports từ `apps/` hoặc `packages/` sang `tests/`**.
  4. **100% Runtime Dependency Catalog Sync:** Mọi external runtime dependency trong `packages/*/package.json` và `apps/*/package.json` phải có tên, phiên bản và giấy phép được ghi nhận đầy đủ trong [docs/delivery/dependency-catalog.md](../delivery/dependency-catalog.md).

### 5. Cấp phép `MIT`, Nâng cấp `highlight.js@11` & Hardened Quality/Release CI

- **Giấy phép dự án:** Áp dụng chính thức giấy phép `MIT` tại `LICENSE` ở gốc repository và ghi nhận thống nhất trong metadata gói cũng như [dependency-catalog.md](../delivery/dependency-catalog.md).
- **Cập nhật dependency có kiểm soát:**
  - Nâng `highlight.js` trong `apps/tui/package.json` từ `10.7.3` lên `^11.11.1` (phiên bản khóa `11.12.0`, giấy phép `BSD-3-Clause`) để khắc phục vòng đời cũ của nhánh 10.x trong khi giữ lazy grammar loading.
  - Chuyển toàn bộ `@types/*` trong `apps/web/package.json` (`@types/canvas-confetti`, `@types/react`, `@types/react-dom`, `@types/three`) sang `devDependencies`, đồng thời bổ sung đầy đủ mọi runtime dependency thực tế của `apps/web` (kể cả `oxc-transform-react@0.156.0`, MIT) vào [dependency-catalog.md](../delivery/dependency-catalog.md).
- **Hardened Quality & Release CI:** Tích hợp kiểm tra kiến trúc (`scripts/check-architecture.ts`) cùng `typecheck`, `lint`, bộ test đầy đủ và kiểm định `bwrap` trên Linux trong `.github/workflows/quality.yml`; khi chạy lại `.github/workflows/release.yml`, tải và so sánh SHA-256 của từng asset đã phát hành trước khi upload các asset còn thiếu. Nếu checksum khác, workflow dừng và báo asset nào khác. Để chạy lại cùng commit không bị chặn, file `.tar.gz`/`.zip` được đóng gói tất định: thứ tự entry sắp xếp, mtime = thời điểm commit (`SOURCE_DATE_EPOCH`), owner `0:0`, quyền chuẩn hoá (`755`/`644`), `gzip -n`, `zip -X` (kiểm chứng 2026-12-10: hai lần đóng gói trong `ubuntu:24.04` với umask khác nhau cho SHA-256 trùng khớp).

## Hệ quả & Xác minh

- **Kiến trúc & Bảo mật:** Mọi đường thực thi từ TUI, `cosmew exec`, `cosmew web` và `cosmew acp` tiếp tục quy về một động cơ duy nhất (`Application` + `ToolDispatcher` + `PermissionSettings` + SQLite `v17`). Ranh giới giữa các package được bảo vệ tự động bởi `scripts/check-architecture.ts`, triệt tiêu nguy cơ phát sinh vòng phụ thuộc hay deep-import ngầm.
- **Tương thích hợp đồng:** Giữ nguyên `CONTRACT_VERSION = '1.113'`, `REMOTE_IPC_PROTOCOL_VERSION = 6` và SQLite `user_version = 17` đã chốt ở [ADR 0193](0193-core-models-persistence-and-provider-parity.md); không yêu cầu migration lưu trữ mới.
- **Xác minh:**
  - Bộ test Phase 4 trên host macOS arm64 (Bun 1.4.4, commit `ac60121c`): `bun run build:tui`, `bun run typecheck`, `bun run lint`, và `4768/4768` bài test chức năng/bảo mật/hợp đồng/e2e/TUI vượt qua (`0` lỗi mã nguồn, `23` skip có điều kiện OS/opt-in).
  - Kiểm định tự động Phase 5 (`scripts/check-architecture.ts`, `tests/contracts/branding-guard.test.ts`, toàn bộ link tài liệu trong `docs/README.md` và `README.md`, cùng `bun run quality`) do Coordinator tổng hợp kiểm chứng trên host.
  - **Needs verification:** Trải nghiệm trình duyệt live (Chrome/Safari/Firefox) trên `cosmew web` với cookie + CSP nonce, tích hợp editor live (Zed/VS Code) cho các RPC & slash command mới của `cosmew acp`, kiểm thử kernel live Linux `bwrap` trên runner bật unprivileged user namespaces, và nghiệm thu live trên host Windows.
