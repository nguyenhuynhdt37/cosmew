# Bản đồ repository và ownership

> Trạng thái hiện hành (2026-12-16): Bản đồ sống phản ánh đúng cấu trúc thực tế của toàn bộ **14 workspace packages** (`11` thư viện dưới `packages/` và `3` ứng dụng dưới `apps/`), đồng bộ với [dependency-rules.md](dependency-rules.md), [system-overview.md](system-overview.md) và bộ kiểm định tự động tại [`scripts/check-architecture.ts`](../../scripts/check-architecture.ts). Mốc hợp đồng hiện hành: `CONTRACT_VERSION = 1.116`, SQLite `user_version = 17`, `REMOTE_IPC_PROTOCOL_VERSION = 6`.

## Quy ước Public/Private & Tổ chức Domain

- **Một public entrypoint duy nhất mỗi workspace:** Chỉ root `src/index.ts` (explicit named exports) là bề mặt public của mỗi package/app; mọi file bên trong là private trừ khi có subpath được công bố bằng ADR. Không deep-import vào `src/` của package khác và không import từ `tests/` vào mã nguồn sản phẩm ([dependency-rules.md](dependency-rules.md)).
- **Feature/Domain-first & `main.ts` / `main.tsx` mỏng:** Bên trong mỗi workspace, mã nguồn được chia theo miền nghiệp vụ thay vì gom phẳng. File điều phối chính của từng domain đặt tên `main.ts` hoặc `main.tsx`, tách rạch ròi `types.ts`, pure logic (`logic.ts`), hooks (`use-*.ts`), operations và `views/` (chi tiết Rule 6 & Rule 7 tại [dependency-rules.md](dependency-rules.md)).
- **Khi nào ghi ADR:** Ghi ADR trong [`docs/adr/`](../adr/) làm lịch sử quyết định (không phải cổng xin phép) khi thay đổi public contract/version, thêm dependency edge giữa workspace, thay đổi ranh giới tiến trình, mô hình quyền/sandbox/trust, chiến lược migration lưu trữ hoặc thay thế runtime/framework.

---

## Phần I — 11 Library Packages (`packages/`)

### 1. `packages/contracts` (`@cosmew/contracts`)

- **Phụ thuộc Cosmew:** Không (ngoại lệ external runtime dependency duy nhất: `zod`).
- **Quyền sở hữu:** Kiểu dữ liệu miền, schema Zod, hằng số hợp đồng (`CONTRACT_VERSION = 1.116`), lỗi chuẩn hóa và giao diện ports; không chứa runtime state hay kiểu của third-party SDK/Bun.
- **Đặc tả:** [agent-events.md](../contracts/agent-events.md), [model-provider.md](../contracts/model-provider.md), [tools-and-permissions.md](../contracts/tools-and-permissions.md), [sessions-and-storage.md](../contracts/sessions-and-storage.md), [plugins-and-hooks.md](../contracts/plugins-and-hooks.md).

| Đường dẫn | Vai trò & ranh giới |
|---|---|
| [`src/index.ts`](../../packages/contracts/src/index.ts) | Public entrypoint duy nhất xuất toàn bộ kiểu, schema và hằng số hợp đồng |
| [`src/core/`](../../packages/contracts/src/core) | `primitives.ts`, `errors.ts`, `events.ts`, `limits.ts` — envelope sự kiện/lệnh, mã lỗi và giới hạn cốt lõi |
| [`src/models/`](../../packages/contracts/src/models) | `provider.ts` (`CONTRACT_VERSION`), `messages.ts`, `settings.ts` — hợp đồng model request/stream/usage và tài khoản provider |
| [`src/tools/`](../../packages/contracts/src/tools) | `tools.ts`, `command-runtime.ts`, `background-tasks.ts`, `output-archive.ts`, `image-generation.ts` (`sniffImageMimeType`, `MAX_IMAGE_GENERATION_BYTES`, `emptyImageModelStatus`) — mô tả tool, runtime lệnh, tác vụ nền, lưu trữ output và hợp đồng tạo ảnh |
| [`src/permissions/`](../../packages/contracts/src/permissions) | `types.ts`, `rules.ts`, `suggestions.ts` — mô hình quyền Claude Code, rule allow/ask/deny và gợi ý grant |
| [`src/agent/`](../../packages/contracts/src/agent) | `sessions.ts`, `recovery.ts`, `checkpoints.ts`, `project-context.ts`, `memories.ts`, `lessons.ts`, `skills.ts`, `subagents.ts`, `subagent-events.ts` |
| [`src/automation/`](../../packages/contracts/src/automation) | `types.ts`, `goals.ts`, `command-parser.ts`, `batch-parser.ts` — hợp đồng goal runner và tự động hóa batch |
| [`src/extensions/`](../../packages/contracts/src/extensions) | `plugins.ts`, `mcp-management.ts`, `mcp-names.ts` — manifest plugin, quản lý và chuẩn hóa tên MCP |
| [`src/hooks/`](../../packages/contracts/src/hooks) | `types.ts`, `events.ts`, `management.ts`, `validation.ts`, `sanitizers.ts` — hợp đồng lifecycle hooks và kiểm định payload |
| [`src/notifications/`](../../packages/contracts/src/notifications) | `notifications.ts`, `synthetic-notifications.ts` — thông báo người dùng và thông báo tổng hợp |
| [`src/telemetry/`](../../packages/contracts/src/telemetry) | `usage.ts`, `context-budget.ts`, `prompt-estimate.ts` — thống kê token/chi phí và dự toán ngân sách ngữ cảnh |
| [`src/optimization/`](../../packages/contracts/src/optimization) & [`src/optimization.ts`](../../packages/contracts/src/optimization.ts) | `audit.ts`, `audit-extractors.ts`, `receipt-compaction.ts` — kiểm toán tối ưu ngữ cảnh và nén biên nhận tool |
| [`src/tui/`](../../packages/contracts/src/tui) | `appearance.ts` — cấu hình hiển thị, theme, chế độ màn hình và ngôn ngữ TUI |

### 2. `packages/security` (`@cosmew/security`)

- **Phụ thuộc Cosmew:** `@cosmew/contracts`.
- **Quyền sở hữu:** Đánh giá rule quyền (`deny > ask > allow > mode`), kiểm định settings không tin cậy từ repo, `SessionGrants`, phân loại lệnh an toàn/nguy hiểm, redaction và OS keyring / consolidated credential vault với khoá file `0600` mặc định trên macOS ([ADR 0061](../adr/0061-claude-code-permissions-and-sandbox.md), [ADR 0192](../adr/0192-security-hardening-and-trust-invariants.md), [ADR 0198](../adr/0198-consolidated-credential-vault.md), [ADR 0199](../adr/0199-file-key-credential-vault-macos.md)). Không trực tiếp thực thi lệnh hay ghi SQLite.
- **Đặc tả:** [subsystems/security.md](../subsystems/security.md).

| Đường dẫn | Vai trò & ranh giới |
|---|---|
| [`src/index.ts`](../../packages/security/src/index.ts) | Public facade cho policy, grants, redaction, vault và settings parser |
| [`src/policy/`](../../packages/security/src/policy) | `main.ts`, `types.ts`, `session-grants.ts`, `network-policy.ts`, `secret-files.ts` — đánh giá quyết định, grant theo phiên, lọc domain và bảo vệ file bí mật |
| [`src/commands/`](../../packages/security/src/commands) | `main.ts`, `types.ts`, `safe-commands.ts`, `dangerous-commands.ts` — phân tích cấu trúc lệnh shell an toàn/nguy hiểm |
| [`src/redaction/`](../../packages/security/src/redaction) | `main.ts`, `patterns.ts`, `block-stages.ts`, `token-stages.ts`, `secure-vault.ts`, `vault-file.ts`, `vault-key-file.ts`, `vault-migration.ts`, `provider-oauth.ts` — stream/block redaction, kho bí mật hợp nhất kèm khoá file `0600` trên macOS ([ADR 0199](../adr/0199-file-key-credential-vault-macos.md)), di trú vault và luồng OAuth PKCE |
| [`src/settings/`](../../packages/security/src/settings) | `main.ts`, `types.ts`, `parser.ts`, `hook-parser.ts`, `hook-matcher.ts` — phân tích `settings.json`, chuẩn hóa rule và khớp điều kiện hook |

### 3. `packages/agents` (`@cosmew/agents`)

- **Phụ thuộc Cosmew:** `@cosmew/contracts`.
- **Quyền sở hữu:** Hồ sơ tác nhân con (profiles), quản lý ngân sách, bộ lập lịch, `SubagentManager` và batch runner. Thực thi lượt con thông qua port `runChildTurn` do composition root (`apps/cli`) cấp; không import `core`, `tools` hay `security` ([ADR 0058](../adr/0058-synchronous-subagents.md)).
- **Đặc tả:** [subsystems/subagents.md](../subsystems/subagents.md).

| Đường dẫn | Vai trò & ranh giới |
|---|---|
| [`src/index.ts`](../../packages/agents/src/index.ts) | Public facade cho `SubagentManager`, profiles, budgets và batch runner |
| [`src/profiles/`](../../packages/agents/src/profiles) | `builtins.ts`, `resolver.ts`, `policy.ts`, `types.ts` — định nghĩa role tích hợp, hợp nhất profile người dùng/project và dẫn xuất quyền |
| [`src/budgets/`](../../packages/agents/src/budgets) | `config.ts`, `limits.ts` — giới hạn đồng thời, vòng lặp và ngân sách tài nguyên cho tác nhân con |
| [`src/runtime/`](../../packages/agents/src/runtime) | `main.ts`, `scheduler.ts`, `run-subagent.ts`, `control-subagent.ts`, `message-subagent.ts`, `background-loop.ts`, `child-setup.ts`, `fork.ts`, `inspection.ts`, `notifications.ts`, `reservations.ts`, `settlement.ts`, `state.ts`, `task-types.ts`, `turn-consumer.ts`, `worktree-lifecycle.ts` |
| [`src/batch/`](../../packages/agents/src/batch) | `runner.ts` — điều phối chạy nhiều tác vụ song song có giới hạn |
| [`src/transcript/`](../../packages/agents/src/transcript) | `format.ts` — định dạng bản ghi trao đổi của tác nhân con |

### 4. `packages/persistence` (`@cosmew/persistence`)

- **Phụ thuộc Cosmew:** `@cosmew/contracts`.
- **Quyền sở hữu:** Sở hữu duy nhất mọi giao dịch ghi SQLite (`user_version = 17`), migration, khôi phục journal, snapshots/checkpoints, `tool_audit`, lịch sử tác vụ nền, output archive và bộ nhớ dạng file (`FileMemories` / `lessons`) ([ADR 0030](../adr/0030-durable-conversation-recovery.md), [ADR 0193](../adr/0193-core-models-persistence-and-provider-parity.md)).
- **Đặc tả:** [subsystems/persistence.md](../subsystems/persistence.md).

| Đường dẫn | Vai trò & ranh giới |
|---|---|
| [`src/index.ts`](../../packages/persistence/src/index.ts) | Public API khởi tạo database và các store bền vững |
| [`src/database.ts`](../../packages/persistence/src/database.ts) | Vòng đời SQLite, `PRAGMA` bảo vệ dữ liệu và chuỗi migration tới `user_version = 17` |
| [`src/runtime-removal.ts`](../../packages/persistence/src/runtime-removal.ts) | Dọn dẹp bản ghi trạng thái kế thừa khi nâng cấp schema |
| [`src/sessions/`](../../packages/persistence/src/sessions) | `main.ts`, `lifecycle.ts`, `queries.ts`, `mutations.ts`, `plans.ts`, `subagents.ts`, `execution-inbox.ts`, `serialization.ts`, `types.ts` |
| [`src/journal/`](../../packages/persistence/src/journal) | `main.ts`, `revisions.ts`, `recovery.ts`, `reconstruction.ts`, `response-segments.ts` — nhật ký sự kiện theo thứ tự và khôi phục sau ngắt |
| [`src/checkpoints/`](../../packages/persistence/src/checkpoints) | `main.ts`, `capture.ts`, `restore.ts`, `types.ts` — chụp và hoàn nguyên checkpoint tập tin |
| [`src/memory/`](../../packages/persistence/src/memory) | `memories.ts`, `lessons.ts`, `directory.ts`, `directory-win32.ts`, `windows-file-abi.ts`, `windows-file-native.ts` — lưu trữ bộ nhớ an toàn xuyên nền tảng |
| [`src/mcp/`](../../packages/persistence/src/mcp) | `settings-store.ts`, `auth-store.ts`, `install-store.ts` — lưu trữ trạng thái cấu hình, OAuth và cài đặt MCP |
| [`src/settings/`](../../packages/persistence/src/settings) | `sqlite-settings.ts`, `account-verifications.ts`, `custom-themes.ts` — cấu hình cục bộ, xác minh tài khoản và theme tùy chỉnh |
| [`src/telemetry/`](../../packages/persistence/src/telemetry) | `tool-audit.ts`, `output-archive.ts`, `background-task-history.ts`, `goals.ts` — bảng kiểm toán tool, kho output nén và lịch sử goal/task |

### 5. `packages/workspace` (`@cosmew/workspace`)

- **Phụ thuộc Cosmew:** `@cosmew/contracts`.
- **Quyền sở hữu:** Chuẩn hóa đường dẫn, ghi tập tin an toàn theo file descriptor (`SecureFiles`, bảo toàn UTF-16 BOM và Win32 ABI), thao tác Git đáng tin cậy, diff baseline/worktree, nạp project context/rules, khám phá skills/agent definitions và quét manifest/marketplace plugin ([ADR 0019](../adr/0019-project-context-loader.md), [ADR 0025](../adr/0025-apply-patch.md)).
- **Đặc tả:** [subsystems/tools-and-workspace.md](../subsystems/tools-and-workspace.md), [subsystems/plugins-and-skills.md](../subsystems/plugins-and-skills.md).

| Đường dẫn | Vai trò & ranh giới |
|---|---|
| [`src/index.ts`](../../packages/workspace/src/index.ts) | Public workspace ports & helpers |
| [`src/fs/`](../../packages/workspace/src/fs) | `paths.ts`, `files.ts`, `file-mentions.ts`, `execution-masks.ts`, `secure-files.ts`, `secure-files-shared.ts`, `secure-files-win32.ts`, `windows-file-abi.ts`, `windows-file-native.ts`, `posix-native.ts`, `binary-files.ts` (descriptor-relative `openat`/`linkat`/`renameat` cho ảnh nhị phân) |
| [`src/git/`](../../packages/workspace/src/git) | `main.ts`, `trusted-git.ts`, `diff.ts`, `baseline-diff.ts`, `diff-baseline.ts`, `worktree-handoff.ts`, `worktree-types.ts` |
| [`src/context/`](../../packages/workspace/src/context) | `main.ts`, `rule-discovery.ts`, `rules-parser.ts` — nạp hướng dẫn dự án và rule cục bộ qua port đọc có ủy quyền |
| [`src/plugins/`](../../packages/workspace/src/plugins) | `main.ts`, `manifest.ts`, `scanner.ts`, `assets.ts`, `marketplace.ts`, `marketplace-sources.ts`, `types.ts` |
| [`src/skills/`](../../packages/workspace/src/skills) | `main.ts`, `discovery.ts`, `parser.ts`, `invocations.ts`, `agent-definitions.ts` — phát hiện skills và định nghĩa tác nhân tùy chỉnh |
| [`skills/`](../../packages/workspace/skills) | Bộ built-in skills đi kèm (`frontend-design/`, `skill-creator/`) |

### 6. `packages/code-intel` (`@cosmew/code-intel`)

- **Phụ thuộc Cosmew:** `@cosmew/contracts`, `@cosmew/workspace`.
- **Quyền sở hữu:** Truy vấn ngữ nghĩa chỉ đọc: LSP client lifecycle, Static Repo Map xử lý `.gitignore` nội tiến trình và bộ trích xuất Symbol Outline đa ngôn ngữ ([ADR 0187](../adr/0187-static-repo-map-and-symbol-outline.md)). Không tự sửa mã nguồn.
- **Đặc tả:** [subsystems/code-intelligence.md](../subsystems/code-intelligence.md).

| Đường dẫn | Vai trò & ranh giới |
|---|---|
| [`src/index.ts`](../../packages/code-intel/src/index.ts) | Public API cho `LspManager`, Static Repo Map và Symbol Outline |
| [`src/positions.ts`](../../packages/code-intel/src/positions.ts) | Chuẩn hóa tọa độ dòng/cột UTF-16 ↔ UTF-8 |
| [`src/lsp/`](../../packages/code-intel/src/lsp) | `main.ts`, `client.ts`, `rpc.ts`, `servers.ts`, `watcher.ts`, `types.ts` — quản lý phiên LSP, JSON-RPC và đồng bộ tài liệu |
| [`src/outline/`](../../packages/code-intel/src/outline) | `main.ts`, `types.ts`, `c-style-scanner.ts`, `c-like-signatures.ts`, `c-style-literals.ts`, `container-tracker.ts`, `text-utils.ts` và [`extractors/`](../../packages/code-intel/src/outline/extractors) (`ts.ts`, `python.ts`, `rust.ts`, `go-zig.ts`, `c-like-oop.ts`, `scripting.ts`, `functional-query.ts`, `sfc.ts`) |
| [`src/repo-map/`](../../packages/code-intel/src/repo-map) | `main.ts`, `file-collector.ts`, `gitignore.ts` — lập bản đồ kho mã tĩnh tôn trọng `.gitignore` |

### 7. `packages/mcp` (`@cosmew/mcp`)

- **Phụ thuộc Cosmew:** `@cosmew/contracts` (policy/redaction được inject từ composition root theo bảng DAG trong [dependency-rules.md](dependency-rules.md)).
- **Quyền sở hữu:** MCP client (stdio process-group & Streamable HTTP/SSE), discovery công cụ/tài nguyên, OAuth/PKCE, bộ xử lý sampling/elicitation và adapter web-search.
- **Đặc tả:** [subsystems/mcp-integration.md](../subsystems/mcp-integration.md).

| Đường dẫn | Vai trò & ranh giới |
|---|---|
| [`src/index.ts`](../../packages/mcp/src/index.ts) | Public MCP hub, client, OAuth và config helpers |
| [`src/hub/`](../../packages/mcp/src/hub) | `main.ts`, `transports.ts`, `stdio-process-group.ts`, `types.ts` — quản lý vòng đời nhiều server MCP và thu dọn process group |
| [`src/client/`](../../packages/mcp/src/client) | `main.ts`, `discovery.ts`, `handlers.ts`, `media.ts`, `result-normalizer.ts`, `types.ts` — handshake, khám phá tool/resource và chuẩn hóa kết quả |
| [`src/handlers/`](../../packages/mcp/src/handlers) | `types.ts`, `sampling-parser.ts`, `elicitation-parser.ts`, `elicitation-questions.ts`, `elicitation-answers.ts`, `elicitation-url.ts` |
| [`src/oauth/`](../../packages/mcp/src/oauth) | `main.ts`, `bound-provider.ts`, `login-flow.ts`, `refresh-coordinator.ts`, `network.ts`, `network-addresses.ts` — xác thực OAuth/PKCE, kiểm tra địa chỉ mạng và làm mới token |
| [`src/config/`](../../packages/mcp/src/config) | `config.ts`, `config-values.ts`, `snippet.ts`, `snippet-command.ts` — phân tích cấu hình `mcp.json` và nhập snippet |
| [`src/integrations/`](../../packages/mcp/src/integrations) | `catalog.ts`, `web-search.ts` — danh mục tích hợp và adapter tìm kiếm web |

### 8. `packages/models` (`@cosmew/models`)

- **Phụ thuộc Cosmew:** `@cosmew/contracts`.
- **Quyền sở hữu:** Chuyển đổi giao thức provider (wire format), adapter streaming, catalog & bảng giá model, chọn provider/routing, định tuyến tạo ảnh đa tài khoản 4 tầng, xác thực cloud (AWS SigV4 / Google ADC) và probe metadata ([ADR 0193](../adr/0193-core-models-persistence-and-provider-parity.md), [ADR 0200](../adr/0200-multi-account-image-generation-and-visual-craft.md)). Không chứa agent loop hay quyền thực thi.
- **Đặc tả:** [contracts/model-provider.md](../contracts/model-provider.md), [subsystems/providers-and-auth.md](../subsystems/providers-and-auth.md).

| Đường dẫn | Vai trò & ranh giới |
|---|---|
| [`src/index.ts`](../../packages/models/src/index.ts) | Public entry xuất registry, router, adapter, transport và config parsers |
| [`src/models-dev-providers.ts`](../../packages/models/src/models-dev-providers.ts) | Danh mục provider sinh tự động từ `scripts/import-models-dev-providers.ts` |
| [`src/adapter/`](../../packages/models/src/adapter) | `main.ts`, `message-mapper.ts`, `options-builder.ts`, `tool-schemas.ts`, `schema-validator.ts`, `stream-helpers.ts`, `fallback-policy.ts` |
| [`src/wire/`](../../packages/models/src/wire) | `main.ts`, `auth-fetch.ts`, `chat-delta.ts`, `effort-wire.ts`, `prompt-cache.ts`, `usage-pricing.ts`, `usage-replay.ts` |
| [`src/catalog/`](../../packages/models/src/catalog) | `main.ts`, `registry.ts`, `router.ts`, `provider-presets.ts`, `metadata.ts`, `models-dev-enricher.ts` |
| [`src/auth/`](../../packages/models/src/auth) | `accounts.ts`, `aws-auth.ts`, `aws-sigv4.ts`, `google-auth.ts` — vòng đời tài khoản và ký request cloud |
| [`src/config/`](../../packages/models/src/config) | `types.ts`, `provider-parser.ts`, `provider-writer.ts`, `cloud-parser.ts`, `sections-parser.ts` — đọc/ghi `[model_providers.*]` trong `config.toml` |
| [`src/transport/`](../../packages/models/src/transport) | `main.ts`, `cloud-signing.ts`, `errors.ts`, `limits.ts` — transport HTTP có giới hạn và chuẩn hóa lỗi |
| [`src/probe/`](../../packages/models/src/probe) | `main.ts`, `catalog-fetch.ts`, `input-parser.ts` — dò model và kiểm tra kết nối |
| [`src/image/`](../../packages/models/src/image) | `types.ts`, `ranking.ts`, `catalog.ts`, `wire-codecs.ts`, `wire.ts`, `main.ts` — định tuyến tạo ảnh đa tài khoản 4 tầng, 4 wire adapters và chống SSRF ([ADR 0200](../adr/0200-multi-account-image-generation-and-visual-craft.md)) |

### 9. `packages/sdk` (`@cosmew/sdk`)

- **Phụ thuộc Cosmew:** `@cosmew/contracts`.
- **Quyền sở hữu:** Giao diện client `CosmewClient` (`LocalCosmewClient`), các domain projections, slash command catalog/parser và giao thức IPC tách tiến trình (`REMOTE_IPC_PROTOCOL_VERSION = 6`) qua Unix domain socket ([ADR 0129](../adr/0129-solid-opentui-split-process.md), [ADR 0194](../adr/0194-architecture-guardrails-and-release-hardening.md)). Không nhúng vòng lặp core.
- **Đặc tả:** [contracts/remote-ipc.md](../contracts/remote-ipc.md), [subsystems/interfaces.md](../subsystems/interfaces.md).

| Đường dẫn | Vai trò & ranh giới |
|---|---|
| [`src/index.ts`](../../packages/sdk/src/index.ts) | Public SDK client, command catalog và remote IPC exports |
| [`src/client.ts`](../../packages/sdk/src/client.ts) | Điều phối chính của local client kết nối các domain modules |
| [`src/limits.ts`](../../packages/sdk/src/limits.ts), [`src/memory-citations.ts`](../../packages/sdk/src/memory-citations.ts), [`src/telemetry.ts`](../../packages/sdk/src/telemetry.ts) | Giới hạn truyền tải, trích dẫn bộ nhớ và tổng hợp telemetry phía client |
| [`src/commands/`](../../packages/sdk/src/commands) | `catalog.ts`, `parser.ts`, `types.ts` — danh mục và bộ phân tích slash commands dùng chung cho TUI/CLI/Web/ACP |
| [`src/domains/`](../../packages/sdk/src/domains) | 7 miền client (`accounts/`, `automation/`, `interactions/`, `permissions/`, `sessions/`, `types/`, `workspace/`) cùng `notifications.ts`, mỗi miền có `main.ts` mỏng |
| [`src/remote/`](../../packages/sdk/src/remote) | `protocol.ts`, `surface.ts`, `unix-socket.ts`, `wire-codec.ts`, `background-turn-stream.ts`, `errors.ts`, cùng [`client/`](../../packages/sdk/src/remote/client) (`main.ts`, `rpc-channel.ts`, `reverse-rpc.ts`, `snapshot-cache.ts`, `streams.ts`) và [`host/`](../../packages/sdk/src/remote/host) (`main.ts`, `message-router.ts`, `reverse-rpc.ts`, `snapshot-builder.ts`, `stream-relay.ts`) |

### 10. `packages/core` (`@cosmew/core`)

- **Phụ thuộc Cosmew:** `@cosmew/contracts`.
- **Quyền sở hữu:** Động cơ vòng lặp agent, điều phối turn/stream/tool batch, bộ dựng ngữ cảnh, compaction, continuation ledger, pruned-output recall, trích xuất memory/lesson và bộ chạy goal tự động ([ADR 0030](../adr/0030-durable-conversation-recovery.md), [ADR 0193](../adr/0193-core-models-persistence-and-provider-parity.md), [ADR 0195](../adr/0195-pruned-output-recall.md)). Giao tiếp với thế giới ngoài hoàn toàn qua injected ports.
- **Đặc tả:** [subsystems/agent-runtime.md](../subsystems/agent-runtime.md), [subsystems/context-and-memory.md](../subsystems/context-and-memory.md).

| Đường dẫn | Vai trò & ranh giới |
|---|---|
| [`src/index.ts`](../../packages/core/src/index.ts) | Public runtime API (`Conversation`, `GoalRunner`, context/compaction helpers) |
| [`src/agent/`](../../packages/core/src/agent) | `engine.ts`, `turn.ts`, `turn-stream.ts`, `turn-tools.ts`, `turn-projector.ts`, `turn-sampler.ts`, `turn-completion.ts`, `turn-settlement.ts`, `turn-types.ts`, `compact.ts`, `compaction-hooks.ts`, `model-hooks.ts`, `guidance.ts`, `prompt-profiles.ts`, `request-context.ts`, `context-preview.ts`, `progress.ts`, `progress-queue.ts`, `journal-text-buffer.ts`, `cache-telemetry.ts`, `tool-locks.ts`, `tool-runtime.ts` |
| [`src/context/`](../../packages/core/src/context) | `builder.ts`, `cache-pruning.ts`, `prune-recall.ts`, `read-visibility.ts`, `compaction.ts`, [`compaction/`](../../packages/core/src/context/compaction) (`handoff.ts`, `model-summarizer.ts`, `thresholds.ts`), `model-compaction.ts`, `continuation-ledger.ts`, [`ledger/`](../../packages/core/src/context/ledger) (`derive.ts`, `render.ts`, `types.ts`, `visibility.ts`), `memory-extraction.ts`, `lesson-turn.ts`, `lesson-mistakes.ts`, `rewind-summary.ts` |
| [`src/automation/`](../../packages/core/src/automation) | `scheduler.ts` và [`goal/`](../../packages/core/src/automation/goal) (`main.ts`, `evaluator.ts`, `helpers.ts`, `types.ts`) — bộ chạy mục tiêu dài hạn |

### 11. `packages/tools` (`@cosmew/tools`)

- **Phụ thuộc Cosmew:** `@cosmew/contracts`, `@cosmew/workspace`, `@cosmew/security`, `@cosmew/code-intel`.
- **Quyền sở hữu:** `ToolDispatcher` duy nhất bảo đảm bất biến quyền thực thi, toàn bộ **30** built-in tool handlers (khớp `apps/web/src/lib/site-config.ts`, gồm cả handler khôi phục nội bộ) + MCP/LSP/workflow handlers, sandbox thực thi gốc (macOS Seatbelt, Linux `bubblewrap`, Windows ConPTY), SSRF guard, `HookExecutor` và output archive/folding ([ADR 0022](../adr/0022-sandboxed-exec-command-foundation.md), [ADR 0024](../adr/0024-tool-execution-architecture.md), [ADR 0061](../adr/0061-claude-code-permissions-and-sandbox.md), [ADR 0189](../adr/0189-sandbox-daemon-socket-isolation.md), [ADR 0192](../adr/0192-security-hardening-and-trust-invariants.md), [ADR 0200](../adr/0200-multi-account-image-generation-and-visual-craft.md)).
- **Đặc tả:** [subsystems/tools-and-workspace.md](../subsystems/tools-and-workspace.md), [contracts/tools-and-permissions.md](../contracts/tools-and-permissions.md).

| Đường dẫn | Vai trò & ranh giới |
|---|---|
| [`src/index.ts`](../../packages/tools/src/index.ts) | Public entrypoint xuất `ToolDispatcher`, `HookExecutor`, sandbox/command runtimes và handlers |
| [`src/limits.ts`](../../packages/tools/src/limits.ts), [`src/ssrf-guard.ts`](../../packages/tools/src/ssrf-guard.ts), [`src/working-roots.ts`](../../packages/tools/src/working-roots.ts) | Giới hạn kích thước, chặn SSRF/địa chỉ private và tính tập thư mục làm việc hợp lệ |
| [`src/dispatch/`](../../packages/tools/src/dispatch) | `main.ts`, `orchestrator.ts`, `registry.ts`, `router.ts`, `lifecycle-hooks.ts`, `prepare-and-errors.ts`, `tool-input-repair.ts`, `lesson-evidence.ts` |
| [`src/authorizers/`](../../packages/tools/src/authorizers) | `main.ts`, `permission.ts`, `command-auth.ts`, `command-auth-helpers.ts`, `fs-read-auth.ts`, `fs-patch-auth.ts`, `image-auth.ts`, `mcp-auth.ts`, `web-auth.ts`, `state-agent-auth.ts`, `output-auth.ts`, `types.ts` |
| [`src/handlers/`](../../packages/tools/src/handlers) | `main.ts`, `types.ts`, `instructions.ts`, cùng 5 nhóm handler: [`exec/`](../../packages/tools/src/handlers/exec), [`fs/`](../../packages/tools/src/handlers/fs), [`lsp/`](../../packages/tools/src/handlers/lsp), [`mcp/`](../../packages/tools/src/handlers/mcp), [`workflow/`](../../packages/tools/src/handlers/workflow) (gồm `image-generation.ts`) |
| [`src/exec/`](../../packages/tools/src/exec) | `command.ts`, `output.ts`, `node-env.ts`, `sandbox-denial.ts`, `runtime-errors.ts`, `test-summary.ts`, [`runtime/`](../../packages/tools/src/exec/runtime) (PTY/ConPTY/native process), [`sandbox/`](../../packages/tools/src/exec/sandbox) (Seatbelt, `bubblewrap`, loopback proxy, selftest), [`shell/`](../../packages/tools/src/exec/shell) |
| [`src/builtin/`](../../packages/tools/src/builtin) | `read.ts`, `read-media.ts`, `read-notebook.ts`, `read-stream.ts`, `read-utf16.ts`, `read-dir-suggest.ts`, `search.ts`, `ripgrep.ts`, `grep-worker.ts` |
| [`src/reading/`](../../packages/tools/src/reading) & [`src/patch/`](../../packages/tools/src/patch) | `read-cursor.ts`, `read-outline.ts`, `read-text-page.ts`, `read-visibility.ts` và `patch/parser.ts` |
| [`src/runtimes/`](../../packages/tools/src/runtimes) | `filesystem.ts`, `process.ts`, `apply-patch.ts`, `apply-patch-policy.ts`, `apply-patch-restore.ts`, `format-patch.ts`, `formatters.ts`, `read-ledger.ts`, `web-fetch.ts` |
| [`src/hooks/`](../../packages/tools/src/hooks) | `main.ts`, `command-runner.ts`, `command-inspect.ts`, `http-runner.ts`, `mcp-and-model-runner.ts`, `env-and-payload.ts`, `output-parser.ts`, `snapshot.ts`, `templates-catalog.ts`, `test-harness.ts`, `sample-inputs.ts`, `types.ts` |
| [`src/output/`](../../packages/tools/src/output) & [`src/context/`](../../packages/tools/src/context) | `output-archive.ts`, `output-folding.ts`, `output-search.ts`, `stream-redactor.ts` và `context/{main,types}.ts` |

---

## Phần II — 3 Application Workspaces (`apps/`)

### 12. `apps/cli` (`@cosmew/cli`)

- **Phụ thuộc Cosmew:** Toàn bộ 11 runtime library packages + `@cosmew/tui`.
- **Quyền sở hữu:** **Composition root duy nhất** của toàn bộ sản phẩm — lắp ghép `Application`, quản trị tiến trình nền (`backend-daemon`), giao diện tương tác TUI, headless `cosmew exec`, Local Web Companion (`cosmew web`), ACP server (`cosmew acp`), trình quản lý plugin/MCP/hooks và self-updater ([ADR 0171](../adr/0171-npm-distribution-and-self-update.md), [ADR 0190](../adr/0190-local-web-companion-and-acp-control-plane.md), [ADR 0194](../adr/0194-architecture-guardrails-and-release-hardening.md)).

| Đường dẫn | Vai trò & ranh giới |
|---|---|
| [`src/index.ts`](../../apps/cli/src/index.ts) | Binary entrypoint nhẹ (fast-path cho `__backend`, `--version`, `--help`, `update`, `exec`, TUI trước khi nạp toàn bộ CLI) |
| [`src/main.ts`](../../apps/cli/src/main.ts) | Bộ điều phối chính cho subcommands quản trị, REPL và khởi chạy TUI |
| [`src/interactive-entry.ts`](../../apps/cli/src/interactive-entry.ts) & [`src/help-text.ts`](../../apps/cli/src/help-text.ts) | Điểm khởi chạy TUI tách tiến trình với backend daemon và văn bản trợ giúp CLI |
| [`src/bootstrap/startup.ts`](../../apps/cli/src/bootstrap/startup.ts) | Composition root `startup()` nối models, security, persistence, core, tools, workspace và SDK; kèm `dispatcher-factory.ts`, `mcp-manager.ts`, `permission-flags.ts`, `debug-log.ts` |
| [`src/acp/`](../../apps/cli/src/acp) | Domain 1 — ACP v1 stdio control plane cho IDE (`main.ts`, `cli.ts`, `session-handlers.ts`, `prompt.ts`, `config-options.ts`, `updates.ts`, `formatters.ts`, `types.ts`, [`transport/`](../../apps/cli/src/acp/transport), [`interactions/`](../../apps/cli/src/acp/interactions)) |
| [`src/app/`](../../apps/cli/src/app) | Domain 2 — Vòng đời ứng dụng và factory lắp ghép theo 5 nhóm context (`types.ts`, `app-lifecycle.ts`, `startup-services.ts`, `conversation-factory.ts`, `workspace-client-factory.ts`, `workspace-client-assembly.ts`, `workspace-client-tools.ts`) |
| [`src/backend/`](../../apps/cli/src/backend) | Domain 3 — Tiến trình backend daemon & IPC host (`main.ts`, `daemon.ts`, `daemon-helpers.ts`, `host-lifecycle.ts`, `host-spawn.ts`, `shared.ts`, `smoke.ts`; cùng cầu nối tương thích `backend-daemon.ts` / `backend-host.ts`) |
| [`src/commands/`](../../apps/cli/src/commands) | Domain 4 — Bộ định tuyến lệnh dòng lệnh (`main.ts`, `interactive-options.ts`, `models.ts`, `image-models.ts`, `providers.ts`, `status.ts`, `themes.ts`, `tui-launch.ts`, [`auth/`](../../apps/cli/src/commands/auth) (gồm `migrate-vault.ts`), [`chat/`](../../apps/cli/src/commands/chat)) |
| [`src/exec/`](../../apps/cli/src/exec) | Domain 5 — Chế độ headless `cosmew exec` (`main.ts`, `cli.ts`, `turn-loop.ts`, `schema.ts`, `fallback.ts`, `format.ts`, `types.ts`) |
| [`src/config/`](../../apps/cli/src/config) | Domain 6 — Nạp/lưu cấu hình host (`host-config-loader.ts`, `host-config-store.ts`, `user-settings.ts`, `project-instructions.ts`) |
| [`src/hooks/`](../../apps/cli/src/hooks) | Domain 7 — Quản trị hooks cấp ứng dụng (`main.ts`, `evaluators.ts`, `import.ts`, `live-test.ts`, `snapshot.ts`, `types.ts`, [`cli/`](../../apps/cli/src/hooks/cli)) |
| [`src/mcp/`](../../apps/cli/src/mcp) | Domain 8 — Quản lý MCP server (`main.ts`, `import.ts`, `user-mcp.ts`, [`manager/`](../../apps/cli/src/mcp/manager), [`install/`](../../apps/cli/src/mcp/install), [`interactions/`](../../apps/cli/src/mcp/interactions), [`cli/`](../../apps/cli/src/mcp/cli)) |
| [`src/permissions/`](../../apps/cli/src/permissions) | Domain 9 — Lắp ghép quyền, trust settings, rule CRUD, sandbox config và approval prompts (`main.ts`, `approvals.ts`, `commands.ts`, `settings-loader.ts`, `settings-io.ts`, `settings-rules.ts`, `sandbox-config.ts`, [`hooks-store/`](../../apps/cli/src/permissions/hooks-store)) |
| [`src/plugins/`](../../apps/cli/src/plugins) | Domain 10 — Hệ sinh thái plugin gồm [`catalog/`](../../apps/cli/src/plugins/catalog), [`import/`](../../apps/cli/src/plugins/import), [`manager/`](../../apps/cli/src/plugins/manager) (`main.ts`, `storage/`, `ops/`, `doctor/`), [`remote/`](../../apps/cli/src/plugins/remote) và [`cli/`](../../apps/cli/src/plugins/cli) |
| [`src/providers/`](../../apps/cli/src/providers) | Domain 11 — Tích hợp provider runtime, tạo ảnh đa tài khoản, đồng bộ cấu hình host và [`chatgpt-oauth/`](../../apps/cli/src/providers/chatgpt-oauth) (`main.ts`, `provider-access.ts`, `host-provider-sync.ts`, `image-generation.ts`, `model-metadata.ts`, `onboarding-helpers.ts`) |
| [`src/runtime/`](../../apps/cli/src/runtime) | Domain 12 — Điều phối phiên thực thi gồm [`session/`](../../apps/cli/src/runtime/session), [`subagent/`](../../apps/cli/src/runtime/subagent), [`rewind-diff/`](../../apps/cli/src/runtime/rewind-diff), [`instructions/`](../../apps/cli/src/runtime/instructions), [`ephemeral/`](../../apps/cli/src/runtime/ephemeral), `background-tasks.ts`, `goal-evaluator.ts`, `one-step-history.ts` |
| [`src/shared/`](../../apps/cli/src/shared) | Domain 13 — Tiện ích dùng chung nội bộ CLI (`paths.ts`, `headless.ts`, `input.ts`, `open-url.ts`, `redact-json.ts`, `startup-error.ts`, `exec-timings.ts`, `usage-model.ts`, `user-shell.ts`, `utf8.ts`, `workspace-info.ts`, `desktop-notifier.ts`) |
| [`src/updater/`](../../apps/cli/src/updater) | Domain 14 — Tự kiểm tra & cập nhật nhị phân/package manager (`cli.ts`, `detect.ts`, `check.ts`, `check-cache.ts`, `install.ts`, `install-binary.ts`, `install-package-manager.ts`, `index.ts`) |
| [`src/web-companion/`](../../apps/cli/src/web-companion) | Domain 15 — Local Web Companion loopback-only (`cli.ts`, [`server/`](../../apps/cli/src/web-companion/server) với `main.ts`, `router.ts`, `routes/`, `security.ts`, `sse-hub.ts`, `turn-runner.ts` và [`ui/`](../../apps/cli/src/web-companion/ui) tách `scripts/` & `styles/` thuần DOM/CSP nonces) |

### 13. `apps/tui` (`@cosmew/tui`)

- **Phụ thuộc Cosmew:** `@cosmew/contracts`, `@cosmew/sdk`.
- **Quyền sở hữu:** Giao diện terminal tương tác SolidJS + OpenTUI (Fullscreen & Inline, 5 Studios, song ngữ Anh–Việt) giao tiếp hoàn toàn qua command/event protocol của SDK ([ADR 0129](../adr/0129-solid-opentui-split-process.md), [ADR 0181](../adr/0181-gui-level-native-terminal-inline-and-fullscreen.md), [ADR 0185](../adr/0185-opencode-full-viewport-dialog-ux.md), [ADR 0197](../adr/0197-tui-display-language.md)). Không trực tiếp cấp quyền hay chạy vòng lặp agent.

| Đường dẫn | Vai trò & ranh giới |
|---|---|
| [`src/index.ts`](../../apps/tui/src/index.ts) | Public entrypoint xuất `runInteractiveTui`, `runPendingSolidTui`, theme engine và `restoreTerminal` |
| [`src/runtime.tsx`](../../apps/tui/src/runtime.tsx), [`src/pending-runtime.ts`](../../apps/tui/src/pending-runtime.ts), [`src/types.ts`](../../apps/tui/src/types.ts) | Khởi chạy phiên TUI tương tác, màn hình chờ kết nối backend và kiểu public TUI |
| [`src/solid/`](../../apps/tui/src/solid) | [`plugin.ts`](../../apps/tui/src/solid/plugin.ts), [`compiler.ts`](../../apps/tui/src/solid/compiler.ts), [`build-tui.ts`](../../apps/tui/src/solid/build-tui.ts) — plugin Bun và trình biên dịch JSX Solid cho OpenTUI |
| [`src/platform/`](../../apps/tui/src/platform) | Tầng tương thích terminal: `solid-runtime.tsx`, `solid-runtime-terminal.ts`, [`clipboard/`](../../apps/tui/src/platform/clipboard) (`main.ts`, `native-drivers.ts`, `types.ts` + OSC 52), [`input/`](../../apps/tui/src/platform/input) (kitty/terminal key & exit restore), `editor.ts`, `frame-output.ts`, `image-drop.ts`, `selection-copy.ts`, `client-call.ts` |
| [`src/theme/`](../../apps/tui/src/theme) | `engine.ts`, `presets.ts`, `color-math.ts`, `ansi-presets.ts`, `resolve.ts`, `ansi.ts`, `custom.ts`, [`compat/`](../../apps/tui/src/theme/compat) (`parser.ts`, `mapper.ts`), `github-palettes.ts`, `terminal-background.ts`, `cosmew-mascot.ts`, `preview-sample.ts` |
| [`src/keymap/`](../../apps/tui/src/keymap) | `keymap.ts`, `defaults.ts`, `router.ts`, `store.ts`, `user-config.ts`, `key.ts`, `keystroke.ts`, `help.ts` — định tuyến phím tắt có thể tùy biến |
| [`src/contexts/`](../../apps/tui/src/contexts) | Solid contexts toàn cục: `client.tsx`, `display-mode.tsx`, `input-scope.tsx`, `keymap.tsx`, `overlay.tsx`, `terminal-size.tsx`, `theme.tsx`, `ui-language.tsx`, `remote-prompts.ts`, `workspace-report.ts` |
| [`src/ui/`](../../apps/tui/src/ui) | Hệ thống design system 7 nhóm: [`tokens/`](../../apps/tui/src/ui/tokens), [`primitives/`](../../apps/tui/src/ui/primitives), [`feedback/`](../../apps/tui/src/ui/feedback), [`input/`](../../apps/tui/src/ui/input), [`content/`](../../apps/tui/src/ui/content) (code highlight, diff, [`markdown/`](../../apps/tui/src/ui/content/markdown)), [`layout/`](../../apps/tui/src/ui/layout) (master-detail, studio chrome, action bar), [`dialog/`](../../apps/tui/src/ui/dialog) (`dialog-stack.ts`, `open-dialog*.tsx`, `open-dialog-select/`, `picker-dialog.tsx`) |
| [`src/shell/`](../../apps/tui/src/shell) | Khung ứng dụng chính gọn 3 file root (`app.tsx`, `shell.tsx`, `types.ts`) + 4 tầng: [`commands/`](../../apps/tui/src/shell/commands), [`hooks/`](../../apps/tui/src/shell/hooks), [`views/`](../../apps/tui/src/shell/views), [`dialogs/`](../../apps/tui/src/shell/dialogs) (0 reverse imports `features → shell`) |
| [`src/features/`](../../apps/tui/src/features) | **35 feature domains** (34 domains có `main.tsx` mỏng ≤ 180L gồm `welcome/{main,hero,home-stage}` + `status/use-status-line.ts` thuần `.ts`, phân tách `types.ts`/`logic.ts`/`hooks/`/`model/`/`state/`/`views/`):<br>• *Hội thoại & soạn thảo:* `composer/`, `transcript/`, `autocomplete/`, `paste/`, `history/`, `header/`, `status/`, `welcome/`, `startup-gate/`, `onboarding/`<br>• *Quyền, kế hoạch & tương tác:* `permissions/`, `sandbox/`, `plan/`, `plan-approval/`, `question/`, `diff/`, `rewind/`, `undo/`<br>• *Phiên, mô hình & tài nguyên:* `sessions/`, `models/` (gồm `image-model-logic.ts`, `views/image-model-dialog.tsx`), `connect/`, `usage/`, `memory/`, `agents/`, `background-tasks/`<br>• *Studios, mở rộng & cấu hình:* `extensions/`, `plugins/`, `mcp-manager/`, `hooks-manager/`, `skills/`, `settings/`, `themes/`, `language/`, `palette/`, `help/` |
| [`src/testing/`](../../apps/tui/src/testing) | Hạ tầng kiểm thử giao diện: `render-solid.tsx`, `solid-session.tsx`, `client-fixture.ts`, `dialog-fixture.ts`, `native-fixture.ts`, `frame-diff.ts`, `wait.ts`, [`feature-harnesses/`](../../apps/tui/src/testing/feature-harnesses), [`suite/`](../../apps/tui/src/testing/suite) |

### 14. `apps/web` (`@cosmew/web`)

- **Phụ thuộc Cosmew:** **Không** (cô lập hoàn toàn, 0 `@cosmew/*` imports, không bị bất kỳ workspace nào import).
- **Quyền sở hữu:** Website giới thiệu công khai và cổng tài liệu song ngữ tĩnh (Astro + Starlight + React islands, [ADR 0172](../adr/0172-public-website-and-bilingual-docs.md)).

| Đường dẫn | Vai trò & ranh giới |
|---|---|
| [`src/components/LandingPage.astro`](../../apps/web/src/components/LandingPage.astro) | Trang đích chính kết hợp các section tĩnh và React islands tương tác |
| [`src/components/landing/tui-showcase/`](../../apps/web/src/components/landing/tui-showcase) | Trình mô phỏng TUI tương tác trên web (`main.tsx`, `use-tui-showcase.ts`, `use-tui-actions.ts`, `use-tui-keyboard.ts`, `use-mcp-tasks-actions.ts`, `constants.ts`, `types.ts`, [`views/`](../../apps/web/src/components/landing/tui-showcase/views)) |
| [`src/components/landing/task-flow/`](../../apps/web/src/components/landing/task-flow) | Minh họa luồng tác vụ 3D/SVG (`main.tsx`, `TaskFlowThreeCanvas.tsx`, `TaskFlowFallbackSvg.tsx`, `use-visibility-state.ts`, `node-specs.ts`, `scene-specs.ts`), tách chunk động (**code-split Three.js**) tại [`mount-engine.ts`](../../apps/web/src/components/landing/task-flow/mount-engine.ts) cùng `scene-builder.ts`, `render-loop.ts`, `orbit-pointer.ts` |
| [`src/lib/tui/`](../../apps/web/src/lib/tui) | Động cơ mô phỏng TUI thuần client (`main.ts`, `prompt-turn.ts`, `slash-handlers.ts`, `slash-ops-handlers.ts`, `completions-approval.ts`, `tasks-mcp-helpers.ts`, `scenarios-initial.ts`) kèm `tui-scenarios.ts`, `tui-types.ts` và các helper `i18n.ts`, `landing-copy.ts`, `sidebar.ts`, `site-config.ts`, `cosmew-theme.ts`, `tool-reference.ts` tại [`src/lib/`](../../apps/web/src/lib) |
| [`src/components/docs/`](../../apps/web/src/components/docs) & [`src/components/ui/`](../../apps/web/src/components/ui) | Thành phần tham chiếu tự động từ JSON cho tài liệu (`CliReference`, `ToolReference`, `SlashReference`, `HookReference`, `BindingReference`, `ReleaseNotes`, `Versions`, `Head`, `Footer`) và UI primitives React (`accordion`, `badge`, `button`, `card`, `command`, `dialog`, `marquee`, `number-ticker`, `tabs`, `tooltip`) |
| [`src/content/docs/`](../../apps/web/src/content/docs) | Tài liệu song ngữ Starlight: 36 trang tiếng Anh trong [`docs/`](../../apps/web/src/content/docs/docs), 36 trang tiếng Việt trong [`vi/docs/`](../../apps/web/src/content/docs/vi/docs), trang `404.mdx` và chuỗi giao diện tại [`src/content/i18n/`](../../apps/web/src/content/i18n) |
| [`src/data/`](../../apps/web/src/data), [`src/pages/`](../../apps/web/src/pages), [`src/styles/`](../../apps/web/src/styles) | Dữ liệu sinh tĩnh (`bindings.json`, `cli-help.json`, `commands.json`, `hooks.json`), route Astro (`index.astro`, `vi/index.astro`, `robots.txt.ts`) và stylesheets |
| [`scripts/check-links.ts`](../../apps/web/scripts/check-links.ts) | Kiểm tra liên kết nội bộ cho bản dựng web tĩnh |

---

## Phần III — Thư mục hỗ trợ & hạ tầng cấp Repository

| Thư mục / file | Vai trò & quyền sở hữu |
|---|---|
| [`AGENTS.md`](../../AGENTS.md), [`CLAUDE.md`](../../CLAUDE.md), [`README.md`](../../README.md), [`CHANGELOG.md`](../../CHANGELOG.md), [`LICENSE`](../../LICENSE) | Quy tắc kỹ thuật cho coding agents, giới thiệu dự án, nhật ký phát hành theo chuẩn release CI và giấy phép MIT |
| [`package.json`](../../package.json), [`tsconfig.json`](../../tsconfig.json), [`bunfig.toml`](../../bunfig.toml) | Khai báo Bun workspaces, cấu hình TypeScript monorepo và test runner |
| [`docs/`](../../docs) | Kho tài liệu kiến trúc & hợp đồng ([`docs/README.md`](../README.md)): [`adr/`](../adr) (ADR 0001–0200, bổ sung ADR 0199 và ADR 0200), [`architecture/`](../architecture), [`contracts/`](../contracts), [`subsystems/`](../subsystems), [`compatibility/`](../compatibility), [`delivery/`](../delivery) (gồm [`dependency-catalog.md`](../delivery/dependency-catalog.md)), [`product/`](../product), [`audits/`](../audits) |
| [`scripts/`](../../scripts) | Công cụ tự động hóa & phát hành: [`check-architecture.ts`](../../scripts/check-architecture.ts), [`build-binary.ts`](../../scripts/build-binary.ts), [`stage-npm-packages.ts`](../../scripts/stage-npm-packages.ts), [`publish-npm.ts`](../../scripts/publish-npm.ts), [`release-notes.ts`](../../scripts/release-notes.ts), [`test.ts`](../../scripts/test.ts), [`import-models-dev-providers.ts`](../../scripts/import-models-dev-providers.ts), [`import-primer-themes.ts`](../../scripts/import-primer-themes.ts), [`bench/`](../../scripts/bench) và các script benchmark/UAT |
| [`tests/`](../../tests) | Bộ kiểm thử hợp đồng, bảo mật và end-to-end cấp monorepo: [`contracts/`](../../tests/contracts), [`security/`](../../tests/security), [`mcp/`](../../tests/mcp), [`workspace/`](../../tests/workspace), [`end-to-end/`](../../tests/end-to-end), [`fixtures/`](../../tests/fixtures), [`process-fixtures/`](../../tests/process-fixtures), [`fixtures.ts`](../../tests/fixtures.ts), [`preload.ts`](../../tests/preload.ts), [`user-state-guard.ts`](../../tests/user-state-guard.ts) |
| [`benchmarks/`](../../benchmarks) | Kịch bản đối chiếu hiệu năng và chất lượng agent |
| [`.github/workflows/`](../../.github/workflows) | CI/CD tự động: [`quality.yml`](../../.github/workflows/quality.yml), [`release.yml`](../../.github/workflows/release.yml), [`deploy-web.yml`](../../.github/workflows/deploy-web.yml) |

---

## Phần IV — Tóm tắt quyền sở hữu liên tầng (Cross-cutting Ownership)

- **Thực thi công cụ & Quyền (`ToolDispatcher`, [ADR 0024](../adr/0024-tool-execution-architecture.md), [ADR 0061](../adr/0061-claude-code-permissions-and-sandbox.md), [ADR 0192](../adr/0192-security-hardening-and-trust-invariants.md)):** `packages/tools` sở hữu `ToolDispatcher`, bộ handler và sandbox Seatbelt/`bubblewrap`; `packages/security` sở hữu quyết định policy, trust settings, `SessionGrants`, `Redactor` và vault; `packages/workspace` sở hữu `SecureFiles` ghi theo file descriptor; `packages/persistence` sở hữu `ToolAuditStore` và bản ghi biên nhận. Không có đường gọi vòng qua `ToolDispatcher`.
- **Ngữ cảnh dự án & Khôi phục hội thoại ([ADR 0019](../adr/0019-project-context-loader.md), [ADR 0030](../adr/0030-durable-conversation-recovery.md), [ADR 0195](../adr/0195-pruned-output-recall.md)):** `packages/contracts` định nghĩa cổng đọc ngữ cảnh và kiểu khôi phục; `packages/workspace` khám phá hướng dẫn qua port đọc có ủy quyền; `packages/core` quản lý context builder, compaction, continuation ledger và `prune-recall.ts`; `packages/persistence` ghi journal và checkpoints nguyên tử.
- **Tác nhân con & Control Plane đa giao diện ([ADR 0058](../adr/0058-synchronous-subagents.md), [ADR 0129](../adr/0129-solid-opentui-split-process.md), [ADR 0190](../adr/0190-local-web-companion-and-acp-control-plane.md), [ADR 0194](../adr/0194-architecture-guardrails-and-release-hardening.md)):** `packages/agents` lập lịch và cách ly tác nhân con qua port `runChildTurn`; `packages/sdk` cung cấp client chuẩn hóa và giao thức Unix-socket IPC (`v6`); `apps/cli` lắp ghép thống nhất cho TUI, `cosmew exec`, `cosmew web` và `cosmew acp`; `apps/tui` chỉ là lớp trình bày reactive tiêu thụ sự kiện.
