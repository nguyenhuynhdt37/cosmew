# Báo cáo R07 phase 3a

Ngày 2026-12-01 · Nhánh `feat/context-integrity` · Nền R05 `eae12665` · Contract **1.84**

R07 tự rút bài học từ các lỗi đã có bằng chứng trong journal. Bài học ở cấp người dùng, dùng
chung giữa các phiên của cùng workspace chuẩn hóa. `/memory` có mục **Lessons** để xem phạm vi,
mức, diễn giải và bằng chứng, cùng Disable, Delete và Reset. `/config` có mục **Learn from mistakes**.

Lời nhắc khớp phạm vi được nối vào cuối request. Host đối chiếu exit code có kiểu và thứ tự bắt
đầu check với lần sửa mới nhất trong phạm vi. Check thiếu có tối đa một lượt xử lý bổ sung và
dòng `Not verified: …` nếu vẫn thiếu. Headless dùng cùng vòng lặp. Khi yêu cầu JSON theo schema,
dòng xác minh đi ra stderr và output JSON giữ nguyên schema. [ADR 0146](../../adr/0146-lessons-from-mistakes.md)

## Kiểm chứng

| Lệnh | Kết quả |
| --- | --- |
| `bun run typecheck` | Đạt |
| `bun run lint` | Đạt |
| `bun test apps` | 1.614 đạt, 0 lỗi (149 tệp) |
| Contract tests không dùng socket | 54 đạt, 0 lỗi (7 tệp) |
| `bun scripts/context-integrity-bench.ts` | 11/11 kịch bản đạt |
| `COSMEW_LIVE_LESSON=0 bun scripts/lesson-bench.ts` | Đạt phép đo vị trí chuỗi |

Các kiểm thử R07 chạy Conversation, dispatcher, journal SQLite, provider giả lập, SDK và headless
exec. Chúng kiểm tra hai lần phát hiện để thăng mức, tín hiệu steer/undo, tệp đổi sau khi đọc,
retry sau denial, phạm vi, khôi phục, thao tác quản lý, cấu hình tắt và dữ liệu chèn từ memory,
rules, tool output và model. Một check hoàn thành trước lần sửa bị loại. Thay đổi ngoài phạm vi
giữ nguyên giá trị của check trong phạm vi. Kiểm thử đối chiếu payload lẫn ước lượng token của
request không khớp khi bật và tắt R07. [Kiểm thử R07](../../../tests/contracts/lessons.test.ts)

Một lần chạy app trước đó bị guard báo tệp settings người dùng đổi trong khi suite chạy. Lần chạy
kết luận giữ nguyên guard và hoàn tất với 1.614 bài đạt. Các snapshot thay đổi theo dòng mới ở
`/memory` và `/config`.

## Thí nghiệm ngữ cảnh dài

`bun scripts/lesson-bench.ts` so sánh cùng nội dung kiểm ở đầu `MEMORY.md` và ở cuối request từ
bài học JIT. Model giả trả dấu hiệu chỉ khi thấy nguyên câu trong 256 token ước lượng cuối
(số byte UTF-8 chia 3). Mỗi biến thể có một mẫu xác định ở mỗi độ dài.

| Lịch sử ước lượng | MEMORY.md có trong đoạn cuối | JIT có trong đoạn cuối | Chi phí riêng dòng JIT |
| ---: | :---: | :---: | ---: |
| 20.000 | 0/1 | 1/1 | 32 token ước lượng |
| 50.000 | 0/1 | 1/1 | 32 token ước lượng |
| 100.000 | 0/1 | 1/1 | 32 token ước lượng |
| **Tổng** | **0/3 (0%)** | **3/3 (100%)** | |

Các request giữ nguyên prefix đã gửi. Phép đo xác nhận vị trí câu trong payload giả lập. Tỷ lệ
tuân thủ của model thật, tỷ lệ chặn nhầm ngoài fixture và cache hit provider cần xác minh live.
Chế độ theo yêu cầu `COSMEW_LIVE_LESSON=1` nhận endpoint Chat Completions HTTPS, model và API key
qua `COSMEW_LIVE_LESSON_BASE_URL`, `COSMEW_LIVE_LESSON_MODEL` và `COSMEW_LIVE_LESSON_API_KEY`.
Chế độ này chỉ gửi lịch sử tổng hợp của thí nghiệm. Trigger frontmatter cho memory thông thường
để sau phase 3a. [Harness](../../../scripts/lesson-bench.ts)
