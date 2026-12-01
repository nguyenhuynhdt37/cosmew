# ADR 0147 — Bộ điều khiển kiểm chứng của host

Ngày: 2026-12-01. Trạng thái: áp dụng cho R01 giai đoạn 1. Giới thiệu trong contract 1.86, giữ schema SQLite hiện tại.

Nguồn thiết kế và điểm tích hợp: [R01 design](../research/R01/design.md), [R01 survey](../research/R01/survey.md)
tại commit `eae12665`, [sổ tiếp nối R05](0145-continuation-ledger.md).

## Quyết định

- Host khởi tạo bộ điều khiển theo lượt khi chế độ là Light, Strict hoặc Adaptive. Off là mặc định và đi theo
  đường thực thi cũ. `/config` lưu cấu hình người dùng. `/verify <mode>` đổi chế độ phiên. `cosmew exec --verify
  <mode>` ưu tiên hơn cấu hình người dùng. Adaptive dùng chính sách Light trong giai đoạn này.
- Tiêu chí binding giữ nguyên văn yêu cầu đang hoạt động của R05 cùng id và digest. Danh sách rõ ràng do người
  dùng viết giữ nguyên từng dòng và cùng id nguồn. Một lệnh kiểm đơn giản được người dùng nêu đích danh hoặc
  yêu cầu sửa đúng một tệp có thể đối chiếu cơ học. Ngôn ngữ mơ hồ giữ trạng thái `unknown`.
  `verification_plan` qua ToolDispatcher chỉ ghi ứng viên gắn với id nguồn đang hoạt động.
- Lệnh kiểm phải khớp với lệnh đã nêu và được dispatcher chạy từ gốc workspace. Host dùng mã thoát có kiểu,
  biên nhận ghi được áp dụng và lỗi mới do LSP báo. Mỗi bằng chứng có id và thế hệ ghi. Ghi trong khi kiểm
  hoặc sau đó làm bằng chứng cũ. Một lệnh tiếp tục qua stdin chỉ giữ tư cách bằng chứng khi mọi lần collect
  đều không gửi dữ liệu hoặc tín hiệu vào tiến trình.
- Host ghim SHA-256 các oracle được nêu như test, runner và fixture bằng đường đọc đã xét chính sách, tối đa
  1 MiB mỗi tệp. Lần ghi được theo dõi sau khi chấp nhận hoặc digest khác làm oracle thành `modified`.
  Việc sửa hợp lệ vẫn đi qua quyền hiện có. Kiểm qua oracle đã sửa chỉ là bằng chứng hỗ trợ. Một phép kiểm thay
  thế do người dùng chỉ rõ có thể chứng minh yêu cầu nếu các oracle của phép kiểm đó còn nguyên.
- Khi câu trả lời có thể kết thúc sau artifact correction và Stop hook, host đánh giá trước khi hoàn tất lượt.
  Light và Adaptive có thể thử sửa một lỗi rõ. Strict có thể tiếp tục khi một tiêu chí binding còn thiếu.
  Tối đa một đợt tiếp tục, có thể gồm nhiều yêu cầu model trong phần ngân sách đã giới hạn. Lời vừa stream
  được giữ và đánh dấu tạm thời ở sự kiện chuyển tiếp. Kết luận bền vững và dòng trạng thái do host ghi.
  R01 sở hữu cổng hoàn tất này khi bật. R07 giữ phần nhắc bài học và hành vi hoàn tất cũ khi Off.
- Phần sửa bổ sung dùng 25% giới hạn đã đặt của lượt (làm tròn lên với số nguyên), bị chặn bởi phần còn lại của lượt. Trần là 4 yêu cầu model,
  8 tool call, 60 giây và 256.000 token có báo cáo. Khi lượt chưa đặt giới hạn token, trần được hạ theo cửa sổ
  khả dụng nhân số yêu cầu tối đa. Chi phí đã biết chịu phần ngân sách chi phí tương ứng khi có. Cài đặt
  `verification.budget` chỉ có thể hạ trần. Chi phí và token thực tế có thể chỉ biết sau khi provider trả usage.
- Nhật ký ghi `verification.started/updated/completed` trong lượt có bật. IPC tăng lên 4 vì UI đọc trường
  `verification` bắt buộc trong snapshot ngay cả khi Off. Backend giao thức 3 không gửi trường này.
  Exec JSONL xuất `verification` theo từng pha. Strict trả mã 3 khi còn tiêu chí bắt buộc chưa đạt.
  JSONL Off giữ phiên bản phong bì 1.85 của Fast Mode ([ADR 0148](0148-session-fast-mode.md)). Schema output vẫn
  ra JSON thuần, dòng trạng thái đi stderr khi yêu cầu JSON Schema.

## Phạm vi bằng chứng

Exit code xác nhận kết quả lệnh, còn số assertion chạy hoặc test bị skip cần một oracle mạnh hơn. Tệp và
phụ thuộc được nêu rõ có bảo vệ digest, còn dữ liệu ngoài phạm vi ghi có theo dõi hoặc phụ thuộc ngầm của runner
có thể đổi mà host chưa thấy. HTTP/PTY/browser, đánh giá rủi ro Adaptive và agent kiểm chứng độc lập dành cho
các giai đoạn sau.
