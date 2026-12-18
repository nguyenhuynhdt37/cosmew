# ADR 0203 — Bảo toàn Tiền tố KV-Cache Khi Tỉa Ngữ cảnh & Tối ưu Output Công cụ Không Mất Thông tin

## Trạng thái

Ngày 2026-12-18 — Đã chấp nhận (`CONTRACT_VERSION = '1.118'`, `REMOTE_IPC_PROTOCOL_VERSION = 6`, SQLite `user_version = 17`; không thay đổi wire contract, lược đồ SQLite, ranh giới quyền hay giới hạn đọc/thực thi cơ bản).

## Bối cảnh

Phân tích dữ liệu đo thật từng vòng trên bài thực nghiệm kho mã lớn `vitejs/vite` (`3.060` tệp, trần `200.000` tokens, model `ag/gemini-4-neon-xhigh` qua 9Router) và đối chiếu trực tiếp với các harness cùng phân khúc (`Claude Code`, `OpenCode`, `Codex CLI`) chỉ ra hai điểm nghẽn độc lập:

1. **Nhánh `cache_savings` tự phá KV-Cache đang nóng:** Tại vòng 39 → 40 của bài Vite (`129.352` tokens ≈ 65% trần `200k`, KV-Cache đang đạt **`98,1%`**), `planCachePrune()` kích hoạt nhánh `cache_savings` (ngưỡng `50%` cửa sổ) để cắt `17.380` tokens đầu ra công cụ cũ. Hành động này làm gãy tiền tố cache, khiến tỷ lệ Cache Hit rơi tức thời từ **`98,1%` xuống `4,0%`** và buộc trả **`107.544` uncached input tokens (`~\$0,22`)** chỉ để cắt 17k tokens đang được đọc với giá cache ưu đãi.
2. **Phần output thừa/trùng lặp làm ngữ cảnh phình nhanh dù trần công cụ đã ngang chuẩn ngành:**
   - Đối chiếu tài liệu/mã nguồn upstream ngày 2026-12-18 xác nhận giới hạn đọc và thực thi của Cosmew (`read`: `2.000` dòng / `50 KiB`, khớp OpenCode `packages/core/src/tool-output.ts` và `opencode.ai/docs/tools/`; `exec_command`: `8.000` tokens mặc định so với `10.000` tokens trong Codex `codex-rs/core/src/unified_exec/mod.rs` và `~30.000` ký tự valid / `~10.000` ký tự failure trong `code.claude.com/docs/en/tools-reference.md`) **không hề quá rộng** và không nên hạ cứng để tránh làm mất thông tin đọc tệp (bài học ADR 0063).
   - Thay vào đó, soi trực tiếp các kết quả công cụ lớn nhất trong bài Vite phát hiện hai nguồn rác thuần túy có thể loại bỏ **không mất thông tin**:
     - **Lọt dòng test `✓ PASS` trong `output-folding`:** `normalizeAndProtectLines()` kiểm tra regex `DIAGNOSTIC` trước khi lọc dòng test PASS (`noiseMatcher`), khiến bất kỳ ca kiểm thử PASS nào có tên chứa từ `"error"`, `"warn"`, `"fail"`, `"deprecated"`, `"exception"` bị gắn nhầm cờ chẩn đoán và mở vùng bảo vệ `±5` (`11` dòng) các dòng `✓` xung quanh — làm lọt `40%–47%` dung lượng output (`103–132` dòng `✓`) ở mỗi lần chạy `vitest`. Đồng thời `noiseMatcher` chưa khớp dạng `pnpm vitest run` (không có `exec`) và `OutputPresentation` chưa lưu lại tên lệnh gốc theo `sessionId` khi `write_stdin` poll tiếp phiên `exec_command`.
     - **Lặp lại đường dẫn tệp trong `grep`:** Khi cùng một tệp có nhiều dòng khớp/ngữ cảnh (ví dụ `100` dòng trên tệp `ci-diagnostics/nightly-incident-4821.log`), `formatGrep()` lặp lại toàn bộ đường dẫn ở đầu mọi dòng (`~4,1 KiB` ký tự trùng lặp trong một lần gọi).

## Quyết định

### 1. Chỉ tỉa chủ động khi vắng KV-Cache hoặc cache đã hết hạn (`packages/core`)

- Trong `packages/core/src/context/cache-pruning.ts` (`planCachePrune`):
  - **Loại bỏ kích hoạt nhánh `cache_savings`** khi KV-Cache đang sống (`confirmed`/`unknown`) và ngữ cảnh chưa chạm áp lực cận trần (`PRUNE_PRESSURE = 0.78`, giữ khoảng đệm `7%` an toàn trước ngưỡng auto-compaction `0.85` của ADR 0063). Kiểu `'cache_savings'` vẫn giữ trong union `PruneTrigger` để bảo toàn tương thích kiểu telemetry.
  - Giữ nguyên ba đường tỉa có lợi thật:
    1. `legacy` (`!policy`): chỉ dùng khi model **không hỗ trợ KV-cache (`cacheState === 'absent'`)** hoặc cờ `cacheAwarePrune` tắt.
    2. `cache_expired`: tỉa bảo vệ `32.000` tokens gần nhất khi cache đã hết TTL (`elapsedMs >= ttlMs`) và ngữ cảnh đạt `≥ 50%` cửa sổ.
    3. `window_pressure`: van an toàn cuối cùng khi ngữ cảnh chạm `≥ 78%` `usableWindow`.
- Trong `packages/core/src/agent/projector/tool-output-projections.ts` (`applyCachePrune`):
  - Kiểm tra tường minh `params.cacheState !== 'absent'` trước khi tạo `CachePrunePolicy`, bảo đảm khi binding đã được xác nhận vắng cache (`absent`) sẽ luôn đi qua nhánh `legacy` tỉa chủ động ngay cả khi còn cấu hình `economics`.

### 2. Gấp sạch dòng test `✓ PASS` thừa & bảo toàn tên lệnh gốc qua `write_stdin` (`packages/tools`)

- Trong `packages/tools/src/output/output-folding.ts`:
  - Khởi tạo `matcher = noiseMatcher(command)` trước `normalizeAndProtectLines(lines, matcher)` và chỉ đánh dấu `DIAGNOSTIC` khi `!matcher?.(line)`. Mọi lỗi thật (`×`, `✗`, `✘`, `FAIL`, `AssertionError`, `Error:`, stack trace `at file:line`, diff, dòng tổng kết `SUMMARY` và `16` dòng cuối) vẫn được bảo vệ tuyệt đối; nếu lệnh thất bại (`failed === true`) mà không có dòng chẩn đoán nào (`!hasDiagnostic`) thì vẫn không gấp dòng routine nào.
  - Mở rộng `noiseMatcher` nhận thêm `pnpm vitest`, `yarn vitest`, `pnpm --filter/-F/-C/--dir ... test*`, `vitest`/`jest` chạy trực tiếp qua package manager, và chuỗi nối tuần tự sạch bằng `&&` (ví dụ `pnpm --filter vite run build && pnpm --filter vite run typecheck && pnpm --filter vite run test-unit`; vẫn từ chối mọi lệnh có pipe `|`, redirect `>`/`<`, `;`, `||`, `&` đơn hoặc subshell `$`/`\``).
- Trong `packages/tools/src/output/output-archive.ts`:
  - Lưu kèm `command` gốc trong `OutputPresentation.tails` theo `sessionId` và khôi phục `current.command = previous.command` khi `write_stdin` poll hoặc nhận phần kết quả cuối cùng của phiên `exec_command`, để bộ gấp routine hoạt động xuyên suốt các phiên chạy lâu.

### 3. Nhóm thích ứng theo tệp trong `grep` — 100% Lossless (`packages/tools`)

- Trong `packages/tools/src/builtin/search.ts` (`formatGrep`, chế độ `content`):
  - Phân trang `offset` / `head_limit` trên mảng mục có cấu trúc trước khi kết xuất để giữ nguyên ngữ nghĩa phân trang.
  - Với mỗi tệp xuất hiện từ **`3` dòng trở lên** trên trang hiện tại (`GREP_GROUP_MIN_LINES = 3`), kết xuất tiêu đề đường dẫn một lần (`<path>:`) rồi liệt kê các dòng `<line>:<text>` / `<line>-<text>` bên dưới. Tệp chỉ có `1–2` dòng giữ nguyên dạng phẳng `<path>:<line>:<text>` (nhỏ byte nhất và tương thích ngược).
  - Ràng buộc cứng ngân sách `LIMITS.readOutputBytes` không bao giờ in tiêu đề tệp mồ côi thiếu dòng nội dung và luôn tiến ít nhất `1` mục khi gặp dòng đơn quá dài.

### 4. Giữ nguyên hành vi `read` và Goal Evaluator

- Không cắt nội dung `read`, không hạ trần `LIMITS.readOutputBytes` (`50 KiB`) hay `EXEC_LIMITS.defaultOutputTokens` (`8.000` tokens), và không thay đổi Goal Evaluator trong đợt này.

## Hậu quả & Phần chưa kiểm chứng

- **Hậu quả tích cực:** Chấm dứt hoàn toàn các cú sập KV-Cache do `cache_savings` khi cache đang nóng, đồng thời loại bỏ phần output thừa/trùng lặp lớn nhất ở `exec_command`/`write_stdin` và `grep` mà không mất bất kỳ thông tin nguồn hay lỗi nào (toàn bộ output lệnh gốc vẫn truy xuất được qua `tool_output` archive).
- **Đã kiểm chứng cục bộ:** Toàn bộ contract/security tests liên quan (`p01-cache-aware-context.test.ts`, `context-output-optimization.test.ts`, `grep-ripgrep.test.ts`, `cross-turn-pruning-cache.test.ts`, `prune-recall-integration.test.ts`, `p02-read-visibility-integration.test.ts`, `token-optimization-review.test.ts`), kiểm tra kiến trúc (`scripts/check-architecture.ts`) và kiểm tra kiểu đều xanh.
- **Needs verification:** Hiệu quả định lượng trên các gateway/provider bên thứ ba ngoài 9Router (Anthropic trực tiếp, OpenAI trực tiếp, LiteLLM, vLLM) cần đo bổ sung theo từng môi trường thực tế.
