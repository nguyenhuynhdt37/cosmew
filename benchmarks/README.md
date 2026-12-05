# Thực nghiệm so sánh ba agent harness

Mục tiêu là so sánh Cosmew, OpenCode và Codex CLI trên GPT-6-Sol Medium, dùng cùng provider, fixture, prompt và oracle độc lập. Kết quả hiện có là **pilot trên máy thật ở chế độ PTY với hồ sơ chưa đăng nhập**. Báo cáo Word ghi rõ các giới hạn ngay ở trang đầu nội dung.

- [Báo cáo Word](reports/COSMEW_AGENT_HARNESS_BENCHMARK_REPORT.docx)
- [Phương pháp](methodology.md)
- [Từ điển 94 độ đo](metric-dictionary.md)
- [Kịch bản](benchmark-manifest.json)
- [Xác minh tuyến model](raw-results/model-verification.json)
- [Dữ liệu tiến trình gốc](raw-results/raw-runs.jsonl)
- [Độ bao phủ](statistics/metric-coverage.csv)
- [Hướng dẫn tái lập](reproduction-guide.md)

Mười lăm lượt hợp lệ thuộc pilot chẩn đoán, chia đều cho ba CLI. Năm lượt Codex không mở được giao diện do thư mục trạng thái chạy tách biệt chưa được tạo vẫn được lưu trong dữ liệu gốc. Các CSV không có lượt thực nghiệm chỉ chứa header. Giá trị thiếu để trống.
