# ADR 0193: Chuẩn hóa Hợp đồng `1.113`, Lõi Thực thi Agent, Nén Ngữ cảnh, SQLite `v17` & Tương đương Provider cho `v0.5.0`

- **Trạng thái:** Accepted (đợt triển khai Phase 2A–2D cho Cosmew `v0.5.0`; các cuộc gọi live tới AWS Bedrock inference profiles, Azure OpenAI/AI Foundry, xAI, Gemini 4 và làm mới OAuth/ADC 401 trực tiếp — **Needs verification** trên môi trường/tài khoản thật)
- **Ngày:** 2026-12-09
- **Phiên bản Contract:** `1.113` (nâng từ `1.112`; giữ tương thích ngược các phiên bản lịch sử trong `HeadlessEvent['contractVersion']`)
- **Phiên bản Schema SQLite:** `v17` (nâng từ `v16`)
- **Liên quan:** [ADR 0030](0030-context-window-and-turn-budgets.md), [ADR 0033](0033-durable-execution-and-steering.md), [ADR 0041](0041-media-attachments.md), [ADR 0054](0054-model-written-compaction.md), [ADR 0058](0058-subagent-architecture.md), [ADR 0072](0072-user-image-attachments.md), [ADR 0122](0122-cloud-providers-bedrock-vertex-azure.md), [ADR 0180](0180-agent-persistence-context-fidelity-and-quality.md), [ADR 0182](0182-compaction-persistence-token-efficiency-and-ui-craft.md), [ADR 0183](0183-invariant-compaction-cache-affinity-and-viewport-craft.md), [ADR 0186](0186-remove-verification-feature.md), [ADR 0188](0188-small-model-and-role-routing.md), [ADR 0192](0192-security-hardening-and-trust-invariants.md)

## Bối cảnh

Sau khi [ADR 0192](0192-security-hardening-and-trust-invariants.md) hoàn tất đợt gia cố bảo mật Phase 1, đợt kiểm toán sâu Phase 2 trên lõi thực thi (`@cosmew/contracts`, `@cosmew/core`, `@cosmew/models`, `@cosmew/persistence`, `@cosmew/agents`) chỉ ra các khiếm khuyết về bất biến đồng bộ hóa, độ tin cậy khi nén ngữ cảnh, tính chính xác của Continuation Ledger / Cache Telemetry, độ phủ provider thực tế, hiệu năng lưu trữ SQLite và ranh giới ngân sách/worktree của subagents:

1. **Hợp đồng dữ liệu (`@cosmew/contracts`):**
   - Tin nhắn người dùng (`messageSchema`) vẫn chặn cứng `'application/pdf'` dù đường ống media và provider đã hỗ trợ Native PDF.
   - `supportsFastMode` bật đại trà cho mọi model `anthropic`, chưa hỗ trợ `vertex-anthropic`, và giới hạn regex OpenAI ở `gpt-[56]` (bỏ sót `gpt-7+`).
   - Trường `GoalHostEvidence.verificationStatus` và các nhánh `hostGate`/fingerprint liên quan trở thành dead code sau khi [ADR 0186](0186-remove-verification-feature.md) gỡ bỏ Verification Engine.
   - Ngưỡng tự động nén hiệu lực (`COSMEW_AUTO_COMPACT_PCT`, `COSMEW_AUTO_COMPACT_TOKEN_LIMIT`) chỉ tồn tại trong `@cosmew/core`, khiến SDK và TUI không dùng chung một nguồn chân lý duy nhất.
2. **Đua lệnh & bất biến vòng lặp lõi (`@cosmew/core`):**
   - `deliverSteering()` gọi `this.turn.pending.shift()` sau điểm `await skills?.loadPrompt(...)`, có thể xóa nhầm phần tử kế tiếp hoặc vẫn giao tin đã bị thu hồi (`retractQueuedEntries` / `queueSteeringForNextTurn`).
   - Giao preemptive steering ngay ở `requests === 0` (`round === 0`) lệch bất biến với `reconstructTurn()` (`packages/persistence/src/journal-reconstruction.ts`) và `retractQueuedInput()`, khiến steering trước request đầu bị mất khỏi turn hiện tại và lặp lại vào `pendingInput` của turn kế tiếp.
   - `ExecutionGate.conflicts()` cho phép khóa wildcard `{kind: 'shared'}` (`keys.size === 0` như `glob`/`grep`/`lsp` không path) chạy song song với `{kind: 'exclusive-keys'}` (`edit`/`write`/`apply_patch`), tạo race đọc-ghi trên cùng workspace.
3. **Nén ngữ cảnh, ngưỡng áp lực & tính bền vững (`@cosmew/core`):**
   - Auto-compaction ở `round === 0` (`!inTurn`) truyền cả `this.user` vào `cachePrefix.messages`, làm rò rỉ prompt chưa commit vào durable snapshot (`throughRevision = normalized.length`) và lặp prompt sau khi nén.
   - Khi người dùng đặt `COSMEW_AUTO_COMPACT_PCT` trong `(80%, 85%]`, `applyPressureRecut` và nhánh rút tool `SAFETY_LIMITS.contextReserve` vẫn so cứng với `80%`, cắt tool trước khi auto-compaction kịp chạy.
   - Định tuyến model nén sang model cửa sổ nhỏ hơn (`routedWindow < primaryWindow`) âm thầm vứt đầu hội thoại (`[Older exchanges omitted...]`) thay vì fallback sang primary model; một lỗi mạng/429 tạm thời có thể làm tắt `modelCompactionOff` cho cả turn; extractive fallback bị chặn khi `< 3` user messages hoặc sau mid-turn compaction trước đó; lỗi persistence ở `commitMidTurnCompaction()` làm rơi sự kiện `completed` của turn đã commit; và `PreModelRequest` / `PostModelRequest` không ghi nhận đúng `target.selection.modelId` hay tổng usage khi fallback sang primary.
4. **Continuation Ledger & Cache Telemetry (`@cosmew/core`):**
   - `visibleCheckIndexed` chỉ nhận `exec_command`, không nhận check hoàn tất qua `write_stdin`, làm chèn `integrityFrame` thừa phá KV-cache.
   - `check.stale` và điều kiện `resolve` so theo `check.seq` thay vì `check.startedSeq`, khiến lệnh test bắt đầu trước khi sửa file nhưng poll kết quả sau khi sửa file bị đánh dấu nhầm là tươi/đã giải quyết lỗi.
   - `boundedCommand` cắt theo `slice(0, 200)` có thể xé đôi cặp UTF-16 surrogate pair.
   - `CacheTelemetry.finish()` không trừ `cacheWriteTokens` khi tính `uncachedInputTokens`, lệch với `usage-pricing.ts`.
5. **Provider Parity, SQLite `v17` và Subagents (Phase 2B–2D):**
   - Cần đồng bộ phân loại `CONTEXT_LIMIT`, AWS Bedrock inference profiles, Native PDF xuyên suốt adapters, Azure OpenAI/Foundry, xAI, Gemini 4, tự làm mới thông tin xác thực trên HTTP 401, tối ưu WAL/concurrency/indexes/pruning trên SQLite `v17`, và siết chặt kế thừa ngân sách cùng vòng đời Git worktrees của subagents.

## Quyết định

### 1. `@cosmew/contracts` (`CONTRACT_VERSION = '1.113'`)

- Nâng `CONTRACT_VERSION` từ `'1.112'` lên **`'1.113'`**.
- **Native PDF cho tin nhắn người dùng (`packages/contracts/src/models.ts`):** Gỡ rào chặn `application/pdf` trên `role === 'user'` trong `messageSchema`, giữ kiểm tra hợp lệ `attachmentSchema` (`ATTACHMENT_MIMES`, tối đa 8 tệp đính kèm, base64 chuẩn không rỗng, độ dài giải mã không vượt `MAX_ATTACHMENT_BYTES = 20 MiB`). Byte đính kèm của người dùng tiếp tục giữ tính chất tạm thời trong request, không bao giờ ghi vào journal.
- **Chuẩn hóa `supportsFastMode` (`packages/contracts/src/models.ts`):**
  - Thu hẹp Anthropic từ mọi model sang dòng Claude 4+ hỗ trợ `speed: 'fast'` (`/^claude-(?:opus|sonnet|haiku)-(?:[4-9]|[1-9]\d)(?:[.-]\d+)?(?:[-@].+)?$/i`), đồng thời mở hỗ trợ cho `vertex-anthropic`.
  - Mở rộng regex dòng OpenAI từ `gpt-[56]` sang `gpt-([5-9]|[1-9]\d)` (hỗ trợ `gpt-7+`), tiếp tục loại trừ hậu tố `-nano` và `-chat*`.
- **Dọn dead code Verification trong `/goal` (`packages/contracts/src/goals.ts`, `packages/core/src/automation/goal-runner.ts`):** Gỡ trường `GoalHostEvidence.verificationStatus` và nhánh kiểm tra/fingerprint chết tương ứng trong `GoalRunner`.
- **Nguồn chân lý duy nhất cho ngưỡng nén (`packages/contracts/src/telemetry.ts`):** Xuất `AUTO_COMPACT_MIN_FRACTION`, `AUTO_COMPACT_MAX_FRACTION`, hàm `effectiveAutoCompactThreshold(window, env?)` và trường tùy chọn `autoCompactThresholdTokens?: number` trên `requestContextSchema` để Core, SDK và TUI tính ngưỡng nén đồng nhất.

### 2. `@cosmew/core` — Vòng lặp Agent, Compaction, Continuation Ledger & Cache Telemetry

- **An toàn `deliverSteering()` (`packages/core/src/agent/turn.ts`):** Sau `await skills?.loadPrompt(...)`, tra lại đúng tham chiếu `const index = this.turn.pending.indexOf(item)`; nếu `index === -1` (đã bị thu hồi hoặc chuyển sang hộp thư turn sau) thì bỏ qua; nếu còn thì `splice(index, 1)` đúng phần tử đó.
- **Bất biến giao steering (`packages/core/src/agent/turn.ts`):** Chỉ gọi `deliverSteering()` khi `requests > 0` (`shouldDeliverPending = () => requests > 0 && this.turn.pending.length > 0`), khớp tuyệt đối với `journal-reconstruction.ts` và `retractQueuedInput()`. Steering preemptive đến trước request 0 sẽ preempt stream đầu tiên (ghi `model.requested` #1) rồi được giao đúng chuẩn trước `model.requested` #2, không mất và không lặp.
- **Khóa thực thi `ExecutionGate` (`packages/core/src/agent/tool-runtime.ts`):** Trong `conflicts(a, b)`, mọi khóa wildcard `{kind: 'shared'}` có `keys.size === 0` (quét toàn workspace như `grep`/`glob` hoặc `lsp` không path) xung đột với mọi `{kind: 'exclusive-keys'}` (`edit`/`write`/`apply_patch`). Hai khóa `{kind: 'shared'}` vẫn chạy song song bình thường.
- **Chặn rò rỉ prompt hiện tại khi nén ở `round === 0` (`packages/core/src/agent/turn-projector.ts`):** Khi `!inTurn`, loại `taskMessage` và `current` (gồm `this.user`) khỏi `cachePrefix.messages` trước khi gọi `compactWithModel`, chỉ truyền tiền tố lịch sử của các turn đã commit tới hết `normalized`.
- **Đồng bộ ngưỡng `COSMEW_AUTO_COMPACT_PCT` (`packages/core/src/agent/turn-projector.ts`, `model-compaction.ts`):**
  - `applyPressureRecut` dùng `compactThreshold = autoCompactThreshold(this.window)` thay vì hằng số `0.8`.
  - Kiểm tra rút tool `contextReserve` dùng trần hiệu lực `Math.max(this.window * SAFETY_LIMITS.contextReserve, Math.min(this.window, compactThreshold + Math.floor(this.window * 0.05)))`, bảo đảm auto-compaction ở 85% luôn chạy trước ngưỡng rút tool ở 90%.
- **Khả năng chịu lỗi của nén ngữ cảnh (`packages/core/src/context/model-compaction.ts`, `compaction.ts`, `turn-projector.ts`, `turn.ts`, `compact.ts`):**
  - **Small-window fallback:** Khi `routedWindow < primary.window`, `summarizeWithCompactionRouting` truyền `disallowHistoryOmission: true`; nếu lịch sử không vừa `routedWindow` mà không vứt đầu hội thoại, ném `CONTEXT_LIMIT` để fallback an toàn sang primary model thay vì âm thầm tạo `[Older exchanges omitted...]`.
  - **Transient retry & chống khóa cứng:** `summarizeWithModel` retry nhẹ 1 lần (backoff 200–500 ms, tôn trọng `AbortSignal`) khi gặp lỗi `RATE_LIMIT` / `TRANSPORT` có `retryable: true` (chưa nhận text/usage). `TurnProjector` chỉ đặt `modelCompactionOff = true` sau lỗi không retryable hoặc `>= 2` lỗi transient liên tiếp.
  - **Nới extractive fallback:** `compactHistory` chấp nhận nén các lịch sử `< 3` user messages nhưng có `>= 4` messages kèm tool outputs khi việc nén thực sự giảm số token; `TurnProjector` hỗ trợ extractive fallback ngay cả sau một lần mid-turn compaction trước đó (`this.base !== undefined`) nếu lần model compaction kế tiếp thất bại.
  - **Bảo toàn sự kiện `completed`:** Bọc `this.projector.commitMidTurnCompaction(...)` trong `try/catch` tại `TurnRun.complete()` để lỗi ghi snapshot tạm thời không làm mất sự kiện hoàn tất của turn đã commit; lưu đĩa trước khi cập nhật `state.snapshot`.
  - **Hook và usage theo đích nén:** Từ contract `1.114`, mỗi model nén chạy `PreModelRequest` riêng với `model` và `provider_id` của đích. Fallback sang model chính chạy lại hook trước khi gửi. `PostModelRequest` báo trạng thái và usage của lần đã gửi, còn tổng usage giữ attribution theo từng provider/model.
- **Continuation Ledger & Cache Telemetry (`packages/core/src/context/continuation-ledger.ts`, `packages/core/src/agent/cache-telemetry.ts`):**
  - `visibleCheckIndexed` chấp nhận check hoàn tất qua `write_stdin` (đối chiếu `call.id === check.callId` và `session_id`), tránh chèn `integrityFrame` thừa phá KV-cache.
  - Tính `check.stale = check.startedSeq < lastWrite` và điều kiện resolve `check.startedSeq > lastWrite && prior.seq < check.startedSeq`, đồng nhất với `lesson-mistakes.ts`.
  - `boundedCommand` kiểm tra high surrogate tại ranh giới index 200 để không bao giờ cắt gãy UTF-16 surrogate pair.
  - `CacheTelemetry.finish()` tính `uncachedInputTokens = Math.max(0, inputTokens - (cacheReadTokens ?? 0) - (cacheWriteTokens ?? 0))`, đồng nhất với `usage-pricing.ts`.

### 3. `@cosmew/models` — Provider Parity & Độ tin cậy Transport (Phase 2B)

- Chuẩn hóa nhận diện lỗi tràn cửa sổ ngữ cảnh (`CONTEXT_LIMIT`) đồng nhất xuyên suốt các adapter provider (OpenAI, Anthropic, Gemini, Bedrock, Vertex, Azure, xAI, gateway OpenAI-compatible).
- Hỗ trợ AWS Bedrock inference profiles (cross-region / application profiles), Native PDF cho cả user và tool attachments trên các giao thức hỗ trợ, tương thích đầy đủ Azure OpenAI / AI Foundry (`responses` và `chat`), xAI, dòng Gemini 4, và tự làm mới token xác thực (OAuth / Google ADC) một lần có kiểm soát khi gặp HTTP 401. (**Needs verification** đối với các cuộc gọi live trên hạ tầng đám mây tương ứng.)

### 4. `@cosmew/persistence` — SQLite `v17` (Phase 2C)

- Nâng schema SQLite lên `v17` với cấu hình WAL/busy-timeout và đồng thời hóa an toàn hơn, bổ sung các chỉ mục truy vấn nóng (conversations/events/usage/subagents) và cơ chế pruning dữ liệu lịch sử/archive có giới hạn rõ ràng, giữ nguyên khả năng tương thích ngược khi mở lại cơ sở dữ liệu `v1`–`v16`.

### 5. `@cosmew/agents` — Subagents Budget & Worktrees (Phase 2D)

- Chuẩn hóa tính toán và thực thi ngân sách kế thừa (turns, tool calls, tokens, thời gian, chi phí ước tính) giữa parent và subagent con, kết hợp dọn dẹp/cô lập vòng đời Git worktrees an toàn hơn khi subagent hoàn tất, hủy bỏ hoặc gặp lỗi.

## Hệ quả & Xác minh

- **Kiến trúc & phụ thuộc:** Không thêm dependency edge mới giữa các package (tuân thủ nghiêm `docs/architecture/dependency-rules.md`), không thêm dependency npm mới.
- **Tương thích hợp đồng:** Nâng `CONTRACT_VERSION` sang `'1.113'` yêu cầu cập nhật union `HeadlessEvent['contractVersion']` (giữ `'1.112'` trong danh sách lịch sử) và các bài test/snapshot ghim `'1.112'`, cùng các bài test cũ kiểm tra hành vi tiền-vá (`ExecutionGate` cho `grep`/`glob` chồng lên `edit`, `uncachedInputTokens` không trừ `cacheWriteTokens`, `verificationStatus` trong `GoalRunner`, `supportsFastMode` với `vertex-anthropic`/`gpt-50`, và preemptive steering trước request 0).
- **Xác minh:**
  - Bộ regression test cho Phase 2A (`tests/contracts/phase2-core-compaction.test.ts`, `tests/contracts/continuation-ledger.test.ts`, `tests/contracts/role-model-routing.test.ts`) kiểm chứng trực tiếp mọi lỗi đã vá trên `Conversation`, `TurnProjector`, `ExecutionGate`, `compactConversation`, `deriveContinuationLedger`, `missingLedgerItems`, `CacheTelemetry`, `GoalRunner` và `@cosmew/contracts`.
  - Xác minh tổng thể toàn repo (`bun run typecheck`, `bun run lint`, `bun test apps`, `bun test tests`, `branding-guard.test.ts`) do Coordinator thực hiện trên host sau khi ghép đủ Phase 2A–2D.
  - **Needs verification:** Gọi API live với Native PDF, Fast Mode trên `vertex-anthropic` & `gpt-7+`, AWS Bedrock inference profiles, Azure AI Foundry, xAI, Gemini 4 và luồng tự làm mới HTTP 401 trên tài khoản thực.
