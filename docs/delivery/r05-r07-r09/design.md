# R05 · R07 · R09 — phân tích hiện trạng và thiết kế đề xuất

Trạng thái: **đề xuất, chưa triển khai** (2026-12-01, HEAD `76b52a7d`). Nguồn: phân tích chỉ đọc A1 (Codex,
bằng chứng `file:dòng` bên dưới) + đặc tả R05/R09 của senior (ma trận nghiệm thu C/H/S được dùng nguyên).

## 1. Hiện trạng: yêu cầu, ràng buộc và bằng chứng có thể mất ở đâu

Compaction (ADR 0054/0063): ở 85% cửa sổ hữu dụng, model viết handoff summary; host giữ nguyên văn
user text theo ngân sách `min(20k, max(256, 0.25×window))` từ mới đến cũ, plan, ≤100 dòng file-change,
≤32 marker `tool_output` (`packages/core/src/context/model-compaction.ts:55,178,226`). Snapshot v1 chỉ có
`summary` + `retainedUserRequests` (`packages/contracts/src/recovery.ts:72`).

| Tình huống | Hôm nay | Bằng chứng |
|---|---|---|
| Yêu cầu dài đầu phiên vượt ngân sách | **Mất** phần đuôi / mất hẳn | `model-compaction.ts:120,230` |
| Ràng buộc nói 1 lần cách đây 40 lượt | **Tùy chất lượng summary**, không có kiểm tra phủ | `model-compaction.ts:38,170` |
| Kết quả test chứng minh điều gì đó | **Mất** khỏi request; exit code chỉ còn trong journal; handle archive hết hạn | `model-compaction.ts:202`, `output-archive.ts:41` |
| User sửa yêu cầu giữa chừng | Không có quan hệ "thay thế" bền vững | `progress.ts:48` |
| Nén nhiều lần liên tiếp | Summary của summary; dòng file-change cũ rơi ở lần nén sau | `turn.ts:762`, `builder.ts:91` |
| Fallback trích xuất | Giữ user text, mất quyết định/diff/chi tiết tool | `compaction.ts:43,74` |
| `/compact focus` hẹp | Host không kiểm tra ràng buộc ngoài focus | `model-compaction.ts:99` |
| Rewind/undo | Phiên mới không mang snapshot/plan/task | `one-step-history.ts:145` |
| Đổi model | Cửa sổ nhỏ hơn → nén chặt hơn; replay riêng của provider bị bỏ; grant archive bị thu hồi | `startup.ts:2718`, `adapter.ts:153` |

Bằng chứng ngoài transcript đã có nhưng **không được đưa lại vào request**: `tool_audit` (không có exit
code), journal (có `exitCode` có kiểu), receipts, archive (hết hạn/đổi grant), `ReadLedger` (chỉ trong bộ
nhớ), `ActiveTaskCheckpoint` (heuristic, bị thay ở request mới).

R07 hôm nay: memory chỉ mang tính gợi ý (`MEMORY.md` là dữ liệu không tin cậy, ≤200 dòng/25 KB); auto-
extract (opt-in) không gắn bằng chứng; rules `.cosmew/rules` chỉ là chữ; hooks là cơ chế thực thi duy
nhất nhưng do người dùng tự viết. Tín hiệu sai lầm quan sát được một cách xác định: `EDIT_NO_MATCH`,
exit code ≠ 0 (lưu ý `status: ok` vẫn có thể exit ≠ 0), denial, steer/correction, rewind/undo, vòng lặp
thất bại giống nhau (`turn.ts:963`, reset khi có `status: ok`), artifact correction.

R09 hôm nay: đổi model giữ **cùng session** (ADR 0112), reset quyền/grant có chủ đích, đổi bộ tool theo họ
model (ADR 0140), replay suy luận gắn provider/account/model (ADR 0082). Chưa có trạng thái kiểm chứng
"mang theo được".

## 2. Thiết kế đề xuất R05 — Sổ liên tục (continuation ledger) do host giữ

Nguyên tắc (lấy từ đặc tả senior): trạng thái do host quản lý là nguồn; summary của model chỉ là ghi chú
không có thẩm quyền; không có LLM cho việc xác định được; không tạo agent loop/session/DB thứ hai.

- **Sổ yêu cầu**: mọi user message được chấp nhận/được giao đều có mục `{id, eventId, byteRange, digest,
  status: active|superseded|needs-confirmation, supersedes?}` trỏ về văn bản gốc đã redact trong journal.
  Model chỉ được *đề xuất* mệnh đề nhỏ hơn; host xác minh trích dẫn khớp nguyên văn. Supersession chỉ khi
  có hành động/xác nhận rõ của user.
- **Sổ bằng chứng**: `{id, eventSeq, callId, kind: read|change|check, outcome: passed|failed|running|unknown|stale,
  exitCode?, observedRevision/fingerprint, digest, sourceRef}`. Check fail không bị xóa vì lệnh khác pass;
  exit 0 ≠ hoàn thành yêu cầu; file đổi sau check → `stale` (vô hiệu hóa bảo thủ).
- **Lắp request có kiểm tra toàn vẹn**: sau bước chuẩn bị cuối (sau adapter serialize), kiểm tra mọi mục
  bắt buộc **có mặt trong request thật**; summary thiếu → khôi phục từ nguồn host; summary mâu thuẫn →
  tin nguồn, ghi cảnh báo; không vừa cửa sổ → dừng với lỗi `CONTEXT_LIMIT` rõ ràng, không cắt âm thầm.
- **Ngân sách token, không cố định** (giữ lợi thế cache): ràng buộc/yêu cầu active bắt buộc luôn có mặt
  nguyên văn, không chịu hạn mức (không vừa cửa sổ → dừng báo rõ, C06). Phần còn lại (chi tiết bằng chứng,
  yêu cầu đã xong) co giãn theo cửa sổ thực của model và áp lực context hiện tại: dư chỗ thì inline, gần đầy
  thì chuyển sang tham chiếu có ID + đọc lại qua dispatcher. Hằng số chỉ là trần an toàn; giá trị mặc định
  chọn từ số đo B0/B1, cấu hình được trong settings. Khối sổ đặt sau summary và đóng băng theo checkpoint để
  prefix ổn định.
- **Persistence**: projection có phiên bản dựng lại được từ journal (không ghi đè journal), gắn vào
  snapshot; đúng semantics resume/rewind/fork; không đưa nội dung vào telemetry.

## 3. Thiết kế đề xuất R07 — vòng tự học từ sai lầm (tự động, có ranh giới an toàn)

Yêu cầu của người dùng (2026-12-01): phải **tự học** từ sai lầm cũ, không bắt người dùng viết quy tắc.

Vòng lặp: **phát hiện → rút bài học → áp dụng → đo hiệu quả → điều chỉnh**, tất cả tự động.

1. **Tự phát hiện** từ tín hiệu xác định (mục 1): check fail sau khi sửa, `EDIT_NO_MATCH`, thử lại sau
   denial, `/undo`/rewind, user sửa lại lời AI, vòng lặp thất bại giống nhau. Nguồn là sổ bằng chứng R05.
2. **Tự rút bài học**: gom lỗi cùng loại/cùng phạm vi (đường dẫn, lệnh) thành `Lesson {trigger, kind,
   scope, evidenceRefs, level, stats}`. Với lỗi dạng "user sửa lại", model được soạn câu bài học nhưng host
   chỉ giữ khi trích dẫn khớp nguồn thật.
3. **Tự áp dụng** ở session sau, chỉ khi trigger khớp ngữ cảnh (sắp sửa path/chạy lệnh liên quan, sắp báo
   xong) — không nạp toàn bộ, không tốn token khi không liên quan.
4. **Tự đo**: mỗi lần trigger khớp ghi nhận tuân thủ/tái phạm (từ bằng chứng, không từ lời model).
5. **Tự điều chỉnh mức**: `reminder` → tái phạm khi đã được nhắc → `check` (chưa có bằng chứng thì không
   được báo hoàn thành, nêu rõ còn thiếu gì) → lâu không tái phạm hoặc chặn nhầm → hạ cấp/ngưng.

Ranh giới an toàn (cho phép tự bật): bài học chỉ dùng **các loại kiểm do host định nghĩa** (`freshReadBeforeEdit`,
`requireSuccessfulRecordedCheck`, `stopRepeatAfterDenial`, …), đánh giá bằng bằng chứng có sẵn; không thể tự
chạy lệnh, đổi quyền, tắt sandbox hay sửa policy. Bài học cần chạy một lệnh mới → hỏi người dùng một lần như
mọi lệnh. Memory, rules, tool output, phản hồi của model không thể tự tạo bài học (chỉ tín hiệu host mới
tạo được). Người dùng được báo một dòng khi bài học mới bật/nâng cấp và xem/tắt được trong `/memory`.

Đo cho đồ án: tỷ lệ tái phạm trên bộ kịch bản lỗi lặp lại qua nhiều session, bật vs tắt R07; token thêm
mỗi request; tỷ lệ chặn nhầm.

### 3.1 Nhắc đúng lúc (just-in-time) — chống "context dài thì bỏ qua memory"

Vấn đề người dùng nêu (2026-12-01): phiên dài thì model hay bỏ qua memory. Nguyên nhân: `MEMORY.md` nạp
một lần ở đầu lượt (≤200 dòng) nên bị đẩy vào giữa context (vùng chú ý yếu, *lost in the middle*); quá
nhiều dòng không liên quan; summary sau nén có thể không nhắc lại.

Thiết kế: memory thường (loại `feedback`/`project`) và bài học R07 có trigger (đường dẫn, lệnh, từ khóa).
Khi trigger khớp hành động sắp tới, host chèn 1–3 dòng liên quan vào **cuối** request (sau tin nhắn mới
nhất, dạng dữ liệu không có thẩm quyền), không sửa system prompt hay các message trước → prefix cache giữ
nguyên. Mục đang active nằm trong sổ R05 nên tồn tại qua compaction. Mức "phép kiểm" của R07 vẫn do host
đối chiếu bằng chứng, không phụ thuộc model có chú ý hay không.

Thí nghiệm: một quy tắc trong memory đầu phiên, kéo context lên 20k/50k/100k token, đo tỷ lệ tuân thủ của
cách nạp hiện tại so với nhắc đúng lúc + host kiểm (fixture miễn phí + một ít request live grok-4.7).

## 4. R09 (sau) — dùng lại sổ của R05

Sổ không phụ thuộc provider/cửa sổ: con trỏ journal, yêu cầu + supersession, plan, pending input, file
fingerprint, kết quả kiểm có kiểu, độ tươi bằng chứng. Phát hành đầu: đổi model thủ công lúc rảnh (đã có
ADR 0112) + kiểm tra toàn vẹn ở request đầu với model đích; failover tự động để sau, mặc định tắt.

## 5. Nghiệm thu

Dùng nguyên ma trận của senior: C01–C08 (R05), H01–H10 (R09), S01–S03 (bảo mật); kiểm tra trên request
cuối qua mock transport của adapter. Thêm cho R07: ứng viên không có hiệu lực trước khi duyệt; sau duyệt
chặn/nhắc đúng phạm vi; chèn chỉ dẫn qua memory/rules/tool output không kích hoạt được kiểm.
Benchmark B0/B1/B2 nối tiếp `scripts/token-bench.ts`.

## 6. Điểm cần người dùng quyết

Xem câu hỏi trong phiên làm việc (2026-12-01).
