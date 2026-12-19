# Hiện trạng triển khai & Điều hướng đặc tả Cosmew

## Mốc hiện hành (Contract `1.119`, SQLite `v17`, IPC `v6`)

- **Hợp đồng & Lưu trữ hiện hành:** `CONTRACT_VERSION = 1.119`, `REMOTE_IPC_PROTOCOL_VERSION = 6` ([IPC contract](contracts/remote-ipc.md)), SQLite `user_version = 17` (6 chỉ mục thứ cấp mới, `tool_audit` pruning `20,000` dòng, `recover()` read-first, WAL check động).
- **Bảo mật & Bất biến Tin cậy (Phase 1):** Vá 3 lỗ hổng P0 (policy-before-oracle cho file edits/patch, fail-closed Live Test cho untrusted repo/plugin hooks, 2-pass tar parser & fail-closed SRI cho npm plugins) cùng chuỗi gia cố P1/P2 (case-insensitive `Read`/`Edit` trên `darwin`/`win32`, `known-safe` traversal/revspec, SBPL regex escaping, Linux `bwrap` secret/deniedFiles masking, atomic 2-step plugin swap, URL-pinned MCP elicitation, `PluginTrustConfirmDialog` safe default focus, `Redactor`/`FileMemories` hardening, `trustedGit`). [ADR 0192](adr/0192-security-hardening-and-trust-invariants.md)
- **Lõi Agent, Compaction, SQLite `v17` & Provider Parity (Phase 2):** Native `application/pdf` cho tin nhắn người dùng, nguồn chân lý duy nhất `effectiveAutoCompactThreshold` (80% mặc định, `COSMEW_AUTO_COMPACT_PCT` `[10%, 85%]`, `COSMEW_AUTO_COMPACT_TOKEN_LIMIT`), `deliverSteering`/`ExecutionGate`/Continuation Ledger/`CacheTelemetry.finish()`, phân loại `CONTEXT_LIMIT` đa provider, HTTP 401 token refresh & retry, AWS Bedrock `/inference-profiles`, Azure `2025-04-01-preview`, Vertex-Anthropic `anthropic_beta`, xAI `responses`, Gemini 4 `xhigh`/`max`, `supportsFastMode` (Claude 4+ & `gpt-7+`), và ngân sách/worktree subagents. [ADR 0193](adr/0193-core-models-persistence-and-provider-parity.md)
- **Interactive Control Plane (Web/ACP), Kiến trúc Zero-Cycle & Gia cố Phát hành (Phase 4 & 5):** Local Web Companion tương tác (`cosmew web` với dynamic 128-bit CSP nonces, HttpOnly cookie auth + CSRF guards, SSE ring buffer/`Last-Event-ID`, Question/Plan/Tasks/Mode/Model/Compact/Attachments/Diff/Session CRUD), ACP Control Plane (`session/list`, `session/set_model`, `session/set_config_option`, `/usage`, `/context`, `/diff [base]`, `/trust`, `$/cancel_request`, capability-gated question/plan approval), 14-package zero-cycle DAG kiểm tra tự động qua `scripts/check-architecture.ts` (gồm `@cosmew/agents` và `apps/web`), giấy phép `MIT`, nâng cấp `highlight.js@11`, và hardened Quality/Release CI. [ADR 0194](adr/0194-architecture-guardrails-and-release-hardening.md)
- **Khoá file Vault trên macOS & Tạo ảnh đa tài khoản (`1.116`):** Khoá master file `~/.cosmew/vault.key` (`0600`) mặc định trên macOS kèm circuit-breaker chống bão hộp thoại Keychain và lệnh `cosmew auth migrate-vault` ([ADR 0199](adr/0199-file-key-credential-vault-macos.md)); công cụ tạo ảnh `generate_image` (30 built-in tools) định tuyến đa tài khoản 4 tầng qua 4 wire adapters chống SSRF, ghi tệp nhị phân nguyên tử descriptor-relative, `/image-model` và nâng cấp Adaptive Visual Craft ([ADR 0200](adr/0200-multi-account-image-generation-and-visual-craft.md)).
- **Cấu hình Web Search trong TUI & Thiết kế lại `Ctrl+R` (`1.117`):** Hợp đồng `WebSearchPort`/`WebSearchStatus`, lưu khóa API tìm kiếm mã hóa trong `SecureVault` kèm hot-reload, phân loại lỗi `AUTH`/`RATE_LIMIT`, `/config` → `Web search` và `/search` có kiểm tra kết nối trực tiếp, đồng thời đại tu toàn diện giao diện và phím bấm của `Ctrl+R` ([ADR 0201](adr/0201-web-search-tui-config-and-history-search-ux.md)).
- **Giới hạn mô hình theo Provider, Bảo vệ KV-Cache & Tương thích Responses Gateway (`1.118`):** Bổ sung `Provider.limits` (`contextLimit`/`outputLimit` cấp provider và theo từng model trong `~/.cosmew/config.toml`), máy trạng thái KV-cache 3 giá trị chống cắt mù `legacy` 60k khi thiếu pricing, vá tiền tố compaction cho `readElision` kèm fallback `useCachedPrefix`, lớp chuẩn hóa SSE cho custom Responses gateways (9Router/LiteLLM/OpenRouter), và nâng cấp ngân sách/`reasoningEffort` cho Goal/Hook evaluator & sinh tiêu đề phiên ([ADR 0202](adr/0202-provider-model-limits-and-kv-cache-hardening.md), [ADR 0203](adr/0203-kv-cache-preservation-and-lossless-output.md)).
- **Nhập liệu giọng nói đa ngôn ngữ, Dedicated Voice API & Định tuyến STT 5 tầng (`1.119`):** Bổ sung `/voice` (alias `/stt`), phím tắt `F5` / `Alt+M` (`voice:pushToTalk`) và `Space` (`hold`/`tap`), thu âm RAM 16kHz WAV qua `@opentui/core`, lưu khóa API Voice riêng trong `SecureVault` hoặc bảng `[voice]` / `[model_routing].voice_model`, hỗ trợ OpenAI/Groq `/audio/transcriptions`, Gemini `:generateContent`, `whisper-cli`/`mlx_whisper` offline và nút Mic trên `cosmew web` ([ADR 0204](adr/0204-multilingual-voice-dictation-and-routing.md)).

### Lịch sử tích hợp Wave 1 & các phiên bản hợp đồng trước đó

The continued Claude task implements W0–W7 from the approved
[plan](delivery/wave-1/plan.md): [acceptance](delivery/wave-1/acceptance.md),
[continuation/review](delivery/wave-1/continuation.md), [web usage](delivery/wave-1/web.md),
[approval ADR 0040](adr/0040-codex-approval-policy.md), [extended read ADR 0041](adr/0041-full-read.md),
[plan/questions ADR 0042](adr/0042-plan-and-questions.md),
[LSP ADR 0043](adr/0043-sandboxed-code-intelligence.md), [MCP/web ADR 0044](adr/0044-mcp-and-web-tools.md). Login rework: [ADR 0045](adr/0045-remove-delegated-and-chat-only-runtimes.md), [0046](adr/0046-host-provider-config.md), [0047](adr/0047-chatgpt-direct-api-and-copilot-supergrok-research.md), [0048](adr/0048-deepseek-reasoning-replay.md).
Earlier historical contracts (1.39–1.64; superseded by `1.113` / SQLite `v17` above): 1.64 (deferred MCP `tool_search`, `mcp_resource` and archive MCP identity binding: [ADR 0119](adr/0119-deferred-mcp-tool-search-and-resources.md)); 1.63 (canonical MCP/rewind command overlays: [ADR 0118](adr/0118-canonical-command-panel-metadata.md)); 1.62 (bypass external command cwd with sandbox off: [ADR 0117](adr/0117-bypass-external-cwd.md)); 1.61 (Usage quota projection: [ADR 0116](adr/0116-usage-quota-projection.md)); 1.60 (gateway model selection before login: [ADR 0115](adr/0115-gateway-model-selection.md)); 1.59 (large MCP tool catalogs: [ADR 0114](adr/0114-large-mcp-tool-catalogs.md)); 1.58 (quick third-party provider login & general catalog limits: [ADR 0113](adr/0113-quick-third-party-provider-login-and-catalog-limits.md); in-place session model and account switching: [ADR 0112](adr/0112-in-place-session-model-switching.md)); 1.57 (MCP OAuth discovery and diagnostics: [ADR 0109](adr/0109-mcp-oauth-discovery-and-recovery.md)); 1.56 (GitHub MCP authentication: [ADR 0107](adr/0107-github-mcp-authentication.md)); 1.55 (capability-scoped approval revocation: [ADR 0108](adr/0108-capability-scoped-approval-revocation.md)); 1.54 (MCP manager: [ADR 0102](adr/0102-mcp-manager.md)); 1.53 (skill manager visibility and invocation: [ADR 0101](adr/0101-skill-manager.md)); 1.52 (Claude-compatible project and session commands: [ADR 0100](adr/0100-claude-project-and-session-commands.md)); 1.51 (project and session commands: [ADR 0099](adr/0099-project-and-session-slash-commands.md)); 1.50 (standalone summary billing: [ADR 0098](adr/0098-standalone-summary-billing.md)); 1.49 (guarded worktree handoff: [ADR 0097](adr/0097-worktree-review-handoff.md)); 1.48 (source-attributed usage and typed quota: [ADR 0094](adr/0094-provider-usage-and-quota-attribution.md)); 1.47 (request context and per-request diagnostics: [ADR 0093](adr/0093-request-context-telemetry.md)); 1.46 (outside-workspace approval: [ADR 0092](adr/0092-outside-workspace-approval.md)); 1.44 (editor mode: [ADR 0091](adr/0091-vim-prompt-editor.md)); 1.43 (subagent messaging, task management and SQLite 11: [ADR 0089](adr/0089-subagent-task-management.md), [delivery](delivery/subagent-six-part-plan.md)); 1.42 (background task display: [ADR 0088](adr/0088-background-task-display.md)); 1.41 (provider replay, evidence dedup and MCP corrections: [delivery](delivery/tool-reliability-fixes.md)); 1.40 (Cosmew rename and reasoning declarations: [ADR 0078](adr/0078-user-declared-reasoning-efforts.md)); 1.39 (P3: [ADR 0074](adr/0074-p3-review-and-session-controls.md); P1 SDK: [delivery](delivery/tui-v4/p1-backend.md), [ADRs 0069–0073](adr/0069-p1-queued-input-and-status.md); permissions: [ADR 0061](adr/0061-claude-code-permissions-and-sandbox.md); working directories: [ADR 0067](adr/0067-working-directories.md); user MCP connect: [ADR 0068](adr/0068-user-mcp-connect.md), no contract bump; memories: [ADR 0057](adr/0057-user-scoped-project-memories.md); skills: [ADR 0056](adr/0056-skills-discovery-and-mediated-invocation.md)); historical SQLite 13. Context/evidence continuation: [ADR 0063](adr/0063-retrievable-tool-evidence-and-context-continuation.md). ChatGPT sign-in fixes: [ADR 0050](adr/0050-chatgpt-invalid-grant-recovery.md).
UAT diagnostics, usage and execution evidence: [ADR 0051](adr/0051-uat-diagnostics-usage-and-execution-evidence.md). Wave 2 S1 headless exec: [ADR 0052](adr/0052-headless-exec-and-sdk-interactions.md). Codex sandbox/approval alignment (superseded by [ADR 0061](adr/0061-claude-code-permissions-and-sandbox.md): Claude Code permission modes, settings files and sandbox), model compaction, and presets/Full Access: [ADR 0053](adr/0053-codex-sandbox-and-approval-alignment.md), [0054](adr/0054-model-compaction.md), [0055](adr/0055-codex-approval-decisions-network-and-full-access.md).
This is not authenticated-generation or Product MVP completion evidence.

Request validation errors preserve tool availability: [ADR 0105](adr/0105-preserve-tools-on-request-validation-errors.md).

MCP dialog and bounded JSON Schema 2020-12: [ADR 0104](adr/0104-mcp-dialog-and-json-schema-2020.md).

TUI: Solid + OpenTUI là giao diện terminal duy nhất ([ADR 0129](adr/0129-solid-opentui-split-process.md)), hỗ trợ hai chế độ hạng nhất **Fullscreen** và **Inline** (`--inline`, `--fullscreen`, `--view`, `/view`, `Alt+V`, native scrollback `split-footer` + temporary alt-screen Studios + `/extensions` hub: [ADR 0181](adr/0181-gui-level-native-terminal-inline-and-fullscreen.md), [ADR 0185](adr/0185-opencode-full-viewport-dialog-ux.md)), chạy trên backend tương tác tách tiến trình (IPC v6).

Desktop notifications and terminal focus reporting. [ADR 0150](adr/0150-desktop-notifications.md) · [IPC contract](contracts/remote-ipc.md)

Giao diện terminal hỗ trợ English và Tiếng Việt trong thiết lập lần đầu và mục `/language` hoặc `/config`. [ADR 0197](adr/0197-tui-display-language.md)

npm distribution (wrapper + native platform packages) and built-in self-update (`cosmew update`, `/update`). [ADR 0171](adr/0171-npm-distribution-and-self-update.md)

Interactive workspace trust and Claude-compatible user keybindings: [ADR 0075](adr/0075-persistent-workspace-consent-and-claude-keybindings.md).

Provider sign-in, the unified `/model` picker, and custom provider configuration. [ADR 0135](adr/0135-opencode-style-login-and-model-picker.md) · [User guide](subsystems/providers-and-auth.md)

Measured session context, session cost and model prices in the TUI. [ADR 0136](adr/0136-opencode-usage-parity.md) · [Parity script](delivery/tui-v4/opencode-usage-parity.md)

Fullscreen wheel/trackpad navigation and terminal input lifecycle: [ADR 0079](adr/0079-terminal-mouse-wheel.md).

Reliable turn recovery and tool evidence. [ADR 0137](adr/0137-agent-turn-and-tool-reliability.md)

User MCP snippet parsing, import discovery and keyring-backed environment values. [ADR 0139](adr/0139-mcp-easy-setup-import-and-secure-env.md)

Plugin Studio & Hooks Studio parity with MCP Studio (curated catalogs, fast online search, multi-tool import, rollback/doctor, plugin MCP vault, hooks CRUD & sandboxed testing, `cosmew hooks` CLI). [ADR 0184](adr/0184-plugin-and-hooks-studio-parity.md)

Full-viewport 1-column OpenCode dialog UX across MCP, Plugins, Hooks, Skills, Agents, and Extensions Hub (`OpenDialogLayout`, `OpenDialogSelect`, `OpenDialogPrompt`, `OpenDialogConfirm`, `OpenDialogErrorDetails`) with raised 16 MiB/64 MiB plugin bounds and preserved SHA-256 trust invariants. [ADR 0185](adr/0185-opencode-full-viewport-dialog-ux.md)

Removal of the Host Verification Engine (`/verify`, `--verify`, `verify_*` / `verification_plan` tools, `VerificationDialog`, SDK/IPC verification surface; contract `1.112`) with passive backward-compatible replay for legacy SQLite journals and settings, while preserving `account_verifications`, SHA-256 trust, `/goal`, and Learned Lessons. [ADR 0186](adr/0186-remove-verification-feature.md)

Static Repo Map & zero-subprocess multi-language Symbol Outline in `@cosmew/code-intel` integrated directly into `lsp` (`repoMap`, static fallback for `documentSymbol` / `workspaceSymbol` under full `ToolDispatcher` & `Tool(lsp)` read policy). [ADR 0187](adr/0187-static-repo-map-and-symbol-outline.md)

User-level per-role & `small_model` routing (`[model_routing]` in `~/.cosmew/config.toml` for compaction, session title, and read-only `explore`/`plan` subagents with safe fallback to the active session model). [ADR 0188](adr/0188-small-model-and-role-routing.md)

Daemon Unix socket isolation in Linux `bwrap` (`--tmpfs /tmp` + `--remount-ro /tmp` around required submounts, `$XDG_RUNTIME_DIR` and read-only state masking, Linux CI `bwrap` verification) and macOS Seatbelt (`/tmp/cosmew-run-*`, state, `$XDG_RUNTIME_DIR` AF_UNIX denials). [ADR 0189](adr/0189-sandbox-daemon-socket-isolation.md)

Loopback-only interactive Local Web Companion (`cosmew web` on `127.0.0.1` with 256-bit Bearer + HttpOnly `SameSite=Strict` session cookie auth, dynamic 128-bit CSP nonces, strict Host/Origin/CSRF protection, SSE ring buffer + `Last-Event-ID`, Question/Plan/Tasks/Mode/Model/Compact/Attachments/Diff/Session CRUD) and full `cosmew acp` control plane (`session/list`, `session/set_model`, `session/set_config_option`, `$/cancel_request`, capability-gated question/plan approval, `/help`, `/status`, `/model`, `/diff [base]`, `/usage`, `/context`, `/compact`, `/trust`). [ADR 0190](adr/0190-local-web-companion-and-acp-control-plane.md) · [ADR 0194](adr/0194-architecture-guardrails-and-release-hardening.md)

Secret-named file writes inside writable roots prompt (`secret-file-write`, never waived by `acceptEdits` or allow rules) instead of hard-denying while keeping `.git`, `.cosmew`, and out-of-root secret writes hard-denied. [ADR 0191](adr/0191-secret-file-writes-ask.md)

Phase 1 security hardening & trust invariants (3 P0 trust-boundary fixes + P1/P2 depth hardening across file tools, hooks, npm plugin tar/SRI, Seatbelt/bwrap, MCP elicitation, TUI safe default focus, Redactor/FileMemories, and Git). [ADR 0192](adr/0192-security-hardening-and-trust-invariants.md)

Contract `1.113`, core loop/compaction/ledger invariants, SQLite `user_version = 17` (6 secondary indexes, 20k `tool_audit` retention, read-first `recover()`, dynamic WAL check), subagents budget/worktrees, and multi-provider parity (Native PDF, `CONTEXT_LIMIT`, HTTP 401 refresh/retry, Bedrock `/inference-profiles`, Azure `2025-04-01-preview`, Vertex-Anthropic `anthropic_beta`, xAI `responses`, Gemini 4 `xhigh`/`max`, fast mode narrowing + `gpt-7+`). [ADR 0193](adr/0193-core-models-persistence-and-provider-parity.md)

Phase 4 & 5 architecture guardrails and release hardening (interactive Web Companion & ACP parity, 14-package zero-cycle DAG enforced by `scripts/check-architecture.ts`, MIT license, `highlight.js@11`, and hardened Quality/Release CI). [ADR 0194](adr/0194-architecture-guardrails-and-release-hardening.md)

Read-only inspection of MCP, model, appearance, and permission settings. [ADR 0138](adr/0138-settings-inspection.md)

# Điều hướng đặc tả Cosmew

TUI V2: [architecture decision](adr/0039-tui-v2-virtualized-transcript.md),
[usage](delivery/tui-v2/usage.md), [benchmarks and acceptance](delivery/tui-v2/report.md).

Native OS sandbox controls: [ADR 0061](adr/0061-claude-code-permissions-and-sandbox.md), [ADR 0081](adr/0081-sandbox-defaults-like-claude-code.md), [ADR 0123](adr/0123-cross-platform-bwrap-proxy-clipboard-packaging-windows.md), [ADR 0189](adr/0189-sandbox-daemon-socket-isolation.md), [ADR 0192](adr/0192-security-hardening-and-trust-invariants.md) — sandbox off by default, `/sandbox` enables macOS Seatbelt or Linux `bubblewrap` containment (the legacy container backend was retired in [ADR 0062](adr/0062-remove-docker-command-backend.md)).
Resumable first-run theme, optional sign-in and security notes: [ADR 0086](adr/0086-first-run-onboarding.md).

Project/repository rename: [ADR 0076](adr/0076-cosmew-project-rename.md). Cosmew is the product and `cosmew` is the sole CLI command ([ADR 0103](adr/0103-cosmew-only-cli-and-repository.md)). Historical documents retain legacy product names where recording earlier decisions.

The [Cosmew pixel logo](assets/cosmew-pixel-logo.png) depicts an orange tabby face with coral, violet, and cyan accents. The terminal header, welcome screen, and Spark wallpaper share the compact block-pixel silhouette. The original mascot drew inspiration from the `mv02EPDXpKtDwbJ8` source image, accessed 2026-11-22. [Source image](https://assets.zyrosite.com/cdn-cgi/image/format=auto,w=1024,h=1024,fit=crop/YKb6x106rRUvXpar/uning-astronot-jalan-1.png-mv02EPDXpKtDwbJ8.png)

Interactive terminal titles include the Cosmew glyph, workspace folder name, session title when available, and a label while permission, input, or plan review is pending. Cosmew strips terminal controls from the title and sends updates only on a TTY with a terminal type other than `dumb`. If the renderer rejects a title update, the TUI continues running. The icon in Orca's native sidebar comes from its compiled agent catalog. Registering Cosmew and its image requires Orca support. The Orca source inspected on 2026-12-01 lists built-in agents and drops the legacy plugin manifest's `agents` entries. [Agent catalog](https://github.com/stablyai/orca/blob/15b69abfad2f192d0d9e169217999b806ee1f12d/src/shared/agent-launch/catalog/tui-agent.ts) · [Manifest handling](https://github.com/stablyai/orca/blob/15b69abfad2f192d0d9e169217999b806ee1f12d/src/shared/plugins/manifest/plugin-manifest-v1-names.ts)

Current conversation recovery: [ADR 0030](adr/0030-durable-conversation-recovery.md), [acceptance matrix](delivery/conversation-recovery.md). Contract 1.12 / SQLite 4 preserve interrupted evidence without replaying tools.

Current tool execution architecture: [ADR 0024](adr/0024-tool-execution-architecture.md). Registry/router/handlers/orchestrator/runtimes share the existing ToolPort boundary; production exec_command remains closed.

Task 03B: [decision](adr/0023-process-supervision.md), [native research](delivery/process-supervision-research.md), [acceptance and limitations](delivery/process-supervision-acceptance.md). Production exec_command remains CLOSED.

Task 03A exec_command foundation: [ADR 0022](adr/0022-sandboxed-exec-command-foundation.md), [OS evidence, module list and closed security gate](delivery/exec-command-foundation.md). Command execution is not production-enabled.

Interactive startup and folder consent: [ADR 0014](adr/0014-interactive-startup-verification.md). TUI feature modules and shared UI kit: [ADR 0015](adr/0015-tui-feature-modules.md). Provider limits in /usage: [ADR 0016](adr/0016-usage-provider-limits.md). Proposed next slice, read-only tools and permission engine: [ADR 0017](adr/0017-read-only-tools-and-permission-engine.md) ([upstream comparison](delivery/tools-permissions-research.md)).

Current slash-command rules: [ADR 0013](adr/0013-canonical-slash-commands.md).
Claude Code command-name and autocomplete parity: [ADR 0077](adr/0077-claude-slash-command-parity.md).

User settings appearance, one-time SQLite import and extended palette picker: [ADR 0080](adr/0080-user-settings-appearance.md).

Current Auto/Dark/Light themes: [ADR 0012](adr/0012-theme-naming-and-semantic-colors.md), [acceptance](delivery/futryn-tui-acceptance.md).

Current provider-connect rebuild: [usage, command audit and acceptance](delivery/provider-connect-acceptance.md), [ADR 0007 and contract 1.1 migration](adr/0007-provider-connect-and-commands.md). These updates supersede older blanket OAuth/TUI/command limitations only for their stated scope.

Fyn companion: [usage, lifecycle and verification](delivery/fyn-companion.md).

> PA1 & TUI1 implementations are authorized: [PA1 plan](delivery/provider-auth-plan.md), [ADR 0005](adr/0005-provider-auth-product.md), [ADR 0006 (COSMEW TUI & Theme Engine)](adr/0006-futryn-tui-and-theme-engine.md), [TUI1 Research](delivery/futryn-tui-upstream-research.md), [TUI1 Acceptance](delivery/futryn-tui-acceptance.md). Phase 0 feature descriptions below remain historical for unrelated subsystems.

**Historical Phase 0 baseline follows.** The PA1 implementation and evidence are linked below; unrelated subsystems remain Not implemented. Đọc [quy tắc agents](../AGENTS.md) trước khi thay đổi repository. Nghiên cứu thực hiện 2026-11-13; tổng hợp/quality gate 2026-11-14. Không install/build/lint/test/start application trong Phase 0.

## Đường đọc cho người triển khai

1. [Vision](product/vision.md), [feature parity](product/feature-parity.md), [glossary](product/glossary.md).
2. [System overview](architecture/system-overview.md), [repository map từng file](architecture/repository-map.md), [dependency rules](architecture/dependency-rules.md).
3. Đọc toàn bộ contracts trước sửa code; chọn subsystem trong bảng dưới.
4. [Process model](architecture/process-model.md), [event flow](architecture/event-flow.md), [configuration/profiles](architecture/configuration-and-profiles.md).
5. [Roadmap/gates](delivery/implementation-roadmap.md), [test strategy](delivery/test-strategy.md), [threat model](delivery/threat-model.md), [dependency catalog](delivery/dependency-catalog.md).

## Chọn contract và subsystem

| Module / công việc                                       | Contract                                                                               | Đặc tả subsystem / bổ sung                                                                     |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| contracts; core agent engine/loop/step                   | [events](contracts/agent-events.md)                                                    | [agent runtime](subsystems/agent-runtime.md)                                                   |
| core context/builder/compaction và memory                | [model](contracts/model-provider.md), [sessions](contracts/sessions-and-storage.md)    | [context/memory](subsystems/context-and-memory.md)                                             |
| models; provider/router/9Router/usage                    | [model provider](contracts/model-provider.md)                                          | [runtime](subsystems/agent-runtime.md), [catalog](delivery/dependency-catalog.md)              |
| tools; workspace                                         | [tools/permissions](contracts/tools-and-permissions.md)                                | [tools/workspace](subsystems/tools-and-workspace.md)                                           |
| code-intel                                               | [tools](contracts/tools-and-permissions.md)                                            | [code intelligence](subsystems/code-intelligence.md)                                           |
| mcp                                                      | [tools](contracts/tools-and-permissions.md), [events](contracts/agent-events.md)       | [integration](subsystems/mcp-integration.md), [compatibility](compatibility/mcp.md)            |
| extensions/skills/hooks                                  | [plugins/hooks](contracts/plugins-and-hooks.md)                                        | [plugins/skills](subsystems/plugins-and-skills.md)                                             |
| compat-opencode                                          | [plugins/hooks](contracts/plugins-and-hooks.md)                                        | [V1/V2](compatibility/opencode-v1-v2.md), [TUI/GUI/RPC](compatibility/opencode-tui-gui-rpc.md) |
| compat-deepseek                                          | [plugins/hooks](contracts/plugins-and-hooks.md)                                        | [Cordis A/B/hybrid](compatibility/deepseek-cordis.md)                                          |
| `@cosmew/agents` (subagents, chỉ phụ thuộc `@cosmew/contracts`) | [events](contracts/agent-events.md), [permissions](contracts/tools-and-permissions.md) | [subagents](subsystems/subagents.md)                                                           |
| security                                                 | [tools/permissions](contracts/tools-and-permissions.md)                                | [security](subsystems/security.md), [threat model](delivery/threat-model.md)                   |
| persistence (`user_version = 17`)                        | [sessions/storage](contracts/sessions-and-storage.md)                                  | [persistence](subsystems/persistence.md)                                                       |
| `apps/cli` (CLI, `exec`, `web`, `acp`, daemon), `apps/tui` (Solid/OpenTUI), `@cosmew/sdk` (IPC v6) | [events](contracts/agent-events.md), [sessions](contracts/sessions-and-storage.md), [remote IPC](contracts/remote-ipc.md) | [interfaces](subsystems/interfaces.md), [processes](architecture/process-model.md) |
| `apps/web` (`@cosmew/web` — static website & tài liệu song ngữ Astro/Starlight độc lập) | Không có Cosmew runtime imports (kiểm tra bởi `scripts/check-architecture.ts`) | [ADR 0172](adr/0172-public-website-and-bilingual-docs.md), [dependency rules](architecture/dependency-rules.md) |
| observability (roots/security/core, không package riêng) | [events](contracts/agent-events.md)                                                    | [observability](subsystems/observability.md)                                                   |
| testkit/tests/examples                                   | Các contracts tương ứng                                                                | [test strategy](delivery/test-strategy.md), [matrix](compatibility/compatibility-matrix.md)    |
| native                                                   | Không domain contract mới mặc định                                                     | [runtime ADR](adr/0001-typescript-bun.md)                                                      |

## Architecture Decision Records

- Nền tảng: [0001 TypeScript/Bun và điều kiện Rust](adr/0001-typescript-bun.md), [0002 Contracts-first monorepo và composition roots](adr/0002-contracts-first.md), [0003 Adapters & plugin compatibility](adr/0003-plugin-compatibility.md), [0004 Security enforcement/trust boundaries](adr/0004-security-boundary.md).
- Các mốc gần nhất (`v0.5.0+`): [0187 Static Repo Map & Symbol Outline](adr/0187-static-repo-map-and-symbol-outline.md), [0188 Small-model & per-role routing](adr/0188-small-model-and-role-routing.md), [0189 Sandbox daemon socket isolation](adr/0189-sandbox-daemon-socket-isolation.md), [0190 Local Web Companion & ACP control plane](adr/0190-local-web-companion-and-acp-control-plane.md), [0191 Secret-file writes ask](adr/0191-secret-file-writes-ask.md), [0192 Security hardening & trust invariants](adr/0192-security-hardening-and-trust-invariants.md), [0193 Core, models, SQLite v17 & provider parity](adr/0193-core-models-persistence-and-provider-parity.md), [0194 Architecture guardrails & release hardening](adr/0194-architecture-guardrails-and-release-hardening.md), [0199 File-key credential vault trên macOS](adr/0199-file-key-credential-vault-macos.md), [0200 Multi-account image generation & Adaptive Visual Craft](adr/0200-multi-account-image-generation-and-visual-craft.md), [0201 Web Search TUI config & Ctrl+R UX](adr/0201-web-search-tui-config-and-history-search-ux.md), [0202 Provider model limits & KV-cache hardening](adr/0202-provider-model-limits-and-kv-cache-hardening.md).
- Kiểm tra kiến trúc tự động: `scripts/check-architecture.ts` thực thi 0 circular dependencies, 0 cross-package `src/` deep-imports trong production, 0 imports sang `tests/`, ngoại lệ `zod` trên `@cosmew/contracts`, và đối chiếu 100% runtime dependencies với [dependency catalog](delivery/dependency-catalog.md) theo [dependency rules](architecture/dependency-rules.md).

## Nguồn khảo sát và giới hạn bằng chứng

Các URL/paths được nghiên cứu read-only. Snapshot code/docs là evidence về nguồn tham khảo, không chứng minh Cosmew hoạt động hoặc upstream deployments có behavior bất biến. Main agent tổng hợp quyết định từ readers; không sao chép nguyên cấu trúc repository nào.

| Nguồn yêu cầu                                                       | Revision / paths đã khảo sát                                                                                                                                                                                                                                                                                                                                                                                                          | Kết luận dùng trong thiết kế                                                                                                        |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| [OpenCode](https://github.com/anomalyco/opencode)                   | `f6e0c2d0833ffe772035f221fed923e1cd5fb408`; packages/, packages/plugin/src/promise/plugin.ts, packages/plugin/src/effect/plugin.ts, packages/schema/src/config/plugin.ts                                                                                                                                                                                                                                                              | Separation contracts/protocol/core/interfaces; Cosmew giữ baseline riêng; [ADR 0002](adr/0002-contracts-first.md)                   |
| [Codex CLI](https://github.com/openai/codex)                        | `69231e119bfca0b14453515e97d99688ce1c47c9`; [core/config](https://github.com/openai/codex/blob/69231e119bfca0b14453515e97d99688ce1c47c9/codex-rs/core/src/config/mod.rs), [protocol models](https://github.com/openai/codex/blob/69231e119bfca0b14453515e97d99688ce1c47c9/codex-rs/protocol/src/models.rs), [session](https://github.com/openai/codex/blob/69231e119bfca0b14453515e97d99688ce1c47c9/codex-rs/core/src/session/mod.rs) | Tách policy/execution/state, không coi internal protocol là public plugin ABI; [ADR 0004](adr/0004-security-boundary.md)            |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | `39163dd30f703a79079e2d2446545cff3c453738`; docs/cordis-primer.md, vendor/README.md, packages/boot/app-boot/README.md, packages/boot/hmr/README.md, apps/cli/reference/README.md                                                                                                                                                                                                                                                      | Vendored Cordis, reversible effects, DI, profiles; A/B phải kiểm chứng; [analysis](compatibility/deepseek-cordis.md)                |
| [Goose](https://github.com/aaif-goose/goose)                        | `73b0f040a81369b4f0654ef64074cd3cd654b1da`; [README](https://github.com/aaif-goose/goose/blob/73b0f040a81369b4f0654ef64074cd3cd654b1da/README.md), [crates/goose-agent/README.md](https://github.com/aaif-goose/goose/blob/73b0f040a81369b4f0654ef64074cd3cd654b1da/crates/goose-agent/README.md)                                                                                                                                     | Headless machinery/host interfaces, persisted approval trước UI; cancel không undo external actions                                 |
| [OpenCode Plugin API](https://opencode.ai/docs/build/plugins/)      | migrate-v1/, server/, cli/, gui/, rpc/; dynamic docs snapshot 2026-11-13                                                                                                                                                                                                                                                                                                                                                              | V1/V2 và host parts không tương đương; [analysis](compatibility/opencode-v1-v2.md), [UI/RPC](compatibility/opencode-tui-gui-rpc.md) |
| [MCP SDK v2](https://ts.sdk.modelcontextprotocol.io/v2/)            | [v2.4.0 docs](https://github.com/modelcontextprotocol/typescript-sdk/tree/v2.4.0/docs), migration/upgrade-to-v2.md, clients/oauth.md                                                                                                                                                                                                                                                                                                  | Official SDK, split packages, protocol negotiation và OAuth app-owned state check; [analysis](compatibility/mcp.md)                 |

Tất cả hàng truy cập 2026-11-13; nghiên cứu current-library docs dùng Context7 bổ trợ GitHub/docs/registry. [Catalog](delivery/dependency-catalog.md) ghi observed versions và primary URLs; observed version không phải selected pin. Exact 9Router identity, npm-vendor Cordis differences, Bun interoperability, RPC framing và GUI host parity còn Needs verification.

## Phase 0 quality gate

Kiểm kê toàn cây và map đúng 118 source placeholders; kiểm 0 byte cho source/.gitkeep, Markdown có nội dung và links nội bộ tồn tại; kiểm không có manifests/configs/lockfiles/dependencies/binaries/artifacts/implementation. Nội dung từng subsystem có 13 mục; contracts có fields/invariants/versioning; compatibility rows đều Not implemented. Đây là kiểm tra tài liệu/filesystem, không test suite. Không tiếp tục Phase 1 sau scaffold.

Kết quả kiểm kê 2026-11-14: **77 thư mục con (78 nếu tính root), 118 source files 0 byte, 13 .gitkeep 0 byte, 41 Markdown có nội dung; tổng 172 files**. Không phát hiện link nội bộ trỏ tới file thiếu, file ngoài loại được phép hoặc credential pattern trong Markdown. Mỗi subsystem có đủ 13 mục; repository-map bao phủ đúng tập 118 source files. Không thực thi build/lint/tests/application hay cài packages; kết quả này chỉ xác nhận scaffold và documentation, không xác nhận runtime behavior.

## Provider & Authentication PA1

- [Audit and implementation plan](delivery/provider-auth-plan.md), [decision ADR](adr/0005-provider-auth-product.md).
- [Upstream comparison](delivery/provider-auth-research.md), [resolved dependency inventory](delivery/provider-auth-dependencies.md).
- [CLI/authentication usage](subsystems/providers-and-auth.md), [implemented contract](contracts/model-provider.md).
- [Provider/auth support matrix](compatibility/providers-auth-matrix.md), [security review](delivery/provider-auth-security-review.md), [acceptance report](delivery/provider-auth-acceptance.md).

Current subscription and simplified login: [usage, prerequisites and evidence](delivery/subscription-auth.md), [ADR 0008](adr/0008-subscription-runtime-auth.md).

Commands/usage/context and continued multi-account chat: [usage and verification](delivery/commands-usage-context-acceptance.md), [ADR 0009](adr/0009-command-telemetry-and-account-continuation.md). This supersedes direct logout with a named confirmation and adds `/switch`, `/usage` (`/cost`) and `/context` within PA1/TUI1/SUB1.

ChatGPT/Codex project reads: [ADR 0018](adr/0018-codex-read-tool-bridge.md), [usage and live evidence](delivery/subscription-auth.md). The bridge exposes only Cosmew read/glob/grep after folder consent; native runtime tools remain denied.

Task 01 Project Context Loader: [usage, module changes and deterministic acceptance](delivery/project-context-loader.md), [ADR 0019 and pinned Codex research](adr/0019-project-context-loader.md). Project instructions are approved-workspace user context, not system/developer authority.

Task 02 Progressive Code Exploration: [ADR 0020 with audit, budget decision and deterministic acceptance](adr/0020-progressive-code-exploration.md). Shared guidance, 16 rounds / 32 calls per turn, unchanged-reread notice; no new tools.

Codex-style activity presentation: [ADR 0021](adr/0021-codex-style-activity-presentation.md) (ordered transcript parts, Explored groups, inline thinking, status row; TUI only).

Fix 01 Codex token accounting: [verified sources, cumulative snapshot rules and fixture results](delivery/codex-token-usage-fix.md).

- [ADR 0057 — User-scoped project memories](adr/0057-user-scoped-project-memories.md): S4, contract 1.31.

- [ADR 0092: external file/cwd approval](adr/0092-outside-workspace-approval.md) replaces hard outside-workspace denial with scoped permission.
