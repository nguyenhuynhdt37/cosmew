# Roadmap hoàn thiện đồ án

Khối lượng là ước lượng ngày công tập trung, chưa phải lịch cam kết. P0 là đường găng. P1 nâng chất lượng kỹ thuật, P2 tăng độ sâu và P3 dành cho hướng phát triển. Việc viết lại Word hoặc thay đổi implementation cần duyệt đề cương trước.

| Mức, việc và mục tiêu | Phân hệ và thiết kế | Nghiệm thu, kiểm thử và thực nghiệm | Phần báo cáo, phụ thuộc, rủi ro, công |
|---|---|---|---|
| P0.1 · Chốt mẫu và phạm vi | Đối chiếu tên đề tài, trang đầu, số chương và quy định nguồn/AI của khoa | Có quy cách hoặc xác nhận bằng văn bản, mapping A/B | Phần đầu và Ch. 1. Phụ thuộc khoa. 0,5–1 ngày |
| P0.2 · Đóng băng mốc nộp | Bản kê commit, diff đã duyệt, dependency, OS và test commands | Ma trận nguồn khớp mốc, chạy lại contract chọn lọc, review dữ liệu công bố | Ch. 2–4 và phụ lục B. Phụ thuộc trạng thái checkout. 1–2 ngày |
| P0.3 · Chốt phạm vi verifier | Obligations định kiểu, provenance, version, fail/unknown và báo cáo lý do | Đặc tả, ca trạng thái, không xóa pending sai và không hợp thức hóa check cũ. Nếu đề xuất chưa làm kịp, hạ phạm vi xuống mô tả và đo gate hiện hành với C0 | Ch. 3. Sau duyệt và P0.2. Rủi ro scope lớn. 3–5 ngày |
| P0.4 · Tạo pilot và oracle | Replay cùng trace, fixture nhỏ, hai nhãn hoàn thành/oracle | Bài kiểm thử thật theo rubric, trace đồng nhất giữa C0/C1/C2 khi có C2. Nhãn ca rõ mẫu số | Ch. 5. Có thể song song P0.3 giai đoạn đặc tả. 2–4 ngày |
| P0.5 · Chạy thực nghiệm lõi và demo | Đóng băng manifest, run metadata, judge và báo lỗi | Tái chạy theo tài liệu. Báo false completion, success, giữ lại sai, failure stratification. Demo có ca đạt và ca chưa đủ căn cứ | Ch. 5 và hỏi đáp. Phụ thuộc P0.2–P0.4. Rủi ro model quota và oracle yếu. 3–5 ngày |
| P0.6 · Hoàn thiện báo cáo sau duyệt | Di chuyển từ DOTX vào DOCX mới, sửa thuật ngữ, caption, danh mục, tài liệu và hình | Kiểm tra nguyên bản Word, đối chiếu số trang, mục lục, sơ đồ, nguồn và kết quả | Toàn báo cáo. Phụ thuộc P0.1–P0.5 ở các mục cần số liệu. 4–6 ngày |
| P1.1 · Kiểm lại vòng đời evidence và recovery | Archive, compaction, SQLite, obligations | Test data text/media, eviction, restart trước/sau kết quả, kiểm đúng oracle và không phát sinh side effect trùng trong fixture | Ch. 3 và RQ2/RQ3. Phụ thuộc P0.2 và thiết kế P0.3. 3–4 ngày |
| P1.2 · Nghiệm thu host và giới hạn | CLI, TUI, IPC, policy, sandbox trên OS hỗ trợ | Ca tích hợp PTY, native và phòng vệ. Báo OS, trạng thái sandbox, phiên bản và kết quả. Provider live ghi riêng | Ch. 2/4. Phụ thuộc host/test account hợp lệ. 2–3 ngày |
| P1.3 · Tái lập và nguồn đóng góp | Dataset manifest, status machine, tác giả và dependency | Một người khác chạy ít nhất một nhóm, đối chiếu kết quả và bảng cá nhân. Xác minh link/revision | Ch. 4/5, phụ lục và phản biện. Rủi ro lộ dữ liệu trong trace. 1–2 ngày |
| P2.1 · Kiểm tra độ nhạy với model | Tập con cố định trên model thứ hai, cùng C1/C2 | Lặp cùng nhóm task, báo CI và tương tác mô hình. So CLI ngoài khi cân bằng đủ biến | Ch. 5. Phụ thuộc P0.5 và ngân sách. 2–4 ngày |
| P2.2 · Đo TUI nếu dùng luận điểm hiệu năng | Replay PTY 120×40 với provider giả, pin hai mốc | p50/p95, CPU, memory, CI và cấu hình, đo host trước/sau | Phụ lục, Ch. 4 tóm tắt. Phụ thuộc script bench và host. 2–3 ngày |
| P3.1 · Mở rộng traceability tự động | Phân rã yêu cầu, chọn checker theo tác động và kiểm chứng nâng cao | Đánh giá coverage và false-negative trên bộ tác vụ khác, fallback khi uncertainty | Hướng phát triển. Tách khỏi pilot. Nhiều tuần |
| P3.2 · Mở rộng provider và routing | Policy routing, kiểm chứng liên provider, UAT đa OS | Live UAT và đối chứng giá/chất lượng theo lớp tác vụ | Hướng phát triển. Cần ngân sách và môi trường bổ sung |

Điều kiện chuyển sang biên soạn là duyệt hướng nghiên cứu và cấu trúc A/B. Điều kiện trình bày đóng góp chính là có baseline cố định, một ca thành công và một ca giữ đúng trạng thái chưa hoàn thành, oracle độc lập và số đo với mẫu số. Đánh dấu phần chưa thực hiện ở mọi nơi còn được nhắc đến. [Đề xuất đóng góp](06-research-gap-and-contributions.md) · [Đề cương](08-thesis-master-outline.md)
