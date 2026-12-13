# ADR 0197 — Chọn ngôn ngữ giao diện terminal

- Ngày: 2026-12-13
- Hợp đồng SDK: `1.115`

Cosmew cho chọn **English** hoặc **Tiếng Việt** ở đầu luồng thiết lập. Người đã thiết lập có thể mở `/language` hoặc vào `/config` → **Ngôn ngữ giao diện**. TUI cập nhật màn hình đang mở sau khi xác nhận. English là mặc định cho cài đặt cũ hoặc giá trị không được hỗ trợ.

SDK thêm `UserPreferences.uiLanguage?: 'en' | 'vi'`. Backend lưu lựa chọn qua `updateUserPreferences` vào `settings.json` cấp người dùng. TUI đọc trường này từ snapshot `userPreferences` trên IPC v6. Trường có thể vắng mặt ở backend cũ, nên giao thức truyền và SQLite giữ phiên bản hiện có. Một checkpoint `language` cho phép tiếp tục thiết lập sau khi mở lại.

TUI dùng chuỗi giao diện tĩnh theo từng tính năng, áp dụng cho thiết lập, màn hình chào và nhập lệnh, cấu hình, trợ giúp và các lời nhắc quyền trong phạm vi đợt đầu. Lệnh slash, phím tắt, mã quyết định, lệnh shell, đường dẫn, nội dung phiên và yêu cầu gửi mô hình giữ nguyên giá trị gốc. Trong Inline, các dòng đã ghi vào scrollback là lịch sử của terminal và giữ ngôn ngữ lúc được ghi.

Mẫu câu gợi ý bằng Tiếng Việt được chèn vào ô nhập khi người dùng chọn để họ có thể sửa trước khi gửi. Nếu file cấu hình chỉ đọc, lựa chọn có thể dùng trong phiên đang mở theo cơ chế dự phòng của cài đặt người dùng.

Bản dịch cũng áp dụng cho bộ chọn mô hình và mức suy luận, quản lý phiên, tác vụ nền, tóm tắt ngữ cảnh, xem thay đổi, câu hỏi, duyệt kế hoạch và quản lý kỹ năng. Nhãn trên bản ghi công cụ được dịch tại bước hiển thị. Lệnh thực thi, đường dẫn và đầu ra giữ nguyên để có thể đối chiếu với phiên gốc.

Các trình quản lý MCP, Plugin và Hook dùng lựa chọn ngôn ngữ cho danh sách, cấu hình, thông báo thao tác và các hộp thoại con. Định danh, cú pháp lệnh, nội dung do tiện ích cung cấp và chi tiết chẩn đoán gốc vẫn được hiển thị để người dùng tra cứu.

Tham chiếu ngày 2026-12-13: Codewhale v0.10.5 cung cấp lựa chọn Tiếng Việt trong thiết lập và một danh mục TUI riêng. [Bộ chọn](https://github.com/codewhale-hq/Codewhale/blob/v0.10.5/crates/tui/src/tui/onboarding/language.rs) · [Danh mục](https://github.com/codewhale-hq/Codewhale/blob/v0.10.5/docs/LOCALIZATION.md#tui-locale-packs)
