# Quy tắc phụ thuộc kiến trúc

> Trạng thái hiện hành (2026-12-15, [ADR 0002](../adr/0002-contracts-first.md), [ADR 0194](../adr/0194-architecture-guardrails-and-release-hardening.md)): Đồ thị phụ thuộc monorepo là một **DAG nghiêm ngặt** gồm 14 workspace packages và được **kiểm tra tự động bằng `scripts/check-architecture.ts`** (gồm cả 5 quy tắc ranh giới DAG/import/phiên bản/catalog lẫn 2 hàng rào tổ chức mã nguồn nội bộ Rule 6 `file-size-budget` và Rule 7 `anti-barrel-abuse`, không còn chỉ dựa vào review thủ công). Các package placeholder 0-byte thời Phase 0 (`extensions`, `compat-opencode`, `compat-deepseek`, `testkit`, `apps/server`, `apps/desktop`) đã được gỡ bỏ; riêng `apps/web` đã được triển khai làm cổng website công khai và tài liệu song ngữ độc lập ([ADR 0172](../adr/0172-public-website-and-bilingual-docs.md)).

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

## Quy tắc tổ chức nội bộ & Guardrails tự động (Rule 6 & Rule 7)

Song song với các quy tắc liên package ở trên, mã nguồn bên trong từng package và app áp dụng kiến trúc mô-đun gọn, tường minh và được kiểm tra tự động bởi `scripts/check-architecture.ts`:

### Kiến trúc Feature/Domain-first & quy ước `main.ts` / `main.tsx` mỏng

- **Phân cấp theo miền nghiệp vụ (Feature/Domain-first):** Tổ chức thư mục con theo chức năng hoặc miền sở hữu (ví dụ `packages/tools/src/handlers/mcp/`, `apps/cli/src/web-companion/server/`, `apps/tui/src/features/<domain>/`, `apps/web/src/components/landing/<widget>/`) thay vì gom toàn bộ tệp phẳng vào các thư mục tầng kỹ thuật chung.
- **Tách rạch ròi vai trò bên trong mỗi feature/domain:**
  - `types.ts`: định nghĩa kiểu dữ liệu, props, state và giao diện cục bộ của domain.
  - Pure logic (`logic.ts`): hàm thuần xử lý dữ liệu, định dạng, lọc, máy trạng thái; riêng trong `apps/tui`, `logic.ts` phải giữ **0 UI framework imports** (không import `solid-js`, `@opentui/*` hay runtime terminal) để dễ kiểm thử đơn vị và tách biệt hoàn toàn khỏi lớp hiển thị.
  - State & hooks (`use-*.ts`): hook reactive, controller quản lý trạng thái, vòng đời và side effects.
  - Services / operations: tách riêng thao tác IO, gọi client, hành động đột biến hoặc adapter (`*-actions.ts`, `*-ops.ts`, `*-store.ts`, `client.ts`…).
  - Trình bày giao diện (`views/`): các component hiển thị nhỏ, chỉ nhận dữ liệu và callback từ lớp điều phối.
- **Quy ước `main.ts` / `main.tsx` mỏng:** Điểm điều phối chính của mỗi feature/domain đặt tên là `main.ts` (miền logic/runtime/CLI/package) hoặc `main.tsx` (feature UI trong `apps/tui` và `apps/web`). File `main.*` chỉ nối hook/state/logic với `views/` hoặc lắp ghép thành phần con, không ôm trực tiếp logic nghiệp vụ cồng kềnh.

### Rule 6 — `file-size-budget`

Kiểm soát kích thước file mã nguồn sản phẩm nhằm ngăn hình thành "god files" khó bảo trì và khó review:

- **Vùng mục tiêu:** **200–350 dòng** cho mỗi file production thông thường.
- **Ngưỡng mềm (`softLimit = 350` dòng):** File vượt quá 350 dòng sẽ phát sinh cảnh báo **`warnings`** (không chặn cứng, đóng vai trò tín hiệu nên tách module sớm).
- **Trần cứng (`hardLimit = 450` dòng):** File vượt quá 450 dòng sẽ phát sinh lỗi chặn CI **`violations`**, trừ khi được đăng ký ngoại lệ hợp lệ.
- **Ngoại lệ có kiểm soát ([`docs/architecture/file-size-allowlist.json`](file-size-allowlist.json)):** Mọi file vượt trần cứng bắt buộc phải khai báo tường minh trong `docs/architecture/file-size-allowlist.json` kèm lý do, giới hạn `maxLines` và phân loại theo đúng **6 category**:
  1. `generated-data` — mã hoặc dữ liệu sinh tự động từ script/upstream (ví dụ danh mục provider, bảng token/theme).
  2. `static-catalog` — bảng tra cứu, catalog hoặc metadata tĩnh có cấu trúc lớn.
  3. `facade-contract` — facade public contract hoặc lớp định nghĩa/export giao diện cần giữ tập trung để bảo toàn tính nhất quán API.
  4. `state-machine` — bộ điều phối chuyển trạng thái chặt chẽ mà việc cắt vụn làm phân tán bất biến chuyển tiếp.
  5. `os-ffi-abi` — lớp liên kết FFI/ABI đặc thù hệ điều hành (ví dụ Win32 file ABI, Windows ConPTY, sandbox profile).
  6. `legacy-ratchet` — file kế thừa chưa tách xong, khóa trần theo cơ chế ratchet (chỉ giảm dần qua từng đợt refactor, cấm phình thêm).
- **Kiểm định phụ trợ:**
  - **`generatedHeader`:** Các mục `generated-data` phải có header đánh dấu file sinh tự động hợp lệ ở đầu file để đảm bảo không gắn nhãn sai cho mã viết tay.
  - **`stale-entry detection`:** `scripts/check-architecture.ts` tự động phát hiện và báo lỗi đối với entry lỗi thời trong `docs/architecture/file-size-allowlist.json` (file đã bị xóa, đổi đường dẫn hoặc đã rút gọn xuống dưới ngưỡng `hardLimit = 450`), tránh tích tụ ngoại lệ rác.

### Rule 7 — `anti-barrel-abuse`

Giữ đồ thị import tường minh, tránh rò rỉ phụ thuộc vòng ngầm và giữ tốc độ typecheck/bundling ổn định:

- **Cấm tuyệt đối `export * from ...`:** Không dùng wildcard re-export ở bất kỳ file mã nguồn sản phẩm nào.
- **Cấm subfolder pure-barrel `index.ts` / `index.tsx`:** Không tạo file `index.ts` hoặc `index.tsx` bên trong thư mục con chỉ để gom và re-export lại các file lân cận; các consumer nội bộ phải import trực tiếp từ module đích hoặc từ file điều phối `main.ts` / `main.tsx` của domain.
- **Chỉ giữ duy nhất root `src/index.ts`:** Ở gốc mỗi package/app (`packages/<pkg>/src/index.ts`, `apps/<app>/src/index.ts`), chỉ dùng **explicit named exports** làm ranh giới public API duy nhất.
- **Cảnh báo root `src/index.ts` ôm business logic (>100 dòng):** `scripts/check-architecture.ts` phát cảnh báo nếu root `src/index.ts` chứa trên 100 dòng logic nghiệp vụ thay vì chỉ làm bề mặt export tường minh — **ngoại trừ `apps/cli/src/index.ts`**, vốn là binary entrypoint mỏng thực hiện rẽ nhánh fast-path (`__backend`, `--version`, `--help`, `update`, `exec`, TUI) trước khi tải phần còn lại của CLI.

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
