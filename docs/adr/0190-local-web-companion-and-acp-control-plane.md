# ADR 0190: Local Web Companion (`cosmew web`) & `cosmew acp` Control Plane Polish

- **Trạng thái:** Accepted
- **Ngày:** 2026-12-08
- **Phiên bản Contract:** Giữ nguyên `1.112` (không thay đổi `@cosmew/contracts`, schema SQLite, hay thêm dependency npm mới; mọi thành phần nằm trong `apps/cli`)
- **Liên quan:** [ADR 0061](0061-claude-code-permissions-and-sandbox.md), [ADR 0068](0068-user-mcp-servers.md), [ADR 0092](0092-outside-workspace-approval.md), [ADR 0142](0142-acp-agent-server.md)

## Bối cảnh & Động lực kiến trúc

Các coding agent hàng đầu như OpenCode (`opencode serve` / `opencode web` kết hợp `opencode acp`) và OpenAI Codex (`codex app-server`) đều hội tụ về cùng một mẫu kiến trúc **1 Engine / Control Plane → nhiều Client mỏng**:

- Một động cơ trung tâm duy nhất sở hữu vòng lặp agent, `ToolDispatcher`, policy quyền, sandbox, persistence và redaction.
- Nhiều bề mặt tương tác mỏng (TUI, IDE qua ACP, trình duyệt cục bộ qua HTTP + SSE) cùng nối trực tiếp vào động cơ đó thay vì sao chép vòng lặp agent hay rẽ nhánh cơ chế quyền.

Cosmew đã có nền tảng `Application` + `FutrynClient` (SDK) và máy chủ ACP v1 (`cosmew acp`, [ADR 0142](0142-acp-agent-server.md)). Tuy nhiên:
1. Chưa có một giao diện trình duyệt cục bộ siêu gọn nhẹ (`cosmew web`) cho người dùng muốn theo dõi diff, danh sách phiên và duyệt quyền trực quan trên trình duyệt máy local mà không phụ thuộc CDN/bundler ngoài.
2. `cosmew acp` mới quảng bá `/help` và `/compact`; người dùng Zed / VS Code thiếu các lệnh slash chỉ đọc nhanh (`/status`, `/model`, `/diff`) để kiểm tra trạng thái phiên, model và diff ngay trong panel editor mà không tiêu tốn lượt gọi model.

## Quyết định thiết kế

### 1. Local Web Companion (`apps/cli/src/web-companion/`)

Xây dựng module gọn nhẹ, 0 dependency ngoài, nối trực tiếp vào `Application` / `FutrynClient` thông qua `withApplication`:

- **Entrypoint CLI (`cli.ts`):** `webCli(args)` hỗ trợ `--port <0..65535>` (mặc định `0` để OS cấp cổng rảnh), `--cd <dir>`, `--permission-mode <default|acceptEdits|plan>`, `--help`.
  - Từ chối ngay với mã thoát `64` mọi cờ tìm cách bind ra ngoài loopback (`--host`, `--hostname`, `--bind`, `--listen`, `--public`) và mọi nỗ lực bật `bypassPermissions` (`--dangerously-skip-permissions`, `--permission-mode bypassPermissions`).
  - In URL kèm token trong fragment (`http://127.0.0.1:<port>/#token=<token>`) cùng cảnh báo bảo mật ra stdout; lắng nghe `SIGINT`/`SIGTERM` để đóng sạch mọi SSE stream và HTTP server.
- **HTTP + SSE Control Plane (`server.ts`):**
  - **Chỉ bind `127.0.0.1`** (`Bun.serve({hostname: '127.0.0.1', port, idleTimeout: 0})`), không có tùy chọn mở ra mạng ngoài.
  - **256-bit Bearer Token:** Sinh `randomBytes(32).toString('hex')` mỗi phiên và đăng ký vào `app.redactor` để token không bao giờ rò rỉ trong payload/log. Xác thực mọi route `/api/*` qua `Authorization: Bearer <token>` bằng `timingSafeEqual` (không bao giờ chấp nhận `?token=` trên query string).
  - **Chống DNS Rebinding & CSRF:**
    - Kiểm tra `Host` khớp chặt `127.0.0.1:<port>` hoặc `localhost:<port>` trên mọi request (kể cả `GET /`), trả `403` nếu sai.
    - Kiểm tra `Origin` (khi có) khớp chặt `http://127.0.0.1:<port>` hoặc `http://localhost:<port>` và chặn `Sec-Fetch-Site: cross-site` với `403`.
    - Mọi `POST` mang JSON body yêu cầu `Content-Type: application/json` (trả `415` nếu sai); tuyệt đối không phát `Access-Control-Allow-Origin: *`.
  - **Response Security Headers** bắt buộc trên mọi response (HTML, JSON, SSE, lỗi):
    - `Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`
    - `X-Content-Type-Options: nosniff`
    - `X-Frame-Options: DENY`
    - `Referrer-Policy: no-referrer`
    - `Cache-Control: no-store`
  - **Bounded Body & Mandatory Redaction:** Giới hạn body POST cứng `256 KiB` (kiểm cả `Content-Length` và đếm byte stream thực tế, trả `413` nếu vượt). Toàn bộ text stream (`app.redactor.stream()` chống rò rỉ secret bị cắt ngang chunk) và mọi JSON/SSE payload đi qua `redactJsonValue(..., text => app.redactor.text(text))`.
  - **Bề mặt API tối giản:** `GET /`, `GET /api/status`, `GET /api/sessions`, `POST /api/sessions`, `GET /api/sessions/:id/messages`, `GET /api/diff`, `GET /api/events` (SSE), `POST /api/prompt`, `POST /api/cancel`, `POST /api/permissions/:id`.
  - **Đồng ý cấp quyền thư mục:** Workspace chưa được tin cậy mở ở chế độ chat-only. Banner gọi `POST /api/trust` với `allow_session` để bật tool trong phiên web hoặc `allow_always` để lưu cùng kho folder consent của TUI và ACP. Endpoint dùng cùng kiểm tra Host, Origin, Fetch Metadata và Bearer/cookie như các POST khác.
  - **Khởi tạo listener:** Bind thành công trước khi thay đổi trạng thái client hoặc đăng ký heartbeat và listener. Nếu khởi tạo thất bại, dọn tài nguyên đã tạo và phục hồi chế độ quyền và trạng thái tool của client.
  - **Bảo toàn bất biến quyền:** Mọi tool vẫn đi 100% qua `ToolDispatcher`; `POST /api/permissions/:id` chỉ chấp nhận `once | session | deny` cho đúng `approvalId` đang pending và thuộc tập `decisions` do `ApprovalRequest` cho phép (từ chối `always`, không duyệt `settings.trust` của repository qua web, không bao giờ tự vào `bypassPermissions`).
- **Single-Page UI (`ui.ts`):**
  - HTML/CSS/JS thuần, 0 external CDN/font/script.
  - Không nhúng token trong HTML: đọc `#token=...` từ `window.location.hash`, xóa ngay khỏi thanh địa chỉ bằng `history.replaceState`, giữ duy nhất trong closure RAM.
  - Kết nối SSE bằng `fetch('/api/events', {headers: {Authorization: 'Bearer ...'}})` đọc `ReadableStream` (không dùng `EventSource` kèm query string).
  - Toàn bộ dữ liệu động (chat stream, reasoning, tool card, permission alert `NO SANDBOX`/`OUTSIDE WORKSPACE`, unified diff xanh/đỏ) chỉ render qua `textContent` (tuyệt đối không dùng `innerHTML`).

### 2. Polish `cosmew acp` (`apps/cli/src/acp/server.ts`)

Mở rộng danh sách slash command chỉ đọc trong phiên ACP (không gọi LLM, không thay đổi trạng thái quyền hay model):
- `/status`: báo tóm tắt `Session`, `Workspace`, `Model (Provider)`, `Permission mode`, `Tools`, `Sandbox`.
- `/model`: hiển thị model, provider, account, context/output limit, reasoning effort, fast mode (chỉ đọc; nếu truyền tham số kèm ghi chú chuyển model trong TUI/CLI).
- `/diff`: chạy `refreshWorkspaceDiff` qua bộ lọc chính sách read/secret hiện hữu (fallback sang `session` khi không phải git repo, từ chối khi chat-only), định dạng unified diff giới hạn `32 KiB`, đã redact và chia chunk an toàn qua `chunks()` + `rpc.drain()`.
- Cập nhật `available_commands_update` (chỉ `/compact` mang `input` hint) và `/help`, giữ nguyên 100% tương thích ngược với giao thức ACP v1.

## Ràng buộc & Xác minh

- Không tạo package edge mới; tuân thủ đầy đủ `docs/architecture/dependency-rules.md`.
- Contract tests tại `tests/contracts/web-companion-and-acp.test.ts` kiểm chứng thật trên loopback HTTP/SSE (`127.0.0.1:0`) và ACP stream: xác thực Bearer, DNS rebinding `Host`, CSRF `Origin`/`Sec-Fetch-Site`, `Content-Type`, giới hạn `413`, 5 security headers, zero-CDN/zero-XSS HTML, redaction cắt ngang chunk và trong diff, permission round-trip `deny`/`once`, graceful shutdown giải phóng cổng, cùng toàn bộ lệnh mới và vòng đời ACP.
- **Needs verification:** Trải nghiệm render live trên Chrome/Safari/Firefox và tích hợp thực tế trong Zed / VS Code ACP client cho các lệnh mới `/status`, `/model`, `/diff` (chưa kiểm chứng bằng trình duyệt/editor thật trong phiên hợp đồng tự động này).
- Tham chiếu upstream: OpenCode CLI (`opencode web`, `opencode acp`, `https://opencode.ai/docs/cli/`), Codex App Server (`https://developers.openai.com/codex/cli/`), ACP v1 (`https://agentclientprotocol.com/protocol/v1/`) — snapshot khái niệm ngày 2026-12-08, revision cụ thể của trang tài liệu động **Needs verification**.
