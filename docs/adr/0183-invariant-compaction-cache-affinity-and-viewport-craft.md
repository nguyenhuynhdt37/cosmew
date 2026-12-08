# ADR 0183: Bất biến Auto-Compaction 80%, Sticky KV-Cache Affinity, Batch Song song & Viewport Fit `1280×800`

- **Ngày:** 2026-12-08
- **Trạng thái:** Đã chấp nhận (cập nhật phần soft-cap của [ADR 0182](./0182-compaction-persistence-token-efficiency-and-ui-craft.md))

## Bối cảnh & Bằng chứng thực chứng (AstryxSocial-48 3-Way Benchmark)

Trong phép đối chiếu 3-chiều công bằng 1:1:1 trên cùng model `gemini-4-neon` (High) và thư viện Meta Astryx `0.7.20` (12 tasks liên tục = 48 tính năng mạng xã hội trên 1 persistent session), cả 3 harness đều hoàn thành 12/12 tasks (0 premature stop, 0 TODO, 100% build/doctor/runtime PASS), nhưng số liệu đo chi tiết phơi bày 4 điểm nghẽn cụ thể của Cosmew:

| Chỉ số | Cosmew (ADR 0182) | OpenCode `v2.4.1` | AGY CLI |
| :--- | ---: | ---: | ---: |
| Thời gian (Wall-clock) | `92.48m` | `65.47m` | `78.89m` |
| Rounds / Tool Calls (`read`) | `265` / `548` (`read=134`) | `125` / `297` (`read=18`) | `178` / `331` (`read_file=26`) |
| Auto-Compactions | `5` (ở trần cứng `260K`) | `0` | `1` (quanh `~510K` → `26.7K`) |
| Tổng Input / Cache Hit % | `39.82M` (`86.55%`) | `32.96M` (`86.44%`) | `41.39M` (`96.88%`) |
| **Uncached Input Tokens** | **`5.36M`** | `4.47M` | **`1.29M`** |
| Tổng Output / LOC | **`492K`** / **`29,163`** | `272K` / `22,627` | `400K` / `25,988` |

Soi wire payload byte-by-byte và log per-round phát hiện 4 nguyên nhân gốc:

1. **Hard-cap `260K` (ADR 0182) kích hoạt compact quá sớm và quá nhiều lần (5 lần):** Trên model `1M`, ngưỡng `260K` chỉ chiếm 25% cửa sổ và lệch với UI `/context` (vốn báo `CONTEXT_COMPACTION_FRACTION`). Sau compact, phần giữ lại còn tới `80K–98K` (vì `recent` round cho phép tới `15% * 1M = 150K` và `SUMMARY_MAX_CHARS = 60_000`), khiến chỉ sau ~2 task lại phải compact tiếp và quên sạch các file vừa viết → phải gọi `read` lại **134 lần** (gấp `7.4×` OpenCode và `5.2×` AGY CLI).
2. **Thiếu sticky-session HTTP headers cho `chat` gateways (`~2.1M` uncached tokens bị lãng phí):** [protocol-wires.ts](../../packages/models/src/protocol-wires.ts) chỉ gửi header `session_id` cho `isResponsesWire` (`openai` / `chatgpt-api`), không gửi `x-session-id` / `x-session-affinity` cho OpenAI-compatible `chat` gateways (như 9Router, LiteLLM, OpenRouter, vLLM/SGLang). Trong khi OpenCode gửi 2 header này và đạt `96.3%–98.9%` cache hit ở 11/11 lần `--resume`, Cosmew tụt về đúng `4,706` tokens (`tools + system`) ở 11/12 lần `--resume`.
3. **`cachePrefix` bị tắt khi chạy auto-compact trên custom gateways (`~1.35M` uncached tokens bị lãng phí):** [turn-projector.ts](../../packages/core/src/agent/turn-projector.ts) đòi `previousSample?.cache` (từ bảng giá `resolveCacheEconomics`, vốn là `undefined` với custom `chat` gateway chưa khai báo giá cache), khiến `summarizeWithModel` gửi `tools: []` và bỏ `instructions` (0% cache hit mỗi lần compact). Đồng thời [model-compaction.ts](../../packages/core/src/context/model-compaction.ts) hạ `reasoningEffort` xuống `'medium'` ngay cả khi `useCachedPrefix` bật.
4. **Thiếu hướng dẫn batch song song cho Gemini/Claude & checklist Viewport Fit `1280×800`:** Profile `gemini` chưa nhắc batch `read`/`write`/`edit` song song và gộp chuỗi lệnh verify trong 1 `exec_command`, còn skill `frontend-design` chưa có rule bắt buộc cho desktop laptop `1280×800` (dẫn tới `/messages` xếp dọc và `/reels` tràn nếp gấp ~63px).

## Quyết định thiết kế

1. **Bất biến Auto-Compaction `80%` đồng nhất Core ↔ TUI (thay thế trần cứng `260K`):**
   - Đặt `CONTEXT_COMPACTION_FRACTION = 0.8` trong [telemetry.ts](../../packages/contracts/src/telemetry.ts) làm nguồn chân lý duy nhất cho cả Core (`AUTO_COMPACT_FRACTION`) và TUI (`/context`, status bar).
   - `autoCompactThreshold(window)` luôn tính `Math.floor(window * fraction)` đồng nhất trên mọi kích thước cửa sổ (`200K → 160K`, `400K → 320K`, `1M → 800K`), kèm 2 biến môi trường opt-in để người dùng chủ động siết sớm hơn khi cần (tương đương `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` của Claude Code và `model_auto_compact_token_limit` của Codex CLI):
     - `COSMEW_AUTO_COMPACT_PCT` (kẹp an toàn trong `[10%, 85%]`).
     - `COSMEW_AUTO_COMPACT_TOKEN_LIMIT` (chỉ được siết `<= fractionLimit`).
   - Gọn hóa kích thước ngữ cảnh sau compact: giảm `SUMMARY_MAX_CHARS` từ `60_000` xuống `32_000` và giới hạn `recent` evidence round giữ lại sau mid-turn compact ở `Math.min(window * 0.15, COMPACT_RECENT_ROUND_MAX_TOKENS)` (`16_000` tokens).

2. **Sticky-Session HTTP Headers cho `chat` gateways & Universal `cachePrefix` khi compact:**
   - Trong [protocol-wires.ts](../../packages/models/src/protocol-wires.ts), với mọi `isChatWire(p) && !directOpenAIChat` khi `providerCacheEnabled` bật, gắn HTTP headers `x-session-id` và `x-session-affinity` mang giá trị `promptCacheKey(request.cacheKey)` đã hash SHA-256 (không đảo ngược, không ghi đè header người dùng đã đặt, không đưa `prompt_cache_key` vào JSON body để bảo toàn contract F5 & tương thích schema chặt, không chạm AWS SigV4/Bedrock).
   - Trong [turn-projector.ts](../../packages/core/src/agent/turn-projector.ts), kích hoạt `cachePrefix` cho `summarizeWithModel` khi `flags.providerCache` bật và có bất kỳ tín hiệu cache/routing nào (`previousSample?.cache || previousSample?.keyRouting || observedCacheRead`). Khi `useCachedPrefix` là `true`, [model-compaction.ts](../../packages/core/src/context/model-compaction.ts) giữ nguyên `reasoningEffort` của turn đang chạy để tránh làm đổi request config phá cache.
   - Dời `RECOVERY_INSTRUCTION` ra khỏi `system` prompt (`instructions`) sang đầu `recoveryContext` (`taskMessage` nằm ở đuôi prefix lịch sử trong [turn-projector.ts](../../packages/core/src/agent/turn-projector.ts)), giúp mọi lượt retry sau turn bị `interrupted`/timeout giữ `system` prompt bất biến 100% thay vì làm vỡ KV-cache 2 lần liên tiếp (phát hiện trực tiếp qua A/B benchmark `cosmew-astryx-v3`).

3. **Batch tool song song & Viewport Fit `1280×800`:**
   - Nâng cấp profile `gemini` và `anthropic-claude` trong [prompt-profiles.ts](../../packages/core/src/agent/prompt-profiles.ts) với hướng dẫn batch song song các lệnh `read`/`grep`/`glob`/`write`/`edit` độc lập, gộp chuỗi lệnh kiểm tra trong 1 `exec_command`, và không re-read file vừa tự viết/sửa thành công (giữ 100% static cho KV-cache).
   - Bổ sung quy tắc `1280×800` viewport fit (2-pane ngang từ `lg:` `>= 1024px` với `h-[calc(100dvh-topbar)]` + scroll độc lập từng cột, 9:16 Reels fit gọn chiều cao `800px` kèm scrim tương phản `>= 4.5:1`, nút hành động card `whitespace-nowrap shrink-0`) vào [frontend-design/SKILL.md](../../packages/workspace/skills/frontend-design/SKILL.md).

## Hệ quả & Xác minh

- Core và TUI thống nhất 1 bất biến `80%` duy nhất, dễ hiểu và dự đoán được trên mọi model.
- Custom OpenAI-compatible `chat` gateways nhận được sticky-session affinity qua `--resume` và giữ ấm prefix khi compact, loại bỏ hai nguyên nhân chính gây uncached spike.
- Xác minh bằng `bun run typecheck`, `bun run lint`, `bun test apps`, `bun test tests` và bộ contract test mới kiểm tra bất biến 80% + env overrides, `x-session-id`/`x-session-affinity` headers, `cachePrefix` trên gateway không có pricing table, `recent` cap `16K`, và prompt/skill contracts.
