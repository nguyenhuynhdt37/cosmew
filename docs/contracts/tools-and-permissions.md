# Tools và permission contracts

## Hợp đồng `1.116` & Gia cố Tools / Permissions / Sandbox (ADR 0187–0200)

Mọi lời gọi công cụ đều đi qua duy nhất `ToolDispatcher` (`packages/tools/src/dispatch/main.ts`): **validate → normalize target → `PreToolUse` hook → evaluate policy → approval → revalidate → audit → execute → redact**.

- **30 built-in tools & ngân sách wire:** Tổng số built-in tools đăng ký tối đa là **30** (khớp `PUBLIC_BUILTIN_TOOLS_COUNT = 30` trong `apps/web/src/lib/site-config.ts`): `read`, `glob`, `grep`, `edit`, `multiedit`, `write`, `apply_patch`, `exec_command`, `write_stdin`, `lsp`, `lsp_rename`, `web_search`, `web_fetch`, `generate_image`, `update_plan`, `enter_plan_mode`, `write_plan`, `exit_plan_mode`, `request_user_input`, `agent`, `agent_message`, `agent_wait`, `agent_close`, `skill`, `memory`, cùng các công cụ có điều kiện (`inspect_settings`, `tool_output`, `tool_search`, `mcp_resource`) và handler nội bộ `restore_checkpoint` (không lộ trong danh sách descriptor). Chuẩn `ToolDispatcher.descriptors()` tiếp tục tối ưu ngân sách wire theo [ADR 0187](../adr/0187-static-repo-map-and-symbol-outline.md) và ẩn `generate_image` khi không có tài khoản hỗ trợ tạo ảnh hoặc bị chặn bởi deny rule vô điều kiện; nhóm công cụ Host Verification Engine đã được gỡ hoàn toàn ở contract `1.112` ([ADR 0186](../adr/0186-remove-verification-feature.md)).
- **Tạo ảnh đa tài khoản `generate_image` ([ADR 0200](../adr/0200-multi-account-image-generation-and-visual-craft.md)):**
  - Mọi lời gọi đi qua `imageWritePolicyHandler` (`packages/tools/src/authorizers/image-auth.ts`) với `capability: 'fs.write'`; chế độ `plan` / `analysisOnly` / `sandbox.readOnly` từ chối cứng `MODE_RESTRICTED` trước khi gọi provider hay ghi đĩa.
  - Thuộc `WRITE_RULE_TOOL_NAMES` (`packages/contracts/src/permissions/rules.ts`): rule `Edit` hoặc `Tool(generate_image)` deny vô điều kiện chặn cứng và ẩn khỏi `descriptors()` qua `isToolUnconditionallyDenied`. Rule `Tool(generate_image)` ask ép hỏi người dùng thông qua nhánh duyệt quyền riêng `Generate image and write file` (`extraRule: {tool: 'Tool', target: 'generate_image'}`, `requiresApproval` và `ignoreAllowRules`), áp dụng kể cả trong `acceptEdits` lẫn `bypassPermissions`.
  - Bất biến `secret-file-write` ([ADR 0191](../adr/0191-secret-file-writes-ask.md)) giữ nguyên: ghi vào tệp có tên bí mật trong thư mục làm việc luôn hỏi người dùng (không bị `acceptEdits` hay allow rule bỏ qua; `plan` từ chối cứng); `.git/**`, `.cosmew/**` (và các thư mục kế thừa / `stateDirectory`) bị từ chối cứng; đường dẫn ngoài thư mục làm việc (`outside-writable-roots`) hỏi duyệt kèm `review: {outsideWorkspace: true}`.
  - Revalidation hai chặng: trước khi gọi provider kiểm tra lại chế độ, rule, `SessionGrants` và model/account scope (`imageWriteScopeKey`); sau khi nhận byte ảnh từ provider (đã kiểm tra magic bytes `sniffImageMimeType` và trần `20 MiB`), thực thi hậu kiểm `prepared.revalidateBeforeWrite?.()` trước khi chạm đĩa để chặn việc quyền bị siết hoặc thu hồi trong lúc chờ mạng.
  - Ghi tệp nhị phân nguyên tử chống symlink escape qua `writeBinaryFileSecure` (`packages/workspace/src/fs/binary-files.ts`) và `posix-native.ts`: duyệt mọi thư mục cha và đích bằng descriptor-relative `openat` (`O_NOFOLLOW`), ghi tệp tạm `O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW` (`0600`), `fchmod`/`fsync` bảo toàn mode tệp gốc khi ghi đè, và xuất bản bằng `linkat` (`renameatx_np` với `RENAME_EXCL` trên Darwin khi filesystem không hỗ trợ hardlink) cho `overwrite: false` hoặc `renameat` cho `overwrite: true`.
  - Lọc chỉ đọc trên `@cosmew/agents`: `generate_image` bị loại trừ trong `forbiddenTools` của cả hai hồ sơ chỉ đọc `explore` và `plan` (`packages/agents/src/profiles/builtins.ts`).
- **Policy-before-oracle cho `edit` / `multiedit` / `write` / `apply_patch` (`P0-1`, [ADR 0192](../adr/0192-security-hardening-and-trust-invariants.md)):** Trước khi `ToolDispatcher` hoàn tất kiểm tra chế độ (`plan`), deny rule, secret-file gate và duyệt quyền người dùng, các file tool **không được phép** đọc tệp đích để so khớp `old_string`/hunk context hoặc tiết lộ thông báo lỗi chứa hash/nội dung. `ApplyPatchRuntime.checkLocated` và `ApplyPatchRuntime.revalidate` luôn nhận cờ `writable` tính theo tập thư mục ghi hiện hành.
- **Case-insensitive & canonical prefix `Read` / `Edit` trên `darwin` / `win32` ([ADR 0192](../adr/0192-security-hardening-and-trust-invariants.md)):** Rule `Read(...)` và `Edit(...)` so khớp không phân biệt hoa/thường trên hệ thống tệp case-insensitive (`darwin`, `win32`), kết hợp chuẩn hóa on-disk casing tiền tố trong `locateWriteTarget`. `PermissionRuleRequest` hỗ trợ mảng `targets?: readonly string[]` và giữ nguyên bản `request.target` để tệp có `", "` trong tên không vượt qua deny/ask rule. Thư mục `<project>/.cosmew` (và các tên tiền nhiệm trước migration) được kiểm `lstatSync` + `realpathSync.native` + `O_NOFOLLOW`; `.git`, `.cosmew` và `stateDirectory` bị chặn case-insensitive trong `additionalDirectories` và `writableRoots`.
- **`known-safe` traversal & Git revspec hardening ([ADR 0192](../adr/0192-security-hardening-and-trust-invariants.md)):** Các lệnh đọc đệ quy ngoài `SAFE_GIT` (`grep -r`/`--recursive`, `rg` không chứng minh được file-only hoặc có `--hidden`/`--no-ignore`, `git diff --no-index` trên thư mục) luôn yêu cầu hỏi quyền kể cả ở mặc định ADR 0081. Vá bộ tách Git revspec/pathspec (`:0:.env`, `:.env`, `refs/heads/main:.env`, `origin/main:.env`, `:(literal)...`), ép `-c core.fsmonitor=false -c core.hooksPath=/dev/null -c safe.bareRepository=explicit` cho `SAFE_GIT`, ép `trustedGit` cho mọi lệnh Git đọc trong `workspace`, và thêm `-c submodule.recurse=false -c protocol.allow=never` cho `worktrees.ts`.
- **Seatbelt SBPL escaping & Linux `bwrap` socket isolation ([ADR 0189](../adr/0189-sandbox-daemon-socket-isolation.md), [ADR 0192](../adr/0192-security-hardening-and-trust-invariants.md)):**
  - macOS Seatbelt dùng `encodeSbplString` / `sbplRegexLiteral` để chuyển regex chứa `"` hoặc ký tự điều khiển sang Scheme string literal an toàn, loại bỏ SBPL syntax injection; đồng thời chặn `AF_UNIX` tới `/tmp/cosmew-run-*`, state và `$XDG_RUNTIME_DIR`.
  - Linux `bwrap` áp dụng `--tmpfs /tmp` + `--remount-ro /tmp` bao quanh submount cần thiết, dùng `socat` Unix-socket proxy bridge ([ADR 0123](../adr/0123-cross-platform-bwrap-proxy-clipboard-packaging-windows.md)), áp dụng mặt nạ cho `SECRET_FILE_RULES` và `deniedFiles`, cô lập `$XDG_RUNTIME_DIR` và `$TMPDIR` của phiên sandbox (xác minh kernel live trên Linux — **Needs verification** trên runner hỗ trợ unprivileged userns).
- **`secret-file-write` ([ADR 0191](../adr/0191-secret-file-writes-ask.md)):** Ghi vào tệp có tên nhạy cảm (`.env*`, `.npmrc`, `*.pem`, ...) nằm trong thư mục ghi hợp lệ sẽ hỏi quyền người dùng với lý do `secret-file-write` (ưu tiên trên `outside-writable-roots`), không bị `acceptEdits` hay allow rule bỏ qua; chế độ `plan` từ chối cứng, và ghi vào `.git`, `.cosmew` hoặc tệp bí mật ngoài thư mục ghi tiếp tục bị từ chối cứng.
- **Chế độ `plan` thống nhất ([ADR 0061](../adr/0061-claude-code-permissions-and-sandbox.md), [ADR 0192](../adr/0192-security-hardening-and-trust-invariants.md)):** `plan` là chế độ chỉ đọc cục bộ — từ chối cứng toàn bộ mạng (`web_fetch`, `web_search`, sandbox network proxy), sửa tệp, lệnh shell không nằm trong `known-safe`, `dangerouslyDisableSandbox` và mọi công cụ MCP bất kể allow rule.
- **Bảo toàn UTF-16LE / UTF-16BE BOM (Phase 3):** `decodeSecureText` và `encodeSecureText` trong `@cosmew/workspace` (dùng chung cho cả POSIX và Windows) bảo toàn tròn vòng UTF-16LE (`0xFF 0xFE`) và UTF-16BE (`0xFE 0xFF`) BOM xuyên suốt `read`, `edit`, `multiedit`, `write` và `apply_patch`.
- **Code-Intel 16+ ngôn ngữ + `.gitignore` Repo Map ([ADR 0187](../adr/0187-static-repo-map-and-symbol-outline.md), Phase 3):** `lsp` hỗ trợ `operation: 'repoMap'` và fallback tĩnh không subprocess cho `documentSymbol`/`workspaceSymbol`, sử dụng 15 bộ phân tích (`OutlineLanguage`) phủ trên 19+ ngôn ngữ (TS/JS, Python, Go, Rust, Java, Kotlin, C#, C/C++, Swift, Ruby, PHP, Dart, Elixir, Scala, Zig, Lua, Shell, SQL, Vue, Svelte), tôn trọng `.gitignore` nội tiến trình với duyệt BFS 3 tầng ưu tiên mã nguồn; kết hợp 13 preset LSP server + `[lsp.<id>]` cấp người dùng, `syncFile > 8 MiB` guard và chạy `PreToolUse` trước deferred resolve của `lsp_rename`.
- **MCP SSE stream separation & managed npm lockfile install ([ADR 0192](../adr/0192-security-hardening-and-trust-invariants.md), Phase 3):** `boundedFetch` của `@cosmew/mcp` tách riêng luồng SSE dài hạn (timeout chỉ áp dụng lúc kết nối/header + giới hạn byte từng event), tách độc lập timeout cho `elicitation`/`sampling`, giữ `URL-pinned scope` và chặn IP private cho cả `https:` URL elicitation, lọc deny cho `mcp_resource`, và cài đặt npm MCP có quản lý bắt buộc sinh & kiểm định lockfile v3 (`--ignore-scripts`, trần `512 KiB`) trước khi cài.
- **Giới hạn hiện hành của `exec_command` & `apply_patch`:**
  - `exec_command` (`EXEC_LIMITS` & `MAX_COMMAND_CHARS`): `cmd` tối đa **`32,768` ký tự (`32 KiB`)** (thay cho mốc lịch sử `1,024` ký tự ở Task 03A), `workdir` tối đa `1,024` ký tự, `yield_time_ms` trong `[250, 120,000]` (mặc định `60,000` ms; `write_stdin` mặc định `250` ms khi ghi / `15,000` ms khi poll), `timeout_ms` trong `[1,000, 1,800,000]` (mặc định lease `300,000` ms cho session / `10,000` ms cho one-shot), `max_output_tokens` trong `[100, 20,000]` (mặc định `8,000`, xấp xỉ 4 bytes/token; phần tràn lưu vào `tool_output`). Sàng lọc `HOST_ENV_EXCLUDED` mở rộng (`PGPASSWORD`, `MYSQL_PWD`, `DATABASE_URL`, `REDIS_*`, `MONGO*`, `DSN`, `CREDENTIAL`, `AUTH`, `COOKIE`, `GITHUB_PAT`, `NPM_CONFIG__AUTH*`, `NODE_OPTIONS`, `BUN_OPTIONS`, `LD_PRELOAD`, `LD_LIBRARY_PATH`, `DYLD_*`) và gắn nhãn cảnh báo `NO SANDBOX` / `OUTSIDE WORKSPACE` nhất quán ở TUI, `cosmew exec` và `cosmew web`.
  - `apply_patch` & file edits: trường `patch` tối đa **`4 MiB` ký tự** (`MAX_PATCH_INPUT_CHARS = 4 * 1024 * 1024`), mỗi tệp nguồn/đích tối đa **`1 MiB`** (`MAX_PATCH_FILE_BYTES = 1024 * 1024`, áp dụng chung cho `apply_patch`, `edit`, `multiedit`, `write` và bộ auto-format).

## Lịch sử hợp đồng tools & permissions (1.8–1.55)

Contract **1.55** adds capability-scoped `toolGrants.clear(capability?)` and `SessionGrants.generationFor(capability)`. MCP changes invalidate only MCP approvals/grants; global mode/rule/session changes retain full revocation. Stale authorization returns `APPROVAL_REVOKED`, never a grant or mutation. It does not imply user denial or permanently latch other writes; a new tool call repeats current policy and approval. See [ADR 0108](../adr/0108-capability-scoped-approval-revocation.md).

Contract **1.43** adds `agent.spawn` to permission-prompt capabilities for
explicit `agent_message` control. The public SDK action routes through the
existing ToolDispatcher, with `Tool(agent_message)` rules and approval scope
bound to parent session, workspace, child and exact instruction. Plan/Review and
read-only modes refuse it; cancellation, revoked grants, changed parent and
tightened rules are rechecked before execution. Other agent operations retain
their existing checks. No UI or SDK path directly invokes the manager. See
[ADR 0089](../adr/0089-subagent-task-management.md).

Contract **1.43** also has optional `PermissionPromptRequest.commandSandbox`
for shell launches, including in SDK interaction events. `disabled` means
effective settings turn the sandbox off. `escape` means the model requested
`dangerouslyDisableSandbox` with the sandbox enabled. `excluded` means the
launch matched `sandbox.excludedCommands`. `sandboxed` means the runtime
applies containment. The field is display metadata. Permission decisions,
approval scopes, and saved rules follow the existing policy. Legacy prompts
and terminal input can omit the field and keep their existing presentation.
[ADR 0081](../adr/0081-sandbox-defaults-like-claude-code.md)

Contract **1.41** adds host-owned optional `ToolResult.evidenceDigest` and
`evidenceOutputId` for canonical redacted evidence and its current archive handle
([ADR 0083](../adr/0083-context-evidence-dedup.md)). They never grant permission or
skip producer execution. Output archive sources also support `mcp`; retrieval
reauthorizes MCP access under the current session/workspace/policy/grants without
replaying remote calls ([ADR 0084](../adr/0084-mcp-tool-execution-correctness.md)).
The MCP validator supports the explicitly bounded subset documented in that ADR;
unsupported tools are hidden from model descriptors and direct calls explain the
refusal. Coding-tool fixes are in [ADR 0085](../adr/0085-coding-tool-correctness.md);
task-appropriate verification is in [ADR 0087](../adr/0087-task-aware-verification.md).

Contract **1.10** adds approval-gated `apply_patch` with `fs.write`, JSON `{patch:string}` input and actual-change/partial-failure text receipts. ToolPort, ToolResult and persisted schemas remain compatible. [ADR 0025](../adr/0025-apply-patch.md) defines exact-plan grants, workspace-owned writes and transport/OS limits.

Task 03B contract **1.9** ([ADR 0023](../adr/0023-process-supervision.md)) adds optional CommandOutcome.lifecycle observations and optional CommandRuntime.shutdown(). Absent lifecycle fields mean unconfirmed. Existing injected runtimes remain source-compatible. No request, ToolResult or database schema migration; stored model-facing text preserves lifecycle observations. Exit code 0 certifies only the leader exit status.

Task 03A contract **1.8** ([ADR 0022](../adr/0022-sandboxed-exec-command-foundation.md)): additive process.execute tool capability, optional exitCode/durationMs on ToolResult, and CommandRuntime/CommandRequest/CommandOutcome ports. Core still sees only ToolPort. `exec_command` arguments are strictly cmd (1–1024 characters), optional workspace-relative workdir, timeout_ms (1000–120000), max_output_tokens (100–14000, four bytes per approximate token). No tty/yield/session/write_stdin arguments; unknown fields are errors. Result status describes execution delivery; a nonzero exit is returned truthfully and rendered Failed. No storage migration; prior read-only messages remain valid; older strict consumers cannot consume the expanded contract. **Production gate is closed on all platforms**; prototype support is not enabled command execution.

Execution approval is bound to command + canonical cwd + effective sandbox ID (one-shot mode). SDK prompt scope hashing includes that raw binding in addition to display fields; target redaction cannot merge distinct grants. No fs.read grant authorizes a command. Revocation clears both the dispatcher and SDK prompt cache. The existing approval TTL/cancellation rules apply. macOS candidate isolation tests are separate from mandatory lifecycle acceptance; Linux/Windows explicitly fail closed. [Evidence and blocker](../delivery/exec-command-foundation.md).

**Đề xuất v1. TOOLS1 đã triển khai một phần con chỉ đọc (`read`/`glob`/`grep`, quyết định allow/ask/deny, approval once/session/deny, audit) theo [ADR 0017](../adr/0017-read-only-tools-and-permission-engine.md); general write/edit, shell, lease, revision và artifact vẫn Not implemented; apply_patch được cho phép riêng theo ADR 0025.** Allow/Ask/Deny là quyết định policy, không là nhãn do tool/plugin tự khai. Dispatcher là enforcement point, security là decision owner; executor không nhận raw bypass path.

| Record            | Fields                                                                                                        | Invariants                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| ToolDescriptor    | namespace, name, version, inputSchema, outputSchema?, effects, concurrencyClass, supportsCancel, timeoutClass | Registry generation cố định cho invocation                             |
| ToolInvocation    | invocationId, sessionId, runId, toolRef, args, inputHash, target, expectedRevision, deadline                  | Schema validation trước permission; IDs không tái sử dụng payload khác |
| PermissionRequest | principal, capability, canonicalTargets, networkOrigin?, commandDigest?, inputHash, policyRevision            | Targets được normalize, không chỉ raw strings                          |
| Decision          | allow/ask/deny, reasonCode, constraints, approvalId?, expiresAt?                                              | Deny thắng; ask không chạy tool                                        |
| Lease             | leaseId, principal, scopeHash, targetRevision, policyRevision, expiresAt, remainingUses                       | Không transferable; revoke áp dụng tại execution                       |
| ToolResult        | invocationId, status, contentParts, artifactRefs, effectsReceipt, verified, error?                            | Output validated và bounded; model text không xác minh effects         |

Capability scopes: fs.read/write theo canonical root/path; process.execute theo executable/args/env/cwd; network.connect theo origin; mcp.call theo server identity/tool/schema version; extension.service theo method. Shell string phức tạp không được allow bằng prefix mơ hồ; pipeline/redirection/substitution có thể phát sinh effects vượt parser, cần Ask hoặc sandbox ceiling.

Approval states: pending → approved/denied/expired/revoked; resolved chỉ một lần. Approval gắn exact args hash + target + policy revision + principal + descriptor version; thay bất kỳ thành phần nhạy cảm nào phải đánh giá lại. Persist trước hiển thị UI; expired/revoked không revive qua replay. Session-wide grants chỉ khi scope rõ và người dùng chủ động chọn; không lưu blanket shell allow ngầm.

Execution states: proposed → validated → awaiting_permission → runnable → started → succeeded/failed/cancelled/outcome_unknown. Persist started intent trước execution, result sau verification. Write kiểm expected file version; atomic replace khi khả thi; symlink và cwd recheck sát syscall. Check-then-use bằng string path không đủ chống race; OS handle-based controls/sandbox cần feasibility test.

Concurrency: reads trên snapshot có thể song song, conflicting writes khóa theo canonical target và session workspace lease; approval wait không giữ filesystem lock vô hạn. Timeout/cancel có partial effects: receipt ghi file revisions/process IDs/remote request IDs khi có. Không auto-retry non-idempotent tools nếu outcome unknown.

Output vượt giới hạn chuyển artifact reference sau redaction; binary không nhét vào prompt. Untrusted content được gắn nguồn; không cho output tool tự cấp permission. Error codes tối thiểu: INVALID_INPUT, DENIED, APPROVAL_EXPIRED, TARGET_CHANGED, TIMEOUT, CANCELLED, EXECUTION_FAILED, OUTCOME_UNKNOWN.

Acceptance: symlink swap, traversal, duplicate invocation, revoke giữa approve/execute, two writers, shell escape, forged MCP result, output flooding. Contract changes cần major/ADR khi đổi scope hoặc decision semantics. [Security](../subsystems/security.md) xác định enforcement chi tiết.

Task 01 automatic instructions ([ADR 0019](../adr/0019-project-context-loader.md)) use a fixed-filename, bounded raw reader behind the existing dispatcher policy/audit/redaction. It is not a new model tool. Missing candidates only require metadata probes; successful/denied/unreadable content attempts are audited. Ask-required targets are skipped unless an existing session grant permits them; automatic discovery cannot create a grant or prompt silently. State-directory deny and grant revocation still win. Workspace directory/symlink containment is checked before constructing the root-to-cwd chain.

## Contained exec/stdin (contract 1.13)

[ADR0032](../adr/0032-contained-command-sessions.md) adds an opt-in fixed-image local Docker runtime, optional exec_command yield_time_ms and owned-session write_stdin. Both use the existing registry/orchestrator process.execute lifecycle. Exact input/command, canonical cwd, lease/session and policy bind approval; expiry/revocation/resume cannot restore authority. Snapshot filesystem, PID namespace, no-new-privileges, zero-capability nonroot child and immutable lease are separate OS gates. No PTY, host writes/network or unsandboxed fallback.

## Integrated wave 1 (contract 1.19)

The current implementation supersedes historical closed-gate descriptions above
only for the capabilities described in ADRs 0040–0044. `ApprovalPolicy` is
`untrusted | on-request | never`; the default is `on-request` inside the configured
workspace sandbox. Hard denies precede project rules, user answers and grants.
All project-rule changes revoke dispatcher/prompt session grant caches. Adding
deny/ask or removing allow additionally denies and settles unresolved prompts;
old dialogs cannot revive approval after a restriction. Adding allow preserves
the legitimate “don’t ask again” prompt and unrelated pending requests.
Nonempty terminal input follows the approval policy like a command (ADR 0053):
`untrusted` asks, `on-request`/`never` let it through, because the session keeps its
launch sandbox; polling/interrupt remain transport operations. `exec_command` may
send `sandbox_permissions: "require_escalated"` with a justification: the user is
asked (`never` refuses) and an approved command runs once without the sandbox.

`agent.state` (`update_plan`) and `user.input` (`request_user_input`) touch no
workspace/process/network and are audited without an execution approval. Plan and
question schemas are bounded; invalid inputs do not update state. Questions need
an attached interactive UI and answers never grant permissions. Plan/question
view text and all tool result targets/attachment names are redacted before sinks.

`code.intel` requests authorize source reads before contacting a sandboxed helper.
`lsp_rename` is `fs.write`, resolves a validated WorkspaceEdit to the normal patch
plan and presents the combined diff for existing write policy. Returned source
snippets obey current project Read rules and builtin secret/protected-path policy.
No protocol message may execute a server-supplied command or applyEdit request.

`network.search` sends a query only to the fixed configured provider and is audited
without an unsolicited execution prompt unless project rules ask/deny.
`network.fetch` requires network policy per origin. Redirects re-enter the same
policy/audit callback; denied/absent callbacks make no connection. All DNS answers
must be public, and the selected address is pinned to the actual socket. See
[ADR 0044](../adr/0044-mcp-and-web-tools.md) for byte/deadline/media restrictions.

The pure `readPolicy` composition port adds current project Read deny/ask decisions
at every returned file-data sink. A project allow cannot override `.git`/state hard
denies or directly bypass secret approval. Search/listing/suggestions do not quote
ask-required content; automatic instructions do not prompt or create grants.
Trusted ripgrep can scan before output filtering; the fallback worker also filters
before reading. This distinction is an implementation limit, not proof of a
per-file OS sandbox for arbitrary third-party language servers.

## Claude Code permission model (contract 1.36)

[ADR 0061](../adr/0061-claude-code-permissions-and-sandbox.md) replaces the Codex approval policy, presets and `request_permissions`.

- `PermissionMode = default | acceptEdits | plan | bypassPermissions` (`auto` removed); `permissionModeDecision(mode, kind)` is the mode table over `PermissionKind = read | secret | edit | sandboxed-command | command | escalation | network | other`. For ordinary requests the order is deny rule > `plan` refusal of edit/command/escalation/network > ask rule > allow rule > mode. Known-safe command reads follow ADR 0162. `bypassPermissions` is launch-only (`--dangerously-skip-permissions`).
- Rules: `Bash`, `Bash(prefix:*)`, `Read(path-glob)`, `Edit(path-glob)` (`Write` alias), `WebFetch(domain:host)`, `WebSearch`, `mcp__server[__tool|__*]`, `Tool(name)`; `Network(...)` and `Unsandboxed(...)` are gone.
- Settings: `PermissionSettingsPort` / `PermissionSettingsSnapshot` (merged and trust-filtered rules, `defaultMode`, `additionalDirectories`, `sandbox.{enabled, autoAllowBashIfSandboxed, excludedCommands, allowUnsandboxedCommands, allowedDomains}`, per-file info, `pendingTrust`). Repository files loosen nothing until their content hash is approved (`capability: settings.trust`, decisions `session | always`).
- `exec_command` input: `cmd, workdir, tty, shell, login, yield_time_ms, max_output_tokens, timeout_ms, dangerouslyDisableSandbox, justification` (strict; `sandbox_permissions`, `additional_permissions`, `prefix_rule` rejected). `CommandSandbox` adds `proxyUrl`, `writableRoots`, `denyRead`, `denyWrite`; `network: true` now only marks an unsandboxed command.
- Sandbox health gates only sandboxed launches, after the effective launch policy is resolved. Approved `dangerouslyDisableSandbox`, excluded commands and trusted `sandbox.enabled: false` can run even when the native backend is missing or its self-test fails. Sandboxed launches still fail closed with `SANDBOX_UNAVAILABLE`; no automatic host fallback. Stdin retains the terminal's existing launch-sandbox rules. A failed network-proxy bind is retried on the next startup call.
- Network gate: `CosmewClient.authorizeNetwork(host, port)` decides each proxy connection (`network.connect` prompt with `alwaysRule: domain:<host>`); audit tool `sandbox_network`.
- `status()`: `permissionMode`, `sandbox {enabled, autoAllowBashIfSandboxed, allowUnsandboxedCommands, allowedDomains, excludedCommands, additionalDirectories}`, `bypassAvailable`, `terminalRuntime {sandbox: enabled|disabled|unavailable, unsandboxedAllowed}`; `approvalPolicy`, `sandboxMode`, `permissionPreset`, `sandboxNetwork` removed.

## Lệnh đọc an toàn và stdin đã duyệt (ADR 0162)

- Dispatcher tự duyệt lệnh đọc thuộc danh sách an toàn trên POSIX trong mọi chế độ quyền, kể cả `plan` và exec không TTY. Mọi thành phần của lệnh ghép phải đạt. Deny, ask tường minh, ngưỡng đường dẫn làm việc, chế độ workflow và sandbox vẫn áp dụng. Cờ `dangerouslyDisableSandbox` tiếp tục cần duyệt, kể cả trong bypass.
- `write_stdin` tự duyệt dữ liệu vào chương trình đơn chạy ngoài sandbox nếu dispatcher đã cho phép launch trong cùng phiên và một trình thông dịch đã biết nhận đối số phân giải thành file script thường có một hard link trong thư mục làm việc đã tin cậy. Với cả `bun` và `bun run`, dispatcher kiểm tra `package.json` từ cwd đến gốc workspace hoặc gốc hệ thống tệp. Manifest không đọc hoặc parse được, hay có mục trong `scripts` với tên trùng đối số, yêu cầu duyệt từng lần nhập. Executable gọi trực tiếp, shell, REPL, wrapper, lệnh opaque và launch thiếu bằng chứng cũng qua luồng duyệt thường. Sandbox bật lại chặn dữ liệu vào phiên ngoài sandbox. Poll và tín hiệu vẫn được phép.
- Audit lưu quyết định tự duyệt cùng kết quả thực thi. Tool schema và event giữ nguyên. [ADR 0162](../adr/0162-loosen-safe-commands-and-terminal-input.md)

## Working directories (ADR 0067, no contract bump)

Trusted `permissions.additionalDirectories` (the user settings file, or a repository settings file after its SHA-256 content is trusted) are working directories together with the session project. Read, Edit, Write, `apply_patch`, `generate_image`, Grep, Glob and LSP resolve a path that exists only in such a directory. A path in neither is normalized and asks for per-operation permission in default/acceptEdits; an explicit allow rule or bypass can permit it (ADR 0092). File-tool approval is independent of the OS sandbox. `.git`, Cosmew and legacy state, deny rules and secret-file asks still apply inside a granted directory. Writes (`write`/`edit`/`apply_patch`) to secret-named files (`.env*`, `.npmrc`, `*.pem`, ...) inside a working directory ask in every mode except `plan` (refused) and `bypassPermissions` (as for secret reads); `acceptEdits` and allow rules do not waive the prompt ([ADR 0191](../adr/0191-secret-file-writes-ask.md)). An untrusted repository file that sets `sandbox.enabled: false` or lists `additionalDirectories` grants neither. `sandbox.enabled` defaults to off (ADR 0081); autoAllowBashIfSandboxed defaults to false and allowUnsandboxedCommands to true. With it trusted off, commands run unsandboxed, including a workdir inside a granted directory. Known-safe reads can run automatically under ADR 0162. Other commands still ask in `default` / `acceptEdits`, and `plan` refuses edits and ordinary commands. Nested instructions and project context stay on the session project. See [ADR 0067](../adr/0067-working-directories.md).

An `exec_command` launch in an external directory and non-transport `write_stdin` input to a terminal there require explicit approval. The prompt identifies the canonical cwd as `Run in <dir> (outside the working directories)`. Bash allow rules and sandbox auto-allow cannot answer this prompt. From contract 1.62 ([ADR 0117](../adr/0117-bypass-external-cwd.md)), `bypassPermissions` answers it without user interaction when the trusted sandbox setting is off; with sandboxing enabled the explicit external-cwd approval remains. Explicit ask rules still prompt in bypass, and deny rules still refuse. A session answer covers the exact launch scope or owned terminal, including its canonical cwd and sandbox. To put a directory in the regular Bash permission flow, use trusted `permissions.additionalDirectories`. Plan and deny rules still refuse execution, and `cosmew exec` without a TTY refuses any request that needs a prompt. External cwd approval allows the runtime to start there while the configured OS sandbox write roots still apply.

## User MCP (ADR 0068, no contract bump)

`cosmew mcp` reads only the user file `<state>/mcp.json` (`mcpServers` stdio or HTTP). Project `.cosmew/mcp.json` and `.mcp.json` are not started. Each remote tool is `mcp__server__tool` and goes through ToolDispatcher (`mcp.call`): `default` and `acceptEdits` ask, `plan` and a read-only agent deny without a prompt, an exact tool name may be saved as Always. Results are untrusted, bounded and redacted. Stdio servers from that user file run unsandboxed. OAuth, project launch, `tool_search` and `mcp_resource` are not in this slice. See [ADR 0068](../adr/0068-user-mcp-connect.md).

## Captured tool evidence (contract 1.37)

[ADR 0063](../adr/0063-retrievable-tool-evidence-and-context-continuation.md). `ToolOutputArchive` is an injected persistence port; `OutputArchiveScope` binds the canonical workspace and conversation ID. `ArchivedToolOutput` contains a source descriptor, redacted capture, permission-context digest and truncation flag. The SQLite auxiliary cache does not change conversation schema version 8.

When configured, `tool_output({output_id, offset?, limit?, query?})` pages or searches historical captured output. `query` is literal; offset counts Unicode code points in the currently redacted view; `limit` bounds page text in UTF-8 bytes (1–10000). The metadata reports coverage, `next_offset`, source truncation and search outcome. Too small a byte limit to fit the next code point returns `OUTPUT_PAGE_TOO_SMALL`. Missing/expired/evicted/cross-session handles return `OUTPUT_UNAVAILABLE`. Cache bounds: 1 MiB per artifact, 8 MiB per session, 1024 global entries and seven-day retention.

Retrieval is a dispatcher operation with audit, explicit `Tool(tool_output)` policy and current source Read checks. Effective policy/session/workspace changes or grant revocation invalidate access. No source command or web request runs again. Handles do not restore grants after host restart; reread the source under current permissions when needed. Archive contents are untrusted evidence, never new instructions. Persistence stores redacted producer output before the generic result clip; it cannot recover bytes already omitted by a producer/process runtime. Optional cache write failure leaves the original result usable and reports archive unavailability rather than replaying the operation.

### Read column continuation (contract 1.101)

For a clipped plain-text line, call `read` with its positive `offset` and `column: 1`,
then follow the reported column cursor. Each page contains at most 2,000 UTF-16 code
units of the redacted line and preserves Unicode characters at page boundaries.
With a live session and streaming redactor, forward and column reads of larger files can return a Read cursor.
Continue using `read({path, cursor})` and use the returned cursor even if the
response contains no text. Each call has a read budget. A forward cursor completes any
remaining visible text of a wide row before it advances to later rows. Cursor expiry
and invalidation return `READ_CURSOR_UNAVAILABLE`. Start a fresh read at the desired
line or column in that case. Cursor pages re-authorize the file on each call and do not
establish edit freshness.
[ADR 0160](../adr/0160-read-column-continuation.md)

### Guarded worktree integration (contract 1.49, ADR 0097)

`apply_patch` accepts optional `expected_files`, an object mapping every canonical
target path to its lowercase SHA-256 UTF-8 preimage hash, or `null` when absent.
Optional `expected_modes` uses the same complete target key set with integer
permission bits (0..511), or null when absent; it requires `expected_files`.
The key set must exactly cover all source/destination paths. Verification refuses
mismatched hashes with `PATCH_CONFLICT` before approval or writes; ordinary patch
verification can also reject first. Snapshot revalidation after approval remains
mandatory. Omitting the field preserves existing behavior. This is a conflict
guard, never authorization. Worktree completion notes include bounded guarded
patch JSON for review; parent integration goes through ordinary ToolDispatcher
approval. Uncommitted edits cannot be integrated by merging the branch alone.
Changed worktrees remain until the user/parent verifies and explicitly removes
them. Contextual hunks retain whole-file hash guards. Same-mode tracked executable
updates preserve their exact parent mode, including restrictive 0700 scripts.
Non-executable 0600/0640/0644/0660/0664 text is supported; new-file creation
uses `0644 & ~process.umask()`. Handoffs describe mode normalization and refuse
a source more restrictive than the parent creation mode. Binary/actual-mode/symlink/encoding/oversized changes require manual review.
If redaction changes a handoff or decoded patch, the entire machine patch is
suppressed for manual review; a redacted replacement is never offered.
See [ADR 0097](../adr/0097-worktree-review-handoff.md).

## MCP manager (contract 1.54, ADR0102)

Human CLI/TUI management uses SDK host ports; no model install/login tool is registered. File settings mutation is user-scoped, locked and compare-and-swap. Model tools continue through ToolDispatcher. Exposed MCP registrations include an opaque connection identity generation in handler/approval keys, invalidating stale routes when the same display name/schema points to a new endpoint. Login/logout/credentials and configuration changes revoke session grants and pending approvals. Tool annotations never grant permission; plan/read-only still deny MCP calls.

Contract 1.79 adds user-scoped MCP import and vault-backed env/header values. The host resolves references before opening stdio or HTTP and registers their values with the redactor. Import discovery and preview do not start a transport. [ADR 0139](../adr/0139-mcp-easy-setup-import-and-secure-env.md)

## Tự động format (1.81)

`edit`, `multiedit`, `write` và `apply_patch` có thể format nội dung qua stdin/stdout trước khi duyệt diff. Quyền `process.execute` áp dụng riêng cho formatter. Với sandbox bật, filter chạy chỉ đọc và offline. Receipt có thể có trường `format` với thông báo ngắn. Entry đã đổi qua formatter dùng `additions` và `deletions` thay cho diff trong receipt. Các hash, mode và checkpoint phản ánh nội dung cuối cùng. `autoFormat` trong settings người dùng mặc định true. Cấu hình `[formatter]` của người dùng có thể tắt hoặc thay preset. [ADR 0143](../adr/0143-auto-format-edited-files.md).

## Host verification proposals and receipts (introduced in 1.86; removed in 1.112)

Removed in contract `1.112` ([ADR 0186](../adr/0186-remove-verification-feature.md)). The host verification tools (`verification_plan`, `verify_http`, `verify_terminal`, `verify_qa`) and `ToolResult.verification` metadata have been removed from the active tool surface; historical journal rows carrying `result.verification` are stripped passively during replay. Historical design: [ADR 0147](../adr/0147-host-verification.md).
