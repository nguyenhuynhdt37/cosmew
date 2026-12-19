# Changelog

Mỗi bản phát hành của Cosmew có một mục ở đây: sửa gì, thêm gì, người dùng cần làm gì khi nâng cấp, và phần nào chưa kiểm chứng. Workflow release (`.github/workflows/release.yml`) lấy đúng mục `## [x.y.z]` của phiên bản đang phát hành làm ghi chú GitHub Release và dừng nếu mục đó thiếu hoặc rỗng (`scripts/release-notes.ts`). Thay đổi chưa phát hành ghi dưới `## [Unreleased]`; khi bump version, đổi tiêu đề đó thành `## [x.y.z] - YYYY-MM-DD` và mở một mục `[Unreleased]` mới.

Các bản v0.5.0 trở về trước: xem [GitHub Releases](https://github.com/nguyenhuynhdt37/cosmew/releases) và lịch sử commit.

## [Unreleased]

## [0.5.14] - 2026-12-19

### Thêm

- **Thống kê can thiệp người dùng theo phiên (`SessionInterventionStats`) trên `/stats` và `/usage`:** theo dõi số lượt người dùng từ chối công cụ (`rejected`), hủy lượt đang chạy (`cancelled`) và quay lui/rút lời nhắc (`reverted`) trực tiếp từ SQLite (`tool_audit.conversation`, `input_retractions.reason`, covering index `idx_tool_audit_conv`, giữ tương thích ngược `user_version = 17`) và đồng bộ qua `RemoteStateSnapshot` (`REMOTE_IPC_PROTOCOL_VERSION = 6` giữ nguyên); hiển thị trong tab `/stats` (`/cost`), màn hình tóm tắt `/usage` (kèm bản địa hóa nhãn tiếng Việt `Can thiệp`) và báo cáo chi tiết `/usage` (`d`).

## [0.5.13] - 2026-12-19

### Thêm

- **Hỗ trợ ảnh tham chiếu (`reference_images`) cho công cụ `generate_image` (image-to-image / giữ khuôn mặt & chỉnh sửa ảnh trực tiếp qua API):**
  - Mở rộng `ImageGenerationRequest.referenceImages` (`MAX_IMAGE_REFERENCE_COUNT = 4`) trong `@cosmew/contracts`, hỗ trợ đầy đủ 4 wire trong `packages/models/src/image/wire-requests.ts` (`gemini-native` `inlineData`, `chat-modalities` và gateway OpenAI-compatible bọc model Gemini qua `/chat/completions` `image_url`, OpenAI/Azure `gpt-image-*` qua multipart `/images/edits`, và báo `UNSUPPORTED` tường minh cho `gemini-imagen` / `dall-e-3`).
  - Bảo mật tuyệt đối qua `ToolDispatcher` (`packages/tools/src/handlers/workflow/image-references.ts`, `packages/tools/src/authorizers/image-auth.ts`): mọi ảnh tham chiếu đi qua `authorizeRead` + `revalidateRead` (tôn trọng rule `Read(...)`, đường dẫn ngoài thư mục làm việc và tệp bí mật trước khi chạm đĩa), kiểm tra magic bytes `PNG/JPEG/WebP/GIF`, giới hạn tổng `<= 20 MiB`, quét `containsRegisteredSecret`, và băm danh sách ảnh vào `scopeKey` kèm hiển thị `References:` trong `diffPreview`.

- **Nhập liệu giọng nói đa ngôn ngữ (`/voice`, phím tắt `F5` / `Alt+M` / `Space`), cấu hình Dedicated Voice API riêng và định tuyến STT 5 tầng (`CONTRACT_VERSION = 1.119`, ADR 0204):**
  - Bổ sung hợp đồng `VoiceTranscriptionPort` / `VoiceStatus` (`packages/contracts/src/tools/voice-transcription.ts`), mở rộng `settings.voiceSelection` tự dọn khi đăng xuất tài khoản, hỗ trợ đồng thời bảng `[voice]` chuyên dụng (`wire_api`, `base_url`, `env_key`, `model`, `language`, `fallback` — từ chối mọi plaintext token) và `[model_routing].voice_model` / `voice_fallback` trong `~/.cosmew/config.toml`.
  - Hỗ trợ cấu hình **Dedicated Voice API riêng biệt** (Groq `whisper-large-v3-turbo`, OpenAI `gpt-4o-mini-transcribe` / `gpt-4o-transcribe`, Google Gemini `gemini-2.5-flash`, máy chủ HTTP tương thích OpenAI nội bộ `http://127.0.0.1:8080/v1`, hoặc `whisper-cli` / `mlx_whisper` offline) lưu khóa mã hóa trong `SecureVault` và kiểm tra kết nối bằng gói WAV im lặng 200ms trực tiếp vào endpoint STT mà không ảnh hưởng danh sách `/model` chat.
  - Khai thác engine thu âm native `@opentui/core` ngay trong RAM (0 external dependency mới, 0 ghi tệp âm thanh ra đĩa cho Cloud STT) kết hợp **Real-time VAD Live Streaming** (tự hiệu chỉnh nền ồn phòng, pre-roll 240ms, cắt đoạn tự động ở nhịp nghỉ ~520ms hoặc cửa sổ 3.2s, hàng đợi phiên âm song song tối đa 2 đoạn xả đúng thứ tự kèm gọt từ lặp ở biên và nối ngữ cảnh câu trước), bổ sung wire `chat-audio` (`/chat/completions` + `input_audio` WAV) tự khám phá mô hình đa phương thức trên OpenAI-compatible gateway và ưu tiên Flash Lite độ trễ thấp, giao diện `/voice` tái sử dụng toàn bộ Studio primitives dùng chung (`OpenDialogSelect`, `OpenDialogTabs`, `OpenDialogDetailStrip`, `OpenDialogPrompt`, `OpenDialogConfirm`) và tích hợp nhúng trong `/config`, phím tắt **`F5` / `Alt+M`** (`voice:pushToTalk`) bật/tắt 1 chạm mọi lúc, chế độ `Space` (`hold` / `tap`), gợi ý từ vựng dự án đọc thụ động `.git/HEAD` qua `Redactor`, lệnh CLI `cosmew models voice`, và nút **Mic** Live Streaming (`Alt+M`, Web Audio 16kHz mono WAV) trên `cosmew web`. *(Thu âm live trên Linux/Windows và binary offline `whisper-cli`/`mlx_whisper` trên host được ghi nhận "Needs verification").*

## [0.5.12] - 2026-12-19

### Sửa lỗi

- **Khắc phục lỗi Todo (`update_plan`) bị kẹt `in_progress` ở bước cuối, rò rỉ sang câu hỏi tiếp theo và không cập nhật theo thời gian thực:**
  - Bổ sung chế độ khoá trạng thái tuần tự `{kind: 'state', key: 'plan'}` trong `ExecutionGate` (`packages/core/src/agent/tool-runtime.ts`, `tool-locks.ts`) để `update_plan` thực thi ngay lập tức mà không bị nghẽn sau các tool `shared` (kể cả wildcard `grep`/`glob`/`web_fetch`) hay `exclusive-keys` (`edit`/`write`/`apply_patch`) đang chạy song song, vẫn giữ thứ tự tuần tự giữa các lệnh `update_plan` và tôn trọng `barrier` (`exec_command`).
  - Trích phát sớm `toolCallComplete(update_plan)` ngay khi luồng SSE `/chat/completions` chuyển sang phần tử tiếp theo trong `ProviderAdapter` (`packages/models/src/adapter/stream-helpers.ts`, `main.ts`) kèm khử trùng lặp lúc `flush()`, giúp các custom gateway / OpenAI-compatible hiển thị tiến độ Todo theo thời gian thực thay vì giữ đến cuối phản hồi, đồng thời siết chỉ dẫn đặt `update_plan` ở đầu mỗi bước chuyển tiếp (`packages/core/src/agent/guidance.ts`, `packages/tools/src/handlers/workflow/plan.ts`, `packages/agents/src/profiles/builtins.ts`).
  - Tự động chốt mục `in_progress` cuối cùng sang `completed` khi turn hoàn tất sạch sẽ và không còn mục `pending` (`apps/cli/src/runtime/session/lifecycle-helpers.ts`, `apps/cli/src/runtime/subagent/child-stream.ts`), đồng bộ hiển thị thẻ `⏺ Update Todos` cuối trong lịch sử Transcript (`apps/tui/src/features/plan/logic.ts`, `apps/tui/src/features/transcript/tool-entry/tools.tsx`, `entry.tsx`), và dọn checklist đã hoàn tất (`SqliteConversations.deletePlan` trong `packages/persistence/src/sessions/plans.ts`) khi người dùng bắt đầu turn mới (vẫn bảo toàn nguyên vẹn checklist còn dở dang khi turn trước ở chế độ Plan, bị hủy hoặc gặp lỗi).

## [0.5.11] - 2026-12-19

### Sửa lỗi

- **Không còn hỏi quyền thừa cho lệnh chỉ đọc (`known-safe-command`) khi chạy ở chế độ `bypassPermissions` kèm tắt sandbox (`sandbox.enabled = false`):** tách rõ cờ `blockBypass` qua `reviewKnownSafePaths` (`packages/tools/src/exec/shell/known-safe.ts`), `commandDecision` / `authorizeCommand`, `buildProcessPermissionInput` (`apps/cli/src/permissions/approval-reasons.ts`) và `requestPermission` (`packages/sdk/src/domains/permissions/network-and-trust.ts`) để các lệnh chỉ đọc như `ls -la /tmp/...`, `grep -r`, `cat .env` tự chạy khi không có ràng buộc tường minh ở `bypassPermissions + Sandbox off`, đồng thời vẫn bắt buộc hỏi với đường dẫn nhạy cảm dưới `HOME` (`SENSITIVE_HOME_PATHS`, kể cả qua symlink/dangling symlink), mọi rule `ask` (`Read`/`Bash`/`Tool`), lệnh quét đệ quy khi có rule `Read`, `Sandbox on`, `workspace-formatter` và `dangerouslyDisableSandbox`, cũng như giữ nguyên mọi chặn cứng (`deny`, `.git`, state Cosmew) và hành vi ở `default`/`acceptEdits`/`plan`.

## [0.5.10] - 2026-12-18

### Sửa lỗi

- **Bảo toàn tiền tố KV-Cache khi tỉa ngữ cảnh (ADR 0203):** tắt nhánh `cache_savings` trong `planCachePrune()` (`packages/core/src/context/cache-pruning.ts`) khi KV-Cache đang sống (`confirmed`/`unknown`) và ngữ cảnh chưa chạm ngưỡng áp lực cửa sổ `78%` (`window_pressure`), chấm dứt các cú cắt giữa lịch sử làm tụt mạnh Cache Hit. Tỉa chủ động chỉ chạy khi model không hỗ trợ cache (`cacheState === 'absent'` → `legacy`, được kiểm tra tường minh trong `ToolOutputProjections.applyCachePrune()`) hoặc khi cache đã hết hạn TTL (`cache_expired`).
- **Tối ưu phần output thừa/trùng lặp không mất thông tin cho `exec_command`/`write_stdin` và `grep` (ADR 0203):**
  - `foldCommandOutput()` (`packages/tools/src/output/output-folding.ts`) kiểm tra dòng test PASS (`noiseMatcher`) trước `DIAGNOSTIC` để tên ca kiểm thử PASS chứa từ `"error"`/`"warn"`/`"deprecated"` không vô hiệu hóa gấp 11 dòng `✓` xung quanh (vẫn bảo vệ 100% lỗi thật và giữ nguyên toàn văn trong `tool_output` archive); mở rộng nhận diện `pnpm vitest`, `yarn vitest`, `pnpm --filter/-C ... test*` và chuỗi lệnh nối tuần tự sạch bằng `&&` (vẫn từ chối pipe, redirect, `;`, `||`, subshell).
  - `OutputPresentation` (`packages/tools/src/output/output-archive.ts`) lưu `command` gốc theo `sessionId` để các lượt poll `write_stdin` tiếp nối vẫn áp dụng đúng bộ gấp routine của lệnh gốc.
  - `formatGrep()` (`packages/tools/src/builtin/search.ts`) nhóm thích ứng tiêu đề tệp (`<path>:\n<line>:<text>`) khi cùng một tệp có `≥ 3` dòng trên trang hiện tại (lossless 100%, giữ dạng phẳng `<path>:<line>:<text>` cho `1–2` dòng và bảo toàn nguyên vẹn phân trang `offset`/`head_limit`).

## [0.5.9] - 2026-12-18

### Thêm

- **Nâng cấp toàn diện `/btw` (Side Question) chuẩn Claude Code (chạy song song mid-turn, KV-cache nóng, stream Ephemeral Card):**
  - Cho phép gọi `/btw <câu hỏi>` ngay cả khi lượt chính hoặc `/goal` đang chạy (`duringRequest: true`, `argumentsDuringRequest: true`, bỏ chặn `isSending()` ở SDK); ô nhập xóa bản nháp và giải phóng ngay lập tức, không làm bẩn lịch sử phiên hay transcript.
  - Bổ sung `Conversation.sideQuestionContext()` / `lastPromptPrefix` và chiến lược 3 tầng trong `apps/cli/src/runtime/ephemeral/side-question.ts`: ưu tiên `[model_routing].small_model` (nếu cấu hình, kèm `forkableHistory()` & `resolveLowReasoningEffort`), tiếp theo tái sử dụng **KV-cache nóng** của phiên chính qua `ForkedPromptPrefix` kèm bảo vệ cứng chặn `toolCall` (tuyệt đối không thực thi tool), và tự động fallback sạch về đường không-tool (`24 KB` excerpt + `lowEffort`) khi cache lạnh/đầy/lỗi hoặc model cố gọi tool.
  - Hỗ trợ stream từng chunk (`AskSideQuestionOptions`: `onDelta`/`onReset`) tương thích ngược trên cả Local & Remote IPC (`REMOTE_IPC_PROTOCOL_VERSION = 6` giữ nguyên), có bộ đệm ~32ms và redaction bí mật trên toàn văn bản tích lũy để chặn rò rỉ qua ranh giới chunk.
  - Bổ sung hộp nổi Ephemeral `SideQuestionCard` trên cả chế độ **Fullscreen** và **Inline (`split-footer`)** cùng phím tắt `/btw` trong bảng `?`: `Esc` ưu tiên hủy/đóng `/btw` mà **không hủy nhầm lượt chính**, `Enter`/`Space` (khi ô nhập rỗng) đóng hộp, và `c` sao chép nhanh câu trả lời vào clipboard.
- **Đọc tường minh trường `thinking_levels` / `capabilities.thinkingLevels` trong khám phá danh mục model và định tuyến `[model_routing].goal_evaluator`:** `applyAdvertisedCapabilities` (`@cosmew/models`) nay đọc các mức suy luận công bố tường minh qua `thinking_levels` và `capabilities.thinkingLevels` (vẫn tuân thủ ADR 0078: không đoán theo tên model, giữ ưu tiên cao nhất cho khai báo của người dùng), đồng thời mở rộng `[model_routing]` (ADR 0188) với khóa `goal_evaluator` cấp người dùng (ưu tiên `goal_evaluator → small_model → model chính`, kèm fallback an toàn) và nối `small_model` cho `ProviderHookPromptEvaluator` khi hook không chỉ định model tường minh.

### Sửa lỗi

- **Chấm dứt Pruning Rebound và lệch tiền tố KV-cache xuyên turn (`SessionProjections` cấp `Conversation`):** nâng vòng đời trạng thái `prunedToolOutputs`, `truncatedToolOutputs`, `retrievalProjectedKeys` (`MAX_TOOL_PROJECTIONS = 2_048`) và các khung ngữ cảnh neo lịch sử (`ledgerFrame`, `PruneRecall`, `lessonNotice`; `MAX_ANCHORED_NOTICES = 256`) từ cấp turn (`TurnProjector`) lên cấp hội thoại (`SessionProjections`) dùng khóa bền vững `(toolCallId, occurrence, toolName, sha256(content))` và neo `(snapshotThroughRevision, visibleAnchorIndex, anchorHash)` trong RAM (không ghi vào SQLite, giữ nguyên `CONTRACT_VERSION` và `--resume`). Nhờ đó đầu Turn 2 trở đi không còn bung lại các tool output đã tỉa, không kích hoạt nhịp tỉa lặp vô ích, giữ tiền tố KV-cache khớp từng byte (`stable_append`), không phát trùng `ledgerFrame` hay `PruneRecall`, giữ nguyên hành vi rớt bỏ cho các turn-control transient notice (`OUTPUT_CONTINUATION_NOTICE`, `STAGNATION_NOTICE`, `PostCompact`), thu hồi an toàn khi archive hết hạn hoặc rút tool, và quản lý bộ nhớ bằng dọn sạch khi compact + `sweepUnreachable()` + Tail-stop phòng vệ.
- **Hợp nhất chọn `reasoningEffort` thấp cho các lời gọi phụ trợ (`ProviderGoalEvaluator`, `ProviderHookPromptEvaluator`, `generateSessionTitle`):** dùng chung bộ chọn mức suy luận thấp (`apps/cli/src/runtime/low-effort.ts`), giúp các lời gọi đánh giá phụ trợ trên custom gateway công bố `thinking_levels` (như 9Router) gửi mức effort thấp (`low`/`minimal`/`none`) kèm fallback khi gateway từ chối, đồng thời giữ nguyên 100% tính bất biến KV-cache của vòng lặp chính.

## [0.5.8] - 2026-12-17

### Thêm

- **Khai báo giới hạn ngữ cảnh/đầu ra `Provider.limits` trong `~/.cosmew/config.toml` (Contract `1.118`, ADR 0202):** hỗ trợ khai báo tường minh `context_limit` / `output_limit` ở cấp provider (`[model_providers.<id>]` hoặc `[model_providers.<id>.limits]`) và ghi đè theo từng model (`[model_providers.<id>.limits.models.<modelId>]`) với độ ưu tiên `model > provider > catalog`, bảo toàn round-trip khi ghi TOML và giúp custom gateway không trả đủ metadata vẫn nhận đúng cửa sổ ngữ cảnh thật (như 1M tokens) thay vì rơi về fallback `128k`.
- **Lớp tương thích Responses API SSE cho custom gateways (ADR 0202):** tự động chuẩn hóa theo từng dòng `text/event-stream` (không đệm toàn bộ body nên giữ nguyên TTFT) các trường bắt buộc hay bị custom gateway bỏ sót (`response.id`, `response.created_at`, `response.model` ở `response.created`/`response.in_progress` và `item.status` cho `function_call`/`custom_tool_call` ở `response.output_item.done`), kèm header `x-session-id`/`x-session-affinity` để hỗ trợ sticky KV-cache. Chưa kiểm chứng live trên các gateway bên thứ ba ngoài 9Router.

### Sửa lỗi

- **Bảo vệ KV-Cache 3 trạng thái chống cắt mù `legacy` ở `60k` tokens khi thiếu pricing (ADR 0202):** `CacheTelemetry` nay theo dõi trạng thái cache `confirmed` / `unknown` / `absent` theo từng binding và tự suy diễn kinh tế học cache khi quan sát được `cacheReadTokens`/`cacheWriteTokens`; khi chưa có pricing tường minh và chưa xác nhận vắng cache sau 2 lượt thăm dò hợp lệ, `planCachePrune` dùng chế độ chỉ cắt theo áp lực cửa sổ (`>= 78%` `usableWindow`) thay vì cắt mù `legacy` làm gãy tiền tố KV-cache.
- **Vá lệch tiền tố compaction khi bật `readElision` và bổ sung fallback cho `useCachedPrefix` (ADR 0202):** `TurnCompactor` truyền lịch sử đã chiếu (`projected.messages`) thay vì `projected.raw` vào `resolveCompactionCachePrefix()` để khớp byte-for-byte với request chính; `summarizeWithModel` giữ nguyên `reasoningEffort` của turn hiện tại khi replay tiền tố nóng và tự động fallback 1 lần về đường tóm tắt thuần nếu gateway từ chối `tools` + `toolChoice: 'none'` hoặc model vẫn gọi tool.
- **Khắc phục cắt cụt JSON, gọi kép SSE và retry thừa của `ProviderGoalEvaluator`, `ProviderHookPromptEvaluator` và sinh tiêu đề phiên trên model reasoning (ADR 0202):** chuyển `ProviderGoalEvaluator` sang `model.stream()` (tránh lỗi gọi kép `doGenerate` → `sseFallback` trên các gateway luôn trả `text/event-stream` như 9Router), mở rộng ngân sách `maxOutputTokens` phù hợp cho model reasoning (`4096` cho Goal/Hook evaluator, `2048` cho sinh tiêu đề phiên và Goal non-reasoning, kẹp theo giới hạn model), tự chọn mức `reasoningEffort` thấp nhất có hỗ trợ kèm fallback bỏ effort nếu gateway từ chối, và trích xuất đối tượng JSON verdict hợp lệ cuối cùng.

## [0.5.7] - 2026-12-17

### Sửa lỗi

- **Giữ nguyên `catalog` khám phá (`/v1/models`) cho custom provider có cấu hình `models = [...]` (tránh tụt context về fallback `128k`):** sửa lỗi round-trip trong `renderProviderToml()` (`packages/models/src/config/provider-writer.ts`) vốn bỏ qua việc ghi `catalog = "openai"` / `"anthropic"` khi trùng mặc định của `wire_api`, khiến `parseProviderCatalogAndModels()` đọc lại tự ép về `catalog = "manual"` và bỏ qua metadata `context_length` / `max_completion_tokens` từ gateway (như 9Router). Đồng thời bổ sung bước `discoverModels` không tính phí ngay sau khi lưu custom provider theo chế độ fetch trong TUI Connect Wizard để cửa sổ ngữ cảnh thật (ví dụ 1M tokens) có hiệu lực ngay từ lượt gửi đầu tiên.
- **Ngăn bản Cosmew mới nối nhầm vào backend daemon cũ còn sống trong RAM gây lỗi `Stored settings could not be validated`:** `daemonPaths()` nay băm thêm dấu vân tay runtime/phiên bản (`daemonRuntimeFingerprint`: `compiled` vs `source:<entrypoint>`, `REMOTE_IPC_PROTOCOL_VERSION`, `CONTRACT_VERSION`, phiên bản CLI) và `DaemonMetadata` lưu/xác minh thêm `appVersion`, `contractVersion`, `runtimeFingerprint` ngay khi handshake. Nhờ đó bản mới nâng cấp hoặc bản `cosmew` cài từ npm không bao giờ bám nhầm vào tiến trình daemon cũ của phiên bản trước hoặc của bản chạy từ mã nguồn (`cosmew-dev`) trên cùng workspace.

## [0.5.6] - 2026-12-17

### Thay đổi

- **Đổi tên class SDK nội tiến trình `FutrynClient` → `LocalCosmewClient` và chuẩn hóa interface `CosmewClient`:** gỡ bỏ tên dự án cũ `FutrynClient` trong `@cosmew/sdk`, đặt tên class chạy trong tiến trình là `LocalCosmewClient` (đối xứng với `RemoteCosmewClient`), giữ nguyên public interface `CosmewClient = Pick<LocalCosmewClient, keyof LocalCosmewClient>` (và alias tương thích `HannesClient`), đồng bộ mọi điểm gọi trong CLI, TUI, SDK, bộ kiểm thử, tài liệu kiến trúc và sử dụng `CosmewError` trong `openPrivateDatabase` (`@cosmew/persistence`).

## [0.5.5] - 2026-12-17

### Sửa lỗi

- **Lưu và đọc khóa API Tìm kiếm Web (`/search`) trong `SecureVault` bị lỗi `STORAGE`:** `webSearchVaultKey(provider)` trước đây dùng chuỗi `'cosmew:web-search:<provider>'` không phải UUID nên bị `credentialRefSchema` của `SecureVault` từ chối ở cả bước khởi tạo (`hydrateFromVault`) lẫn bước lưu khóa mới cho cả 4 nhà cung cấp (`Exa`, `Tavily`, `Firecrawl`, `Parallel`). Nay dẫn xuất khóa **UUID v4 tất định từ SHA-256** (`cosmew-web-search-v1:<provider>`) tương tự `FileMcpAuthStore`, bổ sung kiểm thử hợp đồng chạy qua `SecureVault` thật (`fileKeyEncryptedEntryOpener`), và sửa nhãn phím tắt hướng dẫn `Press k` → `Press Ctrl+K`. Đã xác minh kết nối thực tế với khóa Exa (`exa_sk_...`) qua `WebSearchClient` (`https://mcp.exa.ai/mcp`).

### Thay đổi

- **Website Cosmew (`apps/web`) sát thực tế TUI `v0.5.4` & bỏ khối 3D sai luồng:** đại tu trình mô phỏng *"Try Cosmew in your browser"* theo đúng khung TUI thật (thanh ngữ cảnh, mascot header gọn, Split Transcript + bảng Diff tô màu bằng `shiki`, hộp thoại duyệt quyền dọc với `Sandbox off` mặc định, trải nghiệm `/search`, `Ctrl+R`, `/tasks`, `/mcp` và Command Palette `Alt+K` bằng `cmdk`); gỡ bỏ toàn bộ khối 3D Three.js tự vẽ (`three`, `cobe`, `canvas-confetti`) để thay bằng **Interactive ToolDispatcher Inspector** (5 tình huống bảo mật thật × 3 chế độ quyền × công tắc OS Sandbox qua đúng 9 chặng `ToolDispatcher`) và thêm `InstallCommandTabs` (`npm`/`bun`/`pnpm`/`source`) dùng `radix-ui` + `motion` trên nền giao diện cổ điển giữ nguyên.

## [0.5.4] - 2026-12-16

### Thêm

- **Cấu hình Tìm kiếm Web ngay trong TUI (`/config` và `/search` / `/web-search`, Contract `1.117`, ADR 0201):** chọn chế độ Tự động hoặc ghim nhà cung cấp (`Exa`, `Tavily`, `Firecrawl`, `Parallel`), nhập/xóa khóa API ẩn ký tự lưu mã hóa trong `SecureVault` (ưu tiên `Vault > Env`, không ghi khóa dạng chữ vào `settings.json`), áp dụng ngay cho cả phiên và subagent không cần khởi động lại, kèm nút `Ctrl+T` kiểm tra kết nối trực tiếp và phân loại rõ lỗi xác thực (`401`/`403`) vs chạm hạn mức (`429`/`402`). Chưa kiểm chứng live với từng tài khoản nhà cung cấp thật.

### Thay đổi

- **Làm mới hoàn toàn giao diện và thao tác `Ctrl+R` (tìm lịch sử lời nhắc, ADR 0201):** sửa đúng chiều mũi tên `↓`/`Ctrl+N` đi xuống và `↑`/`Ctrl+P` đi lên, đổi phạm vi bằng `Tab`/`Shift+Tab` hoặc bấm trực tiếp vào pill (`Phiên này` · `Dự án` · `Mọi nơi`, giữ `Ctrl+S` làm alias), bấm `Ctrl+R` lặp quay vòng, hỗ trợ `PageUp`/`PageDown` và chỉnh sửa con trỏ đầy đủ (`←`/`→`, `Home`/`End`, `Ctrl+W`, `Ctrl+U`, dán vào ô lọc), sửa tràn lề khung lọc, thêm nền highlight dòng chọn, bộ đếm `1/N`, badge `shell`/`lệnh`/`↵ N dòng`, xem trước có tô sáng từ khóa và bản địa hóa đầy đủ Tiếng Việt/Tiếng Anh (sửa lỗi dịch nhầm `session` và mốc thời gian).

## [0.5.3] - 2026-12-16

### Thêm

- **`COSMEW_DEBUG_LOG=<đường dẫn tuyệt đối>` để debug luồng chạy:** ghi thêm một dòng JSON (đã redact, file `0600`) cho mỗi quyết định/kết quả tool qua ToolDispatcher (cùng bản ghi với `tool_audit`, gồm cả subagent); xem trực tiếp bằng `tail -f`. Chỉ là chẩn đoán, không cấp quyền, lỗi ghi file bị bỏ qua. Chưa có panel `/debug` trong TUI.

### Sửa lỗi

- **Hiển thị kết quả lệnh shell nhất quán giữa chế độ thu gọn và mở rộng trong TUI:** hai chế độ dùng chung `parseShellEnvelope` nên không còn rò rỉ các dòng metadata (`Exit code:`, `Wall time:`, `Output:`) khi thiếu phần `Output capture:` và không cắt nhầm nội dung chương trình chứa metadata giả.
- **Chuyển tab bằng `Tab` trong `/mcp` (nhúng trong Extensions Studio):** các tab `Browse` và `Import` giờ nhận đầy đủ `yieldTabToParent()` và `embeddedTabStrip()` như tab `Installed`, nên phím `Tab` chuyển thẻ cha mượt mà trên cả ba tab.

### Thay đổi

- **Tái cấu trúc sạch mã nguồn và kiến trúc toàn monorepo (14 workspace packages):** phân rã `TurnProjector` (1.674 dòng → điều phối 5 domain modules) và `PruneRecall`, hợp nhất SSOT kiểm tra địa chỉ IPv4/IPv6 & nhận diện media vào `@cosmew/contracts`, làm rõ các pha bảo mật của `ToolOrchestrator`, dọn các tầng forwarding/stub thừa ở CLI (gỡ sạch `legacyBarrels`), tách rạch ròi logic thuần khỏi view/hook trong TUI và giảm số cảnh báo kích thước file xuống 1 ngoại lệ danh mục dữ liệu tĩnh duy nhất (`templates-catalog.ts`). Không thay đổi public contract hay hành vi bảo mật/sandbox.
- **Việt hóa toàn bộ comment mã nguồn production:** chuyển toàn bộ 4.252 khối comment tiếng Anh trên 971 file thuộc 13 workspace packages (`packages/*`, `apps/cli`, `apps/tui`) sang tiếng Việt kỹ thuật chuẩn mực với kiểm chứng tương đương cây AST 100%, giữ nguyên mọi directive bắt buộc, JSDoc tags và tên symbol.
- **macOS không còn hỏi mật khẩu Keychain hàng chục lần mỗi lần mở (ADR 0198):** mọi secret (khoá API, token OAuth, giá trị MCP) gộp vào một file mã hoá `~/.cosmew/vault.v1.enc`, chỉ khoá master 32 byte còn nằm trong Keychain nên chỉ có một hộp thoại và "Always Allow" giữ được. Các mục Keychain cũ tự di trú khi đọc lần đầu (lần đó vẫn hỏi từng mục, một lần duy nhất) rồi bị xoá khỏi Keychain. `COSMEW_VAULT_BACKEND=keyring` quay lại kiểu cũ. Linux và Windows không đổi. Chưa kiểm chứng trên macOS thật với Keychain thật.
- **Ctrl+R (Tìm lời nhắc) gọn như `/resume`:** ô lọc nằm trên cùng, mỗi prompt một dòng, phần xem trước không còn khung viền 5 dòng mà chỉ hiện (không viền) khi prompt nhiều dòng hoặc dài hơn một dòng. Chưa kiểm tra bằng PTY thật.

## [0.5.2] - 2026-12-13

### Sửa lỗi

- **Push lên `main` không phát hành lên npm:** workflow Release chỉ chạy khi đẩy tag `v*.*.*`. Nay push lên `main` cũng chạy; nếu `cosmew@<version>` đã có trên npm thì bỏ qua toàn bộ (không build, không test), nên push thường không bump version vẫn xanh. Phát hành vẫn dùng OIDC trusted publishing, không cần token hay OTP. Nếu `main` chưa bump version thì không có gì được publish. Chưa xác minh bằng một lần push `main` thật.
- **Đăng nhập OAuth MCP bị từ chối đăng ký (HTTP 403):** khi nhà cung cấp từ chối bước đăng ký client (ví dụ Figma remote MCP không có Cosmew trong danh sách client được hỗ trợ), `cosmew mcp login` và `/mcp` nêu rõ mã HTTP và hướng xử lý thay vì thông báo chung hoặc ép nhập khóa API. Chỉ mã trạng thái của yêu cầu đăng ký được ghi nhận, nội dung lỗi của nhà cung cấp không bị sao chép. Đây là lỗi phía nhà cung cấp, mã nguồn Cosmew không thể tự vượt qua; chưa xác minh phiên đăng nhập thật với Figma.
- **Giao diện Tiếng Việt cho tiện ích mở rộng:** các màn hình quản lý và biểu mẫu của MCP, Plugin và Hook dùng ngôn ngữ đã chọn, bao gồm lời nhắc thao tác, xác nhận, trạng thái trống và kết quả.
- **Giao diện Tiếng Việt:** bổ sung bản dịch cho bộ chọn mô hình, danh sách phiên, tác vụ nền, ngữ cảnh, xem thay đổi, câu hỏi, xử lý kế hoạch và quản lý kỹ năng. Các nhãn hoạt động và kết quả công cụ trong cuộc trò chuyện cũng hiển thị theo ngôn ngữ đã chọn.
- **Theme sáng:** tiêu đề danh sách, nội dung thông báo và các dòng chữ chưa gán màu riêng lấy màu chữ từ theme, tránh chữ trắng trên nền sáng.

### Thêm

- **Website Cosmew:** làm mới trang chủ và mở rộng tài liệu Anh–Việt về cách cài đặt, sử dụng, phân quyền, tích hợp và tự động hóa. Bổ sung tìm kiếm, thông tin chia sẻ liên kết và trang nhật ký dựng từ nguồn phát hành.
- **Ngôn ngữ giao diện TUI:** chọn English hoặc Tiếng Việt khi thiết lập lần đầu, qua `/language` hoặc trong `/config`. Áp dụng ngay và lưu theo người dùng. Các luồng thiết lập, nhập lệnh, trợ giúp và lời nhắc quyền chính có bản tiếng Việt. [ADR 0197](docs/adr/0197-tui-display-language.md)
- **Khung Studio dùng chung** (ADR 0196): `ListDetailStudio` gom tiêu đề, thẻ, tóm tắt hoặc trạng thái trống, thông báo và thanh thao tác cho màn hình danh sách/chi tiết. `StudioTabs` có `cycleKeys` để xử lý Tab/Shift+Tab. `/resume` dùng khung này và làm nổi bật tên nhóm trong danh sách phiên (`ListPicker.sectionGroups`). `/mcp` chưa chuyển.
  - `/tasks` dùng khung chung cho danh sách có khung chi tiết và dùng `cycleKeys` để chuyển thẻ.
  - `/memory` dùng khung chung cho danh sách bộ nhớ, bài học và các màn hình thao tác có khung chi tiết.
  - `/permissions` dùng khung chung cho thẻ quyền, bộ lọc, cảnh báo và thao tác.
  - `/model` dùng khung chung cho danh sách mô hình, thông tin mô hình đang dùng và thanh thao tác.
  - `/sandbox` dùng biến thể `DialogFrame` của khung chung cho các thẻ cấu hình và phần nội dung cuộn.
- **Lịch sử chat theo dự án + chat chung** (ADR 0196): `/sessions` nhóm các phiên đã lưu theo workspace (dự án hiện tại trước, rồi "General chats", rồi các dự án khác theo độ mới, cuối cùng là lịch sử cũ không rõ chủ). `SessionSummary` có thêm `workspace`, `scope` (`project` | `global` | `unknown`) và `activity` (đều optional, không bump contract). Phiên tạo khi chưa được cấp quyền thư mục (chỉ chat) được lưu với `conversations.workspace = 'cosmew:global'`, hiện ở mọi dự án và resume được từ bất kỳ thư mục nào. Phiên của dự án khác chỉ để xem: Enter báo cần mở Cosmew ở thư mục gốc của nó. Không đổi schema SQLite (cột `workspace` đã có từ v10), `user_version` vẫn 17.
- **Tab "Running" trong `/sessions`**: liệt kê phiên đang chạy nền (turn đang thực thi, shell/dev server nền, subagent nền) kèm trạng thái running / waiting for permission / idle, thời gian đã chạy và số agent/shell. Enter nhảy thẳng vào phiên đó.
- **Panel Tasks tách Agents và Shell & dev servers**: hai tab riêng (phím 4 và 5), tiêu đề nhóm khi danh sách có cả hai loại, icon khác nhau (`◆` agent, `$` shell, `⇄` dev server), cờ "Dev server" kèm URL/port đọc từ output (`http://localhost:5173`). Danh sách ghim trên composer xếp agent trước shell, hiện lệnh thật của shell và `:PORT`. Pill trên header hiện `2 agents · 1 shell · 1 dev server` khi đủ rộng. Stop / inspect / output giữ nguyên.
- **Recall tất định cho output đã bị prune** (ADR 0195, cờ `COSMEW_OPT_PRUNE_RECALL`, mặc định bật): khi bằng chứng mới (stack trace `file:line`, kết quả grep, yêu cầu của người dùng, file mới đọc gọi hàm đã khai báo trong output bị prune) phụ thuộc vào một output đã bị cache-aware pruning thay bằng marker, harness tự gắn một đoạn trích có giới hạn (tối đa 48 dòng/đoạn, 3 đoạn, 2,5% cửa sổ mỗi frame, 6% mỗi turn) vào CUỐI request. Prefix đã cache giữ nguyên từng byte. Không gọi thêm model, không thêm I/O, chỉ dùng text model đã thấy và chỉ khi archive còn truy xuất được. File đã bị `edit`/`write`/`apply_patch` sau lần đọc thì không khôi phục nội dung cũ mà báo cần đọc lại.
- Chưa kiểm chứng: hiệu quả với model thật, token/độ trễ thực tế trên phiên dài, và độ chính xác với ngôn ngữ ngoài tập regex khai báo. Index ký hiệu là lexical, chưa dùng `@cosmew/code-intel`.

### Lưu ý khi nâng cấp

- `listSessions()` của SDK giờ trả cả phiên của dự án khác (kèm `scope`/`workspace`). ACP, web companion, màn hình Welcome và thống kê quota đã lọc bằng `isSessionInScope`; client bên ngoài cần tự lọc.
- Chưa kiểm chứng: trạng thái "waiting for permission" chỉ biết chắc cho phiên đang mở (lời nhắc quyền của phiên khác không được SDK liệt kê); số subagent nền chỉ đếm cho phiên thuộc dự án hiện tại hoặc chat chung; chưa chạy TUI thật qua PTY với nhiều dự án.

### Phát hành

- File nén release (`.tar.gz`, `.zip`) được đóng gói tất định (thứ tự entry, mtime theo commit, owner `0:0`, quyền chuẩn hoá, `gzip -n`, `zip -X`). Chạy lại job release cho cùng một commit giờ ra đúng SHA-256 đã đăng, nên không còn bị bước chống ghi đè chặn (ADR 0194).
- Ghi chú GitHub Release lấy từ `CHANGELOG.md`; release dừng ngay ở bước verify nếu phiên bản chưa có mục changelog.

### Lưu ý

- **Template hook `dangerous-command-guard` trên Windows:** template viết bằng cú pháp shell POSIX nên `cmd.exe` thoát với mã 1 và chỉ cảnh báo, chưa chặn được lệnh nguy hiểm. Các test live của template chỉ chạy ngoài Windows. Chưa sửa và chưa kiểm chứng trên máy Windows thật.

## [0.5.1] - 2026-12-10

### Lưu ý khi nâng cấp

- **Windows:** `/update` của v0.5.0 lỗi `spawn npm.cmd EINVAL`, nên cần chạy tay một lần: `npm install -g cosmew@latest`. Từ 0.5.1 trở đi `/update` dùng được.

### Sửa lỗi

- **`/update` trên Windows:** không thể ghi đè file `.exe` đang chạy, nên lệnh nâng cấp (npm/pnpm/yarn/bun) được giao cho một tiến trình PowerShell tách riêng. Tiến trình này chờ Cosmew thoát rồi mới chạy. Trạng thái mới `scheduled` báo đường dẫn file log.
- **Sandbox Linux (bwrap):** `CARGO_HOME` không còn bị `--tmpfs /tmp` che mất, nên cargo trong sandbox giữ được cache registry và không lỗi EROFS (ADR 0189).
- **Sandbox Linux (bwrap):** lỗi `bwrap: can't chdir to …` (thư mục làm việc nằm ngoài các mount của sandbox) giờ báo đúng là `SANDBOX_DENIED` thay vì `ok`.
- **`cosmew web`:** workspace chưa được tin cậy khởi động ở chế độ chỉ chat. Người dùng cấp quyền thư mục qua `POST /api/trust` (`allow_session` / `allow_always`, có cookie + CSRF). Server bind cổng trước khi thay đổi client, nên bind lỗi không để lại trạng thái dở dang (ADR 0190).
- **Compaction hooks:** `PreModelRequest`/`PostModelRequest` nhận đúng model được route, chạy lại khi fallback, và usage được tính theo từng model (ADR 0193, contract 1.114).

### Bảo mật

- **Đọc file bí mật qua `git` không còn được tự cho phép:** các option `--pretty`/`--format`/`--sort` đứng riêng không còn "nuốt" token phía sau. Trước đây `git show --pretty HEAD:.env` được tự chạy mà không hỏi, dù đọc `.env`. Lỗi này chưa từng nằm trong bản đã phát hành.
- **File bí mật (ADR 0191):** checkpoint không còn lưu nội dung cũ của file bí mật (`unrestorable: 'secret-file'`). Rewind/undo báo file đó không khôi phục được; receipt và hộp duyệt chỉ hiện số dòng `+N −M`.
- **Release CI:** bỏ `--clobber`. Khi chạy lại, asset đã đăng phải khớp SHA-256, chỉ asset còn thiếu mới được upload.

### Chưa kiểm chứng

- Bộ cập nhật Windows trên máy Windows thật.
- bwrap live trên Linux ngoài CI.
- `/update` trên Linux (đang chờ thông báo lỗi để chẩn đoán).
