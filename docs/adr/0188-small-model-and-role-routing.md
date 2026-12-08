# ADR 0188: Per-Role & `small_model` Routing qua `[model_routing]` cấp người dùng

- **Trạng thái:** Accepted
- **Ngày:** 2026-12-08
- **Phiên bản Contract:** Giữ nguyên `1.112` (không thay đổi public contract schema hay tool descriptor; 0 dependency mới, 0 package DAG edge mới)
- **Liên quan:** [ADR 0046](0046-custom-host-providers.md), [ADR 0054](0054-model-compaction.md), [ADR 0058](0058-subagents-and-orchestration.md), [ADR 0061](0061-claude-code-permissions-and-sandbox.md), [ADR 0183](0183-invariant-compaction-cache-affinity-and-viewport-craft.md)

## Bối cảnh & Tham chiếu thực chứng

Trong các phiên làm việc dài với mô hình chủ lực (ví dụ mô hình suy luận lớn / chi phí cao), một phần đáng kể lượt gọi lại thuộc về các tác vụ phụ trợ hoặc chỉ đọc không đòi hỏi mô hình đắt nhất:
1. Sinh tiêu đề ngắn cho phiên (`generateSessionTitle`).
2. Viết tóm tắt bàn giao ngữ cảnh khi nén hội thoại (`/compact` và auto-compaction).
3. Chạy các subagent chỉ đọc có ngân sách giới hạn (`explore`, `plan`).

Hai hệ thống tham chiếu trong ngành đã chứng minh mô hình phân tuyến theo vai trò hiệu quả:
- **OpenCode** (`opencode.json`: `small_model` cho tiêu đề phiên / nén tóm tắt và `agent.<role>.model` cho từng tác nhân — tham khảo kiến trúc cấu hình OpenCode, ngày rà soát 2026-12-08; chi tiết revision upstream: Needs verification).
- **Codex CLI** (`~/.codex/config.toml`: bảng `[agents.<role>].model` và `[agents].default_model` cấp người dùng — đã đối chiếu trong triển khai `[agents]` của Cosmew tại `packages/models/src/host-config.ts` và `packages/agents/src/budgets.ts`, ngày rà soát 2026-12-08).

Cosmew đã có sẵn `[agents]` / `[agents.<role>].model` trong `~/.cosmew/config.toml`, nhưng chưa có khoá định tuyến nhẹ dùng chung (`small_model`) và khoá định tuyến riêng cho `title` và `compact`.

## Quyết định thiết kế

### 1. Bảng `[model_routing]` trong `~/.cosmew/config.toml` (chỉ cấp người dùng)
Bổ sung `HostModelRoutingConfig` và hàm phân tích thuần `loadHostModelRouting(parsed)` trong `packages/models/src/host-config.ts` (re-export qua `@cosmew/models`):

```toml
[model_routing]
small_model = "gpt-5-mini"               # Hoặc "provider:model-id" / "account:model-id"
compact = "anthropic/claude-haiku-4.5"   # Tuỳ chọn: ghi đè riêng cho nén ngữ cảnh
title = "gpt-5-nano"                     # Tuỳ chọn: ghi đè riêng cho sinh tiêu đề phiên
```

- Mọi giá trị được kiểm tra bằng `modelIdSchema` (đồng nhất với `agents.default_model` và `[agents.<role>].model`).
- Khoá lạ hoặc giá trị sai kiểu sinh `HostConfigDiagnostic` rõ ràng và bị bỏ qua mà không làm lỗi quá trình tải cấu hình.
- `HostConfigStore.load()` (`apps/cli/src/bootstrap/host-config.ts`) gộp `modelRouting` và diagnostics vào `LoadedHostConfig`.
- **Ranh giới tin cậy (Security Invariant):** Chỉ đọc từ `<stateDirectory>/config.toml` (tệp thường thuộc sở hữu người dùng, không phải symlink, không ghi được bởi group/other). Cấu hình đặt trong repository (`.cosmew/config.toml` hoặc `config.toml`) không bao giờ được đọc để tránh kho mã không tin cậy chuyển hướng prompt sang endpoint/model khác.

### 2. Thứ tự ưu tiên và cơ chế fallback an toàn tại 3 điểm sử dụng

#### A. Session Title Generation (`apps/cli/src/bootstrap/ephemeral-tasks.ts`)
- **Thứ tự ưu tiên:** `model_routing.title` → `model_routing.small_model` → model chính của phiên.
- Phân giải tham chiếu bằng `resolveSubagentModel(ref, session.selection.accountId)` (chỉ chấp nhận tài khoản đang đăng nhập có model trong catalog).
- Nếu không cấu hình, không tìm thấy model hợp lệ, hoặc lần gọi bằng model được định tuyến phát sinh lỗi (không phải huỷ `AbortError` / `CANCELLED` từ người dùng) hay trả chuỗi rỗng/khoảng trắng → **tự động fallback êm về model chính của phiên**.

#### B. Compaction Summary (`packages/core/` + `apps/cli/src/bootstrap/startup.ts`)
- **Thứ tự ưu tiên:** `model_routing.compact` → `model_routing.small_model` → model chính của phiên.
- Bổ sung tuỳ chọn không bắt buộc `resolveCompactionModel?: () => CompactionModelTarget | undefined` vào `ConversationOptions` (`packages/core/src/agent/turn-types.ts`) và helper `resolveDistinctCompactionTarget` / `summarizeWithCompactionRouting` (`packages/core/src/context/model-compaction.ts`), nối vào cả manual `/compact` (`packages/core/src/agent/compact.ts`) và auto-compaction (`packages/core/src/agent/turn-projector.ts`).
- **Bảo toàn KV-cache prefix stability:**
  - Khi chưa cấu hình `[model_routing]`, hoặc khi model định tuyến trùng với model chính của phiên, luồng nén giữ nguyên 100% hành vi hiện hữu (bao gồm phát lại `useCachedPrefix = true`, `cacheKey`, `tools`, `toolChoice: 'none'` và `reasoningEffort`).
  - Khi model nén là một model khác, yêu cầu tóm tắt **không** tái sử dụng `cachePrefix`, `cacheKey`, `tools`, `toolChoice` hay `reasoningEffort` của model chính (tránh sai lệch cache key và lỗi effort không tương thích), đồng thời dùng `contextLimit`/`outputLimit` của chính model nén và quy đúng `UsageSource` (`accountId`, `providerId`, `modelId`).
- **Fallback chống gián đoạn:** Mọi lỗi khác huỷ từ người dùng (`AbortError` / `CANCELLED` / `signal.aborted`) trên model nén phụ đều lập tức fallback sang model chính của phiên (với đầy đủ `cachePrefix` và ngữ cảnh của model chính) trước khi mới xét đến extractive fallback.

#### C. Subagents chỉ đọc (`explore` / `plan`) (`apps/cli/src/bootstrap/subagent-runtime.ts`)
- **Thứ tự ưu tiên 5 bậc:**
  1. `model` truyền tường minh trong lời gọi tool `agent` (`requestedModel`).
  2. `[agents.<role>].model` tường minh trong `~/.cosmew/config.toml` (bao gồm alias `[agents.explorer].model`).
  3. `model_routing.small_model` — **chỉ áp dụng cho 2 vai trò built-in chỉ đọc `explore` và `plan`**. Các vai trò có quyền sửa mã (`worker`, `general`) không bao giờ bị ép xuống `small_model`.
  4. `[agents].default_model`.
  5. Model hiện tại của phiên cha (parent session).
- Nếu `small_model` không phân giải được trên các tài khoản đang đăng nhập hoặc model không hỗ trợ tool calling (`capabilities.tools === 'unsupported'`), cấu hình fallback êm xuống bậc 4/5 thay vì làm lỗi khởi tạo subagent.

## Xác minh
- Bộ contract test mới tại `tests/contracts/role-model-routing.test.ts` kiểm chứng đầy đủ:
  - Phân tích/validate `[model_routing]`, chẩn đoán khoá lạ/kiểu sai, và cô lập tuyệt đối khỏi cấu hình đặt trong repository.
  - Precedence & fallback của `generateSessionTitle` (missing model, HTTP 500, trả rỗng, abort).
  - Precedence, fallback về model chính, không rò rỉ `cachePrefix`/`reasoningEffort` sang model khác, và bảo toàn 100% KV-cache prefix khi chưa cấu hình cho cả manual `/compact` và auto-compaction.
  - Precedence 5 bậc cho subagent (`explore`/`plan` dùng `small_model`, `worker`/`general` giữ model mạnh, fallback khi `small_model` thiếu hoặc không hỗ trợ tool).
- Chạy đối chiếu `bun run typecheck`, `bun run lint`, `tests/contracts/prefix-cache-stability.test.ts`, `tests/contracts/token-overhead-budget.test.ts`, `tests/contracts/model-compaction.test.ts`, `tests/contracts/subagents.test.ts`, và `tests/contracts/host-config.test.ts`.
