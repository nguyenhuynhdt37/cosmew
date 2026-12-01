# R05 · R07 · R09 — phân tích hiện trạng và thiết kế đề xuất

Trạng thái (2026-12-01): **R05 đã triển khai**, **R07 phase 3a đã triển khai**, **R09 đang đề xuất**.
Mục 1 ghi lại hiện trạng tại thời điểm phân tích (HEAD `76b52a7d`). Xem [ADR 0145](../../adr/0145-continuation-ledger.md),
[ADR 0146](../../adr/0146-lessons-from-mistakes.md) và [báo cáo R07](report-r07.md).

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

## 3. R07 phase 3a — vòng tự học từ sai lầm

Yêu cầu của người dùng (2026-12-01): phải **tự học** từ sai lầm cũ, không bắt người dùng viết quy tắc.

Vòng lặp: **phát hiện → rút bài học → áp dụng → đo hiệu quả → điều chỉnh**, tất cả tự động.

1. **Tự phát hiện** từ kết quả có kiểu trong journal: báo hoàn thành với nghĩa vụ kiểm còn thiếu rồi có
   check thất bại, sửa tệp đã đổi từ bản đọc, lặp lại cùng tool và đích sau khi bị từ chối, hoặc
   người dùng sửa kết quả qua steer/lượt kế tiếp có check thất bại hay `/undo` thành công.
2. **Tự rút bài học** thuộc một trong ba mẫu cố định của host. Persistence lưu phạm vi, mức, số lần
   phát hiện/kích hoạt/tuân thủ/tái phạm và tham chiếu bằng chứng theo workspace chuẩn hóa.
3. **Tự áp dụng** khi sửa tệp, chạy lệnh khớp hoặc đánh giá lời báo hoàn thành trong phạm vi.
4. **Tự đo** bằng kết quả dispatcher và R05. Văn bản tự do của model chỉ được nhận diện lời báo
   hoàn thành theo mẫu cố định. Phát hiện cần xác nhận bằng kết quả check, dữ liệu quyền hoặc thao tác undo.
5. **Tự điều chỉnh** từ `candidate` sang `reminder`, `check` và `dormant`. Ngưỡng nghỉ mặc định là
   5 lần tuân thủ liên tiếp. `/memory` cung cấp các thao tác Disable, Delete và Reset.

Host định nghĩa `freshReadBeforeEdit`, `requireSuccessfulCheckBeforeDone` và `stopRepeatAfterDenial`.
Mọi lệnh thực tế đi qua dispatcher và quy trình quyền hiện hành. Chỉ sự kiện host tạo hoặc thay đổi bài
học. Người dùng nhận thông báo khi bài học chuyển sang `reminder` hoặc `check`.

Đo cho đồ án: tỷ lệ tái phạm trên bộ kịch bản lỗi lặp lại qua nhiều session, bật vs tắt R07; token thêm
mỗi request; tỷ lệ chặn nhầm.

### 3.1 Nhắc đúng lúc (just-in-time) — chống "context dài thì bỏ qua memory"

Vấn đề người dùng nêu (2026-12-01): phiên dài thì model hay bỏ qua memory. Nguyên nhân: `MEMORY.md` nạp
một lần ở đầu lượt (≤200 dòng) nên bị đẩy vào giữa context (vùng chú ý yếu, *lost in the middle*); quá
nhiều dòng không liên quan; summary sau nén có thể không nhắc lại.

Khi có đích sửa rõ từ yêu cầu hoặc định danh thao tác do dispatcher xác nhận, host nối tối đa ba dòng
`[Lesson from past mistakes]` ở **cuối** request phù hợp đầu tiên. Với tool call model vừa sinh, request
kế tiếp là thời điểm đầu tiên có thể gửi gợi ý. Các message trước giữ nguyên. Host áp dụng kiểm tra
hoàn thành từ sổ R05 và có tối đa một lần yêu cầu model xử lý bằng chứng còn thiếu.

`scripts/lesson-bench.ts` kiểm tra sự xuất hiện chính xác của cùng một quy tắc trong phần cuối request
trên các lịch sử 20k, 50k và 100k token ước lượng. Kết quả đo vị trí của chuỗi, còn mức độ tuân thủ
của model thật cần xác minh live. Trigger cho frontmatter của memory thông thường nằm ngoài phase 3a.

## 4. R09 (sau) — dùng lại sổ của R05

Sổ không phụ thuộc provider/cửa sổ: con trỏ journal, yêu cầu + supersession, plan, pending input, file
fingerprint, kết quả kiểm có kiểu, độ tươi bằng chứng. Phát hành đầu: đổi model thủ công lúc rảnh (đã có
ADR 0112) + kiểm tra toàn vẹn ở request đầu với model đích; failover tự động để sau, mặc định tắt.

## 5. Nghiệm thu

Dùng nguyên ma trận của senior: C01–C08 (R05), H01–H10 (R09), S01–S03 (bảo mật); kiểm tra trên request
cuối qua mock transport của adapter. R07 kiểm tra tự động thăng mức, nhắc đúng phạm vi, kiểm tra hoàn
thành, tuân thủ liên tiếp, thao tác SDK, khôi phục và cô lập dữ liệu từ memory/rules/tool output/model.
Benchmark B0/B1/B2 nối tiếp `scripts/token-bench.ts`.

## 6. Điểm cần người dùng quyết

Xem câu hỏi trong phiên làm việc (2026-12-01).
