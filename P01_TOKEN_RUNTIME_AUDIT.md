# P01 — Kiểm Toán Toàn Diện Hiệu Quả Token & Hiệu Năng Runtime (Comprehensive Token & Runtime Efficiency Audit)

- **Dự án / Repository:** Hannes / Cosmew (`/Users/huynh/codes/hannes`)
- **Mốc mã nguồn kiểm toán:** `HEAD 9a415469` (`CONTRACT_VERSION = '1.98'`, `REMOTE_IPC_PROTOCOL_VERSION = 6`, SQLite `user_version = 13`)
- **Ngày thực hiện:** 2026-12-03
- **Môi trường đối chiếu tại chỗ:** `bun 1.4.4` (macOS arm64), `codex-cli 0.167.0`, `opencode v2.4.1`
- **Chế độ kiểm toán:** **Chỉ đọc (Read-only Audit)** — không chỉnh sửa mã nguồn, không refactor, không cài thêm MCP, không thay đổi kiến trúc hay working tree đang mở.

---

## Quy Ước Phân Loại Bằng Chứng (Epistemic Discipline)

Để đảm bảo tính trung thực khoa học tuyệt đối cho nghiên cứu P01 → P05 và tránh tự tạo số liệu benchmark, toàn bộ báo cáo phân tách nghiêm ngặt 4 nhãn bằng chứng:

| Nhãn | Ý nghĩa |
| :--- | :--- |
| **`[CODE-VERIFIED]`** | Kết luận khẳng định trực tiếp từ đọc mã nguồn thực tế tại `HEAD 9a415469`, kèm đường dẫn file và số dòng cụ thể. |
| **`[MEASURED-STATIC]`** | Số đo thực tế thu được bằng phép đo tĩnh chỉ-đọc trên `HEAD 9a415469` (kích thước byte file, wire JSON của descriptors, số dòng guidance). Không phải kết quả chạy live LLM. |
| **`[MEASURED-HISTORICAL]`** | Số liệu đã lưu sẵn trong tài liệu/ADR của repository từ các đợt chạy trước (ghi rõ ngày, điều kiện đo synthetic hay live, và giới hạn). |
| **`[HYPOTHESIS]`** | Suy luận định lượng về mức tiết kiệm token, tỷ lệ cache hit/miss, RSS hay độ trễ runtime chưa được đo trực tiếp trên model/workload thật — cần kiểm chứng thực nghiệm ở **P02** và **P05**. |

---

## Tóm Tắt Điều Hành (Executive Summary)

Qua kiểm toán toàn bộ 11 packages (`core`, `models`, `tools`, `agents`, `mcp`, `code-intel`, `workspace`, `persistence`, `sdk`, `security`, `contracts`) và 2 ứng dụng (`apps/cli`, `apps/tui`), Cosmew đã có nền tảng kiến trúc đáng kể so với nhiều harness mã nguồn mở: streaming TUI theo cửa sổ bằng OpenTUI + Solid, tách tiến trình backend daemon qua Unix socket, đóng băng built-in tool offers, `compactModelVisibleHistory`, micro-pruning 40k/20k, `output-archive` có truy hồi, `fork_context` chia sẻ prefix cache, R05 Continuation Ledger, R07 JIT Lessons, và R01 Host Verification.

Tuy nhiên, kiểm toán phát hiện **24 nút thắt và khuyết tật có bằng chứng mã nguồn rõ ràng** giải thích tại sao Cosmew có nguy cơ tiêu tốn nhiều token, phá prompt cache, tăng đột biến CPU/I/O và phình RAM hơn mục tiêu vượt Codex CLI và OpenCode trên cùng một model:

1. **Phá Provider Prompt Cache nghiêm trọng (Cụm lỗi Token đắt nhất):**
   - `TurnRun.loadProjectMessages()` nhồi các khối **biến thiên theo từng turn** (`skillBodies`, `@file:line`, `SessionStart` hook chỉ tồn tại ở Turn 1, `UserPromptSubmit` hook, nested `AGENTS.md`, `MEMORY.md` đổi thứ tự) vào **`projectMessages` ở ĐẦU mảng `messages` (trước toàn bộ lịch sử)** → làm miss 100% message cache xuyên turn ([turn.ts#L798-L866](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L798-L866), [turn.ts#L963](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L963)).
   - Mảng `tools[]` **thay đổi ngay giữa turn** khi `tool_search` kích hoạt MCP tools ([engine.ts#L35-L45](file:///Users/huynh/codes/hannes/packages/core/src/agent/engine.ts#L35-L45), [mcp.ts#L183-L194](file:///Users/huynh/codes/hannes/packages/tools/src/handlers/mcp.ts#L183-L194)) hoặc khi R01 bật động `verify_qa`/`verify_http`/`verification_plan` ([turn.ts#L934-L946](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L934-L946), [verification.ts#L764-L805](file:///Users/huynh/codes/hannes/packages/core/src/agent/verification.ts#L764-L805)) → phá 100% KV cache trên cả Anthropic và OpenAI.
   - `runtimeNotices` và `WeakMap` (`prunedToolOutputs`/`truncatedToolOutputs`) chỉ sống trong 1 `TurnRun` rồi biến mất ở Turn kế tiếp; `truncateToolResults()` còn cắt đè vào `inheritedHistory` của `fork_context` ([turn.ts#L1091-L1105](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L1091-L1105)).
   - OpenAI Responses luôn đặt `store: false` và **không dùng `previous_response_id`**, gửi lại toàn bộ prompt mọi round ([adapter.ts#L995](file:///Users/huynh/codes/hannes/packages/models/src/adapter.ts#L995)).
2. **Lãng phí Token đầu vào, Tool Output & R01 Overhead:**
   - 26 built-in tools + 4 verification tools chiếm **`23,158 B`** wire JSON (`[MEASURED-STATIC]`, ~7,720 est. tokens theo `bytes/3`), riêng `verify_terminal` (4,495 B) + `verify_http` (2,735 B) chiếm `7,230 B`. `Shift+Tab` sang `permissionMode='plan'` vẫn lộ toàn bộ write/exec tools.
   - Không có nén log command (kiểu RTK); `test-summary.ts` không nén output gửi model; `plainTerminalText()` đổi `\r` thành `\n` làm nổ progress bar ([output.ts#L122](file:///Users/huynh/codes/hannes/packages/tools/src/exec/output.ts#L122)).
   - `ReadLedger` chỉ làm edit-freshness guard; `TurnTools.markUnchanged` chỉ dedup trong 1 turn theo raw JSON (không cross-turn, không range-containment) và vẫn đọc đĩa trước khi thay `UNCHANGED`.
   - Bẫy R01: chỉ cần user cài sẵn bất kỳ browser MCP nào trong `~/.cosmew/mcp.json`, chế độ `adaptive`/`strict` tự bật **Interactive QA Subagent** cho mọi turn có sửa file kể cả backend/CLI ([verification.ts#L702-L721](file:///Users/huynh/codes/hannes/packages/core/src/agent/verification.ts#L702-L721)).
   - **2 bug chức năng trực tiếp ảnh hưởng ngữ cảnh:** `InstructionReader` chặn cứng toàn bộ `@import` và `.cosmew/.claude/rules/*.md` ở runtime thật ([instructions.ts#L42](file:///Users/huynh/codes/hannes/packages/tools/src/handlers/instructions.ts#L42)); `PROTECTED_PRUNE_TOOLS` ghi sai tên `'plan_update'` và `'question'` thay vì `'update_plan'` và `'request_user_input'` ([builder.ts#L113-L115](file:///Users/huynh/codes/hannes/packages/core/src/context/builder.ts#L113-L115)).
3. **Điểm nghẽn Runtime (CPU, I/O, RAM, Startup, Subprocess):**
   - **`buildRemoteSnapshot()` (P0 CPU/I/O Storm):** trên mỗi state tick, daemon gọi lại cả 65+ getter đồng bộ — kích hoạt N+1 SQL cho tới 200 sessions + `recover()` thrashing cache 16-entry + `JSON.parse` tới 64 MiB checkpoint preimages + `flock` đọc đĩa memories/lessons/themes ([host.ts#L48-L130](file:///Users/huynh/codes/hannes/packages/sdk/src/remote/host.ts#L48-L130), [host.ts#L343-L371](file:///Users/huynh/codes/hannes/packages/sdk/src/remote/host.ts#L343-L371)).
   - **Startup chặn cứng 500–650 ms:** `queryTerminalBackground()` chờ cứng `setTimeout(finish, 500)` sau khi nhận OSC 11 và chạy tuần tự sau `connect()` + `import('@cosmew/tui')` ([terminal-background.ts#L55-L78](file:///Users/huynh/codes/hannes/apps/tui/src/theme/terminal-background.ts#L55-L78)).
   - **RAM Leaks & nguy cơ sập IPC 32 MiB:** `activeSession.messages` giữ nguyên base64 attachments (trần SQLite 64 MiB) đẩy qua Unix socket có khung giới hạn `MAX_FRAME_BYTES = 32 MiB`; các `Map` (`permissions`, `sessionDiffSnapshots` 8 MiB/session, `activeConversations`) tăng vô hạn suốt đời daemon.
   - **I/O & Subprocess Storm:** SQLite `PRAGMA synchronous=FULL` trong WAL ép `fsync()` mỗi 250 ms streaming và mỗi pha `tool_audit`; R01 spawn tới **~48 tiến trình `git`/turn** với `core.untrackedCache=false` và `core.ignoreStat=false`.

---

## 1. Truy Vết Toàn Bộ Vòng Đời Request (End-to-End Request Lifecycle)

### 1.1 Sơ đồ Luồng Vòng Đời Request `[CODE-VERIFIED]`

```mermaid
flowchart TD
    U["User Input (TUI / CLI exec / ACP)"] --> IPC["RemoteCosmewClient -> Unix Socket -> CosmewIpcHost"]
    IPC --> CS["Conversation.send() (engine.ts:251)"]
    CS --> TB["TurnRun.begin() (turn.ts:725)\nrecover SQLite + journal + loadProjectMessages()"]
    TB --> LOOP{"TurnRun.loop()\nround = 0, 1, ..."}
    LOOP --> PR["TurnRun.prepareRequest() (turn.ts:905)\n1. recover + ContinuationLedger + Lessons + R01 sync\n2. offeredTools (builtin frozen + live MCP + R01 dynamic)\n3. compose(projectMessages + visible + task + current)\n4. compactModelVisibleHistory + pruneOldToolOutputs\n5. autoCompact (>=85%) -> truncateToolResults\n6. tool withdrawal (>=85%) / integrity pass / lesson suffix"]
    PR --> AD["ProviderAdapter.options() & doStream() (adapter.ts:699)\nAnthropic / Vertex / OpenAI Responses / Chat / Gemini / Bedrock"]
    AD --> ST["Interleaved Streaming & Preemption (turn.ts:1554)\nPromise.race(modelStream, ProgressQueue, steerPreempt)"]
    ST --> TC{"toolCallComplete?"}
    TC -- "Có (Eager Dispatch)" --> EG["TurnTools.dispatch() -> ExecutionGate\nshared | exclusive-keys | barrier (turn-tools.ts:92)"]
    EG --> TD["ToolDispatcher.invoke() (dispatcher.ts / orchestrator.ts)\nvalidate -> canonicalize -> policy -> approval\n-> revalidate -> audit -> exec -> redact -> archive"]
    TD --> MU["TurnTools.markUnchanged() (in-turn only)\n+ journal tool.result"]
    MU --> DR["Drain ordered tool results -> append steps"]
    TC -- "Không" --> DR
    DR --> CHK{"Follow-up checks?\n(calls / retry / length / pause_turn /\nsteer / artifact / stop-hook / lesson)"}
    CHK -- "Tiếp tục" --> LOOP
    CHK -- "Muốn kết thúc" --> R01{"R01 Verification bật?\n(off / light / adaptive / strict)"}
    R01 -- "Bật" --> VPIPE["1. refresh (git fingerprint) + Adaptive Risk\n2. Dev Server Bootstrap (nếu web UI)\n3. Passive Reviewer hoặc QA Subagent (2-8 steps)\n4. Diagnostics + Repair Loop (0-3 rounds)\n5. QA Summary Rewrite (+1 full-context call)"]
    VPIPE -- "Cần sửa / viết lại" --> LOOP
    VPIPE -- "Đạt / Dừng" --> DONE["TurnRun.complete() (turn.ts:1980)\nSQLite complete + state.messages"]
    R01 -- "Off" --> DONE
    DONE --> POST["Post-turn Hooks:\n- extractAutoMemories() (nếu bật, block <=15s)\n- GoalRunner / SessionScheduler loop\n- buildRemoteSnapshot() -> IPC push"]
```

### 1.2 Giải phẫu Chi tiết Từng Pha `[CODE-VERIFIED]`

1. **Khởi tạo & Nạp ngữ cảnh đầu Turn (`Conversation.send` → `TurnRun.begin`)**:
   - `Conversation.send()` ([engine.ts#L251-L283](file:///Users/huynh/codes/hannes/packages/core/src/agent/engine.ts#L251-L283)) khóa single-turn (`this.running`), parse `messageSchema`, khởi tạo `TurnRun`.
   - `TurnRun.begin()` ([turn.ts#L725-L796](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L725-L796)) gọi `store.recover(host.id)` để phục hồi `messages`, `task`, `snapshot`, `pendingInput`; ghi journal `store.beginExecution()` (bỏ `attachments` của user vì ảnh user là ephemeral, [turn.ts#L750](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L750)); chụp 1 lần `this.initialRecoveryMessage` ([turn.ts#L763](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L763)).
   - Gọi `loadProjectMessages()` ([turn.ts#L798-L866](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L798-L866)) lắp đặt `this.projectMessages` (toàn bộ có `role: 'user'`, không đưa vào system prompt vì trust boundary) theo đúng thứ tự: (1) `projectContext.load()`, (2) `skills.instructions()`, (3) `contextNotes()` (custom agents), (4) `memories.context()` (`MEMORY.md`), (5) `skillBodies` + `@file:line` của `[...carried, user]`, (6) `SessionStart` hook (1 lần/conversation qua `claimSessionStartHooks()`), (7) `UserPromptSubmit` hook. Nếu là subagent `fork_context: true`, bỏ qua `loadProjectMessages()` và kế thừa `forked.projectMessages` + `forked.messages` ([turn.ts#L773-L776](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L773-L776)).
   - Cửa sổ khả dụng: `this.window = Math.max(1, (modelWindow ?? 128_000) - (maxOutputTokens ?? 0))` ([turn.ts#L783-L788](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L783-L788)).

2. **Tái dựng Ngữ cảnh Mỗi Round (`TurnRun.prepareRequest`, [turn.ts#L905-L1189](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L905-L1189))**:
   - Đọc lại `store.recover()`, dẫn xuất `ContinuationLedger`, cập nhật `LessonTurn`, đồng bộ R01 `verification.sync()` (khi `round > 0` hoặc có steering).
   - Chọn `offered` tools: built-in được đóng băng 1 lần (`Conversation.builtinToolOffers`, [engine.ts#L130-L136](file:///Users/huynh/codes/hannes/packages/core/src/agent/engine.ts#L130-L136)), nhưng `liveToolOffer` (`mcp__*`, `tool_search`, `mcp_resource`, `skill`, `request_user_input`, `exit_plan_mode`, [engine.ts#L35-L45](file:///Users/huynh/codes/hannes/packages/core/src/agent/engine.ts#L35-L45)) luôn lấy live, rồi nối tiếp `verification.toolOffers(...)` ([turn.ts#L934-L946](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L934-L946)).
   - Lắp `source = compose()` ([turn.ts#L961-L970](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L961-L970)) → qua `modelVisibleHistory()` ([turn.ts#L1191-L1205](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L1191-L1205)) để áp `compactModelVisibleHistory()` + override từ `WeakMap` (`prunedToolOutputs`, `truncatedToolOutputs`).
   - Chạy lần lượt: `pruneOldToolOutputs()` ([turn.ts#L979-L989](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L979-L989)) → `compactGuidance` fallback (nếu `round === 0` tràn vì guidance) → `assertRequirementsFit()` → Auto-compaction ở `>= 0.85 * window` ([turn.ts#L1025-L1088](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L1025-L1088)) → Pressure `truncateToolResults()` ([turn.ts#L1091-L1105](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L1091-L1105)) → Rút toàn bộ `tools = []` nếu `used >= 0.85 * window && round > 0` hoặc throw `CONTEXT_LIMIT` nếu `>= window` ([turn.ts#L1109-L1118](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L1109-L1118)) → Final integrity pass (`missingLedgerItems`) → `LessonTurn` hints/correction ở đuôi `history` ([turn.ts#L1125-L1166](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L1125-L1166)).

3. **Chuyển đổi Wire Protocol & Streaming (`ProviderAdapter`, [adapter.ts#L699-L1319](file:///Users/huynh/codes/hannes/packages/models/src/adapter.ts#L699-L1319))**:
   - Đặt `maxRetries: 0` cho Vercel AI SDK ([adapter.ts#L1087](file:///Users/huynh/codes/hannes/packages/models/src/adapter.ts#L1087)) để tự quản lý retry. Compile mọi tool JSON schema qua Ajv nhưng bypass runtime validate của SDK để trả lỗi `INVALID_INPUT` chuẩn qua `ToolRouter` ([adapter.ts#L914-L965](file:///Users/huynh/codes/hannes/packages/models/src/adapter.ts#L914-L965)).
   - 6 nhánh protocol: `anthropic` / `vertex-anthropic` (4 ephemeral breakpoints), `bedrock` (4 default cachePoints + SigV4), `responses` / `chatgpt-api` / `azure` responses (`store: false`, `prompt_cache_key`, `session_id`, `prompt_cache_retention: '24h'` trừ GPT-6+, `include: ['reasoning.encrypted_content']`, zstd > 256 KiB cho `chatgpt-api`), `chat` / compatible (DeepSeek `replayReasoning: true` + `prompt_cache_hit_tokens`, fast-path `enableChatDeltaValidation`), `gemini` / `vertex` (`thinkingConfig`, implicit caching).

4. **Thực thi Tool Song song & Bất biến Bảo mật (`TurnTools` + `ToolDispatcher`)**:
   - Trong lúc stream, ngay khi `toolCallComplete` đến, `handleEvent()` ([turn.ts#L1680-L1690](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L1680-L1690)) dispatch ngay qua `ExecutionGate` ([tool-runtime.ts#L43-L102](file:///Users/huynh/codes/hannes/packages/core/src/agent/tool-runtime.ts#L43-L102)) theo 3 mức lock ([turn-tools.ts#L92-L129](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn-tools.ts#L92-L129)): `shared` (read/search/explore/plan), `exclusive-keys` (write theo canonical path), và `barrier` (exec, non-parallel, foreground `worker`/`general`, browser probes, và mọi file-write khi R01 bật).
   - Mọi tool call đi đúng 1 cửa qua `ToolDispatcher` → `ToolOrchestrator`: validate → chuẩn hoá path (gồm path ngoài working roots, ADR 0092) → policy → approval → revalidate → audit (`requested`/`decided`/`completed`) → execute → redact → archive (`output-archive.ts`). Sau khi stream xong, `drain()` gom kết quả đúng thứ tự model-output và nối vào `this.steps`.

5. **Subagents, Verification (R01) & Termination**:
   - Subagents chạy qua `SubagentManager` ([subagents.ts](file:///Users/huynh/codes/hannes/packages/agents/src/subagents.ts)): 4 profiles (`explore`, `plan`, `worker`, `general`) + custom agents; hỗ trợ foreground, background, worktree, batch (max 12), và `fork_context`.
   - Trước khi hoàn tất turn, nếu R01 bật (`light`/`adaptive`/`strict`), chuỗi kiểm chứng 5 bước chạy tại [turn.ts#L629-L704](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L629-L704): refresh git fingerprint → dev server bootstrap → passive reviewer hoặc QA subagent → diagnostics & repair loop (0–3 rounds) → QA summary rewrite.
   - `TurnRun.complete()` ([turn.ts#L1980-L2033](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L1980-L2033)) ghi durable `this.steps` và `answer` (không ghi `runtimeNotices`!), sau đó `FutrynClient` chạy `afterTurnCompleted` (`extractAutoMemories` nếu bật, [client.ts#L3447-L3460](file:///Users/huynh/codes/hannes/packages/sdk/src/client.ts#L3447-L3460)), `GoalRunner` gọi `hostGate` + `ProviderGoalEvaluator`, và `CosmewIpcHost` phát `pushSnapshotNow()`.

---

## 2. Phân Tích Toàn Bộ 12 Nguồn Tiêu Thụ Token

### 2.1 Bảng Kiểm Kê Tổng Quan 12 Nguồn Token

| # | Nguồn tiêu thụ | Vị trí mã nguồn | Trần / Kích thước đo được | Mức kiểm soát hiện tại |
| :--- | :--- | :--- | :--- | :--- |
| 1 | **System / Developer Prompt** | [guidance.ts#L9-L96](file:///Users/huynh/codes/hannes/packages/core/src/agent/guidance.ts#L9-L96), [request-context.ts#L21-L41](file:///Users/huynh/codes/hannes/packages/core/src/agent/request-context.ts#L21-L41) | `[MEASURED-STATIC]` Full 26 tools: **4,653 B** (~1,551 tok `B/3`); Compact: **481 B** (~161 tok); `RECOVERY`: 187 B; `R01`: 214 B; `additionalInstructions` cap **16,384 B** | Trung bình — vẫn lặp nhiều nội dung với tool descriptions & user prompt |
| 2 | **Built-in & R01 Tool Schemas** | [dispatcher.ts#L46-L117](file:///Users/huynh/codes/hannes/packages/tools/src/dispatcher.ts#L46-L117), [handlers/index.ts#L20-L44](file:///Users/huynh/codes/hannes/packages/tools/src/handlers/index.ts#L20-L44) | `[MEASURED-STATIC]` 26 built-in: **14,659 B** (~4,887 tok `B/3`); +4 R01 tools: **+8,499 B** (~2,833 tok) → Tổng **23,158 B** (~7,720 tok `B/3` / ~5,790 tok `C/4`) | Trung bình — R01 probes quá lớn (`7,230 B`), 4 write tools trùng nhau, lộ tool khi `Shift+Tab` `plan` |
| 3 | **MCP Schemas & `tool_search`** | [handlers/mcp.ts#L13-L16](file:///Users/huynh/codes/hannes/packages/tools/src/handlers/mcp.ts#L13-L16), [mcp-schema.ts#L4-L15](file:///Users/huynh/codes/hannes/packages/tools/src/handlers/mcp-schema.ts#L4-L15) | `[CODE-VERIFIED]` Defer khi `>16` tools hoặc `>12 KiB`; nhưng `compileMcpSchema` **inline `$ref` phình tới `16 KiB`/tool**; max 64 tools kích hoạt/session | Yếu — không nén schema, kích hoạt làm **phá 100% KV cache** |
| 4 | **Skills Catalog & Bodies** | [skills.ts#L353-L406](file:///Users/huynh/codes/hannes/packages/workspace/src/skills.ts#L353-L406), [skill-parser.ts#L2](file:///Users/huynh/codes/hannes/packages/workspace/src/skill-parser.ts#L2) | `[CODE-VERIFIED]` Catalog cap **7,900 chars** (~2.67k tok `B/3`); mỗi skill body cap **65,536 B** (~21.8k tok); max 6 `/cmd` | Yếu ở quy mô lớn — ~100 skills làm tụt hết `description: ""`; đặt body ở `projectMessages` gây phá cache & mất ở Turn 2 |
| 5 | **Memory & Auto-Extraction** | [memories.ts#L294-L335](file:///Users/huynh/codes/hannes/packages/persistence/src/memories.ts#L294-L335), [memory-extraction.ts#L12-L187](file:///Users/huynh/codes/hannes/packages/core/src/context/memory-extraction.ts#L12-L187) | `[CODE-VERIFIED]` `MEMORY.md` cap **200 lines / 25,000 B** (~8.3k tok); `extractAutoMemories` (mặc định tắt) gửi tới **~11.5k input + 1k output tok/turn**, 0% cache | Trung bình — sort theo `usage_count` phá cache khi overflow; auto-extract lặp 80% cửa sổ 10 messages |
| 6 | **Project Context** | [project-context.ts#L251-L448](file:///Users/huynh/codes/hannes/packages/workspace/src/project-context.ts#L251-L448), [instructions.ts#L42](file:///Users/huynh/codes/hannes/packages/tools/src/handlers/instructions.ts#L42) | `[MEASURED-STATIC]` Repo Hannes: `CLAUDE.md` (28,478 B) + `AGENTS.md` (11,057 B) = 39,535 B → cắt ở cap mặc định **32,768 B** (max 65,536 B, ~10.9k–21.8k tok) | Trung bình — không cache mtime, nested `AGENTS.md` nhân đôi + phá cache; **bug chặn `@import` & rules** |
| 7 | **History & Token Estimation** | [builder.ts#L25-L50](file:///Users/huynh/codes/hannes/packages/core/src/context/builder.ts#L25-L50), [turn.ts#L947-L1005](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L947-L1005) | `[CODE-VERIFIED]` `Math.ceil(utf8Bytes(JSON)/3) + media` (ảnh = 1,600 tok); fallback window `128,000` | Không đồng nhất — over-estimate JSON/code (~35–80%), bỏ qua `providerReplay`/`reasoning`, synthetic notifications ở `role: 'user'` không bị prune |
| 8 | **Tool Outputs & Archive** | [limits.ts#L2-L13](file:///Users/huynh/codes/hannes/packages/tools/src/limits.ts#L2-L13), [orchestrator.ts#L196-L223](file:///Users/huynh/codes/hannes/packages/tools/src/orchestrator.ts#L196-L223) | `[CODE-VERIFIED]` `read`/`grep`: **50 KiB** (2k lines); `exec`: **16–56 KiB**; `web_fetch`/`mcp`/global: **60 KB**; `tool_output` page: **8–10 KB** | Yếu — không nén test/build/git log, `\r` thành `\n` nổ progress bar, `tool_output` tốn nhiều round-trip |
| 9 | **Reasoning / Thinking Replay** | [adapter.ts#L156-L203](file:///Users/huynh/codes/hannes/packages/models/src/adapter.ts#L156-L203), [models.ts#L340-L371](file:///Users/huynh/codes/hannes/packages/contracts/src/models.ts#L340-L371) | `[CODE-VERIFIED]` `providerReplay` cap **1 MiB** JSON / 2,048 parts / 512 KiB part; DeepSeek replay `reasoning_content` xuyên nhiều turn | Trung bình — không tính vào `contextSize()`, DeepSeek không strip reasoning của các turn cũ |
| 10 | **Retry & Continuation Loops** | [adapter.ts#L1113-L1192](file:///Users/huynh/codes/hannes/packages/models/src/adapter.ts#L1113-L1192), [turn.ts#L521-L704](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L521-L704) | `[CODE-VERIFIED]` 19 điểm gửi thêm LLM call: HTTP retry (4), stream/empty retry (5), overflow (1), `length` (2), `pause_turn`, artifact (1), stop hook (2), lesson (1), R01, exec fallback/json | Tốt ở kiểm soát số lần, nhưng toàn bộ retry/continuation đều gửi lại full prompt (hoặc miss cache khi rút tools) |
| 11 | **Compaction & Continuation Ledger** | [builder.ts#L107-L206](file:///Users/huynh/codes/hannes/packages/core/src/context/builder.ts#L107-L206), [model-compaction.ts#L27-L160](file:///Users/huynh/codes/hannes/packages/core/src/context/model-compaction.ts#L27-L160), [continuation-ledger.ts#L65-L67](file:///Users/huynh/codes/hannes/packages/core/src/context/continuation-ledger.ts#L65-L67) | `[CODE-VERIFIED]` Prune protect **40k** / min savings **20k**; compact ở **85%** (`output <= 4,096`); Ledger excerpts cap **16,384 tok** (~12.1% window) | Khá — nhưng `summarizeWithModel` 0% cache hit, `/compact` quên nén diffs, `WeakMap` prune mất sau turn, **bug tên 2 tool được bảo vệ** |
| 12 | **R01 Verification, Subagents & GoalRunner** | [verification.ts#L702-L805](file:///Users/huynh/codes/hannes/packages/core/src/agent/verification.ts#L702-L805), [verification-explorer.ts#L447-L952](file:///Users/huynh/codes/hannes/apps/cli/src/bootstrap/verification-explorer.ts#L447-L952), [goal-evaluator.ts#L54-L96](file:///Users/huynh/codes/hannes/apps/cli/src/bootstrap/goal-evaluator.ts#L54-L96) | `[CODE-VERIFIED]` R01 reserve tới **256k tok / 8 steps / 16 calls / 180s**; QA subagent 2–8 steps/lần (max 3 proactive + end-of-turn); GoalEvaluator 1–4 calls/turn (≤14.5 KB input) | Cần tối ưu mạnh — bẫy auto-interactive QA toàn cục, re-QA không share cache, QA image base64 không evict, `worker`/`general` không có default budget |

### 2.2 Số Đo Tĩnh Chi Tiết Tool Schemas (`[MEASURED-STATIC]` tại `HEAD 9a415469`)

Đo trực tiếp kích thước wire JSON `{name, description, inputSchema}` từ `ToolDispatcher`, `stdinHandler`, và `verification*Handler` (với `buildAgentToolDescription([])` chỉ gồm 4 built-in profiles, và 17 stub MCP tools để kích hoạt `tool_search`/`mcp_resource`):

| Nhóm / Tool | Capability | `desc` (B) | `schema` (B) | Tổng Wire (B) | Ước lượng `B/3` | Ước lượng `C/4` |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| **`verify_terminal`** *(R01)* | `process.execute` | 159 | **4,278** | **4,495** | 1,499 | 1,124 |
| **`verify_http`** *(R01)* | `network.fetch` | 119 | **2,562** | **2,735** | 912 | 684 |
| **`agent`** *(built-in, chưa custom agents)* | `agent.spawn` | **625** *(cap 1,950)* | 734 | **1,413** | 471 | 354 |
| **`exec_command`** | `process.execute` | 246 | 940 | **1,241** | 414 | 311 |
| **`apply_patch`** | `fs.write` | 246 | 608 | **908** | 303 | 227 |
| **`request_user_input`** | `user.input` | 114 | 658 | **833** | 278 | 209 |
| **`grep`** | `fs.read` | 168 | 588 | **805** | 269 | 202 |
| **`lsp`** | `code.intel` | 283 | 417 | **746** | 249 | 187 |
| **`mcp_resource`** | `mcp.call` | 157 | 515 | **727** | 243 | 182 |
| **`tool_search`** *(1 server; max 1,500 B desc)* | `agent.state` | 223 *(cap 1,500)* | 437 | **718** *(max ~2,000)* | 240 | 180 |
| **`verify_qa`** *(R01)* | `agent.spawn` | 195 | 448 | **695** | 232 | 174 |
| **`write_stdin`** | `process.execute` | 214 | 321 | **590** | 197 | 148 |
| **`memory`** | `agent.state` | 224 | 309 | **582** | 194 | 146 |
| **`verification_plan`** *(R01)* | `agent.state` | 103 | 411 | **574** | 192 | 144 |
| 16 built-in tools còn lại (`update_plan`, `multiedit`, `tool_output`, `web_fetch`, `read`, `edit`, `lsp_rename`, `inspect_settings`, `skill`, `agent_wait`, `web_search`, `write`, `exit_plan_mode`, `agent_message`, `glob`, `agent_close`) | hỗn hợp | 2,163 | 3,131 | **6,096** | 2,032 | 1,524 |
| **TỔNG 26 BUILT-IN TOOLS** | — | — | — | **14,659 B** | **4,887 tok** | **3,665 tok** |
| **TỔNG 4 VERIFICATION TOOLS (R01)** | — | — | — | **8,499 B** | **2,833 tok** | **2,125 tok** |
| **TỔNG CỘNG 30 EXPOSED TOOLS (chưa MCP)** | — | — | — | **23,158 B** | **7,720 tok** | **5,790 tok** |

> **Nhận xét `[MEASURED-STATIC]`:** Chỉ riêng 2 probe của R01 (`verify_terminal` + `verify_http`, dùng `z.toJSONSchema()` trực tiếp từ Zod schema sâu nhiều cấp) đã chiếm **`7,230 B`** — bằng **49.3%** tổng kích thước của tất cả 26 built-in tools cộng lại! Trên chính repository Hannes, chỉ cần mở phiên đầu tiên với R01 + probes, khung tĩnh (`30 tools: 23.2 KB` + `guidance: 4.65 KB` + `CLAUDE.md/AGENTS.md capped: 32.8 KB`) đã ngốn **`~60.6 KB` (~20,200 est. tokens theo `bytes/3`)** trước cả câu hỏi đầu tiên của người dùng (chưa kể Skills, `MEMORY.md`, và MCP tools).

### 2.3 Thống Kê Cấu Trúc Extra LLM Calls của R01 & Automation `[CODE-VERIFIED]`

| Kịch bản (1 turn chỉnh sửa code) | Extra Main LLM calls | Extra Reviewer / QA LLM calls | Tổng Extra LLM calls |
| :--- | ---: | ---: | ---: |
| `verification.mode = 'off'` (mặc định) | `0` | `0` | **`0`** |
| `light` / `adaptive` (không browser MCP, `independentReview: false`), check pass sẵn | `0` | `0` | **`0`** |
| `adaptive` (không browser MCP), thiếu check hoặc lỗi ở rủi ro medium/high | `1–4` (1–2 repair rounds, cap 4 steps) | `0` (`+1` nếu bật `independentReview`) | **`1–5`** |
| `adaptive` / `strict` + có Browser MCP (tự bật `interactive` QA), Web UI pass ngay | `0–2` (bootstrap server) + `0–1` (`qaSummaryNotice`) | `2–8` (1 chu kỳ QA) | **`2–11`** |
| `adaptive` / `strict` + `interactive` QA, phát hiện bug → sửa → re-QA | `2–4` (repair) + `0–1` (`qaSummaryNotice`) | `2–8` (QA #1) + `2–8` (QA #2, ràng buộc chung reserve `maxSteps=8`, `256k` tok, `180s`) | **`6–15+`** |
| `/goal` kết hợp `ProviderGoalEvaluator` (mặc định 12 turns, cap 50) | Toàn bộ vòng turn trên cùng session tích lũy history | `1–4` calls/turn (nested retry 2×2; `0` nếu `hostGate` chặn) | **`+12–24`** (12 turns) / **`+50–100+`** (cap 50) |

---

## 3. Phân Tích Trùng Lặp, Request Dư Thừa, Đọc File Lặp Lại & Phá Prompt Cache

### 3.1 Dữ Liệu Trùng Lặp (Duplication) `[CODE-VERIFIED]`

1. **Lặp chéo giữa System Prompt ↔ Tool Descriptions ↔ User Prompt**:
   - `memory`: lặp lại 5 quy tắc ở cả 3 nơi — `MEMORY_READ_GUIDANCE` 840 chars ([memories.ts#L27-L32](file:///Users/huynh/codes/hannes/packages/contracts/src/memories.ts#L27-L32)), description tool `memory` ([handlers/memory.ts#L17-L18](file:///Users/huynh/codes/hannes/packages/tools/src/handlers/memory.ts#L17-L18)), và header `MEMORY.md` ([persistence/src/memories.ts#L334](file:///Users/huynh/codes/hannes/packages/persistence/src/memories.ts#L334)).
   - `exec_command` (596 chars ở [guidance.ts#L42-L46](file:///Users/huynh/codes/hannes/packages/core/src/agent/guidance.ts#L42-L46) lặp lại chính sách sandbox/permission/proxy với [exec/command.ts#L60-L61](file:///Users/huynh/codes/hannes/packages/tools/src/exec/command.ts#L60-L61)), `update_plan`, `lsp`, `tool_search`, `mcp_resource`, `web_search`, `web_fetch`, `request_user_input`, 6 file tools (`read`/`edit`/`multiedit`/`write`/`glob`/`lsp`), `RECOVERY_INSTRUCTION` ↔ `recoveryContext`, và `plan`/`review` mode prompt.
2. **Nested `AGENTS.md`/`CLAUDE.md` nhân đôi**: Vừa được nối trực tiếp vào kết quả tool `read` ở Turn N (lưu bền trong `state.messages`, [startup.ts#L2101-L2156](file:///Users/huynh/codes/hannes/apps/cli/src/bootstrap/startup.ts#L2101-L2156)), vừa được load lại vào `projectMessages[0]` từ Turn N+1 ([startup.ts#L2241](file:///Users/huynh/codes/hannes/apps/cli/src/bootstrap/startup.ts#L2241), [turn.ts#L813](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L813)).
3. **Chồng chéo 3 tầng sau Compaction**: Model handoff summary ([model-compaction.ts#L42-L45](file:///Users/huynh/codes/hannes/packages/core/src/context/model-compaction.ts#L42-L45)) + host-appended `assembleHandoff` ([model-compaction.ts#L206-L227](file:///Users/huynh/codes/hannes/packages/core/src/context/model-compaction.ts#L206-L227)) + `ContinuationLedger` ([continuation-ledger.ts#L414-L474](file:///Users/huynh/codes/hannes/packages/core/src/context/continuation-ledger.ts#L414-L474)) lặp lại user constraints, file changes, và có thể lặp cùng 1 `[tool_output output_id=...]` tới **3 lần**.
4. **Final Integrity Pass bơm lại check cũ ngay khi vừa edit file**: `visibleCheck()` ([continuation-ledger.ts#L543](file:///Users/huynh/codes/hannes/packages/core/src/context/continuation-ledger.ts#L543)) trả `false` ngay khi `check.stale || check.resolved`, khiến `missingLedgerItems()` ([turn.ts#L1128-L1149](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L1128-L1149)) bơm lại nguyên văn Command + Exit Code + Excerpt của các lệnh cũ vào cuối `history` dù tool result gốc vẫn đang nằm nguyên trên context.
5. **Lặp ở lớp Automation & Memory**: `GoalRunner.turnPrompt()` lặp toàn bộ `state.objective` (≤ 4,000 chars) ở mọi iteration trên cùng session ([goal-runner.ts#L94-L103](file:///Users/huynh/codes/hannes/packages/core/src/automation/goal-runner.ts#L94-L103)); `extractAutoMemories()` không có cursor nên gửi trượt lại 10 messages cuối (lặp ~80% nội dung) qua LLM sau mỗi turn ([memory-extraction.ts#L134-L151](file:///Users/huynh/codes/hannes/packages/core/src/context/memory-extraction.ts#L134-L151)); `recoveryContext()` lặp 8 user requests gần nhất vốn đã có trong history/ledger ([progress.ts#L226-L239](file:///Users/huynh/codes/hannes/packages/core/src/agent/progress.ts#L226-L239)).

### 3.2 Đọc File Lặp Lại & Hạn Chế của `ReadLedger` `[CODE-VERIFIED]`

- `ReadLedger` ([read-ledger.ts#L1-L30](file:///Users/huynh/codes/hannes/packages/tools/src/runtimes/read-ledger.ts#L1-L30)) chỉ là `Map<path, sha256>` phục vụ **edit-freshness guard** (không lưu `mtime`, `size`, hay line ranges). `FileSystemRuntime.read()` luôn đọc đĩa và trả full trang (mặc định tối đa **2,000 lines / 50 KiB**, [limits.ts#L2-L5](file:///Users/huynh/codes/hannes/packages/tools/src/limits.ts#L2-L5)); thậm chí khi chỉ đọc slice 10 dòng trên file ≤ 8 MiB, `runRead` vẫn đọc trọn 8 MiB vào RAM để băm hash toàn file ([builtin/read.ts#L93-L110](file:///Users/huynh/codes/hannes/packages/tools/src/builtin/read.ts#L93-L110)).
- Notice rút gọn `UNCHANGED` nằm ở **`TurnTools.markUnchanged()`** ([turn-tools.ts#L24-L25](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn-tools.ts#L24-L25), [turn-tools.ts#L457-L471](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn-tools.ts#L457-L471)) với 4 lỗ hổng lớn:
  1. **Chỉ sống trong 1 turn** (`TurnTools` khởi tạo mới mỗi turn) → sang Turn T+1 đọc lại cùng file không đổi vẫn trả full tới 50 KiB dù nội dung cũ vẫn nằm trong context.
  2. **Khớp raw JSON `stable(call.input)`**: không chuẩn hóa `./a.ts` vs `a.ts`, không nhận diện bao hàm khoảng (`read(a.ts)` full rồi `read(a.ts, offset=10, limit=50)` hoặc 2 khoảng chồng lấn đều trả full lại).
  3. **Tốn đủ I/O trước khi dedup**: vẫn đọc đĩa (tới 8 MiB) + SHA-256 + `outputArchive.put()` trước khi core vứt kết quả thay bằng chuỗi `UNCHANGED` 147 chars.
  4. **`@file:line` không dedup với history**: `file-mentions.ts` chỉ dedup trùng khớp chính xác `[path, startLine, endLine]` trong cùng 1 prompt; ngoài ra vì đặt ở `projectMessages`, excerpt `@file:line` của Turn 1 biến mất ở Turn 2 khiến model phải gọi `read` lại.

### 3.3 Bản Đồ Provider Prompt Cache & 11 Cơ Chế Phá Cache Thực Tế `[CODE-VERIFIED]`

#### Kiến trúc cache theo từng họ Provider (`packages/models/src/adapter.ts`)
- **Anthropic / Vertex Anthropic** ([adapter.ts#L209-L296](file:///Users/huynh/codes/hannes/packages/models/src/adapter.ts#L209-L296)): Tối đa **4** breakpoints `{type: 'ephemeral'}` (**không set `ttl: '1h'`**, dùng mặc định **5 phút**), gắn tại: (1) tool cuối cùng, (2) system prompt, (3–4) 2 message gần nhất hợp lệ. Thứ tự hash prefix của Anthropic là `tools → system → messages`.
- **AWS Bedrock** ([adapter.ts#L298-L359](file:///Users/huynh/codes/hannes/packages/models/src/adapter.ts#L298-L359)): Tương tự Anthropic với 4 `cachePoint: {type: 'default'}`.
- **OpenAI Responses / ChatGPT API / Azure Responses** ([adapter.ts#L759-L768](file:///Users/huynh/codes/hannes/packages/models/src/adapter.ts#L759-L768), [adapter.ts#L972-L1013](file:///Users/huynh/codes/hannes/packages/models/src/adapter.ts#L972-L1013)): Gửi `promptCacheKey` (`futryn-<sha256>`), header `session_id`, `promptCacheRetention: '24h'` (trừ GPT-6+); nhưng luôn đặt **`store: false`** và **không dùng `previous_response_id`** (gửi full payload mỗi round).
- **OpenAI Chat / Compatible (DeepSeek, OpenRouter, xAI, Ollama)** & **Gemini / Vertex**: Không gửi `prompt_cache_key`, `x-grok-conv-id`, hay Gemini explicit `cachedContent` — phụ thuộc hoàn toàn vào implicit prefix caching.

#### Bảng 11 Tác Nhân Phá Cache (Cache Busting) đã Xác Minh trong Mã Nguồn

| Phạm vi | # | Tác nhân phá cache | Vị trí mã nguồn | Tầng bị invalidate |
| :--- | :---: | :--- | :--- | :--- |
| **Trong 1 Turn** | C1 | **`tool_search` kích hoạt MCP tools** làm thay đổi mảng `tools[]` (và chèn vào giữa theo thứ tự `cachedAvailable`, hoặc FIFO evict khi >64) | [engine.ts#L35-L45](file:///Users/huynh/codes/hannes/packages/core/src/agent/engine.ts#L35-L45), [mcp.ts#L110-L194](file:///Users/huynh/codes/hannes/packages/tools/src/handlers/mcp.ts#L110-L194) | **100% (`tools + system + messages`)** |
| **Trong 1 Turn** | C2 | **R01 thêm/bớt tool động giữa turn** (`verify_qa` sau lần edit đầu, `verify_http` sau khi có bg task, `verification_plan` khi vào correction) | [turn.ts#L934-L946](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L934-L946), [verification.ts#L764-L805](file:///Users/huynh/codes/hannes/packages/core/src/agent/verification.ts#L764-L805) | **100% (`tools + system + messages`)** |
| **Trong 1 Turn** | C3 | **Rút toàn bộ `tools = []` và đổi `instructions`** ở round cuối (`context_window`, `qaSummaryNotice`, `authorizationBlock`) đúng lúc history dài nhất | [turn.ts#L924-L930](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L924-L930), [turn.ts#L1115-L1118](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L1115-L1118) | **100% (`tools + system + messages`)** |
| **Trong 1 Turn** | C4 | **`summarizeWithModel()` (compaction)** gửi `tools: []`, khác `instructions`, không `cacheKey` trên ~85% cửa sổ | [model-compaction.ts#L148-L160](file:///Users/huynh/codes/hannes/packages/core/src/context/model-compaction.ts#L148-L160) | **100% (chính call compaction)** |
| **Trong 1 Turn** | C5 | **`pruneOldToolOutputs()` / `truncateToolResults()`** sửa đè nội dung tool message cũ trong prefix (khi tiết kiệm ≥20k hoặc áp lực ≥85%) | [turn.ts#L979-L989](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L979-L989), [turn.ts#L1091-L1105](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L1091-L1105) | Từ tool message đầu tiên bị sửa trở về sau |
| **Trong 1 Turn** | C6 | **`tool_search` description động** chứa số lượng tool/server khi MCP `list_changed` | [tool-search.ts#L81-L99](file:///Users/huynh/codes/hannes/packages/tools/src/handlers/tool-search.ts#L81-L99) | **100% (`tools + system + messages`)** |
| **Xuyên Turn (T→T+1)** | C7 | **`projectMessages` nằm ở index 0 (TRƯỚC lịch sử)** nhưng chứa `skillBodies`/`@file:line`, `SessionStart` hook (chỉ có ở Turn 1), `UserPromptSubmit` hook, nested `AGENTS.md` mới, và `MEMORY.md` đổi nội dung/thứ tự | [turn.ts#L798-L866](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L798-L866), [turn.ts#L963](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L963) | **100% toàn bộ `messages` history** |
| **Xuyên Turn (T→T+1)** | C8 | **`this.runtimeNotices` không được persist** vào `state.messages` → toàn bộ R01 notice (hay chèn ngay `afterStep: 0`), lesson notice, integrity frame biến mất ở Turn T+1 | [turn.ts#L1330-L1357](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L1330-L1357), [turn.ts#L2024-L2026](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L2024-L2026) | Toàn bộ Turn T sau notice đầu tiên |
| **Xuyên Turn (T→T+1)** | C9 | **`WeakMap` (`prunedToolOutputs`/`truncatedToolOutputs`) mất sau 1 `TurnRun`** → tool output hồi phục nguyên văn hoặc dịch ranh giới prune mới ở Turn T+1 | [turn.ts#L256-L258](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L256-L258) | Từ message đầu tiên đổi trạng thái prune |
| **Subagent `fork_context`** | C10 | **BUG: `truncateToolResults()` cắt đè trực tiếp vào `inheritedHistory`** (khác `pruneOldToolOutputs` đã slice theo `exactPrefixLength`); ngoài ra `resume` (`agent_message`) / bg inbox đặt `forkedPromptPrefix = undefined` | [turn.ts#L1091-L1105](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L1091-L1105), [startup.ts#L1601](file:///Users/huynh/codes/hannes/apps/cli/src/bootstrap/startup.ts#L1601), [subagents.ts#L1197-L1198](file:///Users/huynh/codes/hannes/packages/agents/src/subagents.ts#L1197-L1198) | **100% prefix của parent trên child** |
| **Subagent / R01 QA** | C11 | **Re-QA sinh `cacheKey = qa:${UUID}` mới** mỗi lần `explore()`; `fork_context` với `explore` (`effort: 'low'`) đổi `thinking.budget_tokens` so với parent `[HYPOTHESIS]` | [verification-explorer.ts#L530](file:///Users/huynh/codes/hannes/apps/cli/src/bootstrap/verification-explorer.ts#L530), [profiles.ts#L88](file:///Users/huynh/codes/hannes/packages/agents/src/profiles.ts#L88) | 100% cache giữa QA #1 và QA #2 |

*(Điểm làm tốt cần bảo toàn: không chèn timestamp/git status/round counter vào `instructions` hay `projectContext`; đóng băng built-in tools trong `Conversation`; chụp `initialRecoveryMessage` 1 lần/turn; `fork_context` bảo toàn `usesReasoningEffort` để không đổi `systemMessageMode`.)*

---

## 4. Phân Tích Hiệu Năng Runtime: RAM, CPU, Startup, TUI, Event Loop, Persistence & Subprocess

### 4.1 Startup Path (Cold Start & First Frame) `[CODE-VERIFIED]`

1. **Chặn cứng 500–650 ms bởi `queryTerminalBackground()`**: Trước khi gọi `createCliRenderer()` và `render()`, [runtime.tsx#L231](file:///Users/huynh/codes/hannes/apps/tui/src/solid/runtime.tsx#L231) chạy `await queryTerminalBackground()`. Trong [terminal-background.ts#L55-L78](file:///Users/huynh/codes/hannes/apps/tui/src/theme/terminal-background.ts#L55-L78), ngay cả khi terminal trả OSC 11 sau 1 ms, `startDrain()` vẫn chờ cứng `setTimeout(finish, 500)` (nếu không trả thì `150 ms + 500 ms = 650 ms`) — comment dòng 25 ghi đây là di sản chờ trước khi *Ink* khởi động (Ink nay đã bị xóa).
2. **Tuần tự hóa thay vì song song hóa**: [interactive-entry.ts#L54-L79](file:///Users/huynh/codes/hannes/apps/cli/src/interactive-entry.ts#L54-L79) chờ xong `connect()` (spawn Bun daemon thứ 2 + poll `Bun.sleep(30)` + `hello`/`hello-ack` phải chạy `buildRemoteSnapshot()` lần đầu!) rồi mới `await import('@cosmew/tui')`, sau đó mới chạy 2 RPC `setToolsEnabled(false)`/`setUserInputAvailable(false)` và `queryTerminalBackground()`.
3. **Eager Imports & Fingerprinting nặng**:
   - TUI parent import barrel `@cosmew/sdk` ([packages/sdk/src/index.ts#L1](file:///Users/huynh/codes/hannes/packages/sdk/src/index.ts#L1)) kéo tĩnh toàn bộ `packages/sdk/src/client.ts` (**224,818 B** `[MEASURED-STATIC]`) dù TUI chỉ cần `RemoteCosmewClient`.
   - `@cosmew/tui` kéo tĩnh `wallpaper.ts` (**54,974 B** `[MEASURED-STATIC]`) và `@opentui/core/testing` ([runtime.tsx#L4](file:///Users/huynh/codes/hannes/apps/tui/src/solid/runtime.tsx#L4)).
   - `SolidCompiler` ([compiler.ts#L12-L29](file:///Users/huynh/codes/hannes/apps/tui/src/solid/compiler.ts#L12-L29)) đọc đồng bộ và SHA-256 toàn bộ `bun.lock` mỗi lần chạy từ source.
   - Backend daemon `startup.ts` (**159,883 B** `[MEASURED-STATIC]`) mở SQLite chạy ~20 câu DDL + `DELETE FROM prompt_history` mỗi lần khởi động, sync `PluginManager.reload()`, parse `mcp.json`/`config.toml`, và chạy eager `McpHub.connect()` ở nền (tốt: đã defer workspace discovery sang `prepareWorkspace()`).

### 4.2 RAM Retention, Leaks & Nguy Cơ Sập IPC `[CODE-VERIFIED]`

1. **Kiến trúc 2 tiến trình Bun + Daemon idle 5 phút**: Cả chế độ mặc định (detached Unix socket daemon) lẫn `--standalone` đều chạy tối thiểu 2 tiến trình Bun đồng thời. Daemon key theo `(canonicalWorkspace, permissionArgs)` và sống thêm `300,000 ms` sau khi đóng TUI ([backend-daemon.ts#L34](file:///Users/huynh/codes/hannes/apps/cli/src/backend-daemon.ts#L34)) → mở N thư mục dự án sinh N daemon Bun chạy song song. `models-dev-providers.ts` (`64,843 B` `[MEASURED-STATIC]`, 287 providers) chỉ load JS ở backend nhưng bị bung thành mảng `Integration[]` và đẩy nguyên qua IPC vào `snapshot.integrations` của TUI + `structuredClone` trong `connection.lastState` trên daemon.
2. **Base64 Image Attachments trong `RemoteStateSnapshot` vs Trần 32 MiB Unix Socket**: `visibleMessage()` ([client.ts#L603-L606](file:///Users/huynh/codes/hannes/packages/sdk/src/client.ts#L603-L606)) giữ nguyên `attachments` base64 (SQLite cho phép tới `MAX_SESSION_ATTACHMENT_BYTES = 64 MiB`, [session-store.ts#L51](file:///Users/huynh/codes/hannes/packages/persistence/src/session-store.ts#L51)). Dữ liệu này bị nhân bản 3–4 lần (SQLite cache + daemon `currentSession` + daemon `connection.lastState` cho mỗi client + TUI `snapshot`), và khi khung JSON vượt `MAX_FRAME_BYTES = 32 MiB` ([unix-socket.ts#L13](file:///Users/huynh/codes/hannes/packages/sdk/src/remote/unix-socket.ts#L13), [unix-socket.ts#L94-L99](file:///Users/huynh/codes/hannes/packages/sdk/src/remote/unix-socket.ts#L94-L99)), `frameSocket.send()` gọi **`socket.destroy()` cắt đứt kết nối TUI↔Daemon**.
3. **Các `Map` rò rỉ vô hạn suốt tuổi thọ Daemon**:
   - `FutrynClient.permissions` ([client.ts#L769](file:///Users/huynh/codes/hannes/packages/sdk/src/client.ts#L769), [client.ts#L4765](file:///Users/huynh/codes/hannes/packages/sdk/src/client.ts#L4765)): lưu mọi `PermissionPromptRequest` (kèm `diffPreview`) **không bao giờ `delete()`**, và đẩy toàn bộ sang TUI trong mọi `buildRemoteSnapshot()`.
   - `sessionDiffSnapshots` ([startup.ts#L1187](file:///Users/huynh/codes/hannes/apps/cli/src/bootstrap/startup.ts#L1187)): giữ tới **8 MiB nội dung file UTF-8/session** ([diff-baseline.ts#L55](file:///Users/huynh/codes/hannes/packages/workspace/src/diff-baseline.ts#L55)), không xóa kể cả khi `deleteSession`.
   - `activeConversations` ([startup.ts#L1160](file:///Users/huynh/codes/hannes/apps/cli/src/bootstrap/startup.ts#L1160)), `diffReports`, `plans`, `sessionActiveRuleFiles`, `sessionDeliveredRules`: không evict khi đổi/xóa session.
   - 3 tầng cache 16-session (`sessionCache`, `recoverCache`, `ExecutionJournal.cache`) không có byte cap; `RemoteCosmewClient` `StreamQueue.items` unbounded và dùng `shift()`.

### 4.3 CPU, Event Loop, Serialization, TUI Rendering & Persistence `[CODE-VERIFIED]`

1. **Điểm nóng CPU/I/O số 1 — `buildRemoteSnapshot()` Amplification ([host.ts#L48-L130](file:///Users/huynh/codes/hannes/packages/sdk/src/remote/host.ts#L48-L130), [host.ts#L343-L371](file:///Users/huynh/codes/hannes/packages/sdk/src/remote/host.ts#L343-L371))**:
   - Kích hoạt sau hầu hết mọi RPC/tool/subagent/plan/reactive event (coalesce chỉ 1 microtask). Gọi lại sạch 65+ synchronous getters:
     - `client.listSessions()` ([startup.ts#L3141-L3149](file:///Users/huynh/codes/hannes/apps/cli/src/bootstrap/startup.ts#L3141-L3149), [session-store.ts#L1088-L1130](file:///Users/huynh/codes/hannes/packages/persistence/src/session-store.ts#L1088-L1130)): **N+1 SQL** (tới 200 sessions × `SELECT` mọi message + Zod parse) rồi gọi tiếp `conversations.recover()` cho **từng session** chỉ để lấy trường `verification` — gây **100% cache thrashing** trên cache 16-entry khi workspace có >16 sessions!
     - `client.checkpoints()` ([checkpoint-store.ts#L132-L154](file:///Users/huynh/codes/hannes/packages/persistence/src/checkpoint-store.ts#L132-L154)): `JSON.parse()` toàn bộ cột `data` (tới **64 MiB** full messages + file preimages) chỉ để trích 10 trường metadata.
     - `client.memories()` & `client.lessons()` ([memories.ts#L196-L208](file:///Users/huynh/codes/hannes/packages/persistence/src/memories.ts#L196-L208), [lessons.ts#L54-L56](file:///Users/huynh/codes/hannes/packages/persistence/src/lessons.ts#L54-L56)): gọi kernel **`flock` đồng bộ** + đọc lại tất cả file `.md`/JSON từ đĩa + Zod parse + `structuredClone`.
     - `loadCustomThemes()` (`mkdirSync` + `readdirSync` + `readFileSync`), `limits()` (`json_each` toàn bộ `turn_receipts`), `listIntegrations()` (sort 287+ items).
   - Sau đó chạy `Bun.deepEquals` trên 65+ keys, và khi `activeSession` thay đổi 1 message, **toàn bộ mảng `activeSession.messages`** đi qua `encodeWireValue` → `structuredClone` → `JSON.stringify` → socket → `JSON.parse` → `decodeWireValue` → `Bun.deepEquals` → đệ quy `Object.freeze`.
   - Trên luồng streaming delta 50 ms (vốn đã batch khá tốt), detached daemon vẫn gọi `JSON.stringify` **2 lần** (`saveReplay()` đo byte ở [host.ts#L180](file:///Users/huynh/codes/hannes/packages/sdk/src/remote/host.ts#L180) rồi `frameSocket.send()` ở [unix-socket.ts#L94](file:///Users/huynh/codes/hannes/packages/sdk/src/remote/unix-socket.ts#L94)).
2. **SQLite `PRAGMA synchronous=FULL` & Checkpoint Serialization**:
   - [database.ts#L43-L49](file:///Users/huynh/codes/hannes/packages/persistence/src/database.ts#L43-L49) đặt `journal_mode=WAL` nhưng giữ **`synchronous=FULL`**, buộc `fsync()` đồng bộ mỗi transaction commit — gồm flush `assistant.text` mỗi **250 ms** khi streaming ([turn.ts#L106](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L106), [event-store.ts#L137-L143](file:///Users/huynh/codes/hannes/packages/persistence/src/event-store.ts#L137-L143)) và mỗi pha `tool_audit` (`requested`/`decided`/`completed`). `ToolAuditStore` không có TTL/pruning (tăng đĩa vô hạn).
   - `CheckpointStore.begin()` & `capture()` ([checkpoint-store.ts#L69-L89](file:///Users/huynh/codes/hannes/packages/persistence/src/checkpoint-store.ts#L69-L89), [checkpoint-store.ts#L231-L249](file:///Users/huynh/codes/hannes/packages/persistence/src/checkpoint-store.ts#L231-L249)) gọi **`JSON.stringify()` 3 lần** + `hasSecret()` + `redact()` trên tối đa 16 MiB/checkpoint mỗi lần sửa file. `SqliteConversations.get()` gọi `withAttachments()` **2 lần liên tiếp** ([session-store.ts#L1210-L1215](file:///Users/huynh/codes/hannes/packages/persistence/src/session-store.ts#L1210-L1215)).
3. **Các điểm chặn Event Loop khác trong Tools/Verification**:
   - `decodePng()` + `zlib.inflateSync()` + `diffScreenshots()` chạy **đồng bộ pure-JS** trên main thread với buffer ảnh tới **48 MB** (4K RGB) ([visual-inspect.ts#L274-L355](file:///Users/huynh/codes/hannes/packages/tools/src/exec/visual-inspect.ts#L274-L355), [visual-inspect.ts#L493-L530](file:///Users/huynh/codes/hannes/packages/tools/src/exec/visual-inspect.ts#L493-L530)).
   - `tool_output` chạy `Array.from(text)` trên chuỗi tới **1 MiB** mỗi lần đọc 1 page 8 KB ([tool-output.ts#L85](file:///Users/huynh/codes/hannes/packages/tools/src/handlers/tool-output.ts#L85)); `terminal-screen.ts:240-282` có vòng lặp `pending.slice(offset)` O(N²); `NativeCommandRuntime.recordOutput()` tạo `new TextDecoder()` và phát event không throttle trên từng chunk ([native.ts#L1257-L1276](file:///Users/huynh/codes/hannes/packages/tools/src/exec/native.ts#L1257-L1276)).
4. **TUI Rendering (Đã tối ưu rất sâu, còn các điểm nhỏ)**:
   - Đã có incremental Markdown (`committed` + open block), windowed native paint ±2 dòng, exponential syntax highlight, 100 ms stream batching bypass Solid store, và tắt sạch animation timers khi idle.
   - Còn lại: block Markdown đang mở rất dài re-wrap O(L²) mỗi 100 ms ([markdown-tail.ts#L58-L96](file:///Users/huynh/codes/hannes/apps/tui/src/solid/ui/markdown-tail.ts#L58-L96)); `truncateRuns()` thiếu fast-path ASCII ([text-layout.ts#L164-L196](file:///Users/huynh/codes/hannes/apps/tui/src/core/ui/text-layout.ts#L164-L196)); `watchKeybindings()` chạy **`setInterval(statSync, 1000)` liên tục khi idle** ([user-config.ts#L93](file:///Users/huynh/codes/hannes/apps/tui/src/core/hooks/keymap/user-config.ts#L93)).

### 4.4 Background Processes & Subprocess Lifecycle `[CODE-VERIFIED]`

- **Bão tiến trình `git` của R01**: Mỗi `WorkspaceFingerprint.capture()` chạy **3 lệnh `git`** với **`core.untrackedCache=false` và `core.ignoreStat=false`** + tạo/xóa `mkdtemp` shadow git-dir + `lstat`/`realpath` tới 5,000 files ([verification-fingerprint.ts#L185-L232](file:///Users/huynh/codes/hannes/packages/workspace/src/verification-fingerprint.ts#L185-L232)). Chạy 2 lần/edit + 1 lần/shell + 3 lần/turn-boundaries → 1 turn sửa 5 file + 3 shell + QA = **~48 tiến trình `git`**!
- **HTTP Loopback & Terminal Probes**: macOS spawn `/usr/sbin/lsof` lặp mỗi 100 ms/25 ms; Linux quét toàn bộ `/proc/<pid>/{stat,fd}`; Windows fallback `powershell.exe` + `netstat.exe`; `verify_terminal` spawn 1 `Worker` mới mỗi lần redraw cho `matches_regex` ([verification-probes.ts#L422-L452](file:///Users/huynh/codes/hannes/packages/tools/src/handlers/verification-probes.ts#L422-L452)). Dev server do R01 bootstrap không được tự tắt sau QA ([verification.ts#L1709-L1711](file:///Users/huynh/codes/hannes/packages/core/src/agent/verification.ts#L1709-L1711)).
- **Search (`ripgrep` & `grep-worker`)**: `ripgrep.ts:77` không truyền `query.glob` vào `rg` (quét toàn bộ repo rồi JS lọc, dễ chạm sớm trần 16 MiB); fallback `grepBuiltIn` spawn và terminate `new Worker` mới cho từng lệnh ([filesystem.ts#L100-L197](file:///Users/huynh/codes/hannes/packages/tools/src/runtimes/filesystem.ts#L100-L197)).
- **MCP & LSP**: MCP stdio eager-connect ngay lúc startup (pool 4), không idle shutdown, `exit` hook chỉ `kill(pid)` chứ không `-pid` (rủi ro orphan browser từ Playwright MCP, [servers.ts#L588-L604](file:///Users/huynh/codes/hannes/packages/mcp/src/servers.ts#L588-L604)). LSP lazy-spawn nhưng **tự động bật ngay khi `edit`** (`withDiagnostics`), không cap số server trong monorepo, và mở `fs.watch(workspace.root, {recursive: true})` vĩnh viễn kể cả sau khi LSP idle 10 phút ([code-intel/src/lsp.ts#L213-L232](file:///Users/huynh/codes/hannes/packages/code-intel/src/lsp.ts#L213-L232)).

---

## 5. Hiện Trạng Cơ Chế Tối Ưu & Khoảng Trống Đo Lường Hiện Có

### 5.1 Ma Trận Trạng Thái Cơ Chế Tối Ưu `[CODE-VERIFIED]`

| Nhóm tối ưu | Đã triển khai tốt | Triển khai một phần / có lỗi | Chưa có |
| :--- | :--- | :--- | :--- |
| **Prompt Cache** | Đóng băng built-in tools; không timestamp/git status trong system prompt; Anthropic/Bedrock 4 breakpoints; OpenAI `prompt_cache_key` + `session_id`; `fork_context` cơ bản | `fork_context` bị `truncateToolResults` phá prefix & mất khi `resume`; `liveToolOffer` và R01 phá cache `tools[]`; `projectMessages` & `runtimeNotices` & `WeakMap` prune phá cache xuyên turn; Anthropic chưa cấu hình TTL 1h | Deferred tool proxy cố định schema (không mutate `tools[]`); OpenAI `previous_response_id` stateful chaining; Gemini explicit `cachedContent`; Cache-aware compaction/summarization |
| **Token Schema & Prompt** | Rút gọn schema ADR 0140 (-26.5% trên 20 tools `[MEASURED-HISTORICAL]`); bỏ `apply_patch` với non-OpenAI; `compactGuidance` cho window nhỏ; subagent bỏ skills catalog & memories | `tool_search` defer >16 tools / 12 KiB nhưng `mcp-schema.ts` phình `$ref` tới 16 KiB; `Shift+Tab` `plan` vẫn lộ write/exec tools; 4 write tools trùng với OpenAI | Nén schema `verify_terminal`/`verify_http` (7.2 KB); chống lặp system↔tool descriptions; hierarchical/on-demand skill index |
| **Tool Output & Read** | `compactModelVisibleHistory` (bỏ diff/Activity); `SqliteToolOutputArchive` (1 MiB/item, 8 MiB/session, 7d); `plainTerminalText` strip ANSI & redact URL | `TurnTools.markUnchanged` chỉ dedup 1 turn theo raw JSON; `ReadLedger` chỉ check freshness; `test-summary.ts` chỉ chấm verification; `tool_output` chỉ literal search & 8–10 KB/page | **Command-aware output compression** (test/build/git/install kiểu RTK); xử lý `\r` progress bar đúng chuẩn; **cross-turn & range-aware read dedup**; **FTS5/regex queryable output archive** |
| **Compaction & Context** | 2 tầng micro-prune (40k/20k) + model compaction (85%) + extractive fallback + R05 Continuation Ledger + R07 JIT Lessons | `PROTECTED_PRUNE_TOOLS` sai tên 2 tool; `/compact` bỏ sót `compactModelVisibleHistory`; `WeakMap` prune không persist; `bytes/3` over-estimate & bỏ qua `providerReplay`; `InstructionReader` chặn `@import`/rules | **R06 Adaptive Context Budget** (động theo kích thước file/session); **task-aware neural/structural code pruning** (SWE-Pruner); **structural code graph / AST index** (Graphify); **background compaction** (không chặn turn); persist prune markers thân thiện cache |
| **Runtime / TUI / Storage** | Incremental Markdown, windowed native paint, lazy `highlight.js`, 50ms IPC delta batching, 100ms TUI batching, defer workspace discovery, LRU bounded TUI caches | SQLite WAL nhưng `synchronous=FULL`; `ExecutionJournal` đọc delta nhưng reconstruct toàn bộ turn; detached daemon nhưng `buildRemoteSnapshot` kéo N+1 & `flock` | Dirty-flag incremental IPC snapshot; async/non-blocking OSC 11; strip base64 khỏi snapshot; persistent `grep` worker pool & `rg --glob`; LSP server cap & selective watch; MCP idle shutdown & process-group kill; `ToolAuditStore` retention |

### 5.2 Kiểm Kê Số Liệu Có Sẵn trong Repo vs Khoảng Trống Thực Nghiệm `[MEASURED-HISTORICAL]`

| Nguồn có sẵn trong repo | Kết quả ghi nhận | Loại bằng chứng & Giới hạn quan trọng |
| :--- | :--- | :--- |
| `scripts/token-bench.ts` (`ADR 0140`, 2026-12-01) | Fake provider (`chars/4`, 8 req): Cosmew `50.3k` input / `7.6k` uncached / `84.9%` LCP vs OpenCode 2.4.1 `82.2k` / `12.0k` / `85.4%`. 1 run live `xai/grok-4.7` (4 req): `33,832` in / `33,152` cache read (98%). | **Synthetic** cho phần so sánh OpenCode (`COSMEW_MEMORY=0`, script giả không kiểm nội dung trả về); chỉ có 1 mẫu live đơn lẻ, không có đối chứng Codex CLI hay OpenCode live. |
| `scripts/context-integrity-bench.ts` (`ADR 0145`, 2026-12-01) | B0 (3/11 PASS, 23.8% req) → B1 (11/11 PASS, 100% req trên sent req, `+7.29%` tokens). | **Synthetic** (scripted model, cửa sổ 2k–32k, `chars/4`), không đo tuân thủ model thật hay cache hit. |
| `scripts/lesson-bench.ts` (`ADR 0146`, 2026-12-01) | Placement trong 256 tok cuối: `MEMORY.md` 0/3 vs JIT 3/3 (+32 est. tok). | **Chỉ là proxy vị trí chuỗi**, chưa chạy `COSMEW_LIVE_LESSON=1`. |
| `r01-benchmark.test.ts` (`ADR 0147`, 2026-12-01) | 12 fixtures × 4 modes: Adaptive 0% FC, 0% FB, `+0.67` req / `+1,890` est. tok (`bytes/3`). | **Scripted model**; `scripts/r01-live-bench.ts` (10 task) **chưa có kết quả live**; chưa đo chi phí QA Subagent Phase 7–11. |
| `.superpowers/profile/bench.ts` & `measure-tui-startup.ts` (2026-12-01) | Host PTY 120×40 fake stream: Cosmew CPU `8.3–8.4%`, RAM `272–304 MB`, ready `2.6 s` vs OpenCode 2.4.1 CPU `11–13.4%`, RAM `422–579 MB`, ready `6.4–8.0 s`. | TUI stream dùng **fake provider** (chưa đo trên session nhiều ảnh/checkpoints/200 sessions để bộc lộ bão `buildRemoteSnapshot`); `measure-tui-startup.ts` mới chạy trong sandbox. |

> **Bất đồng nhất đơn vị đo trong repo `[CODE-VERIFIED]`:** `token-bench.ts` và `context-integrity-bench.ts` tính **`chars / 4`**, trong khi `builder.ts`, `lesson-bench.ts`, và `r01-benchmark.test.ts` tính **`UTF-8 bytes / 3`** (lệch ~33% trên ASCII). Ở P02 bắt buộc chuẩn hóa về **provider-reported tokens** (input / cache_read / cache_write / output / reasoning) kết hợp tokenizer chuẩn (`tiktoken`/provider count API) cho đối chứng.

---

## 6. Đối Chiếu Kiến Trúc với Codex CLI, OpenCode, RTK, Graphify, Context Mode & SWE-Pruner

*(Lưu ý: Phần đối chiếu ngoài dựa trên tài liệu/mã nguồn công khai của các dự án và bài báo đã tra cứu; các so sánh định lượng trên cùng workload sẽ được đo thực nghiệm ở **P02**.)*

### 6.1 Bảng So Sánh Đa Chiều

| Trục kiến trúc | **Hannes / Cosmew** (`HEAD 9a415469`) | **Codex CLI** (`openai/codex`, `codex-rs`) | **OpenCode** (`anomalyco/opencode`) | **RTK** (`rtk-ai/rtk`) | **Graphify** (`Graphify-Labs/graphify`) | **Context Mode** (`mksglu/context-mode`) | **SWE-Pruner / Pro** (`arXiv:2601.16746`, `2607.18213`) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Runtime & Tài nguyên nền** | TypeScript / Bun (2 tiến trình Bun: TUI + detached daemon 5m; OpenTUI/Solid native) | **Rust native single binary** (`codex-rs`) — cold start & RAM thấp nhất về bản chất kiến trúc | TypeScript / Bun (Solid/OpenTUI; client/server) | Rust CLI proxy đơn (<10ms overhead, 0 deps) | Python/Tree-sitter CLI + artifacts (`graph.json`, `GRAPH_REPORT.md`) | Node/MCP server + SQLite FTS5 + local sandbox | Neural skimmer **0.6B** (GPU/CPU phụ) hoặc hidden-state head (Pro, chỉ open-weight) |
| **Prompt Cache Stability** | 4 breakpoints Anthropic/Bedrock; OpenAI `prompt_cache_key` (`store: false`, **không** `previous_response_id`). **Bị phá cache bởi 11 tác nhân** (C1–C11) | Prefix tĩnh nghiêm ngặt; `prompt_cache_key` ổn định; hỗ trợ `previous_response_id` và `configuration_update` không phá prefix; server-side `/responses/compact` | Anthropic/OpenAI caching, nhưng nổi tiếng gặp **cache busting** khi `SessionCompaction.prune` (40k/20k) sửa giữa lịch sử (cộng đồng phải làm plugin `opencode-cache-compact`) | Lọc **1 lần trước khi vào history** → thân thiện cache nếu format tất định; dễ lệch nếu metadata động rò rỉ | Không sửa history trực tiếp; giảm số round đọc file → giảm tốc độ tăng prefix | Giữ tool output lớn ngoài history → kéo dài tuổi thọ prefix; nhưng thêm MCP tool schema + query rounds | Cắt dòng **trước khi ghi vào history** (giảm độ phình KV cache); bản Pro cắt trực tiếp trong runtime model |
| **Nén Tool Output** | Chỉ cắt cứng byte/line + `output-archive` 8–10 KB/page; **không nén ngữ nghĩa/log**; `\r` làm nổ progress bar | `TruncationPolicy` / `truncate_text` + `output_token_limit` + `tool_input_schema_max_bytes` | `Truncate` output limit + `SessionCompaction.prune` (`PRUNE_PROTECT=40k`, `PRUNE_MINIMUM=20k`, buffer %) | **Mạnh nhất mảng shell log**: 100+ rules tất định (filter, group, truncate, dedup) cho git/test/build/docker | Không xử lý shell output | **Mạnh nhất mảng dữ liệu lớn đa nguồn**: sandbox + index SQLite FTS5 + `ctx_search` (báo cáo giảm tới 98–99% bytes vào context) | **Mạnh nhất mảng đọc code dài**: neural skimmer theo mục tiêu/hint của agent (báo cáo giảm 23–54% token SWE-Bench) |
| **Khám phá Codebase & Đọc lặp** | `grep`/`glob`/`read` (50 KiB) + LSP (`code-intel`); `markUnchanged` chỉ 1 turn raw JSON | `apply_patch`, shell/rg tối ưu gọn, ít tool schemas hơn | Native `read`/`grep`/`glob` + LSP | Chỉ bao bọc shell CLI (**non-bash blindspot**: bỏ qua native `read`/`grep`) | **Mạnh nhất mảng hiểu cấu trúc lớn**: AST Tree-sitter + đồ thị lời gọi/import + Leiden clusters (báo cáo giảm tới ~70x retrieval tokens) | Lưu lịch sử edit/diff/error qua compaction | Lọc dòng code không liên quan ngay khi agent skim file |
| **Compaction & Bảo toàn ngữ cảnh** | Micro-prune (40k/20k) + Model compaction (85%) + **R05 Continuation Ledger** + **R07 JIT Lessons** | Local template (`compact.rs`) hoặc server-side `POST /responses/compact` + handoff | `SessionCompaction.prune` + background compaction (`compaction.background: true`) | Không xử lý compaction | Không xử lý compaction | Session snapshot + FTS5 recall | Giảm nhu cầu compaction nhờ ngăn phình context sớm |
| **Kiểm chứng Chất lượng** | **R01 Host Verification** (typed evidence, workspace fingerprint, probes, QA subagent) — mạnh nhất nhưng overhead token & git lớn | Dựa vào model + sandbox execution | Dựa vào model + LSP/tests | Không có (rủi ro **Summary Blindness**: giấu mất dòng lỗi thật) | Không có (rủi ro **Stale Index**: sinh ảo giác signature cũ) | Không có (rủi ro **Probabilistic Recall Miss** qua FTS5) | Không có (yêu cầu model tự viết đúng hint; Pro không dùng được trên API đóng như Claude/GPT) |

### 6.2 Tổng Kết Hạn Chế của Các Công Cụ Ngoài & Khoảng Trống Đóng Góp Mới (Cho P04)

1. **Tại sao không thể đơn thuần ghép RTK + Graphify + Context Mode + SWE-Pruner vào Cosmew?**
   - **RTK** chỉ đánh chặn shell CLI (mù hoàn toàn với `read`/`grep`/`lsp`/`mcp` của Cosmew), có rủi ro **Summary Blindness** (che mất dòng lỗi hiếm hoặc phá vỡ bằng chứng kiểm chứng của R01) và rủi ro **Stale Snapshot** nếu tự cache state.
   - **Graphify** có chi phí khởi tạo cao (đặc biệt `--mode deep`), mù với dynamic dispatch/framework routing, lệ thuộc Tree-sitter binding, và gặp rủi ro nghiêm trọng **Stale Index** ngay khi agent vừa sửa/đổi tên hàm trong vòng lặp edit-test; ngoài ra mô hình gọi qua slash-command dễ bị agent bỏ qua.
   - **Context Mode** biến mọi truy xuất thành **MCP tool call bổ sung** (tăng số round-trip và schema overhead), đồng thời đẩy ngữ cảnh sang truy vấn xác suất FTS5 dễ bỏ sót ràng buộc kiến trúc quan trọng; đặc biệt chạy thêm lớp sandbox ngoài sẽ xung đột mô hình bảo mật Seatbelt/Bubblewrap + `ToolDispatcher` của Cosmew.
   - **SWE-Pruner** đòi hỏi chạy thêm model 0.6B (tăng RAM/VRAM và latency trên máy laptop không GPU, trái mục tiêu giảm RAM/CPU), còn **SWE-Pruner Pro** cần truy cập hidden states bên trong LLM nên **bất khả thi với API đóng** (Claude, OpenAI, Gemini, DeepSeek).
   - **OpenCode** mắc chính lỗi mà Cosmew thừa hưởng: `PRUNE_PROTECT=40k` / `PRUNE_MINIMUM=20k` cắt giữa lịch sử làm **phá KV prompt cache** của provider; đồng thời bộ benchmark lịch sử cho thấy OpenCode có tổng schema+prompt đầu lớn hơn và RAM TUI cao hơn.
   - **Codex CLI** tối ưu rất tốt nhờ Rust binary + ít tool schemas + prefix bất biến + `previous_response_id` / server compaction, nhưng không có lớp kiểm chứng định kiểu chống khai gian (R01), sổ bảo toàn ràng buộc (R05), hay nhắc bài học cuối ngữ cảnh (R07).

2. **Khoảng trống nghiên cứu & Đóng góp tiềm năng cho P04 (Research Gap)**:
   Chưa có coding agent harness đa-provider nào thống nhất được **4 trụ cột cùng lúc** mà không đánh đổi chất lượng hay phá vỡ bảo mật/R01:
   - **(1) Strict Append-Only Prefix & Cache-Invariant Harness** (cô lập hoàn toàn mọi thành phần biến thiên khỏi tiền tố `tools + system + history`, chuyển công cụ động sang proxy cố định, kết hợp `previous_response_id` hoặc persistent prune checkpoints có nhận thức cache economics — chỉ prune khi lợi ích dài hạn lớn hơn chi phí cache write!).
   - **(2) Lossless-Recoverable, Verification-Safe Output Folding** (tích hợp native trong `ToolDispatcher` cho cả shell/test/git lẫn `read`/`grep`/`mcp`: nén tất định kiểu RTK **kết hợp** chỉ mục truy hồi tức thì kiểu FTS5/regex trên `output-archive` có sẵn của Cosmew, giữ nguyên 100% raw evidence cho R01 grading để tránh Summary Blindness và không cài thêm MCP!).
   - **(3) Cross-Turn Range-Aware Read Elision + Structural Skeletons** (nâng cấp `ReadLedger` thành bảng `(path, mtime, size, hash, coveredRanges[])` xuyên turn — vừa loại đọc lặp không tốn I/O, vừa trả diff/outline khi file đã đổi thay vì đổ lại 50 KiB, tận dụng chính `code-intel` LSP/AST có sẵn mà không chịu rủi ro stale index của Graphify).
   - **(4) Zero-Amplification Runtime & Lazy Subprocess Governance** (chặn bão `buildRemoteSnapshot()` + `git` fingerprint + `fsync` + 500ms OSC 11 để đưa RAM/CPU/latency tiệm cận native CLI).


---

## 7. Danh Mục Phát Hiện & Cơ Hội Tối Ưu Chi Tiết (Catalog F01–F24)

Mỗi phát hiện tuân thủ chặt chẽ 8 trường bắt buộc: **(1) Đường dẫn file, dòng code & bằng chứng**, **(2) Cơ chế hiện tại**, **(3) Nguyên nhân lãng phí**, **(4) Phương pháp đo lường**, **(5) Phương án cải tiến**, **(6) Rủi ro & tác dụng phụ**, **(7) Khả năng trùng lặp với nghiên cứu/sản phẩm hiện có**, và **(8) Mức độ ưu tiên**.

---

### Nhóm A — Provider Prompt Cache & Prefix Invariance

#### F01 — `projectMessages` đặt trước toàn bộ lịch sử nhưng chứa dữ liệu biến thiên theo từng Turn (Phá 100% Message Cache xuyên Turn)
- **Đường dẫn file, dòng code và bằng chứng:** `[CODE-VERIFIED]` [turn.ts#L798-L866](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L798-L866), [turn.ts#L961-L970](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L961-L970), [memories.ts#L294-L335](file:///Users/huynh/codes/hannes/packages/persistence/src/memories.ts#L294-L335), [startup.ts#L2236-L2247](file:///Users/huynh/codes/hannes/apps/cli/src/bootstrap/startup.ts#L2236-L2247).
- **Cơ chế hiện tại:** Đầu mỗi turn, `TurnRun.loadProjectMessages()` xây dựng lại mảng `this.projectMessages` gồm `projectContext`, `skills.instructions()`, `contextNotes()`, `memories.context()`, `skillBodies`/`@file:line` của user prompt hiện tại, `SessionStart` hook (chỉ trả `true` 1 lần ở Turn 1 qua `claimSessionStartHooks()`), và `UserPromptSubmit` hook. `compose()` ghép `[...this.projectMessages, ...visible.messages, ...current]` nên toàn bộ mảng này nằm ở vị trí **index 0, trước mọi tin nhắn lịch sử**.
- **Nguyên nhân lãng phí:**
  1. `SessionStart` hook có ở Turn 1 rồi biến mất ở Turn 2 → phá 100% cache của toàn bộ Turn 1 ngay ở Turn 2.
  2. `skillBodies`, `@file:line`, và `UserPromptSubmit` thay đổi ở mỗi turn → phá 100% cache toàn bộ lịch sử của mọi turn trước đó, đồng thời làm **mất hoàn toàn** nội dung `@file:line` và skill body của Turn T khi sang Turn T+1 (ép model gọi `read`/`skill` lại).
  3. Khi `read` ở Turn T khám phá thêm nested `AGENTS.md`/`CLAUDE.md`, hoặc khi `MEMORY.md` bị ghi/đổi thứ tự `usage_count`/`last_usage` lúc overflow, `projectMessages[0..3]` đổi byte ở Turn T+1 → phá 100% message cache.
- **Phương pháp đo lường:** Chạy chuỗi hội thoại 4–6 turn liên tiếp trên Anthropic & OpenAI Responses (có sử dụng `@file:line`, `/skill`, nested `AGENTS.md`, `SessionStart` hook, `memory write`) và đo tỷ lệ `cacheReadTokens / totalInputTokens` giữa Turn T và Turn T+1, cùng `cacheWriteTokens` (Anthropic) ở request đầu mỗi turn.
- **Phương án cải tiến:** Phân tách nghiêm ngặt **Static Session Prefix** (chụp đóng băng tại Turn 1 và chỉ gắn vào đầu `messages`: root `projectContext`, `skills` catalog, `contextNotes`, snapshot `MEMORY.md` ban đầu) khỏi **Turn-Scoped Append-Only Injections** (`SessionStart` lưu bền như khung khởi đầu Turn 1; `skillBodies`, `@file:line`, `UserPromptSubmit`, nested `AGENTS.md` mới, và `memory delta` chèn gắn liền với user turn phát sinh chúng theo thứ tự thời gian, không bao giờ chèn ngược về index 0).
- **Rủi ro và tác dụng phụ:** Nếu `MEMORY.md` hoặc `AGENTS.md` được người dùng sửa tay giữa phiên, snapshot đầu phiên sẽ cũ → phải phát sinh một delta-update message ở đuôi (append-only) thông báo phần thay đổi thay vì sửa prefix cũ; đảm bảo giữ nguyên trust boundary `role: 'user'` (không đẩy repo context vào system prompt).
- **Khả năng trùng lặp với nghiên cứu/sản phẩm hiện có:** Trung bình — Codex CLI giữ static session prefix ổn định và đưa thay đổi cấu hình qua append item (`configuration_update`), Claude Code tách static context khỏi dynamic system-reminders gắn ở turn hiện tại. Tuy nhiên, xử lý đồng bộ cả `SessionStart`/nested `AGENTS.md`/`MEMORY.md` ranking delta theo mô hình append-only trong harness có trust-boundary chặt như Cosmew là cải tiến kiến trúc trực tiếp.
- **Mức độ ưu tiên:** **`P0 — Critical`** (tác động trực tiếp lên cache hit rate xuyên turn trên mọi provider).

---

#### F02 — Đột biến mảng `tools[]` ngay giữa Turn do `tool_search` (MCP) và R01 `verification.toolOffers` (Phá 100% KV Cache)
- **Đường dẫn file, dòng code và bằng chứng:** `[CODE-VERIFIED]` [engine.ts#L35-L45](file:///Users/huynh/codes/hannes/packages/core/src/agent/engine.ts#L35-L45), [engine.ts#L130-L136](file:///Users/huynh/codes/hannes/packages/core/src/agent/engine.ts#L130-L136), [handlers/mcp.ts#L110-L129](file:///Users/huynh/codes/hannes/packages/tools/src/handlers/mcp.ts#L110-L129), [handlers/mcp.ts#L183-L194](file:///Users/huynh/codes/hannes/packages/tools/src/handlers/mcp.ts#L183-L194), [tool-search.ts#L81-L99](file:///Users/huynh/codes/hannes/packages/tools/src/handlers/tool-search.ts#L81-L99), [turn.ts#L934-L946](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L934-L946), [verification.ts#L764-L805](file:///Users/huynh/codes/hannes/packages/core/src/agent/verification.ts#L764-L805), [adapter.ts#L252-L268](file:///Users/huynh/codes/hannes/packages/models/src/adapter.ts#L252-L268).
- **Cơ chế hiện tại:** Dù `Conversation.builtinToolOffers` đóng băng built-in tools sau round 0, `liveToolOffer` cho phép `mcp__*` và `tool_search` thay đổi từng round; sau mỗi lệnh `tool_search`, `McpToolSource.descriptors()` chèn thêm tool mới theo thứ tự `cachedAvailable` (có thể chèn vào giữa các tool đã bật, hoặc FIFO evict khi >64), và `tool_search.description` nhúng số lượng tool/server động. Tương tự, `verification.toolOffers()` bật đột ngột `verify_qa` sau lần sửa file đầu tiên (`hasTurnWrites`), `verify_http` khi có background task, và `verification_plan` khi vào correction.
- **Nguyên nhân lãng phí:** Trên Anthropic (`tools → system → messages`, breakpoint đặt ở tool cuối) và OpenAI Responses, **bất kỳ biến đổi nào của mảng `tools[]` đều làm invalidate 100% KV cache** của cả `tools`, `system`, lẫn toàn bộ `messages` lịch sử ở round kế tiếp.
- **Phương pháp đo lường:** Đo `cacheReadTokens` và `cacheWriteTokens` trên kịch bản (a) MCP >16 tools có gọi `tool_search` ở round 3 và (b) R01 `adaptive` có chỉnh sửa 1 file ở round 2 (kích hoạt `verify_qa`) trên Anthropic Claude & OpenAI Responses; so sánh độ sụt giảm cache hit giữa round trước và sau đột biến `tools[]`.
- **Phương án cải tiến:**
  1. Với deferred MCP: thay vì mutate mảng `tools[]`, cung cấp 1 meta-tool gọi proxy cố định (`mcp_call {tool, arguments}`) đi kèm `tool_search` (hoặc trên Anthropic dùng native `defer_loading` khi API hỗ trợ; cố định `tool_search.description` không nhúng số đếm động). Schema của MCP tool được trả trong `tool_result` của `tool_search` (append-only ở đuôi `messages`), giữ `tools[]` **bất biến 100%** suốt phiên!
  2. Với R01: cố định tập verification tools của turn ngay từ round 0 (hoặc gộp 4 tool vào 1 tool gọn / tách hẳn cho QA subagent), không thêm bớt giữa turn.
- **Rủi ro và tác dụng phụ:** Meta-tool `mcp_call` không ép được provider-level constrained decoding (strict JSON schema) cho từng MCP tool như top-level tool schema, có thể làm tăng tỷ lệ `INVALID_INPUT` trên model yếu `[HYPOTHESIS]`. Cần giữ `ToolDispatcher` validate chặt bằng Ajv và kiểm chứng tỷ lệ lỗi gọi MCP trên P05. Không thay đổi bất biến bảo mật: mọi lời gọi qua `mcp_call` vẫn phải đi qua `ToolDispatcher` với quyền riêng của `mcp__server__tool`.
- **Khả năng trùng lặp với nghiên cứu/sản phẩm hiện có:** Trung bình — Codex/Claude Code dùng deferred loading / tool search có nhận thức prefix; tuy nhiên mô hình `mcp_call` proxy bất biến `tools[]` kết hợp kiểm chứng R01 cố định schema ở round 0 giải quyết triệt để lỗ hổng cụ thể của Cosmew trên mọi provider (kể cả provider chưa có native `defer_loading`).
- **Mức độ ưu tiên:** **`P0 — Critical`**.

---

#### F03 — `runtimeNotices` & `WeakMap` (`prunedToolOutputs`/`truncatedToolOutputs`) mất giữa các Turn; `fork_context` bị `truncateToolResults` phá Prefix
- **Đường dẫn file, dòng code và bằng chứng:** `[CODE-VERIFIED]` [turn.ts#L256-L258](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L256-L258), [turn.ts#L979-L989](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L979-L989), [turn.ts#L1091-L1105](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L1091-L1105), [turn.ts#L1330-L1357](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L1330-L1357), [turn.ts#L2024-L2026](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L2024-L2026), [startup.ts#L1601](file:///Users/huynh/codes/hannes/apps/cli/src/bootstrap/startup.ts#L1601), [subagents.ts#L1197-L1198](file:///Users/huynh/codes/hannes/packages/agents/src/subagents.ts#L1197-L1198).
- **Cơ chế hiện tại:**
  1. `this.runtimeNotices` (R01 notice, lesson notice, integrity frame, stagnation, artifact) chỉ nằm trong RAM của `TurnRun`, không lưu vào `state.messages`/`store.complete`.
  2. `this.prunedToolOutputs` và `this.truncatedToolOutputs` là `WeakMap` theo vòng đời 1 `TurnRun`.
  3. Trên `fork_context`, `pruneOldToolOutputs` bảo vệ `exactPrefixLength` ([turn.ts#L979](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L979)), nhưng `truncateToolResults(history, limit)` ([turn.ts#L1093](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L1093)) chạy trên **toàn bộ `history`** kể cả `0..exactPrefixLength-1`; và khi `resume` (`agent_message`) hoặc background inbox tiếp tục chạy, `forkedPromptPrefix` bị ép về `undefined`.
- **Nguyên nhân lãng phí:** Sang Turn T+1, tất cả `runtimeNotices` biến mất làm lệch chuỗi message của Turn T, còn các tool output đã prune/truncate bỗng hồi phục nguyên văn (hoặc dịch biên prune sang vị trí khác) → phá toàn bộ cache phần history từ điểm thay đổi trở về sau. Trên `fork_context`, khi child gần đầy context, `truncateToolResults` vô tình sửa đè prefix của parent làm mất lợi ích của commit `af64542d`.
- **Phương pháp đo lường:** Kiểm tra byte-exact LCP (Longest Common Prefix) của wire `messages[]` giữa request cuối Turn T và request đầu Turn T+1 khi Turn T có `verification.runtimeNotice` / `lessonNotice` / `pruneOldToolOutputs`; và kiểm tra LCP trên `fork_context` khi child chạm áp lực 85% hoặc chạy `agent_message`.
- **Phương án cải tiến:**
  1. Tách rõ metadata/projection model-visible được persist (ví dụ đánh dấu `modelProjection: {prunedAt?, truncated?}` và lưu gọn các `runtimeNotices` đã gửi trong model-view, tách khỏi user transcript hiển thị ở TUI) để Turn T+1 tái tạo byte-exact prefix của Turn T.
  2. Vá `truncateToolResults` để chỉ cắt trên `history.slice(exactPrefixLength)` khi `exactPrefixLength > 0` trước khi buộc phải drop `inheritedHistory`.
  3. Giữ `forkedPromptPrefix` nhất quán cho vòng `resume`/`agent_message` của cùng một forked child (nếu chưa compact và cùng model/account).
- **Rủi ro và tác dụng phụ:** Persist `runtimeNotices` (như stagnation hay verification hint cũ) làm tăng nhẹ kích thước history ở các turn sau → cần chỉ persist loại notice thực sự cần hoặc gộp vào đuôi không chèn vào `afterStep: 0` ngay đầu turn; không làm ảnh hưởng hiển thị TUI (lọc ở tầng `visibleMessage`).
- **Khả năng trùng lặp với nghiên cứu/sản phẩm hiện có:** Thấp — đây là lỗi kiến trúc nội tại giữa durable journal và ephemeral projection của Cosmew (có phần tương đồng vấn đề cache-friendly compaction trong cộng đồng OpenCode `opencode-cache-compact`).
- **Mức độ ưu tiên:** **`P1 — High`**.

---

#### F04 — Bỏ Lỡ Tối Ưu Cache Cấp Protocol: Không dùng OpenAI `previous_response_id`, Rút `tools = []` cuối Turn, Compaction 0% Cache Hit & Anthropic TTL 5 phút
- **Đường dẫn file, dòng code và bằng chứng:** `[CODE-VERIFIED]` [adapter.ts#L210](file:///Users/huynh/codes/hannes/packages/models/src/adapter.ts#L210), [adapter.ts#L995-L999](file:///Users/huynh/codes/hannes/packages/models/src/adapter.ts#L995-L999), [turn.ts#L924-L930](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L924-L930), [turn.ts#L1115-L1118](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L1115-L1118), [model-compaction.ts#L148-L160](file:///Users/huynh/codes/hannes/packages/core/src/context/model-compaction.ts#L148-L160).
- **Cơ chế hiện tại:**
  1. OpenAI Responses luôn gửi `store: false` và truyền lại 100% `messages` qua mạng mỗi round (không dùng `previous_response_id` như Codex CLI).
  2. Khi vào round kết thúc (`stop === 'context_window'`, `qaSummaryNotice`, `authorizationBlock`), `prepareRequest` đặt `tools = []` và thay `instructions` bằng `budgetExhaustedNotice`.
  3. `summarizeWithModel()` gọi model tóm tắt bằng `tools: []`, `instructions: additionalInstructions`, và không truyền `cacheKey`.
  4. Anthropic cố định `{type: 'ephemeral'}` (TTL 5 phút, không có tùy chọn `ttl: '1h'` cho phiên dài có thời gian chờ user duyệt quyền / chạy build lâu); OpenAI Chat/xAI/Gemini không có tối ưu cache chuyên biệt (`x-grok-conv-id`, Gemini `cachedContent`).
- **Nguyên nhân lãng phí:**
  - Round cuối cùng của turn (khi history dài nhất — thường 50k–150k tokens) bị **100% cache miss** chỉ vì rút `tools = []` và đổi `instructions`!
  - Lời gọi `summarizeWithModel` phải re-prefill ~85% cửa sổ ngữ cảnh ở giá uncached đầy đủ (~10× đắt hơn cache read trên Anthropic `[HYPOTHESIS]` phụ thuộc biểu giá model).
  - Trên Anthropic, nếu user ngừng đọc diff hoặc chờ build >5 phút, toàn bộ KV cache hết hạn phải ghi lại (1.25× giá input).
  - Thiếu `previous_response_id` trên OpenAI API (khi user cho phép stateful mode) khiến băng thông JSON upload và chi phí parse/serialize lặp lại tăng tuyến tính theo số round.
- **Phương pháp đo lường:** Đo trực tiếp `inputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `costUSD` và tổng payload bytes gửi lên mạng của: (a) round cuối rút tools vs giữ tools + `toolChoice: 'none'` (kèm user notice ở đuôi), (b) compaction gọi cùng prefix vs tách prefix, (c) Anthropic 5m vs 1h TTL trên phiên có khoảng nghỉ 6 phút.
- **Phương án cải tiến:**
  1. Ở round cuối (`context_window`, `qaSummaryNotice`, `authorizationBlock`): **giữ nguyên `tools` và `instructions`** từ round trước, thay vào đó dùng `toolChoice: 'none'` (khi provider hỗ trợ) + append một user notice ngắn ở đuôi để đạt **~95%+ cache hit** trên toàn bộ lịch sử.
  2. Với `summarizeWithModel()` (khi dùng cùng model của session): tận dụng chính prefix `[tools, instructions, history]` đã cache và chỉ append prompt yêu cầu tóm tắt ở cuối kèm `toolChoice: 'none'` + cùng `cacheKey` (tương tự chiến lược fork-summary tận dụng cache), hoặc dùng OpenAI server-side `/responses/compact` khi khả dụng.
  3. Hỗ trợ tùy chọn `promptCacheTtl: '1h'` cho Anthropic trên phiên tương tác dài, và cân nhắc opt-in `previous_response_id` (lưu ý `chatgpt-api` bắt buộc `store: false`, chỉ áp dụng cho direct OpenAI Responses API khi người dùng đồng ý chính sách lưu trữ).
- **Rủi ro và tác dụng phụ:** `toolChoice: 'none'` không phải provider/model nào cũng tôn trọng 100% (cần fallback kiểm tra và bỏ qua/từ chối tool call nếu model vẫn phát ra); `ttl: '1h'` có giá cache-write cao hơn 5m (2× thay vì 1.25× trên Anthropic) nên chỉ có lợi khi phiên kéo dài nhiều turn hoặc khoảng nghỉ >5 phút; `store: true` / `previous_response_id` liên quan chính sách dữ liệu (ZDR/privacy) nên bắt buộc phải là opt-in và có fallback stateless khi `404`/compaction.
- **Khả năng trùng lặp với nghiên cứu/sản phẩm hiện có:** Cao — Codex CLI dùng `previous_response_id` và `/responses/compact`, Claude Code dùng cache-preserving compaction & `1h` TTL khi phù hợp. Áp dụng chọn lọc là cải tiến nền tảng (engineering baseline) bắt buộc trước khi đánh giá đóng góp mới ở P04.
- **Mức độ ưu tiên:** **`P1 — High`**.

---

#### F05 — Micro-Pruning (`40k/20k`) Không Nhận Thức Kinh Tế Prompt Cache + Bug Sai Tên 2 Tool Trong `PROTECTED_PRUNE_TOOLS`
- **Đường dẫn file, dòng code và bằng chứng:** `[CODE-VERIFIED]` [builder.ts#L107-L206](file:///Users/huynh/codes/hannes/packages/core/src/context/builder.ts#L107-L206), [plan.ts#L19](file:///Users/huynh/codes/hannes/packages/tools/src/handlers/plan.ts#L19), [question.ts#L18](file:///Users/huynh/codes/hannes/packages/tools/src/handlers/question.ts#L18).
- **Cơ chế hiện tại:** `pruneOldToolOutputs()` bảo vệ `40,000` token tool output gần nhất và chỉ chạy khi xóa được `>= 20,000` token. Danh sách không được xóa `PROTECTED_PRUNE_TOOLS` ([builder.ts#L111-L120](file:///Users/huynh/codes/hannes/packages/core/src/context/builder.ts#L111-L120)) ghi `'plan_update'` (dòng 113) và `'question'` (dòng 115), trong khi tên descriptor thật là **`'update_plan'`** và **`'request_user_input'`**.
- **Nguyên nhân lãng phí & mất ngữ cảnh:**
  1. **Bug mất ngữ cảnh:** Câu trả lời dài `>= 512 chars` của người dùng qua `request_user_input` hoặc kế hoạch từ `update_plan` có thể bị `pruneOldToolOutputs()` xóa mất vì sai tên tool!
  2. **Lãng phí tài chính do Cache Busting (nghịch lý OpenCode):** Cắt bỏ 20,000 token tool output cũ nằm ở phần đầu của 100,000 token lịch sử sẽ làm **miss cache cho cả 80,000 token phía sau**. Trên Anthropic (cache read = 0.1×, cache write = 1.25×), một lần phá cache tốn `80k × 1.25 = 100k` tương đương uncached tokens, trong khi giữ nguyên 20k cũ trong cache chỉ tốn `20k × 0.1 = 2k`/round — tức cần tới **~50 rounds sau đó mới hòa vốn**, trừ khi đã sát ngưỡng cửa sổ ngữ cảnh! `[HYPOTHESIS: cần tính theo công thức kinh tế cụ thể của từng provider trong P04]`.
  3. Ngưỡng cứng `40k`/`20k` không co giãn theo `window` (quá chặt trên 1M context, quá muộn trên 32k context).
- **Phương pháp đo lường:** Chạy tác vụ dài 15–25 rounds trên Anthropic/OpenAI so sánh (a) prune hiện tại 40k/20k, (b) không prune cho tới khi chạm ngưỡng áp lực (vd 70–80% window), và (c) prune có ngưỡng kinh tế (chỉ prune khi tiết kiệm dự kiến vượt chi phí re-cache hoặc sắp chạm window). Đo tổng **cost USD thực** (tính cả `cacheWrite` và `cacheRead`), tổng input tokens, và pass rate.
- **Phương án cải tiến:**
  1. Sửa ngay 2 tên tool trong `PROTECTED_PRUNE_TOOLS` thành `'update_plan'` và `'request_user_input'`.
  2. Thiết kế **Cache-Aware Adaptive Pruning (đóng góp tiềm năng cho P04)**: thay ngưỡng cứng `40k`/`20k` bằng chính sách phụ thuộc `(windowSize, providerCacheEconomics, cacheTTLRemaining)` — chỉ thực hiện destructive in-place pruning khi (a) tiến sát ngưỡng đầy cửa sổ (`>= ~70-75%`), HOẶC (b) cache vừa hết hạn TTL (đằng nào cũng phải re-write cache), HOẶC (c) dự kiến số round còn lại đủ hoàn vốn cache write; đồng thời kết hợp ngăn phình từ gốc (output folding trước khi vào history, xem F08).
- **Rủi ro và tác dụng phụ:** Trì hoãn pruning làm context lớn hơn trong bộ nhớ model → có thể làm giảm độ tập trung chú ý (lost-in-the-middle / context rot) ở các model nhỏ dù rẻ hơn về tiền cache `[HYPOTHESIS]`. Cần kiểm chứng đồng thời cả **Cost USD** lẫn **Pass Rate** ở P02/P05.
- **Khả năng trùng lặp với nghiên cứu/sản phẩm hiện có:** Thấp–Trung bình — OpenCode cũng gặp đúng vấn đề `PRUNE_PROTECT=40k`/`PRUNE_MINIMUM=20k` phá cache (issues `#16285`, `#21208`) và đang chuyển sang buffer `%`, nhưng **chưa có harness nào mô hình hóa quyết định prune theo hàm kinh tế `(cacheWritePenalty, TTL, contextRotRisk)` kết hợp với output folding từ gốc**. Đây là ứng viên đóng góp mới rất mạnh cho P04!
- **Mức độ ưu tiên:** **`P1 — High`**.

---

#### F06 — Ước Lượng Token Không Nhất Quán (`bytes/3` vs `chars/4`), Bỏ Qua `providerReplay`/`reasoning`, và DeepSeek Replay Xuyên Turn
- **Đường dẫn file, dòng code và bằng chứng:** `[CODE-VERIFIED]` [builder.ts#L25-L50](file:///Users/huynh/codes/hannes/packages/core/src/context/builder.ts#L25-L50), [adapter.ts#L156-L203](file:///Users/huynh/codes/hannes/packages/models/src/adapter.ts#L156-L203), [adapter.ts#L382-L400](file:///Users/huynh/codes/hannes/packages/models/src/adapter.ts#L382-L400), [provider-presets.ts#L59-L70](file:///Users/huynh/codes/hannes/packages/models/src/provider-presets.ts#L59-L70), [scripts/token-bench.ts#L326](file:///Users/huynh/codes/hannes/scripts/token-bench.ts#L326).
- **Cơ chế hiện tại:** `contextSize()` và `estimateRequestInputTokens()` tính `Math.ceil(utf8Bytes(JSON.stringify(value)) / 3)` và loại bỏ hoàn toàn `providerReplay` cùng `reasoning` khỏi phép tính. Trong khi đó với DeepSeek (`replayReasoning: true`), `toModelMessages()` gửi lại toàn bộ `providerReplay` (serialize thành `reasoning_content`) kể cả cho các user turn cũ trước đó.
- **Nguyên nhân lãng phí:**
  1. Ở các payload nặng JSON/code, `JSON.stringify` bytes / 3 **over-estimate ~35–80%** `[HYPOTHESIS]` → kích hoạt auto-compaction hoặc `withdrawTools` sớm hơn cần thiết (đặc biệt sau khi `lastInput` bị reset về `undefined` lúc prune/compact), gây lãng phí LLM call compaction và mất ngữ cảnh sớm.
  2. Ngược lại, ở `round === 0` hoặc cost guard (`maxEstimatedCostUSD`) trên model suy luận dài (extended thinking / encrypted reasoning), việc bỏ qua `providerReplay`/`reasoning` lại **under-estimate**, có thể gây lỗi `CONTEXT_LIMIT` bất ngờ hoặc vượt trần chi phí.
  3. Với DeepSeek, tài liệu khuyến nghị chỉ giữ `reasoning_content` trong phạm vi các tool-call sub-turns của turn hiện tại và bỏ ở các user turn cũ đã hoàn tất; gửi lại toàn bộ `reasoning_content` cũ làm phình input tokens không cần thiết `[HYPOTHESIS: cần xác minh tài liệu DeepSeek API hiện hành]`.
- **Phương pháp đo lường:** Ghi lại cặp `(estimateTokens, providerReportedInputTokens)` trên 100 request thực tế đa dạng (code, JSON, tiếng Việt, có thinking/reasoning) để tính sai số phân vị P50/P95; đo chênh lệch input tokens & chất lượng trên DeepSeek khi strip vs giữ `reasoning_content` ở các turn đã hoàn tất.
- **Phương án cải tiến:**
  1. Hiệu chỉnh hệ số ước lượng theo thực nghiệm (tách riêng chuỗi văn bản/JSON/tiếng Việt, cộng hệ số bảo thủ cho `providerReplay` theo kích thước đã giải mã hoặc tự hiệu chỉnh tỷ lệ `observedInput / estimatedBytes` từ round trước của chính session!).
  2. Strip `reasoning_content` của các user turn trước đó đối với DeepSeek (`chat` wire) khi đã có câu trả lời cuối cùng của turn (giữ nguyên trong cùng turn có tool calls).
- **Rủi ro và tác dụng phụ:** Nếu tự hiệu chỉnh tỷ lệ ước lượng quá thấp có thể tăng tỷ lệ chạm `CONTEXT_LIMIT` (tuy đã có 1 lần overflow recovery); với Anthropic/OpenAI Responses **tuyệt đối không** strip `signature`/`encrypted_content` sai quy chuẩn của provider vì sẽ lỗi xác thực chữ ký hoặc giảm chất lượng suy luận.
- **Khả năng trùng lặp với nghiên cứu/sản phẩm hiện có:** Cao — hiệu chỉnh token estimator là kỹ thuật phổ thông; strip DeepSeek reasoning theo ranh giới turn là khuyến nghị chính thức của DeepSeek API.
- **Mức độ ưu tiên:** **`P2 — Medium`**.

---

### Nhóm B — Schema, Prompt, Context & Tool Output Efficiency

#### F07 — Chi Phí Tool Schema Quá Lớn (Đặc Biệt R01 Probes `7.2 KB`), Lộ Write/Exec Tools Khi `Shift+Tab` Sang `plan`, và MCP Schema Phình Gấp Đôi Do Inline `$ref`
- **Đường dẫn file, dòng code và bằng chứng:** `[MEASURED-STATIC]` + `[CODE-VERIFIED]` [dispatcher.ts#L46-L117](file:///Users/huynh/codes/hannes/packages/tools/src/dispatcher.ts#L46-L117), [verification-probes.ts#L212-L219](file:///Users/huynh/codes/hannes/packages/tools/src/handlers/verification-probes.ts#L212-L219), [verification-probes.ts#L530-L537](file:///Users/huynh/codes/hannes/packages/tools/src/handlers/verification-probes.ts#L530-L537), [request-context.ts#L17-L19](file:///Users/huynh/codes/hannes/packages/core/src/agent/request-context.ts#L17-L19), [startup.ts#L562-L579](file:///Users/huynh/codes/hannes/apps/cli/src/bootstrap/startup.ts#L562-L579), [startup.ts#L1980](file:///Users/huynh/codes/hannes/apps/cli/src/bootstrap/startup.ts#L1980), [client.ts#L1079-L1105](file:///Users/huynh/codes/hannes/packages/sdk/src/client.ts#L1079-L1105), [mcp-schema.ts#L478-L623](file:///Users/huynh/codes/hannes/packages/tools/src/handlers/mcp-schema.ts#L478-L623).
- **Cơ chế hiện tại:**
  1. Tổng 30 exposed tools chiếm **`23,158 B`** (`[MEASURED-STATIC]`), trong đó 2 R01 probes (`verify_terminal`: 4,495 B; `verify_http`: 2,735 B) dùng `z.toJSONSchema()` trực tiếp sinh JSON Schema sâu, dài bằng 49.3% toàn bộ 26 built-in tools cộng lại.
  2. `Shift+Tab` chuyển `permissionMode` sang `'plan'` nhưng không đổi `client.mode()` (vẫn là `'chat'`) nên `analysisOnly()` trả `false` → vẫn gửi đầy đủ `edit`, `multiedit`, `write`, `apply_patch`, `exec_command`, `write_stdin`, `lsp_rename` vào `tools[]` (chỉ bị chặn lúc gọi!). Ngay trong `analysisOnly`, `agent_message`, `web_fetch`, `web_search` và action write/delete của `memory` vẫn bị lộ.
  3. Với OpenAI/Codex/unknown models, cả 4 tool ghi file (`edit`, `multiedit`, `write`, `apply_patch`, tổng `2,153 B`) bị expose đồng thời.
  4. `compileMcpSchema()` không rút gọn metadata (`title`, `examples`, verbose `description`) mà còn inline toàn bộ `$ref` khiến schema MCP có thể phình từ trần `8 KiB` lên **`16 KiB`/tool**.
  5. `lsp`/`lsp_rename` (`1,132 B`) expose trên macOS/Linux bất kể có LSP server nào cài trên máy hay không.
- **Nguyên nhân lãng phí:** Hàng nghìn token schema tĩnh bị nạp vào Round 0 của mọi phiên (kể cả câu hỏi thuần đọc hay chế độ `plan`), đồng thời các tool bị cấm vẫn lộ ra khiến model gọi nhầm và tốn thêm round xử lý lỗi `MODE_RESTRICTED`/`DENIED`.
- **Phương pháp đo lường:** Đo tĩnh `wireBytes` và đo trên P02: tổng input tokens Round 0 (không cache), số tool calls bị từ chối vì `MODE_RESTRICTED` ở `permissionMode='plan'`, và tỷ lệ thành công chỉnh sửa file khi thu gọn write tools.
- **Phương án cải tiến:**
  1. Thu gọn schema `verify_terminal` và `verify_http` (bỏ redundant `additionalProperties`/nested unions sinh từ Zod, hoặc dùng 1 schema gọn phẳng + chỉ expose khi thực sự cần trong phiên, giữ cố định suốt turn).
  2. Đồng bộ `permissionMode === 'plan'` vào lọc tool offer (ẩn sạch write/exec/network tools như đúng đặc tả `plan` chỉ đọc; chú ý: không ẩn giữa chừng nếu user không đổi mode).
  3. Trên model họ OpenAI/Codex: cân nhắc chọn 1 bộ ghi file tinh gọn (`apply_patch` hoặc `edit`+`write`) thay vì cả 4 (xác minh chất lượng qua P02/P05).
  4. Bổ sung **MCP Schema Minifier** (rút gọn `description` lặp, bỏ `title`/`examples`/`$schema`, giữ `$defs` khi provider hỗ trợ thay vì inline làm phình gấp đôi).
  5. Kiểm tra nhẹ binary LSP trên `PATH` (cached 1 lần) trước khi expose `lsp`/`lsp_rename` (vẫn giữ bất biến không chạy binary từ repo).
- **Rủi ro và tác dụng phụ:** Nếu user bấm `Shift+Tab` từ `plan` sang `default`/`acceptEdits` giữa phiên, việc thay đổi `tools[]` sẽ làm miss cache 1 lần tại thời điểm chuyển mode (chấp nhận được vì user chủ động đổi chế độ và các turn sau ổn định lại). Rút gọn quá mức description của MCP tool hoặc `verify_terminal` có thể làm tăng lỗi `INVALID_INPUT` → phải giữ rõ enum và trường bắt buộc.
- **Khả năng trùng lặp với nghiên cứu/sản phẩm hiện có:** Trung bình — Codex CLI giữ số lượng tool rất nhỏ (`shell`, `apply_patch`, `update_plan`...), ADR 0140 của Cosmew đã làm một vòng cắt giảm 26.5% trên 20 tools nhưng chưa xử lý R01 probes, `Shift+Tab` `plan`, và MCP schema phình `$ref`.
- **Mức độ ưu tiên:** **`P1 — High`**.

---

#### F08 — Thiếu Nén Command Output Theo Ngữ Cảnh (Kiểu RTK) & Lỗi `\r` → `\n` Làm Nổ Progress Bar
- **Đường dẫn file, dòng code và bằng chứng:** `[CODE-VERIFIED]` [exec/test-summary.ts#L1-L120](file:///Users/huynh/codes/hannes/packages/tools/src/exec/test-summary.ts#L1-L120), [orchestrator.ts#L918](file:///Users/huynh/codes/hannes/packages/tools/src/orchestrator.ts#L918), [exec/output.ts#L114-L125](file:///Users/huynh/codes/hannes/packages/tools/src/exec/output.ts#L114-L125), [exec/command.ts#L13-L28](file:///Users/huynh/codes/hannes/packages/tools/src/exec/command.ts#L13-L28).
- **Cơ chế hiện tại:**
  - `exec_command` cắt cơ học theo `HeadTailBuffer` (`16,000 B` mặc định, chia đôi 8 KB stdout + 8 KB stderr khi non-TTY; max `56,000 B`).
  - `test-summary.ts` chỉ được gọi tại `orchestrator.ts:918` cho mục đích chấm điểm R01, **hoàn toàn không nén output gửi về LLM**.
  - `plainTerminalText()` ([output.ts#L122](file:///Users/huynh/codes/hannes/packages/tools/src/exec/output.ts#L122)) dùng `.replace(/\r\n?/g, '\n')`, biến mọi carriage return `\r` của progress bar (`npm`/`bun`/`cargo`/`docker`/`curl`/`pytest`) thành dòng mới `\n`.
- **Nguyên nhân lãng phí:** Một lệnh `bun test` (500 test pass, 2 test fail), `tsc --noEmit`, `git status`/`git log`, hay `npm install` xả hàng nghìn dòng passing logs, thanh tiến trình 1%..100%, và warning lặp vào thẳng context window — vừa ngốn hàng nghìn token đầu vào trên mọi round kế tiếp, vừa khiến `HeadTailBuffer` cắt mất đúng phần lỗi nằm ở giữa output!
- **Phương pháp đo lường:** Chạy bộ tác vụ sửa lỗi có chạy `bun test`, `tsc`, `git diff`, `npm/bun install` trên P02; đo số token của `exec_command` tool results (trước và sau nén), tỷ lệ phải gọi `tool_output` để đào thêm lỗi, và tỷ lệ pass test cuối cùng.
- **Phương án cải tiến:** Tích hợp **Deterministic Command-Aware Output Folding** ngay trong lớp formatting sau execution của `ToolOrchestrator` (nhưng **SAU** khi lưu 100% raw output vào `output-archive` và **SAU** khi chấm điểm R01):
  1. Mô phỏng `\r` đúng chuẩn terminal (overwrite dòng hiện tại trước khi giữ `\n`) để xóa sạch rác progress bar.
  2. Áp bộ lọc tất định theo họ lệnh (`test runners` bun/vitest/jest/pytest/go/cargo: gộp tất cả passing tests thành 1 dòng tổng hợp và giữ nguyên 100% failing assertions + stack trace liên quan; `git status/diff/log`; `build/lint/tsc`: gom nhóm lỗi trùng theo file/mã lỗi; `package managers`: chỉ giữ summary + errors; generic: gộp dòng lặp liên tiếp `×N`).
  3. Luôn gắn pointer `tool_output` có hỗ trợ truy vấn nhanh tới raw output 100% không mất mát (Lossless-Recoverable Folding).
- **Rủi ro và tác dụng phụ:**
  - **Rủi ro Summary Blindness:** Nếu bộ lọc cắt nhầm 1 dòng warning/diagnostic quan trọng (ví dụ test fail ngầm với exit 0, hay lỗi in ra stdout không theo pattern chuẩn), model phải gọi thêm `tool_output` hoặc hiểu nhầm kết quả → **quy tắc vàng:** chỉ nén mạnh khi lệnh khớp chắc chắn grammar + exit code phù hợp; hễ `exitCode !== 0` và không parse được failure block rõ ràng thì **fail-open** về head+tail chuẩn; **tuyệt đối không** cho bộ lọc tác động vào dữ liệu đầu vào của R01 `testSummary()` hay `WorkspaceFingerprint`!
  - **Không phá cache:** Vì nén thực hiện **1 lần duy nhất trước khi tool result đi vào history**, output là bất biến nên 100% thân thiện với prompt cache.
- **Khả năng trùng lặp với nghiên cứu/sản phẩm hiện có:** Cao với **RTK** ở ý tưởng rule-based shell filtering, nhưng khác biệt rõ ở kiến trúc: tích hợp **native trong `ToolDispatcher`** (không cần cài proxy ngoài hay shell rewrite hook vốn dễ vỡ với sandbox Seatbelt/Bubblewrap), kết hợp lưu trữ raw losslessly vào `output-archive` và tách bạch bằng chứng R01.
- **Mức độ ưu tiên:** **`P1 — High`**.

---

#### F09 — Đọc File Lặp Lại Xuyên Turn, Không Canonicalize/Range-Dedup, và Đọc Đĩa 8 MiB Lãng Phí
- **Đường dẫn file, dòng code và bằng chứng:** `[CODE-VERIFIED]` [read-ledger.ts#L1-L30](file:///Users/huynh/codes/hannes/packages/tools/src/runtimes/read-ledger.ts#L1-L30), [runtimes/filesystem.ts#L22-L33](file:///Users/huynh/codes/hannes/packages/tools/src/runtimes/filesystem.ts#L22-L33), [builtin/read.ts#L93-L110](file:///Users/huynh/codes/hannes/packages/tools/src/builtin/read.ts#L93-L110), [turn-tools.ts#L24-L25](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn-tools.ts#L24-L25), [turn-tools.ts#L230-L241](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn-tools.ts#L230-L241), [turn-tools.ts#L457-L471](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn-tools.ts#L457-L471), [limits.ts#L2-L5](file:///Users/huynh/codes/hannes/packages/tools/src/limits.ts#L2-L5).
- **Cơ chế hiện tại:** `ReadLedger` chỉ lưu `Map<path, sha256>` để kiểm tra edit-freshness. Việc trả `UNCHANGED` chỉ nằm ở `TurnTools.markUnchanged()` sống đúng 1 turn, khóa bằng `call.name + '\0' + stable(call.input)`, và chỉ chạy **sau khi `FileSystemRuntime.read()` đã đọc xong đĩa (tới 8 MiB kể cả khi slice 10 dòng) + SHA-256 + `outputArchive.put()`**. Mặc định `read` không giới hạn trả tới 2,000 dòng / 50 KiB.
- **Nguyên nhân lãng phí:**
  1. Model đọc lại cùng file ở Turn 2 (hoặc sau khi viết 1 file khác) dù file chưa hề đổi và nội dung vẫn nằm ngay trong context → tốn lặp 10–50 KiB/lần.
  2. Đọc full `a.ts` rồi đọc tiếp `{path: "./a.ts", offset: 20, limit: 80}` → không khớp key nên trả full lại.
  3. Đọc file chỉ có 1 dòng thay đổi (do formatter/edit/command) → đổ lại toàn bộ 50 KiB thay vì chỉ gửi unified diff nhỏ so với phiên bản model đang thấy trong context!
  4. Đọc full file ≤8 MiB khi chỉ xin 10 dòng gây lãng phí I/O/RAM và tạo kẽ hở edit-freshness (đọc 1 dòng là qua được `requireCurrentRead` cho cả file).
- **Phương pháp đo lường:** Ghi telemetry đếm tỷ lệ `reread` cùng `canonicalPath` (exact, subset range, overlap range, minor-diff after edit) xuyên các turn của 1 session trong P02; đo tỷ lệ token của `read` trên tổng input tokens.
- **Phương án cải tiến:** Nâng cấp `ReadLedger` thành **Session-Scoped Content & Range Ledger** `(canonicalPath → {mtimeMs, size, sha256, coveredRanges[], lastVisibleSnapshotRef})`:
  1. Kiểm tra `stat(mtimeMs, size)` trước khi đọc full đĩa; nếu trùng hash và `requestedRange ⊆ coveredRanges` và đoạn đọc trước vẫn còn nguyên vẹn (chưa bị prune/compact) trong model-visible history → trả ngay `UNCHANGED (already in context at lines X–Y)` với **0 byte đọc nội dung**.
  2. Nếu file có thay đổi nhỏ sau khi model đã đọc và bản cũ vẫn còn trong history → trả **delta unified diff** (kèm line numbers mới) thay vì đổ lại 50 KiB!
  3. Kết hợp ý tưởng **R06 Adaptive Read Budget**: khi file lớn vượt ngưỡng (vd >400 dòng) mà model gọi `read` không truyền `offset/limit`, trả **structural outline / symbol map** (từ LSP `documentSymbol` hoặc parser nhẹ) + đầu file thay vì đổ ngay 2,000 dòng / 50 KiB.
- **Rủi ro và tác dụng phụ:**
  - **Mất ngữ cảnh (Context Decay):** Nếu nội dung đọc cũ đã trôi quá xa (ví dụ 80k tokens trước, dễ bị lost-in-the-middle) hoặc đã bị `pruneOldToolOutputs`/compaction xóa đi, trả `UNCHANGED` sẽ khiến model mù code → **bắt buộc** giữ kiểm tra `retainVisibleEvidence` và thêm ngưỡng khoảng cách token tối đa (vd chỉ dedup nếu bản đọc trước nằm trong vùng còn rõ, hoặc cung cấp flag `force_full: true`).
  - **An toàn `ReadLedger`:** Trả `UNCHANGED`/delta vẫn phải giữ chặt invariant `requireCurrentRead` và không được bỏ qua `readPolicy`/deny rules/secret checks (mọi lời gọi vẫn phải đi qua `ToolDispatcher` trước khi trả kết quả).
- **Khả năng trùng lặp với nghiên cứu/sản phẩm hiện có:** Thấp–Trung bình — Cosmew đã có `markUnchanged` trong 1 turn (ADR 0020), nhưng mở rộng thành **Cross-Turn Range-Aware Read Elision + Incremental File Delta + On-Demand Outline** tích hợp với `retainVisibleEvidence` và LSP có sẵn là điểm khác biệt rất giá trị so với cả Codex, OpenCode, lẫn Graphify (không bao giờ gặp stale index vì kiểm chứng trực tiếp bằng `stat`/hash).
- **Mức độ ưu tiên:** **`P1 — High`**.

---

#### F10 — `output-archive` & `tool_output`: Page Nhỏ Tốn Nhiều Round-Trip, Thiếu FTS5/Regex, False Archive Pointer & `Array.from(1 MiB)`
- **Đường dẫn file, dòng code và bằng chứng:** `[CODE-VERIFIED]` [handlers/tool-output.ts#L14](file:///Users/huynh/codes/hannes/packages/tools/src/handlers/tool-output.ts#L14), [handlers/tool-output.ts#L66-L121](file:///Users/huynh/codes/hannes/packages/tools/src/handlers/tool-output.ts#L66-L121), [orchestrator.ts#L181-L215](file:///Users/huynh/codes/hannes/packages/tools/src/orchestrator.ts#L181-L215), [output-archive.ts#L4-L17](file:///Users/huynh/codes/hannes/packages/tools/src/output-archive.ts#L4-L17).
- **Cơ chế hiện tại:**
  1. `tool_output` chỉ trả mặc định `8 KB`, tối đa `10 KB`/lần gọi (tổng header+body ≤ `12,288 B`), và `query` chỉ tìm **1 literal substring** (không regex, không liệt kê tất cả các dòng khớp).
  2. Mỗi lần gọi `tool_output`, dòng 85 chạy `Array.from(text)` trên artifact tối đa 1 MiB (tạo mảng 1 triệu string 1 ký tự!).
  3. `orchestrator.ts:196,214` ghi SQLite và gắn `[tool_output output_id=...]` cho cả `read` 24–50 KiB vốn `truncated === false` (model đã có 100% nội dung rồi!).
  4. `outputPermissionContext` hash cả `grants.generation` và `sandboxConfig` → hễ user bấm `Shift+Tab` hay cấp/thu hồi 1 grant bất kỳ, toàn bộ `output_id` cũ bị `DENIED`.
- **Nguyên nhân lãng phí:** Muốn tìm lỗi trong log 100 KB hoặc đọc 60 KB output, model phải gọi `tool_output` 6–10 round liên tiếp — mỗi round phải gửi lại toàn bộ prompt lịch sử! Việc archive cả `read` chưa bị cắt gây tốn SQLite write (`fsync`) và phình chú thích không cần thiết.
- **Phương pháp đo lường:** Đếm số lần gọi `tool_output` trung bình trên mỗi artifact bị cắt, số lần bị `DENIED` sau khi đổi mode/grant, và CPU time của `Array.from` trên artifact 1 MiB.
- **Phương án cải tiến:**
  1. Tích hợp tìm kiếm **regex / multi-match + context lines (`before`/`after`) hoặc SQLite FTS5** trực tiếp trong `tool_output` (học ưu điểm lõi của **Context Mode** nhưng chạy **native trên `SqliteToolOutputArchive` có sẵn**, 0 MCP mới, 0 extra sandbox!).
  2. Chỉ ghi archive khi thực sự có `omittedBytes > 0` hoặc `truncated === true` (hoặc output được nén bởi F08), bỏ false pointer cho `read` đã trả đầy đủ.
  3. Tách byte/char slicing hiệu quả (`Buffer.subarray` / `slice` theo dòng) bỏ `Array.from(text)` 1 MiB.
  4. Thu hẹp `outputPermissionContext` về đúng quyền đọc/chính sách bảo mật liên quan (ví dụ không invalidate vì cấp thêm allow-grant mới hay đổi mode nới lỏng; chỉ invalidate khi **siết** rule/deny/chuyển sang `plan` cần chặn).
- **Rủi ro và tác dụng phụ:** Cho phép regex trên chuỗi 1 MiB có rủi ro ReDoS nếu không dùng linear-time regex hoặc giới hạn pattern (Cosmew đã có `isSafeRegexPattern` ở `mcp-schema.ts` và timeout); thu hẹp `outputPermissionContext` phải kiểm tra kỹ ADR 0063 & ADR 0108 để tuyệt đối không làm lọt dữ liệu sau khi user siết deny rule.
- **Khả năng trùng lặp với nghiên cứu/sản phẩm hiện có:** Trung bình với **Context Mode** (SQLite FTS5 search trên tool output), nhưng giải quyết nhược điểm lớn nhất của Context Mode: không phải MCP ngoài, không đẻ thêm tool mới, không phá mô hình bảo mật/audit của `ToolDispatcher`.
- **Mức độ ưu tiên:** **`P1 — High`**.

---

#### F11 — BUG `InstructionReader` Chặn Cứng `@import` & `.cosmew/.claude/rules/*.md` + Đọc Đĩa Không Cache & Nhân Đôi Nested `AGENTS.md`
- **Đường dẫn file, dòng code và bằng chứng:** `[CODE-VERIFIED]` [instructions.ts#L41-L47](file:///Users/huynh/codes/hannes/packages/tools/src/handlers/instructions.ts#L41-L47), [startup.ts#L2071-L2079](file:///Users/huynh/codes/hannes/apps/cli/src/bootstrap/startup.ts#L2071-L2079), [startup.ts#L2101-L2156](file:///Users/huynh/codes/hannes/apps/cli/src/bootstrap/startup.ts#L2101-L2156), [project-context.ts#L292-L373](file:///Users/huynh/codes/hannes/packages/workspace/src/project-context.ts#L292-L373).
- **Cơ chế hiện tại:** `ProjectContextLoader` có thiết kế đầy đủ cho `@path` imports và `.cosmew/rules/**/*.md` / `.claude/rules/**/*.md` (có YAML `paths:`/`globs:` lọc theo phạm vi). Tuy nhiên ở runtime thật, `startup.ts:2076` định tuyến mọi lệnh đọc này qua `InstructionReader.readInstruction()`, nơi dòng 42 chặn cứng bằng regex `!/(^|\/)(?:AGENTS(?:\.override)?|CLAUDE)\.md$/.test(path)` → trả `INVALID_INPUT`! Ngoài ra `projectContext.load()` đọc lại từ đĩa ở đầu mọi turn không cache mtime, và nested `AGENTS.md` vừa nối vào tool result `read` vừa load lại vào `projectMessages[0]`.
- **Nguyên nhân lãng phí & suy giảm chất lượng:**
  1. **Suy giảm chất lượng & bỏ lỡ tính năng tiết kiệm token:** Khả năng chia nhỏ chỉ dẫn dự án thành các file rule theo đường dẫn (`.cosmew/rules/*.md` với `paths:`/`globs:`, chỉ nạp khi đụng đúng thư mục thay vì nhồi tất cả vào 1 file `CLAUDE.md` 28.5 KB) hiện **chết âm thầm ở production**.
  2. Trên chính repo Hannes (`CLAUDE.md` `28,478 B` + `AGENTS.md` `11,057 B` = `39,535 B` `[MEASURED-STATIC]`), file lớn chạm trần `32,768 B` làm cắt cụt `AGENTS.md` và phải đọc lại đĩa ở mỗi turn.
  3. Nested `AGENTS.md` bị nhân đôi trong cùng lịch sử (vừa ở tool result `read`, vừa ở `projectMessages[0]`).
- **Phương pháp đo lường:** Viết integration test dùng `InstructionReader` thật (không mock `workspaceReader`) cho `.cosmew/rules/*.md` và `@import`; đo số byte `projectContext` khi chuyển sang path-scoped rules so với 1 file `CLAUDE.md` nguyên khối.
- **Phương án cải tiến:** Mở rộng allowlist trong `InstructionReader.readInstruction()` cho đường dẫn chuẩn hoá nằm trong `.cosmew/rules/**/*.md`, `.claude/rules/**/*.md`, và các file `@import` hợp lệ đã được kiểm tra `readPolicy`/secret-gate/working-roots; thêm cache theo `(path, mtimeMs, size)`; và không nạp lại nested `AGENTS.md` vào `projectMessages[0]` khi đã có nguyên văn trong history của phiên (xem F01).
- **Rủi ro và tác dụng phụ:** Mở rộng regex `InstructionReader` là vùng nhạy cảm bảo mật (đọc file tự động không hỏi người dùng) → bắt buộc chặn symlink thoát workspace, chặn đường dẫn nhạy cảm/deny rule/secret file, và giới hạn chặt loại file text + tổng budget `65,536 B`.
- **Khả năng trùng lặp với nghiên cứu/sản phẩm hiện có:** Thấp (sửa bug nội tại của Cosmew để khôi phục tính năng tương đương `.claude/rules/` của Claude Code).
- **Mức độ ưu tiên:** **`P1 — High`**.

---

#### F12 — Trùng Lặp System↔Tool↔User Prompt, Suy Thoái Skills Catalog ở ~100 Skills, và Synthetic Notifications Không Thể Prune
- **Đường dẫn file, dòng code và bằng chứng:** `[CODE-VERIFIED]` + `[MEASURED-STATIC]` [guidance.ts#L9-L96](file:///Users/huynh/codes/hannes/packages/core/src/agent/guidance.ts#L9-L96), [contracts/src/memories.ts#L27-L32](file:///Users/huynh/codes/hannes/packages/contracts/src/memories.ts#L27-L32), [skills.ts#L353-L384](file:///Users/huynh/codes/hannes/packages/workspace/src/skills.ts#L353-L384), [builder.ts#L168-L170](file:///Users/huynh/codes/hannes/packages/core/src/context/builder.ts#L168-L170), [synthetic-notifications.ts#L5](file:///Users/huynh/codes/hannes/packages/contracts/src/synthetic-notifications.ts#L5).
- **Cơ chế hiện tại:**
  1. Quy tắc cho `memory` (840 B), `exec_command` (596 B), `update_plan`, `lsp`, `tool_search`, `mcp_resource`, `web_search`/`web_fetch`, 6 file tools bị viết lặp lại ở 2–3 chỗ (system prompt, tool description, và user prompt).
  2. Khi có ~100 skills (ví dụ người dùng cài bộ GSD + Superpowers + Superset như chính môi trường hiện tại có >100 skills!), vòng lặp chia đôi `limit = Math.floor(limit / 2)` ở `skills.ts:369-371` ép toàn bộ `description` về **`""` (chuỗi rỗng)** và cắt bỏ phần dư, nhưng vẫn tiêu tốn gần trọn **7,900 chars (~2,667 est. tokens)** vô ích!
  3. `<task-notification>` và `<subagent>` được lưu bền dưới dạng **`role: 'user'`**, nên `pruneOldToolOutputs()` (`if (message.role !== 'tool') continue;`) không bao giờ dọn được chúng.
- **Nguyên nhân lãng phí:** Tốn ~500–1,000 token trùng lặp tĩnh ở đầu mọi phiên; tốn ~2,667 token cho danh sách skill rỗng mô tả khiến model không thể chọn đúng skill; và tích lũy vĩnh viễn hàng chục KB notification cũ từ background bash/subagents trong history parent.
- **Phương pháp đo lường:** Đo tĩnh kích thước `guidance + toolDescriptions` trước/sau khử trùng lặp; test `renderSkillCatalog()` với 20 / 50 / 100 / 150 skills; đo mức tăng trưởng history trên phiên chạy 20 background tasks + subagents.
- **Phương án cải tiến:**
  1. Chuẩn hóa **Single Source of Truth**: giữ chính sách tổng quát ở `guidance.ts`, rút gọn mô tả lặp ở tool descriptions (hoặc ngược lại: đưa hướng dẫn dùng tool cụ thể vào đúng tool description và bỏ dòng lặp khỏi `guidance.ts`).
  2. Khi số lượng skills vượt ngưỡng (vd >20–30 skills): chuyển sang **Skill Search / Grouped Index** (giống `tool_search` hoặc gộp theo prefix/namespace như `gsd-*`, `superset-*`) thay vì cắt `description` về `""`.
  3. Cho phép tầng pruning nhận diện synthetic `role: 'user'` notifications đã cũ (sau khi đã được model xử lý ở lượt kế tiếp) và thu gọn `output_tail` còn 1 dòng tóm tắt trạng thái + `output_id` (nhưng tuân theo chính sách cache-aware ở F05).
- **Rủi ro và tác dụng phụ:** Rút gọn quá mạnh nhắc nhở an toàn/memory có thể làm giảm tuân thủ của các model nhỏ (như `haiku`/`flash`/`mini`) → cần kiểm thử A/B trên nhiều cỡ model ở P05; gộp skill theo namespace đòi hỏi model biết gọi `skill_search` khi cần.
- **Khả năng trùng lặp với nghiên cứu/sản phẩm hiện có:** Trung bình — Claude Code / OpenCode cũng đang đối mặt bài toán skill catalog bloat khi hệ sinh thái skills tăng mạnh.
- **Mức độ ưu tiên:** **`P2 — Medium`**.

---

#### F13 — `/compact` Bỏ Sót Nén Diff, `visibleCheck` Bơm Lại Stale Checks Dư Thừa, và `extractAutoMemories` Lặp 80% Cửa Sổ
- **Đường dẫn file, dòng code và bằng chứng:** `[CODE-VERIFIED]` [agent/compact.ts#L38-L56](file:///Users/huynh/codes/hannes/packages/core/src/agent/compact.ts#L38-L56), [continuation-ledger.ts#L543](file:///Users/huynh/codes/hannes/packages/core/src/context/continuation-ledger.ts#L543), [turn.ts#L1128-L1149](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L1128-L1149), [memory-extraction.ts#L134-L187](file:///Users/huynh/codes/hannes/packages/core/src/context/memory-extraction.ts#L134-L187), [client.ts#L3447-L3460](file:///Users/huynh/codes/hannes/packages/sdk/src/client.ts#L3447-L3460).
- **Cơ chế hiện tại:**
  1. `/compact` thủ công không chạy `compactModelVisibleHistory()` như auto-compaction → nhét nguyên unified diffs và `Activity:` subagent logs vào `summarizeWithModel`.
  2. `visibleCheck()` trả `false` ngay khi `check.stale || check.resolved`, nên ngay sau bất kỳ edit file nào, `missingLedgerItems()` bơm lại toàn bộ Command + Exit Code + Excerpt của check cũ vào cuối `history` dù tool result gốc vẫn nằm nguyên ở trên.
  3. Khi bật `memories.auto_extract = true`, `extractAutoMemories()` chạy đồng bộ chặn completion tới `15s` sau **mỗi turn**, gửi trượt cửa sổ tối đa 10 messages cuối (~11.5k input + 1k output tokens, 0% cache, không cursor) bằng chính model đắt tiền của session.
- **Nguyên nhân lãng phí:** `/compact` dễ đẩy summarizer vào nhánh binary-search cắt mất exchange cũ; `missingLedgerItems` tạo dữ liệu trùng lặp liên tục ở mỗi vòng edit-test; `extractAutoMemories` đốt hàng chục nghìn token uncached và tăng latency mỗi turn nếu user bật lên.
- **Phương pháp đo lường:** Đo số bytes gửi cho `summarizeWithModel` trong `/compact` trên phiên có nhiều `edit`; đếm số lần `missingLedgerItems` bơm lại check đã có nguyên văn trong history; đo token/latency của `extractAutoMemories` qua 10 turns liên tiếp.
- **Phương án cải tiến:**
  1. Gọi `compactModelVisibleHistory()` trước khi truyền vào `compactWithModel` ở `/compact`.
  2. Trong `missingLedgerItems()`: khi tool result gốc của check vẫn còn nguyên vẹn trong `history` (chưa bị compact/prune), chỉ cần phát 1 dòng thông báo trạng thái ngắn `stale after edit` thay vì lặp lại toàn bộ command + excerpt 9 dòng.
  3. Chuyển `extractAutoMemories()` sang chạy bất đồng bộ nền (không chặn completion event), lưu `lastExtractedRevision` cursor để chỉ gửi delta turns mới (hoặc chạy định kỳ mỗi N turns / lúc idle / bằng model nhỏ hơn nếu cấu hình).
- **Rủi ro và tác dụng phụ:** Chỉnh `missingLedgerItems` chạm trực tiếp R05 Context Integrity (ADR 0145) → bắt buộc phải giữ **11/11 PASS** trên `scripts/context-integrity-bench.ts` và bảo toàn 100% ràng buộc & bằng chứng đúng sau compaction/restart!
- **Khả năng trùng lặp với nghiên cứu/sản phẩm hiện có:** Thấp (đặc thù kiến trúc R05 Continuation Ledger & auto-memory của Cosmew).
- **Mức độ ưu tiên:** **`P2 — Medium`**.


---

### Nhóm C — R01 Verification, Subagents & Automation Overhead

#### F14 — Bẫy Auto-Interactive QA Toàn Cục Trong R01, Re-QA Miss Cache, Ảnh Base64 Không Evict & `qaSummaryNotice` Full-Context
- **Đường dẫn file, dòng code và bằng chứng:** `[CODE-VERIFIED]` [verification.ts#L702-L721](file:///Users/huynh/codes/hannes/packages/core/src/agent/verification.ts#L702-L721), [verification.ts#L1651-L1687](file:///Users/huynh/codes/hannes/packages/core/src/agent/verification.ts#L1651-L1687), [verification.ts#L1787-L1799](file:///Users/huynh/codes/hannes/packages/core/src/agent/verification.ts#L1787-L1799), [verification-explorer.ts#L530](file:///Users/huynh/codes/hannes/apps/cli/src/bootstrap/verification-explorer.ts#L530), [verification-explorer.ts#L735-L820](file:///Users/huynh/codes/hannes/apps/cli/src/bootstrap/verification-explorer.ts#L735-L820), [turn.ts#L693-L701](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L693-L701), [startup.ts#L717-L723](file:///Users/huynh/codes/hannes/apps/cli/src/bootstrap/startup.ts#L717-L723).
- **Cơ chế hiện tại:**
  1. Ở chế độ `adaptive` hoặc `strict`, `hasAutoInteractiveQaCapability()` tự động kích hoạt `effectiveQaMode() === 'interactive'` (kèm `qaBlocking: true`) nếu người dùng có **bất kỳ browser/desktop/mobile MCP tool nào connected** trong `~/.cosmew/mcp.json` — không cần bật `qaSubagent`, và kích hoạt cho **mọi turn có sửa file**, bất kể file sửa là backend, CLI hay tài liệu.
  2. Mỗi lần gọi `explore()` sinh `cacheKey = qa:${crypto.randomUUID()}` mới → lượt Re-QA sau khi sửa lỗi bị 0% cache hit với lượt QA #1.
  3. Mỗi ảnh chụp màn hình trong vòng lặp QA (tối đa 8 steps) được gắn vào `messages[]` và **không bao giờ bị gỡ/nén** sau các bước tiếp theo (~1,600 vision tokens/ảnh + băng thông base64 lặp lại mỗi step).
  4. Khi QA kết thúc có bất kỳ `findings` nào (kể cả chỉ có `advisory` nhỏ), `qaSummaryNotice` buộc Main Agent chạy thêm **+1 full-context LLM call** (với `disableTools=true`, tức phá cache như F04) chỉ để viết lại lời kết.
- **Nguyên nhân lãng phí:** Một chỉnh sửa logic thuần backend/CLI nhỏ ở repo có cài Playwright MCP ở user-level sẽ bất ngờ gánh thêm 1 chu kỳ QA Subagent (2–8 LLM calls + `git diff` 12 KB) + 1 full-context `qaSummaryNotice` call (miss cache) → tăng gấp 2–4× tổng token và thời gian wall-clock của turn `[HYPOTHESIS: cần đo trực tiếp bằng scripts/r01-live-bench.ts ở P02]`.
- **Phương pháp đo lường:** Chạy `scripts/r01-live-bench.ts` (10 tasks: 6 core + 4 Product QA) trên cùng model ở 3 chế độ `off` / `adaptive` / `strict` (có và không có browser MCP connected); tách riêng token của Main Agent, QA Subagent, và `qaSummaryNotice`, đối chiếu tỷ lệ `passAtHiddenOracle`, `falseCompletion`, và `falseBlock`.
- **Phương án cải tiến:**
  1. Thu hẹp điều kiện auto-trigger `interactive` QA trong `adaptive`: chỉ tự động chạy browser/UI QA khi `isWebUiTurn(changedPaths)` đúng HOẶC có binding runtime criterion kiểu `browser`/`desktop`/`mobile` HOẶC rủi ro `high` (không chạy browser QA mù quáng cho chỉnh sửa backend/docs thuần).
  2. Tái sử dụng `cacheKey` ổn định trong phạm vi 1 turn giữa QA #1 và QA #2 (cùng system prompt + tool definitions của QA).
  3. Chỉ giữ ảnh screenshot gần nhất (hoặc tối đa 2 ảnh) trong `messages[]` của QA loop; ảnh từ các bước cũ thay bằng tóm tắt văn bản đã quan sát (`visual-inspect` metrics + caption).
  4. Không kích hoạt `qaSummaryNotice` full-context rewrite cho `advisory`-only findings (host tự append 1 block trình bày gọn không tốn LLM call, hoặc chỉ rewrite khi có `blocking` finding).
- **Rủi ro và tác dụng phụ:** Thu hẹp auto-trigger QA trong `adaptive` có nguy cơ bỏ sót bug giao diện gián tiếp gây ra bởi chỉnh sửa API backend (ví dụ thay đổi JSON response làm vỡ frontend) → cần kiểm tra xem `product-surface` có web frontend + API thay đổi hay không (chỉ bỏ qua cho thuần CLI/library/docs), và giữ chặt `strict` mode cho kiểm chứng tối đa. Evict ảnh cũ trong QA loop có thể khiến QA khó so sánh trực quan trước/sau → giữ cặp `(before, after)` gần nhất.
- **Khả năng trùng lặp với nghiên cứu/sản phẩm hiện có:** Không — đặc thù riêng của pipeline R01 Host Verification trong Hannes/Cosmew (chưa tồn tại trong Codex CLI hay OpenCode).
- **Mức độ ưu tiên:** **`P0 — Critical`** (khi R01 được bật).

---

#### F15 — Bão Tiến Trình `git` (~48 spawns/turn) của R01 `WorkspaceFingerprint`, `lsof`/`/proc` Polling & Dev Server Không Tự Tắt
- **Đường dẫn file, dòng code và bằng chứng:** `[CODE-VERIFIED]` [verification-fingerprint.ts#L10-L12](file:///Users/huynh/codes/hannes/packages/workspace/src/verification-fingerprint.ts#L10-L12), [verification-fingerprint.ts#L117-L269](file:///Users/huynh/codes/hannes/packages/workspace/src/verification-fingerprint.ts#L117-L269), [orchestrator.ts#L717](file:///Users/huynh/codes/hannes/packages/tools/src/orchestrator.ts#L717), [orchestrator.ts#L877-L880](file:///Users/huynh/codes/hannes/packages/tools/src/orchestrator.ts#L877-L880), [turn.ts#L399](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L399), [turn.ts#L630-L666](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L630-L666), [verification-http-inspect.ts#L209-L293](file:///Users/huynh/codes/hannes/packages/tools/src/runtimes/verification-http-inspect.ts#L209-L293), [verification.ts#L1709-L1711](file:///Users/huynh/codes/hannes/packages/core/src/agent/verification.ts#L1709-L1711).
- **Cơ chế hiện tại:**
  1. `WorkspaceFingerprint.capture()` chạy **3 tiến trình `git`** (`rev-parse`, `config --get-regexp`, `status --porcelain=v2 -z --untracked-files=all --no-renames` với **`core.untrackedCache=false` và `core.ignoreStat=false`**), tạo/xóa `mkdtemp` shadow git-dir, đọc max 2 MB stdout, rồi `lstat`+`realpath` tới 5,000 files trong deadline 1,500 ms. Nó chạy **2 lần mỗi file edit**, **1 lần mỗi shell command**, và **3 lần ở các mốc đầu/cuối/sau-review của turn** (đồng thời buộc mọi file-write tool phải chạy tuần tự `barrier` ở [turn-tools.ts#L341](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn-tools.ts#L341)).
  2. `verification-http-inspect.ts` lặp spawn `/usr/sbin/lsof` mỗi 100 ms / 25 ms trên macOS hoặc quét toàn bộ `/proc` trên Linux.
  3. `serverBootstrapNotice()` yêu cầu Main Agent bật dev server và *"leave it running"*, không có teardown tự động sau khi QA kết thúc.
- **Nguyên nhân lãng phí:**
  - Một turn sửa 5 file + 3 lệnh shell + QA tạo **~48 tiến trình `git`** + 16 lần tạo/xóa `/tmp` shadow dir, đồng thời vô hiệu hoá toàn bộ git stat/untracked cache của OS!
  - Trên repo lớn, việc tắt `ignoreStat`/`untrackedCache` khiến `git status` dễ vượt deadline `1,500 ms`, làm giáng `coverage = 'unavailable'` và **biến mọi tiêu chí `pass` thành `unknown`** (tạo vòng lặp sửa oan tốn thêm token!).
  - Dev server để chạy mồ côi giữ hàng trăm MB RAM + chiếm cổng cục bộ suốt phiên.
- **Phương pháp đo lường:** Đếm tổng số lần spawn `git`/`lsof` và tổng wall-clock CPU time của `WorkspaceFingerprint.capture()` trên repo nhỏ (50 files), trung bình (Hannes ~1,000 files) và lớn (10,000+ files); ghi nhận tỷ lệ timeout `1,500 ms` gây `coverage='unavailable'`.
- **Phương án cải tiến:**
  1. Với file-write tools do chính Cosmew thực thi (`edit`/`multiedit`/`write`/`apply_patch`), Cosmew đã kiểm soát chặt canonical path và hash trước/sau → **không cần chạy full `git status` trước và sau từng file edit**! Chỉ chạy `WorkspaceFingerprint.capture()` tại các biên có thể ghi lén ngoài kiểm soát (đầu turn, sau `exec_command`/`write_stdin`, và trước khi chấm điểm cuối turn).
  2. Gộp `rev-parse` + `config` vào 1 bước cache theo `HEAD`/`.git/config` mtime, và dùng `fs.watch` / chỉ tái quét dirty paths thay vì tắt hoàn toàn `ignoreStat` trên cả repo.
  3. Gắn lifecycle tag cho dev server được bootstrap phục vụ QA để đề nghị dừng hoặc tự đóng khi kết thúc session/idle (với sự rõ ràng cho người dùng).
- **Rủi ro và tác dụng phụ:** Giảm tần suất `WorkspaceFingerprint` phải giữ vững bất biến chống **oracle tampering** (phát hiện mọi shell script hoặc hook/formatter âm thầm sửa test files!) → tuyệt đối giữ capture sau mọi `exec_command`, sau auto-formatter, và ở ranh giới trước grading cuối turn; xác minh bằng toàn bộ bộ `r01-benchmark.test.ts` (đặc biệt kịch bản `oracle-tampering`).
- **Khả năng trùng lặp với nghiên cứu/sản phẩm hiện có:** Không — đặc thù R01 của Cosmew.
- **Mức độ ưu tiên:** **`P0 — Critical`** (khi R01 được bật).

---

#### F16 — Subagent `worker`/`general`/Custom Thiếu Default Budget & Bị Khóa `barrier` Tuần Tự Hoá Khi Gọi Foreground
- **Đường dẫn file, dòng code và bằng chứng:** `[CODE-VERIFIED]` [profiles.ts#L72-L169](file:///Users/huynh/codes/hannes/packages/agents/src/profiles.ts#L72-L169), [budgets.ts#L16-L48](file:///Users/huynh/codes/hannes/packages/agents/src/budgets.ts#L16-L48), [budgets.ts#L186-L212](file:///Users/huynh/codes/hannes/packages/agents/src/budgets.ts#L186-L212), [turn-tools.ts#L122-L128](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn-tools.ts#L122-L128), [subagents.ts#L555-L609](file:///Users/huynh/codes/hannes/packages/agents/src/subagents.ts#L555-L609).
- **Cơ chế hiện tại:**
  1. `explore` (12 steps / 24 calls) và `plan` (14 steps / 28 calls) có `ROLE_DEFAULT_BUDGETS`, nhưng **`worker`, `general`, và mọi custom agent có `defaultBudget = undefined`**, đồng thời `maxChildTokens`/`maxChildDurationMs`/`maxChildCostUSD` mặc định đều là `undefined`.
  2. `executionLockMode()` chỉ trả `{kind: 'shared'}` cho `explore` và `plan`; mọi foreground `worker`/`general`/custom agent bị ép `{kind: 'barrier'}` (tuần tự từng con một dù không sửa cùng file hay đã bật `isolation: 'worktree'`).
  3. Khi `fork_context: true` kết hợp `isolation: 'worktree'` hoặc khác model, `forkedPromptPrefix` bị tắt nhưng `initialMessages` vẫn copy 100% lịch sử parent (0% cache hit với parent!).
- **Nguyên nhân lãng phí:** Một subagent `worker` lạc hướng có thể đốt sạch toàn bộ context window mà không bị cắt trần mặc định; nhiều foreground `worker` chạy trong `worktree` độc lập bị xếp hàng tuần tự làm tăng tổng wall-clock (tăng nguy cơ hết TTL 5 phút cache của parent!); và `worktree`+`fork_context` trả 100% uncached input cho toàn bộ lịch sử parent.
- **Phương pháp đo lường:** Đo tổng wall-clock và phân phối số rounds/tokens của subagent `worker`/`general` trên bộ bài tập multi-file; đo tỷ lệ cache hết hạn của parent khi chờ N foreground workers chạy tuần tự vs song song.
- **Phương án cải tiến:** Đặt default soft-cap hợp lý có thể cấu hình cho `worker`/`general` (ví dụ `maxSteps` / `maxToolCalls` mặc định an toàn); cho phép `isolation: 'worktree'` foreground chạy `{kind: 'shared'}` (vì filesystem đã cô lập hoàn toàn); cảnh báo hoặc mặc định truyền summary ngắn thay vì copy full raw history khi `fork_context` không thể chia sẻ prompt cache (khác model hoặc `worktree`).
- **Rủi ro và tác dụng phụ:** Đặt trần `maxSteps` quá thấp cho `worker` có thể cắt dở tác vụ phức tạp → cần trần đủ rộng (vd 24–32 steps) kèm cơ chế gia hạn/resume sạch qua `agent_message`.
- **Khả năng trùng lặp với nghiên cứu/sản phẩm hiện có:** Trung bình — thực hành chuẩn quản trị multi-agent orchestration (Claude Code / OpenCode subagent budgets).
- **Mức độ ưu tiên:** **`P2 — Medium`**.

---

#### F17 — `GoalRunner` & `SessionScheduler` Tích Lũy Context Qua 12–100 Turns, Lặp `objective`, và `ProviderGoalEvaluator` Đốt Main Model + Trễ Kế Toán Cost
- **Đường dẫn file, dòng code và bằng chứng:** `[CODE-VERIFIED]` [goal-runner.ts#L89-L103](file:///Users/huynh/codes/hannes/packages/core/src/automation/goal-runner.ts#L89-L103), [goal-runner.ts#L406-L500](file:///Users/huynh/codes/hannes/packages/core/src/automation/goal-runner.ts#L406-L500), [goal-evaluator.ts#L54-L96](file:///Users/huynh/codes/hannes/apps/cli/src/bootstrap/goal-evaluator.ts#L54-L96), [startup.ts#L1858-L1887](file:///Users/huynh/codes/hannes/apps/cli/src/bootstrap/startup.ts#L1858-L1887), [scheduler.ts#L271-L349](file:///Users/huynh/codes/hannes/packages/core/src/automation/scheduler.ts#L271-L349).
- **Cơ chế hiện tại:**
  1. Mỗi iteration của `GoalRunner` (mặc định 12, cap 50) và `SessionScheduler` (10–100) gửi prompt vào **cùng 1 `Conversation`**, liên tục tích lũy toàn bộ lịch sử. Từ turn 2, `turnPrompt()` chèn lặp lại nguyên văn `state.objective` (≤ 4,000 chars) + `summary` + `nextFocus`.
  2. `ProviderGoalEvaluator` dùng chính model đắt nhất của session (không cho cấu hình model nhẹ riêng), `tools: []`, không `cacheKey`, input tối đa ~14.5 KB, retry lồng 2×2 (tới 4 calls/turn).
  3. `GoalRunner` chốt `state.spentCostUSD` ở dòng 422–427 **trước khi** chạy `this.evaluate()` ở dòng 447 → chi phí của evaluator bị trễ 1 turn và bị sót ở turn cuối cùng.
- **Nguyên nhân lãng phí:** Tốc độ phình token bậc hai theo số iteration trong `/goal` và `/loop`, nhân đôi khi bật cùng R01; tiêu tốn 1–4 calls model lớn không cache mỗi turn chỉ để xuất JSON đánh giá tiến độ ngắn (512 output tokens); và sai lệch kiểm soát trần `maxEstimatedCostUSD`.
- **Phương pháp đo lường:** Chạy 1 tác vụ `/goal` 10 iterations đo tỷ lệ token/cost thuộc về `ProviderGoalEvaluator` vs main turns, độ lệch giữa `state.spentCostUSD` và tổng usage thực tế trong SQLite.
- **Phương án cải tiến:** Chỉ đưa đầy đủ `objective` ở turn 1 (các turn sau chỉ đưa delta `previous.summary` + `nextFocus`, dựa vào R05 Ledger giữ `objective`); cho phép cấu hình model nhẹ cho `ProviderGoalEvaluator` (hoặc tái dùng `hostGate` tất định tối đa trước khi gọi LLM); và cập nhật lại `spentCostUSD` **sau khi** `this.evaluate()` hoàn tất.
- **Rủi ro và tác dụng phụ:** Model nhỏ hơn cho `ProviderGoalEvaluator` có thể đánh giá sai tiêu chí hoàn thành phức tạp (tăng false `done` hoặc false `continue`) → luôn đặt sau `hostGate` tất định (R01 + open checks) và giữ tùy chọn dùng main model.
- **Khả năng trùng lặp với nghiên cứu/sản phẩm hiện có:** Thấp–Trung bình (đặc thù kiến trúc `/goal` của Cosmew, tương đồng mô hình verifier model nhẹ trong nghiên cứu agentic loops).
- **Mức độ ưu tiên:** **`P2 — Medium`**.

---

### Nhóm D — Runtime Performance: CPU, RAM, Startup, IPC, SQLite & Subprocess

#### F18 — `buildRemoteSnapshot()` Amplification Storm: N+1 SQL 200 Sessions + Cache Thrashing + 64 MiB Checkpoint Parse + Kernel `flock` Trên Mọi State Tick
- **Đường dẫn file, dòng code và bằng chứng:** `[CODE-VERIFIED]` [host.ts#L48-L130](file:///Users/huynh/codes/hannes/packages/sdk/src/remote/host.ts#L48-L130), [host.ts#L179-L188](file:///Users/huynh/codes/hannes/packages/sdk/src/remote/host.ts#L179-L188), [host.ts#L343-L371](file:///Users/huynh/codes/hannes/packages/sdk/src/remote/host.ts#L343-L371), [startup.ts#L3141-L3149](file:///Users/huynh/codes/hannes/apps/cli/src/bootstrap/startup.ts#L3141-L3149), [session-store.ts#L1088-L1130](file:///Users/huynh/codes/hannes/packages/persistence/src/session-store.ts#L1088-L1130), [checkpoint-store.ts#L132-L154](file:///Users/huynh/codes/hannes/packages/persistence/src/checkpoint-store.ts#L132-L154), [memories.ts#L196-L208](file:///Users/huynh/codes/hannes/packages/persistence/src/memories.ts#L196-L208), [lessons.ts#L54-L56](file:///Users/huynh/codes/hannes/packages/persistence/src/lessons.ts#L54-L56).
- **Cơ chế hiện tại:** Mỗi khi có tool event, subagent event, RPC mutation, hay phase change, `CosmewIpcHost.pushSnapshotNow()` gọi `buildRemoteSnapshot(client)` — thực thi đồng bộ **toàn bộ 65+ getters** gồm:
  1. `client.listSessions()` → `conversations.list()` (N+1 SQL tới 200 sessions, `JSON.parse` + Zod parse mọi message) + `conversations.recover()` cho **từng session** trên cache chỉ có 16 entries → **100% cache thrashing** khi có >16 sessions!
  2. `client.checkpoints()` → `SELECT data` và `JSON.parse` tới **64 MiB** full messages + file preimages chỉ để lấy 10 trường metadata!
  3. `client.memories()`, `client.lessons()`, `client.loadCustomThemes()` → kernel `flock` đồng bộ + đọc hàng trăm file trên đĩa + parse + Zod + `structuredClone`!
  4. `client.limits()` (SQL `json_each` toàn bộ `turn_receipts`), `client.listIntegrations()` (rebuild & sort 287+ providers), rồi `Bun.deepEquals` trên 65+ keys và `encodeWireValue` + `structuredClone` toàn bộ mảng `activeSession.messages` mỗi khi thêm 1 message!
  5. Detached replay còn gọi `JSON.stringify` 2 lần trên mỗi batch delta 50 ms (`saveReplay` + `frameSocket.send`).
- **Nguyên nhân lãng phí:** Đóng băng event loop của backend daemon từ vài chục đến hàng trăm milliseconds trên **mỗi tool call / chuyển trạng thái** (kể cả ngay lúc handshake khởi động `hello`!), ăn vọt CPU backend và làm TUI khựng lag nghiêm trọng ở workspace có nhiều session/checkpoint/memory — điều mà benchmark sạch hiện tại (1 session trống) chưa từng phơi bày!
- **Phương pháp đo lường:** Tạo fixture DB với 50 sessions + 20 checkpoints (10 MB) + 50 memories trên host thật; đo `performance.now()` của `buildRemoteSnapshot()`, tổng CPU backend, số syscall `flock`/`read`, và độ trễ TUI frame p95/p99 trong khi chạy 1 turn 10 tool calls.
- **Phương án cải tiến:**
  1. **Domain-Scoped Dirty Flags / Versioning** trên `CosmewIpcHost`: chỉ gọi getter và diff đúng miền vừa thay đổi (`sessions` chỉ khi create/delete/complete; `checkpoints` chỉ khi begin/capture/complete; `memories`/`lessons` chỉ khi mutate; `integrations`/`providerPresets` tĩnh chỉ gửi **1 lần** trong `hello-ack`).
  2. **Tối ưu truy vấn SQLite:** lưu `message_count`, `first_user_preview`, `last_message_at`, `verification_summary` ở cột metadata của bảng `conversations` (xóa N+1 & 200× `recover()`); lưu 10 trường `CheckpointView` thành cột riêng (hoặc tách bảng `checkpoint_blobs`) thay vì `JSON.parse` 64 MiB preimages.
  3. Gửi **incremental message append** cho `activeSession.messages` thay vì re-serialize cả mảng; dùng chung 1 chuỗi `JSON.stringify` cho `saveReplay` và `frameSocket.send`.
- **Rủi ro và tác dụng phụ:** Nếu thiếu 1 chỗ đánh dấu dirty flag (ví dụ file `MEMORY.md` bị chỉnh ngoài daemon) thì UI có thể hiển thị cũ cho tới khi mở `/memory` → luôn cho phép refresh theo yêu cầu khi mở panel (`/memory`, `/sessions`, `/rewind`, `/usage`) thay vì chạy trong mọi hot-path snapshot tick. Đổi schema bảng SQLite cần migration tương thích ngược (schema `user_version` tăng đúng quy chuẩn).
- **Khả năng trùng lặp với nghiên cứu/sản phẩm hiện có:** Thấp — nút thắt kiến trúc đặc thù của remote IPC snapshot trong Cosmew.
- **Mức độ ưu tiên:** **`P0 — Critical`** (nút thắt CPU/I/O lớn nhất của runtime!).

---

#### F19 — Startup Latency Bị Chặn Cứng 500–650 ms Bởi `queryTerminalBackground()`, Tuần Tự Hoá `connect()` → `import('@cosmew/tui')` & Eager Imports
- **Đường dẫn file, dòng code và bằng chứng:** `[CODE-VERIFIED]` + `[MEASURED-STATIC]` [terminal-background.ts#L28-L78](file:///Users/huynh/codes/hannes/apps/tui/src/theme/terminal-background.ts#L28-L78), [runtime.tsx#L2-L4](file:///Users/huynh/codes/hannes/apps/tui/src/solid/runtime.tsx#L2-L4), [runtime.tsx#L163-L235](file:///Users/huynh/codes/hannes/apps/tui/src/solid/runtime.tsx#L163-L235), [interactive-entry.ts#L54-L79](file:///Users/huynh/codes/hannes/apps/cli/src/interactive-entry.ts#L54-L79), [packages/sdk/src/index.ts#L1](file:///Users/huynh/codes/hannes/packages/sdk/src/index.ts#L1), [apps/tui/src/index.ts#L4-L7](file:///Users/huynh/codes/hannes/apps/tui/src/index.ts#L4-L7), [compiler.ts#L12-L29](file:///Users/huynh/codes/hannes/apps/tui/src/solid/compiler.ts#L12-L29).
- **Cơ chế hiện tại:**
  1. `queryTerminalBackground()` chờ cứng `setTimeout(finish, 500)` sau khi đã nhận phản hồi OSC 11 (tổng 500–650 ms chặn hoàn toàn trước `createCliRenderer()`), dù comment ghi đây là giải pháp cũ cho Ink (nay đã bỏ Ink).
  2. `interactive-entry.ts` `await connect()` (spawn Bun daemon + `Bun.sleep(30)` poll + `hello`/`hello-ack` nặng) xong hoàn toàn mới `await import('@cosmew/tui')`, rồi gửi tuần tự 2 RPC `setToolsEnabled(false)` / `setUserInputAvailable(false)` (mỗi cái kích hoạt thêm 1 lần `buildRemoteSnapshot()`!).
  3. TUI parent kéo tĩnh `packages/sdk/src/client.ts` (`224,818 B`) qua barrel `@cosmew/sdk`, kéo `wallpaper.ts` (`54,974 B`) và `@opentui/core/testing`; chạy từ source hash toàn bộ `bun.lock` đồng bộ.
- **Nguyên nhân lãng phí:** Tăng thời gian khởi động tới frame đầu tiên thêm ~600–1,000+ ms không cần thiết và tăng RSS tiến trình TUI do load module đồ sộ không dùng tới (khiến cold start kém xa Rust binary của Codex CLI).
- **Phương pháp đo lường:** Chạy `scripts/measure-tui-startup.ts` trên **host thật** (PTY 120×40, không phải sandbox) với profiling từng mốc: `spawn` → `connect` → `import tui` → `osc11` → `firstFrameMs` → `readyMs`; đo song song với `codex` và `opencode` trên cùng máy ở P02.
- **Phương án cải tiến:**
  1. Bỏ chờ cứng `500 ms` drain trong `queryTerminalBackground()` (kết thúc ngay sau khi `parseOsc11` trả về giá trị hợp lệ + micro-drain ~20–30 ms, hoặc phát OSC 11 bất đồng bộ và cập nhật theme `auto` động mà không chặn frame đầu tiên).
  2. Chạy `import('@cosmew/tui')` **song song** (`Promise.all`) với `connect()` trong `interactive-entry.ts`; truyền `initialToolsEnabled`/`userInputAvailable` ngay trong payload `hello` thay vì 2 RPC riêng biệt.
  3. Tách subpath export `@cosmew/sdk/remote` cho TUI (không import `client.ts` 225 KB), lazy-import `wallpaper.ts` và `@opentui/core/testing` (chỉ import trong test).
- **Rủi ro và tác dụng phụ:** Rút ngắn drain của OSC 11 trên các terminal emulator chậm hoặc SSH độ trễ cao có thể để lọt chuỗi escape trả lời muộn vào stdin của OpenTUI nếu bộ lọc input của OpenTUI chưa nuốt chuỗi OSC 11 → phải test trên iTerm2, Terminal.app, Ghostty, kitty, tmux và SSH (hoặc giữ `TerminalStringFilter` trong lớp đọc stdin của OpenTUI).
- **Khả năng trùng lặp với nghiên cứu/sản phẩm hiện có:** Cao — kỹ thuật tối ưu cold-start CLI/TUI tiêu chuẩn (song song hoá boot, tree-shaking entrypoints, non-blocking terminal capability probe).
- **Mức độ ưu tiên:** **`P0 — Critical`** (cho chỉ tiêu startup latency & RAM).

---

#### F20 — RAM Leaks Suốt Đời Daemon & Base64 Attachments (64 MiB) Vượt Khung IPC `MAX_FRAME_BYTES = 32 MiB`
- **Đường dẫn file, dòng code và bằng chứng:** `[CODE-VERIFIED]` [client.ts#L603-L606](file:///Users/huynh/codes/hannes/packages/sdk/src/client.ts#L603-L606), [client.ts#L769](file:///Users/huynh/codes/hannes/packages/sdk/src/client.ts#L769), [client.ts#L4765](file:///Users/huynh/codes/hannes/packages/sdk/src/client.ts#L4765), [session-store.ts#L51](file:///Users/huynh/codes/hannes/packages/persistence/src/session-store.ts#L51), [unix-socket.ts#L13](file:///Users/huynh/codes/hannes/packages/sdk/src/remote/unix-socket.ts#L13), [unix-socket.ts#L94-L99](file:///Users/huynh/codes/hannes/packages/sdk/src/remote/unix-socket.ts#L94-L99), [startup.ts#L1160-L1242](file:///Users/huynh/codes/hannes/apps/cli/src/bootstrap/startup.ts#L1160-L1242), [diff-baseline.ts#L55](file:///Users/huynh/codes/hannes/packages/workspace/src/diff-baseline.ts#L55), [backend-daemon.ts#L34](file:///Users/huynh/codes/hannes/apps/cli/src/backend-daemon.ts#L34), [remote/client.ts#L153-L160](file:///Users/huynh/codes/hannes/packages/sdk/src/remote/client.ts#L153-L160).
- **Cơ chế hiện tại:**
  1. `visibleMessage()` giữ nguyên toàn bộ `attachments` (ảnh base64, SQLite cap `64 MiB`/session) đi vào `RemoteStateSnapshot`, bị nhân bản 3–4× (SQLite cache + daemon `activeSession` + daemon `connection.lastState` + TUI `snapshot`). Nếu JSON vượt `MAX_FRAME_BYTES = 32 MiB`, `frameSocket.send()` gọi `socket.destroy()` đánh sập kết nối TUI↔Daemon!
  2. Các `Map` không bao giờ evict: `FutrynClient.permissions` (đẩy nguyên qua snapshot!), `sessionDiffSnapshots` (tới **8 MiB UTF-8/session**, không xóa kể cả khi `deleteSession`), `activeConversations`, `diffReports`, `plans`, `sessionActiveRuleFiles`, `sessionDeliveredRules`.
  3. 3 tầng cache 16-session trong Persistence (`sessionCache`, `recoverCache`, `ExecutionJournal.cache`) không có byte cap; `StreamQueue.items` unbounded + `shift()`; daemon sống idle 5 phút riêng cho từng workspace → mở N repo giữ N tiến trình Bun.
- **Nguyên nhân lãng phí & mất ổn định:** Phình RAM lũy tiến trong phiên dài / daemon chạy nhiều ngày (rò rỉ hàng trăm MB từ `sessionDiffSnapshots` + `permissions` + `activeConversations` + nhân bản base64), và crash cứng kết nối IPC khi làm việc với nhiều ảnh chụp màn hình / multimodal!
- **Phương pháp đo lường:** Chạy stress test dài (20 sessions chuyển qua lại, 50 permission prompts có `diffPreview`, và 1 session đính kèm 10 ảnh PNG ~4 MB mỗi ảnh); theo dõi RSS của cả 2 tiến trình Bun (`ps -o rss,vsz`) và heap snapshot (`bun:jsc`) qua từng mốc thời gian.
- **Phương án cải tiến:**
  1. **Strip trường `data` (base64)** khỏi `RemoteStateSnapshot.activeSession.messages[].attachments` (chỉ gửi metadata `{id, mime, name, bytes}`; TUI không vẽ pixel base64 ảnh gốc trên terminal — nếu cần xem thì fetch theo `id`).
  2. Đặt LRU/TTL cap cho `FutrynClient.permissions` (chỉ giữ pending + N=50 bản ghi đã quyết định gần nhất, lược bỏ `diffPreview` sau khi quyết định), evict `sessionDiffSnapshots`/`activeConversations`/`diffReports`/`plans` khi `deleteSession` hoặc vượt cap LRU (vd 2–3 sessions gần nhất trong RAM), thêm byte cap cho 3 cache Persistence và ring-buffer cho `StreamQueue`.
  3. Cân nhắc kiến trúc 1 shared daemon đa-workspace (hoặc rút ngắn idle timeout khi không có background task) để tránh N tiến trình Bun song song khi mở nhiều cửa sổ terminal `[HYPOTHESIS: cần cân nhắc độ phức tạp cô lập bảo mật trước khi gộp daemon]`.
- **Rủi ro và tác dụng phụ:** Gộp nhiều workspace vào 1 daemon làm tăng rủi ro rò rỉ chéo giữa các project/trust boundary → **ưu tiên giữ cô lập tiến trình theo workspace**, chỉ tối ưu dọn leaks, bỏ base64 trong snapshot và giảm RSS từng tiến trình trước.
- **Khả năng trùng lặp với nghiên cứu/sản phẩm hiện có:** Thấp (lỗi memory management & IPC protocol đặc thù của Cosmew).
- **Mức độ ưu tiên:** **`P1 — High`**.

---

#### F21 — SQLite `PRAGMA synchronous=FULL` Ép `fsync()` Mỗi 250 ms Streaming & `CheckpointStore` Nhân 3 Lần `JSON.stringify`
- **Đường dẫn file, dòng code và bằng chứng:** `[CODE-VERIFIED]` [database.ts#L43-L49](file:///Users/huynh/codes/hannes/packages/persistence/src/database.ts#L43-L49), [turn.ts#L106](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L106), [turn.ts#L2140-L2173](file:///Users/huynh/codes/hannes/packages/core/src/agent/turn.ts#L2140-L2173), [event-store.ts#L137-L143](file:///Users/huynh/codes/hannes/packages/persistence/src/event-store.ts#L137-L143), [checkpoint-store.ts#L69-L89](file:///Users/huynh/codes/hannes/packages/persistence/src/checkpoint-store.ts#L69-L89), [checkpoint-store.ts#L231-L249](file:///Users/huynh/codes/hannes/packages/persistence/src/checkpoint-store.ts#L231-L249), [session-store.ts#L1210-L1215](file:///Users/huynh/codes/hannes/packages/persistence/src/session-store.ts#L1210-L1215), [tool-audit.ts#L22-L43](file:///Users/huynh/codes/hannes/packages/persistence/src/tool-audit.ts#L22-L43).
- **Cơ chế hiện tại:**
  1. `openPrivateDatabase()` bật `journal_mode=WAL` nhưng giữ `synchronous=FULL` → mỗi autocommit `INSERT` (flush `assistant.text` 250 ms/lần, mỗi pha `tool_audit` `requested`/`decided`/`completed`) đều gọi `fsync()` đồng bộ chặn main thread của daemon!
  2. `CheckpointStore.begin()` và `capture()` gọi `JSON.stringify()` **3 lần** + duyệt đệ quy `hasSecret()` + `redact()` trên tối đa `16 MiB` (gồm toàn bộ `messages` + toàn bộ file `before` UTF-8) cho mỗi lần sửa file!
  3. `SqliteConversations.get()` gọi `withAttachments()` **2 lần liên tiếp** trong 1 hàm (đọc & Zod parse tối đa 64 MiB attachments 2 lần).
  4. `ToolAuditStore` ghi mãi không có TTL/pruning; `ExecutionJournal.recover()` khi nhận delta vẫn chạy lại `reconstructConversation()` + `validateTurn()` trên toàn bộ mọi turn từ đầu.
- **Nguyên nhân lãng phí:** Tốn I/O đĩa liên tục (đặc biệt trên macOS APFS `F_FULLFSYNC` tốn 2–10 ms/lần chặn cứng event loop), CPU tăng vọt khi sửa nhiều file liên tiếp trong turn có history dài, và phình dung lượng file SQLite vô hạn theo thời gian.
- **Phương pháp đo lường:** Đo latency của `event-store.append()`, `checkpointStore.capture()` (với 50 messages + 10 edits) và số lượng `fsync` (qua `fs_usage` trên macOS) trong 1 turn streaming 30 giây + 10 file edits; so sánh `synchronous=FULL` vs `synchronous=NORMAL` (kèm `wal_checkpoint` tường minh ở mốc `complete`/approval).
- **Phương án cải tiến:**
  1. Trong chế độ WAL, cân nhắc phân tầng độ bền: `PRAGMA synchronous=NORMAL` (an toàn crash tiến trình, chỉ mất giao dịch cuối cùng nếu mất điện đột ngột) kết hợp `PRAGMA wal_checkpoint(PASSIVE)` hoặc chỉ ép đồng bộ chặt ở mốc giao dịch quyết định (approval/complete) thay vì mỗi 250 ms streaming text! *(Lưu ý giữ nguyên bất biến durable write trước khi chạy side-effect tool).*
  2. Trong `CheckpointStore`: bỏ lặp `JSON.stringify` 3 lần (chỉ serialize 1 lần sau khi kiểm redaction trên từng trường mới thêm, không copy toàn bộ `messages` lặp lại cho từng checkpoint mà chỉ lưu `conversationRevision` + preimages của các file đổi trong turn!).
  3. Xóa lời gọi `withAttachments()` thừa lần 2 trong `SqliteConversations.get()`; thêm retention policy (vd 30 ngày / 100,000 rows) cho `ToolAuditStore`; làm incremental state cho `reconstructConversation()`.
- **Rủi ro và tác dụng phụ:** Đổi `synchronous=FULL` sang `NORMAL` đánh đổi một phần khả năng chịu *power-loss* (mất điện đột ngột mất vài trăm ms text đang stream) — **không được ảnh hưởng độ bền của permission audit hay recovery journal** (cần kiểm chứng chặt bằng suite crash-recovery RQ3). Đổi cấu trúc `CheckpointStore` không lưu bản sao full `messages` phải đảm bảo `/rewind` vẫn hoạt động chính xác sau compaction.
- **Khả năng trùng lặp với nghiên cứu/sản phẩm hiện có:** Cao — tối ưu chuẩn của SQLite WAL mode và incremental snapshotting.
- **Mức độ ưu tiên:** **`P1 — High`**.

---

#### F22 — Event Loop Blocking Trong Verification & Tools: `decodePng` 48 MB Đồng Bộ, `verify_terminal` Web Worker Storm & `recordOutput` Không Throttle
- **Đường dẫn file, dòng code và bằng chứng:** `[CODE-VERIFIED]` [visual-inspect.ts#L206-L355](file:///Users/huynh/codes/hannes/packages/tools/src/exec/visual-inspect.ts#L206-L355), [visual-inspect.ts#L460-L545](file:///Users/huynh/codes/hannes/packages/tools/src/exec/visual-inspect.ts#L460-L545), [verification-probes.ts#L422-L452](file:///Users/huynh/codes/hannes/packages/tools/src/handlers/verification-probes.ts#L422-L452), [verification-probes.ts#L668](file:///Users/huynh/codes/hannes/packages/tools/src/handlers/verification-probes.ts#L668), [terminal-screen.ts#L240-L282](file:///Users/huynh/codes/hannes/packages/tools/src/exec/terminal-screen.ts#L240-L282), [exec/native.ts#L1257-L1276](file:///Users/huynh/codes/hannes/packages/tools/src/exec/native.ts#L1257-L1276).
- **Cơ chế hiện tại:**
  1. `decodePng()` + `zlib.inflateSync()` + `diffScreenshots()` chạy đồng bộ pure-JS trên main thread, cấp phát tới `48 MB` RGB buffer cho ảnh 4K, và mỗi lần diff phải giải nén PNG lại cả `before` lẫn `after`.
  2. `verify_terminal` tạo mới `Blob` + `new Worker` cho mỗi lần kiểm tra `matches_regex` trên từng redraw trong vòng `waitFor`.
  3. `TerminalScreen.write()` cắt `this.pending.slice(offset)` trong mỗi bước vòng lặp (O(N²) khi nhận tới 1 MiB output).
  4. `NativeCommandRuntime.recordOutput()` khởi tạo `new TextDecoder()` mới và gọi `publishTask()` phát event trên từng chunk output (không throttle) khi chạy nền.
- **Nguyên nhân lãng phí:** Đóng băng event loop của daemon (gây trễ IPC, rớt heartbeat/stream) khi chạy QA visual diff hoặc khi lệnh nền in output tốc độ cao (như `npm install`, compiler logs); tốn CPU và GC churn từ tạo/hủy `Worker` & `TextDecoder` liên tục.
- **Phương pháp đo lường:** Micro-benchmark event-loop lag (đo độ trễ `setTimeout(10ms)`) trong khi: (a) gọi `diffScreenshots` trên 2 ảnh PNG 1280×800 và 2560×1600, (b) chạy `exec_command` nền xả 10 MB output, (c) chạy `verify_terminal` với `matches_regex` trên TUI vẽ lại 20 lần/giây.
- **Phương án cải tiến:** Đẩy `decodePng`/`diffScreenshots` sang worker thread hoặc dùng `zlib.inflate` bất đồng bộ (và giữ nhẹ decoded thumbnail/hash thay vì decode lại `before`); tái sử dụng 1 persistent regex worker cho `verify_terminal` (hoặc kiểm an toàn bằng `isSafeRegexPattern` chạy in-process); chuyển `TerminalScreen.write()` dùng index cursor không slice lặp; tái dùng 1 `TextDecoder` theo session và throttle `publishTask()` ở 100–250 ms.
- **Rủi ro và tác dụng phụ:** Chạy regex in-process nếu không chặn hoàn toàn catastrophic backtracking có thể treo main thread → giữ `isSafeRegexPattern` chặt + fallback worker pool duy nhất nếu regex phức tạp.
- **Khả năng trùng lặp với nghiên cứu/sản phẩm hiện có:** Thấp (lỗi triển khai cụ thể trong các module mới của Cosmew).
- **Mức độ ưu tiên:** **`P2 — Medium`**.

---

#### F23 — Quản Trị Subprocess Kém Hiệu Quả Ở `ripgrep`/`grep-worker`, MCP Stdio & LSP (`code-intel`)
- **Đường dẫn file, dòng code và bằng chứng:** `[CODE-VERIFIED]` [ripgrep.ts#L72-L136](file:///Users/huynh/codes/hannes/packages/tools/src/builtin/ripgrep.ts#L72-L136), [ripgrep.ts#L216-L244](file:///Users/huynh/codes/hannes/packages/tools/src/builtin/ripgrep.ts#L216-L244), [runtimes/filesystem.ts#L100-L197](file:///Users/huynh/codes/hannes/packages/tools/src/runtimes/filesystem.ts#L100-L197), [mcp/src/servers.ts#L242-L255](file:///Users/huynh/codes/hannes/packages/mcp/src/servers.ts#L242-L255), [mcp/src/servers.ts#L588-L604](file:///Users/huynh/codes/hannes/packages/mcp/src/servers.ts#L588-L604), [code-intel/src/lsp.ts#L111-L232](file:///Users/huynh/codes/hannes/packages/code-intel/src/lsp.ts#L111-L232), [code-intel/src/rpc.ts#L100-L118](file:///Users/huynh/codes/hannes/packages/code-intel/src/rpc.ts#L100-L118), [orchestrator.ts#L957](file:///Users/huynh/codes/hannes/packages/tools/src/orchestrator.ts#L957), [exec/native.ts#L303](file:///Users/huynh/codes/hannes/packages/tools/src/exec/native.ts#L303), [exec/proxy.ts#L272-L381](file:///Users/huynh/codes/hannes/packages/tools/src/exec/proxy.ts#L272-L381).
- **Cơ chế hiện tại:**
  1. `ripgrep.ts:77` cố tình không truyền `query.glob` vào `rg` (sợ override `.gitignore`), buộc `rg` quét toàn bộ repo rồi JS mới lọc; gom toàn bộ stdout tối đa 16 MiB vào mảng `chunks` rồi `Buffer.concat` + `JSON.parse` (đỉnh RAM ~40–60 MiB) và dễ bị cắt non trước khi tới file khớp glob!
  2. `grepBuiltIn` spawn và terminate `new Worker` mới cho từng lệnh, main thread + worker gọi trùng `workspace.resolve()` tới 50,000 files, và tiếp tục đọc hết file còn lại dù đã đủ `maxLines`.
  3. **MCP stdio** eager-connect ngay lúc startup (pool 4), không có idle shutdown, và `exit` hook chỉ `process.kill(pid, 'SIGKILL')` (không kill process group `-pid`, có nguy cơ để lại tiến trình con mồ côi như Chromium của Playwright MCP).
  4. **LSP** tự động spawn ngay khi `edit` (`withDiagnostics`), không có giới hạn số server chạy đồng thời trong monorepo, mở `fs.watch(workspace.root, {recursive: true})` vĩnh viễn (hứng toàn bộ event từ `node_modules`/`.git` kể cả sau khi LSP đã idle shutdown 10 phút), và `JsonRpcConnection.receive()` dùng `Buffer.concat` O(N²) + `subarray` pin Buffer lớn.
  5. `NativeCommandRuntime` tạo `fyn-exec-*` không có `process.once('exit')` dọn khi crash; `SandboxProxy` dùng global HTTP agent giữ socket rỗi trừ vào giới hạn 256 connections.
- **Nguyên nhân lãng phí:** Hàng trăm MB RAM thường trực từ MCP stdio server & nhiều tiến trình `typescript-language-server` không được dùng đến; CPU thừa do `rg` quét sai phạm vi, `FSWatcher` đệ quy toàn repo, và khởi tạo `Worker` lặp lại.
- **Phương pháp đo lường:** Đo tổng RSS của cây tiến trình (`cosmew` + daemon + MCP + LSP) ở mốc startup, sau 1 `edit` trên monorepo 5 packages, và sau 15 phút idle; đo thời gian & độ đầy đủ kết quả của `grep` có `glob` trên repo lớn.
- **Phương án cải tiến:**
  1. Truyền `--glob` an toàn vào `rg` (kiểm tra quy tắc kết hợp `.gitignore` của ripgrep: cờ `-g` trong `rg` vẫn tôn trọng `.gitignore` trừ khi bắt đầu bằng `!` ghi đè — cần xác minh bằng test!) và stream parse từng dòng NDJSON thay vì gom 16 MiB.
  2. Cho phép MCP server chạy **lazy-connect** khi user thực sự dùng (chỉ cache metadata `tools/list` từ lần trước trên đĩa hoặc kết nối khi `tool_search`/call) hoặc thêm idle timeout cho stdio servers ít dùng; spawn stdio MCP trong process group riêng (`detached: true`) để dọn sạch `-pid` khi tắt.
  3. Đặt trần số lượng LSP server đồng thời (LRU eviction, vd max 2–3 servers), đóng `FSWatcher` khi không còn LSP server hoạt động, và dừng `withDiagnostics` auto-spawn LSP cho các sửa đổi nhỏ nếu user tắt hoặc chưa có server nóng (hoặc giữ lazy-opt-in).
  4. Dùng `agent: false` trong `SandboxProxy.forward()` và thêm `process.once('exit')` dọn temp dir cho `NativeCommandRuntime` & `SandboxProxy`.
- **Rủi ro và tác dụng phụ:** Lazy-connect MCP làm tăng độ trễ ở lần gọi MCP đầu tiên và cần chiến lược làm mới danh sách tools nếu user vừa cập nhật MCP server; giới hạn LSP server trong monorepo lớn làm tăng thời gian warm-up lại khi chuyển qua lại nhiều package; tắt `withDiagnostics` làm mất phát hiện sớm lỗi biên dịch sau `edit` (chỉ nên giới hạn số server & đóng watcher khi idle, giữ `withDiagnostics` khi server khả dụng).
- **Khả năng trùng lặp với nghiên cứu/sản phẩm hiện có:** Trung bình — OpenCode/Codex đều phải quản lý LSP lifecycle và `rg` streaming; tuy nhiên kết hợp quản lý process-group cleanup cho Playwright MCP + cap LSP monorepo + lazy MCP là bài toán thực tế rất quan trọng để hạ RAM tổng cây tiến trình.
- **Mức độ ưu tiên:** **`P2 — Medium`**.

---

#### F24 — Các Điểm Nóng Vi Mô Trên TUI Rendering & Idle Polling Timers
- **Đường dẫn file, dòng code và bằng chứng:** `[CODE-VERIFIED]` [markdown-tail.ts#L58-L96](file:///Users/huynh/codes/hannes/apps/tui/src/solid/ui/markdown-tail.ts#L58-L96), [transcript/logic.ts#L655-L664](file:///Users/huynh/codes/hannes/apps/tui/src/core/features/transcript/logic.ts#L655-L664), [text-layout.ts#L164-L196](file:///Users/huynh/codes/hannes/apps/tui/src/core/ui/text-layout.ts#L164-L196), [user-config.ts#L93](file:///Users/huynh/codes/hannes/apps/tui/src/core/hooks/keymap/user-config.ts#L93), [backend-host.ts#L395](file:///Users/huynh/codes/hannes/apps/cli/src/backend-host.ts#L395).
- **Cơ chế hiện tại:** Kiến trúc TUI OpenTUI+Solid hiện tại đã tối ưu rất tốt (CPU stream ~8.3–8.4% trên host `[MEASURED-HISTORICAL]`, tắt animation khi idle). Các điểm nhỏ còn lại:
  1. `markdownTailText()` chạy lại `wrapRuns`/`wrapSource` trên **toàn bộ nội dung của block Markdown đang mở** mỗi nhịp 100 ms (O(L²) khi stream code fence 500 dòng chưa đóng).
  2. `reduceTranscript()` shallow-clone mảng `parts`/`toolCalls`/`toolResults`/`items` mỗi nhịp flush 100 ms.
  3. `truncateRuns()` luôn gọi `[...graphemes.segment(run.text)]` + `Bun.stringWidth` từng grapheme ngay cả với ASCII thuần vừa khung.
  4. `watchKeybindings()` giữ `setInterval(check, 1000)` gọi `statSync` mỗi giây suốt đời TUI kể cả khi idle; chế độ `--standalone` giữ `setInterval(..., 500)` gọi `process.kill(ppid, 0)`.
- **Nguyên nhân lãng phí:** Đánh thức CPU định kỳ khi TUI đang rảnh (ảnh hưởng pin laptop) và tăng nhẹ CPU TUI khi model stream một khối code rất dài không có ngắt đoạn.
- **Phương pháp đo lường:** Chạy `bun .superpowers/profile/bench.ts cosmew` trên host (PTY 120×40) với kịch bản stream 1 code fence 600 dòng liên tục + đo CPU khi TUI idle 60 giây.
- **Phương án cải tiến:** Lưu dòng đã wrap của open block theo từng dòng kết thúc `\n` (chỉ wrap lại dòng cuối chưa hoàn tất); thêm fast-path ASCII vào `truncateRuns()` giống `wrapRuns()`; thay `setInterval(statSync, 1000)` trong `watchKeybindings()` bằng `fs.watch` trên file keybindings (kèm fallback debounce).
- **Rủi ro và tác dụng phụ:** `fs.watch` trên một số editor dùng atomic rename (`rename` file mới đè file cũ) có thể làm mất watch trên inode cũ → cần watch thư mục cha `~/.cosmew` và lọc đúng tên file `keybindings.json`.
- **Khả năng trùng lặp với nghiên cứu/sản phẩm hiện có:** Cao — kỹ thuật tối ưu TUI tiêu chuẩn.
- **Mức độ ưu tiên:** **`P3 — Low`** (vì TUI hiện đã vượt OpenCode về CPU/RAM trên kịch bản streaming tiêu chuẩn `[MEASURED-HISTORICAL]`).

---

## 8. Phân Tích Tổng Hợp Rủi Ro Tối Ưu & Lộ Trình Chuyển Tiếp Sang P02–P05

### 8.1 Ma Trận Rủi Ro Xuyên Suốt Các Phương Án Tối Ưu (Yêu Cầu #7)

Mọi tối ưu ở **P04–P05** bắt buộc phải vượt qua 6 rào chắn bảo vệ sau để không rơi vào bẫy *"giảm token nhưng giảm tỷ lệ giải bài"*:

| Loại rủi ro | Cơ chế tối ưu dễ gây ra | Triệu chứng thực tế | Biện pháp phòng vệ bắt buộc (Guardrail) |
| :--- | :--- | :--- | :--- |
| **1. Mất ngữ cảnh & suy giảm chất lượng (Context Loss / Summary Blindness)** | Nén command output (F08), cắt tool output cũ (F05), read dedup / outline (F09), bỏ lặp system/tool prompt (F12), cắt ảnh QA (F14) | Model bỏ sót dòng lỗi ngầm, sửa sai vị trí vì quên code đã trôi xa, gọi thêm nhiều round `tool_output` gây *token thrashing* | (a) Fail-open khi `exitCode !== 0` mà parser không trích được khối lỗi chắc chắn; (b) `output-archive` lưu 100% raw + FTS5/regex truy hồi 1-round; (c) chỉ dedup `read` khi bản cũ còn nguyên trong vùng gần; (d) giữ 11/11 PASS trên `context-integrity-bench` (R05) |
| **2. Phá Prompt Cache ngược (Cache Self-Sabotage)** | Micro-pruning `40k/20k` (F05), nén/chỉnh sửa history tại chỗ, bật/tắt tool động theo ngữ cảnh (F02, F07) | Tổng token giảm trên giấy nhưng **chi phí USD thực và TTFT tăng vọt** do re-write cache 100% prefix | Đo lường **Effective Cost USD** (tính đủ `input`, `cacheRead`, `cacheWrite`, `output`) làm metric tối thượng thay vì chỉ đếm raw tokens; mọi thay đổi trong phiên ưu tiên **append-only** |
| **3. Suy yếu ranh giới Sandbox & Bảo mật (Security Regression)** | Mở rộng `InstructionReader` (F11), thay đổi `outputPermissionContext` (F10), truyền `--glob` vào `rg` (F23), `mcp_call` proxy (F02), gộp daemon (F20) | Tự động đọc file nhạy cảm/symlink ngoài workspace; rò rỉ dữ liệu sau khi user siết deny rule; bypass `ToolDispatcher` | Giữ tuyệt đối bất biến `ToolDispatcher` (không đường gọi vòng); kiểm tra `readPolicy`/secret-gate/canonical path; giữ cô lập daemon theo workspace; chạy toàn bộ bộ security/permission contract tests trên host |
| **4. Ảnh hưởng MCP Interoperability** | `mcp_call` proxy (F02), MCP Schema Minifier (F07), lazy-connect MCP (F23) | Model gọi sai schema MCP (tăng `INVALID_INPUT`), mất tool mới cập nhật qua `list_changed`, trễ lần gọi đầu | Giữ Ajv validation đầy đủ và trả thông báo lỗi schema cụ thể kèm ví dụ tối thiểu; kiểm thử trên catalog MCP thực tế (>20 tools, `$ref` lồng sâu, Playwright MCP) |
| **5. Suy giảm độ tin cậy của R01 Host Verification** | Giảm tần suất `WorkspaceFingerprint` (F15), thu hẹp auto-interactive QA (F14), nén output `exec_command` (F08) | Bỏ lọt gian lận `oracle-tampering`, tăng False Completion (FC) hoặc bỏ sót bug UI gián tiếp do sửa API | **Tách tuyệt đối kênh dữ liệu**: R01 luôn chấm trên **raw output** và giữ `WorkspaceFingerprint` sau mọi shell/formatter và trước grading cuối turn; bắt buộc giữ `FC = 0%` và `FB = 0%` trên `r01-benchmark.test.ts` và cải thiện `passAtHiddenOracle` trên `r01-live-bench.ts` |
| **6. Suy giảm độ bền Crash Recovery (RQ3)** | Giảm `PRAGMA synchronous=FULL` sang `NORMAL` (F21), thay đổi cấu trúc `CheckpointStore` (F21) | Mất trạng thái approval/checkpoint khi mất điện đột ngột, hỏng `/rewind` sau compaction | Chỉ nới lỏng `fsync` cho `assistant.text` stream buffer; giữ durable flush cho `tool_audit`, approval và turn completion; kiểm thử crash/resume bằng `journal-reconstruction` tests |

---

### 8.2 Danh Sách Giả Thuyết Cần Kiểm Chứng Bằng Thực Nghiệm Ở P02 (Benchmark Hannes vs Codex vs OpenCode)

Theo kỷ luật không tự tạo số liệu benchmark, các con số sau hiện ở trạng thái **`[HYPOTHESIS]`** và phải là mục tiêu đo đạc chính của **P02** trên cùng một model, cùng bộ bài toán thực tế (SWE/multi-file bugfix, refactor, long-session, large-output test suite, MCP-heavy, và R01 verification):

1. **H1 (Prompt Cache Hit & Cost Gap):** Tỷ lệ `cacheReadTokens / totalInputTokens` và tổng `costUSD` thực tế của Hannes so với `codex-cli 0.167.0` và `opencode v2.4.1` trên tác vụ nhiều turn (có `@file:line`, `tool_search`, R01 `adaptive`, và phiên >15 rounds chạm ngưỡng `pruneOldToolOutputs 40k/20k`).
2. **H2 (Tool Output & Read Bloat Share):** Tỷ trọng thực tế (%) token của từng nhóm: `tools[] + guidance + projectContext` vs `read` (gồm đọc lặp xuyên turn) vs `exec_command` (logs/tests) vs `R01 QA/repair` trong tổng billable tokens của một phiên thực tế.
3. **H3 (Runtime Overhead Gap):** So sánh trực tiếp trên cùng máy macOS arm64 (host thật, PTY 120×40): cold-start `firstFrameMs` / `readyMs`, tổng RSS toàn cây tiến trình (gồm TUI + daemon + MCP + LSP), và CPU/event-loop lag ở workspace có 50 sessions + checkpoints so với `codex-cli 0.167.0` (Rust) và `opencode v2.4.1` (Bun).
4. **H4 (R01 Live Trade-off):** Đo lần đầu bằng `scripts/r01-live-bench.ts` trên model thật: mức tăng token & wall-clock thực tế của R01 `adaptive`/`strict` (đặc biệt khi có Browser MCP tự bật QA) đổi lấy bao nhiêu % cải thiện `passAtHiddenOracle` và giảm `falseCompletion`.

---

### 8.3 Tóm Tắt Xếp Hạng Ưu Tiên Thực Thi (Gợi Ý Lộ Trình Cho P04 → P05)

| Hạng ưu tiên | Mã phát hiện | Tác động chính |
| :--- | :--- | :--- |
| **Đợt 1 — P0 (Khắc phục Phá Cache & Bão Runtime)** | **F01** (`projectMessages` append-only), **F02** (`tools[]` bất biến cho MCP & R01), **F14** (R01 auto-QA scope + QA cache/images), **F15** (bão `git` fingerprint), **F18** (`buildRemoteSnapshot` dirty-flags + SQL N+1), **F19** (bỏ 500ms OSC 11 + parallel boot) | Cắt mạnh uncached input tokens/cost USD, giảm gấp nhiều lần CPU daemon & startup latency |
| **Đợt 2 — P1 (Đóng Góp Cốt Lõi Về Nén Ngữ Cảnh & Ổn Định Bộ Nhớ)** | **F03** (persist projection + vá `fork_context`), **F04** (`toolChoice:'none'` cuối turn + cache-aware compaction), **F05** (Cache-Aware Adaptive Pruning + vá bug `PROTECTED_PRUNE_TOOLS`), **F07** (nén schema R01/MCP + `Shift+Tab` `plan`), **F08** (native RTK-style command folding + fix `\r`), **F09** (cross-turn range-aware read elision + delta/outline), **F10** (FTS5/regex `tool_output`), **F11** (vá bug `InstructionReader`), **F20** (strip base64 IPC + vá Map leaks), **F21** (SQLite WAL + CheckpointStore) | Tạo **đóng góp thuật toán cốt lõi cho P04** (Cache-Invariant, Lossless-Recoverable Context Harness) vượt Codex & OpenCode về cả token/cost lẫn chất lượng |
| **Đợt 3 — P2/P3 (Hoàn Thiện & Tối Ưu Chiều Sâu)** | **F06**, **F12**, **F13**, **F16**, **F17**, **F22**, **F23**, **F24** | Tinh gọn token dài hạn, quản trị chặt subprocess (MCP/LSP/rg) và tối ưu vi mô TUI |
