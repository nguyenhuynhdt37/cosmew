# ADR 0187: Static Repo Map & Zero-Subprocess Symbol Outline trong `@cosmew/code-intel`

- **Trạng thái:** Accepted
- **Ngày:** 2026-12-08
- **Phiên bản Contract:** Giữ nguyên `1.112` (mở rộng cộng thêm `repoMap` trong enum `lsp.operation`, giữ nguyên 23 built-in tools và toàn bộ byte budget)
- **Liên quan:** [ADR 0043](0043-sandboxed-code-intelligence.md), [ADR 0061](0061-claude-code-permissions-and-sandbox.md), [ADR 0092](0092-outside-workspace-approval.md), [ADR 0170](0170-token-optimization-and-over-optimization-audit.md), [ADR 0183](0183-invariant-compaction-cache-affinity-and-viewport-craft.md)

## Bối cảnh & Bằng chứng thực chứng

Trong benchmark dài *AstryxSocial-48* ([ADR 0183](0183-invariant-compaction-cache-affinity-and-viewport-craft.md)) và lượt đo baseline online trên 5 tác vụ đa-file ngày 2026-12-08 (`rename-label-module`, `typed-job-across-files`, `web-multi-bug-diagnostic`, `explain-config-precedence`, `http-items`), dữ liệu `observedRetrievalCalls` cho thấy:

- Agent gọi **`lsp: 0` lần trên 5/5 tác vụ** và phải dựa hoàn toàn vào chuỗi `read` / `grep` / `exec_command` lặp lại.
- Ba nguyên nhân gốc trong kiến trúc `lsp` hiện hữu:
  1. `lsp` chỉ chấp nhận `file.kind === 'file'` — không có thao tác tóm lược bản đồ biểu tượng ở cấp thư mục/repository (`repoMap`).
  2. Khi môi trường chưa cài language server tương ứng hoặc host không có command sandbox (Windows, Linux chưa cài bubblewrap, hoặc dự án tạm), `lsp` trả về `LSP_UNAVAILABLE` ngay cả cho các thao tác chỉ cần cấu trúc khai báo (`documentSymbol`, `workspaceSymbol`).
  3. Thêm một tool tách biệt mới sẽ làm tăng wire schema overhead trên mọi lượt gọi model và vượt trần 23 built-in tools trong `tests/contracts/token-overhead-budget.test.ts`.

## Quyết định thiết kế

### 1. Bộ phân tích tĩnh zero-subprocess trong `@cosmew/code-intel`
Bổ sung hai module thuần TypeScript (0 dependency mới, không thêm package DAG edge, giữ đúng `code-intel -> workspace, contracts`):

- **`packages/code-intel/src/outline.ts`:** Trình trích xuất symbol tuyến tính `O(n)` (bỏ qua comment, block comment, string/docstring, theo dõi độ sâu ngoặc/indent, chống ReDoS tuyệt đối) cho 5 nhóm ngôn ngữ phổ biến:
  - TypeScript / JavaScript / TSX / JSX (`function`, `class` + methods, `interface`, `type`, `enum`, `namespace`, exported `const`/`let` & arrow functions)
  - Python (`class`, `def`, `async def`, nested methods, top-level constants)
  - Go (`func`, receiver methods, `struct`, `interface`, `type`, exported `const`/`var`)
  - Rust (`fn`, `struct`, `enum`, `trait`, `type`, `mod`, `const`, `impl` methods)
  - C-like (`class`, `interface`, `struct`, `enum`, methods/functions cho Java/C#/C++/Kotlin/Swift)
- **`packages/code-intel/src/repo-map.ts`:**
  - `buildRepoMap`: duyệt đệ quy thư mục nguồn trong `WorkspaceRoot` (bỏ qua `VENDORED_DIRECTORIES`, `.git`, `.cosmew`, `.claude`, build/cache dirs và file nhị phân), **sắp xếp đường dẫn theo thứ tự từ điển ASCII xác định (deterministic cho KV-cache)**, kiểm duyệt từng file qua callback `canRead(file)` do `ToolDispatcher` cung cấp, và áp trần cứng `REPO_MAP_LIMITS` (`maxFiles: 120`, `maxFileBytes: 512 KiB`, `maxTotalBytes: 8 MiB`, `maxChars: 12_000`, `maxSymbolsPerFile: 24`).
  - `searchStaticWorkspaceSymbols`: tìm kiếm biểu tượng tĩnh theo `query` trên thư mục hoặc workspace, xuất đúng định dạng `path:line:column  Kind Name  signature` của `lsp workspaceSymbol`.

### 2. Tích hợp vào tool `lsp` sẵn có (0 tool bloat)
- Mở rộng `LSP_OPERATIONS` thêm `'repoMap'` (giữ nguyên số built-in tools = 23 và wire byte budget trong `token-overhead-budget.test.ts`).
- `lspHandler` luôn khả dụng cho 3 phép phân tích tĩnh (`repoMap`, `documentSymbol`, `workspaceSymbol`) khi `options.codeIntel` được cấu hình — kể cả khi language server chưa được cài đặt hoặc host không có native sandbox:
  - `repoMap`: nhận `path` là thư mục hoặc file, tuỳ chọn `query`, trả về bản đồ biểu tượng cô đọng kèm số dòng 1-based.
  - `documentSymbol`: ưu tiên LSP khi sẵn sàng; tự động fallback sang `extractFileOutline` khi server không sẵn sàng, chưa cài, hoặc lỗi/timeout (gắn nhãn nguồn tĩnh rõ ràng).
  - `workspaceSymbol`: nhận cả thư mục lẫn file; ưu tiên LSP khi `path` là file và server sẵn sàng, tự động dùng `searchStaticWorkspaceSymbols` khi `path` là thư mục hoặc server không sẵn sàng.
- 6 phép semantic vị trí (`goToDefinition`, `findReferences`, `hover`, `goToImplementation`, `prepareCallHierarchy`, `incomingCalls`, `outgoingCalls`) và `lsp_rename` giữ nguyên 100% yêu cầu language server và hành vi `LSP_UNAVAILABLE`.

### 3. Bất biến bảo mật được bảo toàn tuyệt đối
- **Thống nhất `Tool(lsp)` policy cho cả `read` và `search`:** Mở rộng `ToolOrchestrator` và `searchPolicyHandler` để mọi lệnh `lsp` trên thư mục (`kind: 'search'`) đều đi qua `authorizeLspRule` và `lspRule.revalidate()` trước, trong và sau khi thực thi — `deny: ['Tool(lsp)']` và `ask: ['Tool(lsp)']` không thể bị bỏ qua.
- **Kiểm duyệt từng file (per-file read policy):** `buildRepoMap` và `searchStaticWorkspaceSymbols` chỉ đọc những file có `readTargetDecision(options, file).effect === 'allow'`; mọi file bị `Read(...)` deny, file bí mật (`.env`, `*.pem`, `*.key`), `.git`, state Cosmew, và symlink thoát workspace đều bị loại bỏ hoàn toàn trước khi mở đọc.
- **Đường dẫn ngoài workspace:** Tuân thủ đầy đủ cơ chế hỏi quyền `outside-working-directories` của `ToolDispatcher` ([ADR 0092](0092-outside-workspace-approval.md)).
- **Chế độ `plan` và subagent chỉ đọc:** Toàn bộ phép tĩnh đều chỉ đọc, không chạy tiến trình con, an toàn tuyệt đối trong `plan` mode và subagent `explore`/`plan`.
- **Ổn định KV-cache:** Đầu ra sắp xếp xác định 100%, không chứa timestamp hay thứ tự filesystem ngẫu nhiên; câu hướng dẫn trong `explorationGuidance` vẫn hoàn toàn tĩnh theo tập tool được cấp và nằm gọn dưới trần byte.

## Xác minh
- Contract & security tests mới tại `tests/contracts/code-intel-outline.test.ts` phủ đa ngôn ngữ, edge cases comment/string/ReDoS, per-file deny/secret/symlink isolation, `Tool(lsp)` deny/ask revalidation trên thư mục, outside-workspace approval, `AbortSignal`, và KV-cache determinism.
- Kiểm chứng lại `tests/contracts/token-overhead-budget.test.ts`, `tests/contracts/prefix-cache-stability.test.ts`, `tests/contracts/token-optimization-review.test.ts`, `tests/end-to-end/lsp.test.ts`, `tests/security/permission-modes.test.ts`, và đối chứng benchmark online trên cùng 5 tác vụ đa-file.
