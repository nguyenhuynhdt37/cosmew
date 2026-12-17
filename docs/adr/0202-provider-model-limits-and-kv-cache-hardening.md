# ADR 0202 — Khai báo Giới hạn Mô hình theo Provider (`Provider.limits`), Bảo vệ KV-Cache & Tương thích Responses Gateway

## Trạng thái

Ngày 2026-12-17 — Đã chấp nhận (`CONTRACT_VERSION = '1.118'`, `REMOTE_IPC_PROTOCOL_VERSION = 6`, SQLite `user_version = 17`; hợp đồng `Provider.limits`, bộ phân tích/ghi TOML, bảo vệ KV-cache 3 trạng thái, vá tiền tố compaction, lớp tương thích Responses API SSE, gia cố evaluator/hook/session-title trên model reasoning, và cập nhật harness benchmark Threads đã triển khai và kiểm thử bằng fixture/contract tests; xác minh live trên các gateway bên thứ ba ngoài 9Router được ghi nhận "Needs verification").

## Bối cảnh

Phân tích nhật ký chạy thực nghiệm của benchmark Threads (`benchmarks/threads-eval`) qua 9Router trên model reasoning cửa sổ lớn (1M tokens) bộc lộ 5 điểm nghẽn trực tiếp ảnh hưởng tới chi phí token, tỷ lệ trúng KV-cache và độ tin cậy của vòng lặp tự chủ (`--goal`):

1. **Tụt cửa sổ ngữ cảnh về fallback `128k`:** Khi custom provider dùng `catalog = "manual"` hoặc gateway không trả đầy đủ trường `context_length` / `max_completion_tokens` trong `/v1/models`, Cosmew rơi về cửa sổ mặc định `128k` thay vì 1M tokens. Hệ quả trực tiếp trong benchmark là kích hoạt **2 lần compaction oan** giữa lượt chạy và kéo theo **46 lần đọc lại tệp** không cần thiết.
2. **Nhánh `legacy` pruning cắt mù ở `60k` tokens khi thiếu pricing:** Trên custom gateway không có bảng giá cache tường minh (`explicitEconomics`), `ToolOutputProjections.applyCachePrune()` trước đây rơi thẳng vào nhánh `legacy` của `planCachePrune()` và cắt bớt kết quả công cụ cũ ngay khi ngữ cảnh mới đạt ngưỡng ~60k — làm gãy tiền tố KV-cache đang nóng dù cửa sổ còn rất rộng.
3. **Lệch tiền tố compaction khi bật `readElision` và thiếu fallback cho `useCachedPrefix`:** `TurnCompactor.runAutoCompaction()` truyền `projected.raw` thay vì `projected.messages` (vốn đã áp dụng `readElision`) vào `resolveCompactionCachePrefix()`, khiến tiền tố gửi cho request tóm tắt khác byte-for-byte với request chính và mất cache hit; đồng thời chưa có cơ chế giữ nguyên `reasoningEffort` khi replay tiền tố nóng hay tự fallback về đường tóm tắt thuần nếu gateway từ chối `tools` + `toolChoice: 'none'` hoặc model bỏ qua `toolChoice: 'none'`.
4. **9Router `/v1/responses` thiếu trường bắt buộc trong SSE:** Một số custom gateway triển khai Responses API (như 9Router) phát các chunk `response.created` / `response.in_progress` thiếu `response.model` (hoặc `response.id` / `response.created_at`) và `response.output_item.done` thiếu `item.status` cho `function_call` / `custom_tool_call`. Schema kiểm tra nghiêm ngặt của `@ai-sdk/openai` lập tức báo lỗi giao thức, từng buộc harness benchmark phải ép Cosmew lùi về `wire_api = "chat"`.
5. **Bộ đánh giá `--goal` (và các gọi LLM phụ trợ) bị cắt cụt ở `512` tokens trên model reasoning:** `ProviderGoalEvaluator`, `ProviderHookPromptEvaluator` và sinh tiêu đề phiên trước đây đặt trần `maxOutputTokens` thấp (`256`–`512`) và không hạ `reasoningEffort`, khiến model reasoning tiêu sạch ngân sách cho chuỗi suy luận trước khi kịp xuất JSON verdict, gây cắt cụt, retry thừa và lỗi `PROTOCOL`.

## Quyết định

### 1. Hợp đồng `1.118` và khai báo `Provider.limits` trong `~/.cosmew/config.toml`

- Nâng `CONTRACT_VERSION` lên `'1.118'` (`packages/contracts/src/models/provider.ts`, giữ toàn bộ phiên bản lịch sử trong `HeadlessEvent['contractVersion']`; giữ nguyên `REMOTE_IPC_PROTOCOL_VERSION = 6` và SQLite `user_version = 17`).
- Thêm `packages/contracts/src/models/provider-limits.ts` định nghĩa `modelLimitsDeclarationSchema`, `ModelLimitsDeclaration`, `providerLimitsSchema`, `ProviderLimits` (`contextLimit <= 100_000_000`, `outputLimit <= 10_000_000`, bắt buộc `outputLimit < contextLimit`, tối đa 500 override theo model) và gắn `limits?: ProviderLimits` vào `providerSchema`.
- Bổ sung `packages/models/src/config/limits-parser.ts` (`parseProviderLimits`) cùng cập nhật `provider-parser.ts` và `provider-writer.ts` hỗ trợ khai báo gọn `context_limit` / `output_limit` ở cấp `[model_providers.<id>]` hoặc bảng chuẩn `[model_providers.<id>.limits]` và override theo từng model `[model_providers.<id>.limits.models.<modelId>]`. Bộ phân tích chấp nhận đồng nhất snake_case hoặc camelCase, cấm viết trộn hai quy ước, cấm khai báo trùng giữa cấp gốc và bảng `.limits`, và round-trip bảo toàn qua `renderProviderToml()`.
- `ModelCatalog.resolve()` (`packages/models/src/catalog/main.ts`) hợp nhất giới hạn theo thứ tự ưu tiên tuyệt đối: `limits.models[modelId] > limits (provider) > metadata catalog`, tự động kẹp `outputLimit < contextLimit` khi người dùng chỉ ghi đè `contextLimit` nhỏ hơn `outputLimit` mặc định.

### 2. Bảo vệ KV-Cache 3 trạng thái chống cắt mù `legacy` `60k`

- Mở rộng `CacheTelemetry` (`packages/core/src/agent/cache-telemetry.ts`) với trạng thái quan sát 3 giá trị `CacheObservationState = 'confirmed' | 'unknown' | 'absent'` theo từng binding (`accountId + modelId + endpointHash`, trần `MAX_BINDINGS = 32`):
  - Chuyển sang `'confirmed'` ngay khi có bảng giá cache tường minh (`metadata.cache`) hoặc quan sát thực tế `cacheReadTokens > 0` / `cacheWriteTokens > 0`, kèm suy diễn kinh tế học cache (`inferCacheEconomics`) khi thiếu bảng giá (`writeTokens > 0` → `readRate = 0.1, writeRate = 1.25, ttlMs = 5m`; `responses`/`azure` → `readRate = 0.1, writeRate = 1`; còn lại `ttlMs = 5m`).
  - Chỉ chuyển sang `'absent'` sau `CACHE_ABSENT_CONSECUTIVE_PROBES = 2` lượt thăm dò hợp lệ liên tiếp (`stable_append`, `prev.inputTokens >= 4096`, dưới `4` phút) không ghi nhận cache read/write.
- Trong `ToolOutputProjections.applyCachePrune()` (`packages/core/src/agent/projector/tool-output-projections.ts`) và `planCachePrune()` (`packages/core/src/context/cache-pruning.ts`): khi `cacheAwarePrune` bật và `cacheState !== 'absent'`, nếu chưa có kinh tế học cache hoặc mẫu trước đó thì dùng `CachePressureOnlyPolicy` (`pressureOnly: true`) — chỉ tỉa khi áp lực ngữ cảnh đạt `inputTokens >= usableWindow * 0.78` (`PRUNE_PRESSURE`), tuyệt đối không rơi về nhánh `legacy` cắt mù ở `60k` tokens; nếu thiếu `safeArchiveId` thì không tỉa để bảo toàn tiền tố.

### 3. Vá tiền tố compaction khi bật `readElision` & fallback an toàn cho `useCachedPrefix`

- `TurnCompactor.runAutoCompaction()` (`packages/core/src/agent/projector/turn-compactor.ts`) truyền `params.projected.messages` (đã áp dụng `readElision`) thay cho `projected.raw` vào `resolveCompactionCachePrefix()`, bảo đảm tiền tố compaction khớp byte-for-byte với request chính, đồng thời xác định `hasWarmCache` qua cả `cacheState === 'confirmed'`, `accountant.hasObservedCacheRead` hoặc `previousSample?.cache`.
- Trong `packages/core/src/context/compaction/model-summarizer.ts`:
  - `resolveCompactionEfforts()` giữ nguyên `reasoningEffort` của turn hiện tại khi `useCachedPrefix` bật để không làm đổi cache key trên các gateway băm cả cấu hình thinking/effort.
  - `streamSummaryWithRetries()` và `summarizeWithModel()` bắt lỗi gateway từ chối `tools` + `toolChoice: 'none'` (`UNSUPPORTED` / `INVALID_INPUT` khi chưa phát dữ liệu hoặc usage) hoặc model phớt lờ `toolChoice: 'none'` mà gọi tool (`ignoredToolChoice`), tự động fallback đúng 1 lần về đường tóm tắt thuần không `cachePrefix` và cộng dồn usage đầy đủ (`combineUsage`).

### 4. Lớp tương thích Responses API SSE cho custom gateways

- Thêm `packages/models/src/wire/responses-stream-compat.ts` (`normalizeResponsesSsePayload`, `wrapResponsesCompatResponse`, `maybeWrapResponsesCompatResponse`) và tích hợp vào `createStandardWireFetch()` (`packages/models/src/wire/auth-fetch.ts`) thông qua cờ `useCustomResponsesCompat` và `useCustomSessionHeaders` (`packages/models/src/wire/wire-config.ts`).
- Biến đổi luồng `text/event-stream` theo từng dòng (không gom toàn bộ body nên giữ nguyên TTFT streaming) cho yêu cầu `POST /responses` tới custom gateway: tự điền `response.id`, `response.created_at`, `response.model` (trích từ body request hoặc `fallbackModel`) trong `response.created` / `response.in_progress`, và chuẩn hóa `item.status = 'completed'` cho `function_call` / `custom_tool_call` thiếu/sai trạng thái trong `response.output_item.done`. Giữ nguyên mọi chunk hợp lệ và không che giấu lỗi giao thức thật; gửi kèm header `x-session-id` và `x-session-affinity` (khi người dùng không ghi đè) để hỗ trợ sticky cache routing.

### 5. Gia cố ngân sách output, `reasoningEffort` và trích xuất verdict trên model reasoning

- Nâng cấp đồng bộ `ProviderGoalEvaluator` (`apps/cli/src/runtime/goal-evaluator.ts`), `ProviderHookPromptEvaluator` (`apps/cli/src/hooks/evaluators.ts`) và `runGenerateSessionTitle` (`apps/cli/src/runtime/ephemeral/session-title.ts`):
  - Chuyển `ProviderGoalEvaluator` sang `model.stream()` (đồng nhất với `hooks/evaluators.ts` và `session-title.ts`) để loại bỏ lỗi gọi kép `doGenerate` → `sseFallback` trên các gateway luôn trả `text/event-stream` như 9Router.
  - Tự chọn `reasoningEffort` thấp nhất model hỗ trợ (`'none'` khi có `toggle`, kế tiếp `'minimal' > 'low' > 'medium'`) và tự fallback bỏ `reasoningEffort` khi gateway trả `UNSUPPORTED` / `INVALID_INPUT` trước khi phát output/usage.
  - Mở rộng `maxOutputTokens` phù hợp với model reasoning (`4096` cho Goal/Hook evaluator, `2048` cho Goal non-reasoning và Session-Title reasoning; kẹp theo `info.outputLimit` và `< contextLimit / 4`).
  - Quét nhiều ứng viên JSON (cả khối fenced và ngoặc nhọn cân bằng, chọn đối tượng hợp lệ cuối cùng trong `parseGoalVerdict` và `parseHookVerdictObject`, đệm đọc `MAX_RESPONSE_CHARS = 32_768`, kẹp `summary`/`nextFocus` theo `GOAL_LIMITS.maxSummaryChars`).
- Đồng bộ `benchmarks/threads-eval/run_benchmark.py`: gỡ nhánh ép `cosmew` về `"chat"` (mặc định `"responses"` như OpenCode/Codex), cấu hình `catalog = "openai"` kèm `[model_providers.router9.limits]`, và đồng bộ `_utc_iso()` sang độ phân giải millisecond (`timespec="milliseconds"`) khớp `telemetry_proxy.py` để tránh trộn probe đăng nhập cùng giây vào telemetry phiên chạy.

## Hậu quả & Phần chưa kiểm chứng

- **Hậu quả tích cực:** Custom provider và gateway tự chủ nhận đúng giới hạn ngữ cảnh/đầu ra từ cả `/v1/models` lẫn khai báo tường minh trong `config.toml`, loại bỏ compaction sớm và cắt mù `legacy` 60k phá KV-cache; `readElision` không còn làm lệch tiền tố compaction; Cosmew dùng được wire `responses` trực tiếp qua 9Router; và `--goal` / hook / session-title vận hành ổn định trên các model reasoning mà không bị cắt cụt JSON.
- **Đã kiểm chứng:** Hợp đồng schema `Provider.limits` (`1.118`), round-trip TOML parser/writer, máy trạng thái 3 giá trị của `CacheTelemetry` và `CachePressureOnlyPolicy`, tiền tố compaction có `readElision` + fallback `useCachedPrefix`, chuẩn hóa luồng SSE `responses-stream-compat`, và logic streaming/ngân sách/effort/parse verdict của Goal/Hook/Title đã được kiểm chứng qua unit/contract tests và kiểm chứng live trên 9Router (`ag/gemini-4-neon-xhigh`, `wire_api = "responses"`, `limitTokens = 1_048_576`: 0 lần compaction oan, Cache Hit `91,74%`, tổng `2,08M` tokens, chi phí ước tính giảm từ `\$3,42` xuống `\$2,30`, `85/85` điểm tự động và `16/16` test pass).
- **Needs verification:** Hành vi tương thích Responses API SSE, sticky routing header (`x-session-id` / `x-session-affinity`) và phân bổ cache hit thực tế trên các gateway bên thứ ba ngoài 9Router (như LiteLLM, OpenRouter, vLLM/SGLang hoặc proxy doanh nghiệp tự triển khai) cần xác minh live theo từng bản phát hành gateway.
