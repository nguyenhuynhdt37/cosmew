# Quy tắc phụ thuộc kiến trúc

> Trạng thái hiện hành (2026-12-09, [ADR 0002](../adr/0002-contracts-first.md), [ADR 0194](../adr/0194-architecture-guardrails-and-release-hardening.md)): Đồ thị phụ thuộc monorepo là một **DAG nghiêm ngặt** gồm 14 workspace packages và được **kiểm tra tự động bằng `scripts/check-architecture.ts`** (không còn chỉ dựa vào review thủ công). Các package placeholder 0-byte thời Phase 0 (`extensions`, `compat-opencode`, `compat-deepseek`, `testkit`, `apps/server`, `apps/desktop`) đã được gỡ bỏ; riêng `apps/web` đã được triển khai làm cổng website công khai và tài liệu song ngữ độc lập ([ADR 0172](../adr/0172-public-website-and-bilingual-docs.md)).

## Đồ thị DAG được phép (14 workspace packages)

Mọi runtime package được phép phụ thuộc `@cosmew/contracts`. Riêng `@cosmew/contracts` **không phụ thuộc bất kỳ package Cosmew nào**, không xuất kiểu của SDK/provider hay Bun, và có **ngoại lệ external runtime dependency duy nhất là `zod`** để thực thi runtime schema validation thuần JS/TS.

```text
                       ┌──────────────────────┐
                       │  @cosmew/contracts   │  (external exception: zod only)
                       └──────────┬───────────┘
         ┌────────┬────────┬──────┴──────┬────────┬────────┬────────┐
         ▼        ▼        ▼             ▼        ▼        ▼        ▼
       core    models  workspace     security persistence sdk    agents    mcp
                           │             │
                           ▼             │
                       code-intel        │
                           │             │
                           └──────┬──────┘
                                  ▼
                                tools               apps/tui (depends on sdk + contracts)
                                  │                        │
                                  └───────────┬────────────┘
                                              ▼
                                          apps/cli  (duy nhất composition root)

                       ┌──────────────────────┐
                       │       apps/web       │  (static Astro/Starlight portal độc lập;
                       └──────────────────────┘   0 Cosmew imports, không bị ai import)
```

| Workspace package | Cosmew dependencies được phép ngoài `@cosmew/contracts` | Vai trò & ranh giới sở hữu |
| --- | --- | --- |
| `packages/contracts` (`@cosmew/contracts`) | Không | Kiểu dữ liệu, schema Zod (ngoại lệ external duy nhất: `zod`), hằng số hợp đồng (`CONTRACT_VERSION`) và giao diện ports; không xuất foreign SDK types |
| `packages/core` (`@cosmew/core`) | Không | Vòng lặp agent, compaction, continuation ledger, context builder, goal runner; gọi mọi phần phụ thuộc qua injected ports |
| `packages/models` (`@cosmew/models`) | Không | Chuyển đổi provider wire format, catalog, pricing, OAuth/SigV4/ADC transport; không giữ vòng lặp hay quyền thực thi |
| `packages/workspace` (`@cosmew/workspace`) | Không | Chuẩn hóa đường dẫn, ranh giới ghi an toàn (`SecureFiles` / UTF-16 BOM), snapshot, worktree, vòng đời cài đặt plugin nguyên tử |
| `packages/security` (`@cosmew/security`) | Không | Đánh giá rule (`deny > ask > allow > mode`), trust settings, `SessionGrants`, `Redactor`, OS keyring vault; không gọi trực tiếp executor |
| `packages/persistence` (`@cosmew/persistence`) | Không | Sở hữu duy nhất mọi giao dịch ghi SQLite (`user_version = 17`), journal recovery, checkpoints, `tool_audit`, `FileMemories` |
| `packages/sdk` (`@cosmew/sdk`) | Không | Giao diện `CosmewClient`, domain projections và giao thức IPC tách tiến trình (`REMOTE_IPC_PROTOCOL_VERSION = 6`); không nhúng core |
| `packages/agents` (`@cosmew/agents`) | Không | Profile, bộ lập lịch ngân sách và `SubagentManager`; chạy tác nhân con qua port `runChildTurn` do `apps/cli` cấp, không import `core`/`tools`/`security` ([ADR 0058](../adr/0058-synchronous-subagents.md)) |
| `packages/mcp` (`@cosmew/mcp`) | Không | MCP client (stdio process-group, Streamable HTTP/SSE), OAuth/PKCE, sampling/elicitation helpers và web-search adapter; policy/redaction được inject từ composition root |
| `packages/code-intel` (`@cosmew/code-intel`) | `@cosmew/workspace` | Client LSP, Static Repo Map (`.gitignore` nội tiến trình) và Symbol Outline đa ngôn ngữ; chỉ đọc, không tự ghi mã nguồn |
| `packages/tools` (`@cosmew/tools`) | `@cosmew/workspace`, `@cosmew/security`, `@cosmew/code-intel` | `ToolDispatcher` duy nhất (validate → normalize → hooks → policy → approval → revalidate → audit → execute → redact), sandbox Seatbelt/bwrap, `HookExecutor` |
| `apps/tui` (`@cosmew/tui`) | `@cosmew/sdk` | Giao diện SolidJS + OpenTUI (Fullscreen & Inline, 5 Studios); chỉ giao tiếp qua command/event protocol, không tự cấp quyền hay khởi tạo vòng lặp agent |
| `apps/cli` (`@cosmew/cli`) | Toàn bộ runtime `@cosmew/*` + `@cosmew/tui` | **Composition root duy nhất**: nối `Application`, `cosmew exec`, `cosmew web` (Local Web Companion), `cosmew acp`, `backend-daemon`, plugin/MCP/hooks managers |
| `apps/web` (`@cosmew/web`) | **Không** (kể cả `@cosmew/contracts`) | Website công khai và tài liệu song ngữ tĩnh (Astro + Starlight + React islands, [ADR 0172](../adr/0172-public-website-and-bilingual-docs.md)); cô lập hoàn toàn, không import và không bị import bởi bất kỳ package/app nào |

## Bất biến bắt buộc & thực thi tự động (`scripts/check-architecture.ts`)

Các quy tắc sau là **bắt buộc** và được kiểm định tự động bởi `scripts/check-architecture.ts` (tích hợp trong quy trình kiểm tra chất lượng CI):

1. **0 circular dependencies:** Cấm mọi chu trình phụ thuộc ở cả cấp workspace package (`package.json`) lẫn đồ thị import giữa các module trong mã nguồn production (kể cả `import type` cycles giữa packages).
2. **0 cross-package `src/` deep-imports trong production:** Mã nguồn trong `packages/*/src/**` và `apps/*/src/**` tuyệt đối không được import đường dẫn tương đối hay nội bộ trỏ thẳng vào `src/` của package khác (ví dụ `../../core/src/...` hoặc `@cosmew/core/src/...`). Mọi truy cập liên package phải đi qua public entrypoint `index.ts` (`@cosmew/<name>`) hoặc subpath đã được công bố qua ADR.
3. **0 imports từ `apps/` hoặc `packages/` sang `tests/`:** Không có file mã nguồn sản phẩm nào được phép import fixture, helper hay mock từ thư mục `tests/`.
4. **Tuân thủ biên giới package & danh mục dependency:**
   - Mọi edge `@cosmew/*` giữa các package phải thuộc đúng bảng DAG ở trên (ví dụ `tools` chỉ đọc từ `code-intel`, `code-intel` không biết `tools`; `mcp` không import `tools`; `agents` không import `core`; `security` không import `persistence`; `apps/web` hoàn toàn độc lập).
   - `@cosmew/contracts` chỉ được phép giữ ngoại lệ external dependency duy nhất là `zod`.
   - Mọi external runtime dependency khai báo trong `dependencies` của tất cả `packages/*/package.json` và `apps/*/package.json` phải được ghi danh đầy đủ (tên, phiên bản, license) trong [docs/delivery/dependency-catalog.md](../delivery/dependency-catalog.md).
5. **Quy trình thay đổi kiến trúc:** Mọi dependency edge mới giữa các package, thay đổi public contract/version, thay đổi ranh giới tiến trình hoặc mô hình bảo mật đều bắt buộc phải có ADR đi kèm và cập nhật bảng này cùng `scripts/check-architecture.ts`.

## Bất biến quyền thực thi (Permission Invariant)

Mọi đường thực thi công cụ — bao gồm 23 built-in tools, plugin hooks, MCP tools/resources/sampling/elicitation, subagents, `cosmew exec`, `cosmew web` và `cosmew acp` — bắt buộc phải đi qua một chuỗi duy nhất tại `ToolDispatcher`:

```text
validate → normalize target → PreToolUse hook → evaluate policy → persist intent / approval evidence → revalidate lease & target → execute → redact & record outcome
```

- Kiểm tra trước hộp thoại xác nhận là chưa đủ nếu đích ghi/symlink hoặc policy thay đổi sau đó; revalidation ngay trước thực thi là bắt buộc ([ADR 0192](../adr/0192-security-hardening-and-trust-invariants.md)).
- Không tồn tại đường gọi vòng xuống filesystem, shell, mạng hay dịch vụ MCP vượt qua `ToolDispatcher`.

## Ghi chú lịch sử các ranh giới Port nền tảng

- **Project Context Loader ([ADR 0019](../adr/0019-project-context-loader.md)):** Không thêm package edge mới; `workspace` nhận port đọc có ủy quyền từ `contracts`, `tools` hiện thực hóa qua `workspace` + `security`, `core` chỉ thấy `ProjectContextPort`, còn `apps/cli` lắp ghép toàn bộ.
- **Command Runtime ([ADR 0022](../adr/0022-sandboxed-exec-command-foundation.md), [ADR 0061](../adr/0061-claude-code-permissions-and-sandbox.md)):** `contracts` sở hữu kiểu `CommandRuntime`, `tools` sở hữu executor/sandbox gốc (macOS Seatbelt & Linux `bwrap`), `security` quyết định `process.execute`, `apps/cli` lắp ghép và UI chỉ tiêu thụ sự kiện.
