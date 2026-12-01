# ADR 0146 — Tự học từ sai lầm và nhắc đúng lúc

**Trạng thái** Chấp nhận  
**Ngày** 2026-12-01  
**Contract** 1.84

R07 phase 3a dùng bằng chứng sẵn có để tự rút bài học. Một lời báo hoàn thành chỉ là tín hiệu
ứng viên. Host cần thêm thao tác sửa thực tế trong phạm vi, nghĩa vụ kiểm và sự kiện xác nhận như
check thất bại sau đó hoặc một lần `/undo` thành công. Steer cần đã tới model trước check thất bại.
Check ở lượt liền sau có thể xác nhận nghĩa vụ kiểm chung. Đối chiếu tối đa tám lượt và yêu cầu
đúng định danh lệnh đã ghi nhận hoặc tên lệnh được nêu rõ khi có lượt xen giữa.

Dispatcher gắn đường dẫn thay đổi và định danh đích vào kết quả có kiểu. Mã
`FILE_CHANGED_SINCE_READ` là tín hiệu trực tiếp từ ReadLedger, vì dispatcher kiểm độ tươi trước khi
tìm `old_string`. `EDIT_NO_MATCH` chỉ góp bằng chứng khi có ghi nhận tệp đổi sau lần đọc.
Denial lặp lại cần trùng tool và đích trong cùng lượt, kể cả retry bị chặn trước khi dispatch.
Đọc output, memory, rules hay lời tự nhận của model chỉ cung cấp dữ liệu ngữ cảnh.

Persistence lưu tối đa 64 bài học tại `~/.cosmew/projects/<sha256(workspace chuẩn hóa)>/lessons/state.json`.
Bài học có phạm vi thư mục chung hoặc định danh tool và đích, tối đa tám tham chiếu, và dùng mẫu chữ
cố định của host. Ghi nguyên tử dưới khóa descriptor-relative như memory. Có phiên bản file riêng
và giới hạn 512 định danh quan sát gần nhất để khử ghi trùng. Khi đầy, persistence ưu tiên bỏ ứng
viên cũ và giữ các bài học đã kích hoạt hoặc đã tắt. Journal và SQLite dùng cấu trúc hiện có.

`candidate` bắt đầu từ lần phát hiện đầu. Lần thứ hai cùng loại và phạm vi hoặc xác nhận `/undo`
chuyển sang `reminder`. Một lần vi phạm ở `reminder` chuyển sang `check`. Sau
`DEFAULT_LESSON_COMPLIANCE_STREAK = 5` lần tuân thủ liên tiếp, hoặc khi chọn Disable, bài học về
`dormant`. Có thể đặt `lessonComplianceStreak` (số nguyên 1–100) trong settings cấp người dùng và
khởi động lại để dùng ngưỡng mới. Reset xóa số liệu, bằng chứng và định danh check đã học.
Delete xóa bài học. `learnFromMistakes` mặc định bật và có thể tắt qua `/config`.
`COSMEW_MEMORY=0` hoặc tắt memories trong cấu hình người dùng cũng tắt bài học.

Trong `/memory`, ký ức đã lưu đứng đầu danh sách, tiếp theo là **Open memory folder** và **Lessons**.
Tiêu điểm mặc định là ký ức đầu tiên, hoặc **Open memory folder** khi chưa có ký ức.

Host nối tối đa ba dòng dữ liệu `[Lesson from past mistakes]` ở cuối request sau bước khôi phục R05.
Nếu tool call chỉ được biết trong lúc model stream, host gửi ở request đầu tiên sau kết quả tool.
Lời nhắc đã gửi được neo trong prefix của lượt. Request không khớp có cùng payload và số token như
khi tắt tính năng. Gợi ý nhường chỗ cho bằng chứng bắt buộc của R05 nếu cửa sổ đầy.

Chỉ `requireSuccessfulCheckBeforeDone` có thể yêu cầu tiếp tục một lần khi còn ngân sách và chỗ trong
cửa sổ. Lệnh phải từng thực thi qua
dispatcher với exit code ghi nhận trong workspace đó. Phase 3a chỉ hiển thị nhãn lệnh một dòng,
an toàn và dài tối đa 160 ký tự. Check phải bắt đầu sau lần sửa theo dõi mới nhất trong phạm vi,
kể cả khi exit code được thu bằng `write_stdin`. Nếu còn thiếu check, host nối
`Not verified: <check> has not passed since the last change.` vào câu trả lời. Headless JSONL gửi cùng
delta. `exec --json-schema` in dòng này ra stderr để stdout và `--output-last-message` giữ đúng schema.
Mọi tool call vẫn theo các bước quyền, sandbox và audit hiện hành.

Kiểm thử bằng Conversation, dispatcher, journal, provider fixture và headless exec. Benchmark dùng
proxy kiểm tra vị trí chuỗi. Hành vi model thật và cache hit của provider cần xác minh live.
[Thiết kế R07](../delivery/r05-r07-r09/design.md) · [Báo cáo R07](../delivery/r05-r07-r09/report-r07.md)
