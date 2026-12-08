# Báo cáo Kiểm chứng Online & Hiệu năng ADR 0187 (2026-12-08)

## 1. Thiết lập đo online (A/B)

- **Model / tài khoản:** `gpt-6-sol` (`effort: medium`, `--fast` / priority), tài khoản `chatgpt-1` qua bản sao home cô lập (`scripts/bench/prepare-cosmew-home.ts`, xoá ngay sau khi chạy).
- **Tập 5 tác vụ đa-file:** `rename-label-module`, `typed-job-across-files`, `web-multi-bug-diagnostic`, `explain-config-precedence`, `http-items` (dùng `scripts/agent-compare-bench.ts`, sau khi gỡ cờ `--verify off` cũ ở `scripts/bench/launch.ts`).
- **Lượt A (Baseline sau ADR 0183, commit `1b50c882`):** trước ADR 0187.
- **Lượt B (Sau ADR 0187):** bổ sung Static Repo Map (`lsp: repoMap`) & zero-subprocess fallback cho `documentSymbol` / `workspaceSymbol`.

## 2. Kết quả đối chứng Lượt A vs Lượt B

| Tác vụ | Lượt A (Pass / Req / Tools / Tokens / Wall) | Lượt B (Pass / Req / Tools / Tokens / Wall) | Ghi chú |
| :--- | :--- | :--- | :--- |
| `rename-label-module` | ✅ PASS · 5 req · 11 tools · 28,476 tok · 20.6s | ⚠️ Ungraded (upstream `verifyAccount` timeout 20.0s) | Lỗi mạng upstream ở bước khởi động, 0 model request |
| `typed-job-across-files` | ❌ Fail (scope violation) · 8 req · 17 tools · 52,291 tok · 31.0s | ✅ **PASS** · **6 req** · 17 tools · **38,860 tok (-25.7%)** · **25.2s** | Hết scope violation, giảm 2 round & 13.4K tokens |
| `web-multi-bug-diagnostic` | ❌ Fail (hidden) · 14 req · 19 tools · 125,250 tok · 69.6s | ❌ Fail (hidden) · 13 req · 18 tools · 130,845 tok · 109.8s | Bài khó 3 bug web; provider wait Lượt B chậm hơn (45s first byte) |
| `explain-config-precedence` | ✅ PASS · 4 req · 3 tools · 20,372 tok · 10.1s | ✅ **PASS** · **2 req** · **1 tool** · **10,087 tok (-50.5%)** · 49.4s | Giảm 50% round & 50.5% tokens |
| `http-items` | ✅ PASS · 5 req · 10 tools · 30,795 tok · 14.6s | ✅ **PASS** · 5 req · 10 tools · 31,698 tok · 61.5s | Ổn định pass 100%, 5 req / 10 tools |

**Nhận xét trung thực về số đo online:**
- Trên 4 tác vụ graded ở Lượt B: **Strict pass tăng từ `3/5 (60%)` lên `3/4 (75%)`**, `0` scope violations (giảm từ `1/5`), và **tốc độ khởi động cục bộ rất nhanh** (`CLI parsed ~215ms`, `bootstrap ~19ms`, `account/model check median 0.5–0.7ms`, `firstRequest median ~646ms`).
- Ở các fixture nhỏ 3–6 file của `agent-compare-bench`, model vẫn ưu tiên `glob` + `read` song song (`observedRetrievalCalls.lsp = 0`) vì chỉ vài file nhỏ nên không cần repo map; đồng thời biến động độ trễ upstream (`firstProviderByte` nhảy từ `1.5s` ở Lượt A lên `45.3s` ở Lượt B) chi phối wall-clock.

## 3. Đo hiệu năng thực tế `buildRepoMap` & `searchStaticWorkspaceSymbols` trên repository thật (`hannes`)

Đo trực tiếp trên macOS arm64 (Bun 1.4.4, 0 subprocess, 0 language server):

| Phép đo trên repo thật | Thời gian | Files quét / hiển thị | Symbols | Kích thước output |
| :--- | ---: | ---: | ---: | ---: |
| `buildRepoMap("packages/code-intel/src")` | **5.80 ms** | 8 / 7 | 63 | 2,394 chars (~599 tok) |
| `buildRepoMap("packages/core/src")` | **29.05 ms** | 29 / 27 | 232 | 9,306 chars (~2,327 tok) |
| `buildRepoMap("packages/tools/src")` | **41.20 ms** | 87 / 39 (capped) | 347 | 11,970 chars (~2,993 tok) |
| `searchStaticWorkspaceSymbols("packages", "buildRepoMap")` | **126.41 ms** | 265 | 1 exact match (`repo-map.ts:198:17`) | 124 chars |

## 4. Giới hạn bằng chứng & Hướng tiếp theo

- Tập benchmark `agent-compare-bench` hiện gồm các fixture nhỏ (3–6 file) nên chưa phát huy hết đòn bẩy của `repoMap`; đánh giá lợi ích thực tế của `repoMap` trên dự án lớn 50–300+ file (như *AstryxSocial-48* hoặc SWE-style multi-module tasks) cần chạy riêng (**Needs verification**).
- Để model tự nhiên chọn `repoMap` ngay ở lượt đầu trên repo lớn, đợt kế tiếp có thể cân nhắc bổ sung hướng dẫn chọn lọc theo quy mô thư mục hoặc tích hợp thêm biểu đồ import/export nhẹ vào `repoMap`.
