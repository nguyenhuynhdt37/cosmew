# Đánh giá điều hành đồ án Cosmew

> Bản chia sẻ công khai gồm 15 tài liệu khảo sát. Mẫu Word được dẫn dưới dạng vị trí khảo sát. Liên kết đến mã và tài liệu ngoài bộ khảo sát trỏ về HEAD công khai. Nếu tệp tại checkout khác HEAD, liên kết dẫn đến cả tệp tại HEAD và bỏ neo dòng. Dòng và biểu tượng trong ma trận mô tả checkout đã khảo sát.

**Khuyến nghị duyệt** — Giữ tên đề tài trên bìa. Tổ chức báo cáo theo phương án B, năm chương kết hợp kỹ nghệ phần mềm và thực nghiệm, nếu Trường Đại học Vinh chấp thuận. Nếu trường quy định ba chương, dùng phương án A và giữ nguyên chuỗi lập luận từ bài toán đến thực nghiệm. Dùng mẫu SoICT/HUST làm tài liệu tham chiếu cách trình bày. [Phương án cấu trúc](07-thesis-structure-options.md) · [Đề cương chi tiết](08-thesis-master-outline.md)

## Luận điểm bảo vệ

Cosmew là nền tảng điều phối tác nhân lập trình chạy trên kho mã, tích hợp mô hình, quyền thực thi, công cụ, SQLite, SDK và giao diện terminal. Tool calling, MCP, provider adapters và UI là năng lực nền tảng. Bài toán kỹ thuật trọng tâm là **khi nào tác nhân có đủ bằng chứng để báo hoàn thành tác vụ**. Một thay đổi đã ghi, một lệnh trả mã 0 và kiểm thử hành vi có oracle độc lập mang ý nghĩa khác nhau. [Khảo sát mã](02-repository-audit.md) · [Ma trận nguồn](03-source-evidence-matrix.md)

Đề xuất **một đóng góp chính** là bộ kiểm chứng hoàn thành theo nghĩa vụ định kiểu. Mã hiện có theo dõi receipt theo tệp, command identity và tiến trình chưa kết thúc, cùng một lượt hiệu chỉnh có điều kiện. Mở rộng dự kiến gắn tiêu chí cụ thể với bằng chứng và phiên bản artifact, hủy hiệu lực khi bằng chứng cũ và lưu lý do quyết định. Hai hỗ trợ là bảo toàn/khử lặp bằng chứng qua compaction và khôi phục checkpoint có nghĩa vụ chưa hoàn tất. Cần đánh giá bằng đối chứng nội bộ và oracle ngoài mô hình trước khi tuyên bố hiệu quả. [Khoảng trống và lựa chọn](06-research-gap-and-contributions.md) · [Công trình liên quan](04-related-work.md) · [Đối chiếu đối thủ](05-competitive-analysis.md)

## Hiện trạng đã kiểm tra

- Chỉ tìm thấy một gói Word báo cáo trong docs, là mẫu DOTX chứa nội dung ba chương. Bản hiện tại có bìa Trường Đại học Vinh, mục kiểm thử/đánh giá còn trống, thuật ngữ lẫn từ dự án khác và phần TUI cần cập nhật. Có thể giữ thông tin hành chính cùng các yêu cầu vẫn khớp mã sau rà soát. [Kiểm toán Word](01-current-report-audit.md) · [Ma trận di chuyển](14-report-migration-matrix.md)
- Khảo sát trên checkout dev, HEAD 55365104578ac34b2878fba86915fe6ac1a85a08 với working tree đã có thay đổi. Mốc này cần đóng băng lại trước thực nghiệm chính thức. Lượt chạy bốn bộ kiểm thử hợp đồng về kiểm chứng, khử lặp bằng chứng, compaction và khôi phục phần hội thoại sau checkpoint hoàn tất 66 ca đạt, 0 ca lỗi trên Bun 1.4.4. Hai lượt kiểm toán bổ sung ghi nhận 75 ca đạt, 0 ca lỗi ở nhóm có thêm runtime recovery và 15 ca đạt, 0 ca lỗi ở nhóm archive/SDK remote. Các lượt có phần trùng nhau. Phạm vi gồm fixture xác định và một số kiểm tra SQLite, dispatcher và SDK tại host. Live provider, hiệu năng TUI và tổng quát hóa chất lượng không được đo trong đợt này. [Kiểm toán repository](02-repository-audit.md)
- Các hệ thống tham chiếu đã có kiến trúc điều phối, các hình thức xác nhận bản vá và đánh giá độc lập. Mức khác biệt cần bảo vệ là quan hệ giữa nghĩa vụ, bằng chứng host và quyết định dừng trong Cosmew. [Nguồn đã xác minh](13-references.md)

## Việc cần hoàn thành trước bảo vệ

1. Chốt quy cách với khoa và đóng băng phiên bản nộp.
2. Định kiểu nghĩa vụ cho bộ tác vụ giới hạn và thiết kế phép kiểm độc lập.
3. Chạy replay ghép cặp theo cùng trace, rồi chạy live trong ngân sách cho phép. Báo song song tỷ lệ báo sai, giữ lại sai, tỷ lệ hoàn thành và chi phí.
4. Chuẩn bị demo có một ca giữ đúng nghĩa vụ chưa hoàn thành và ca đối lập đủ bằng chứng. Bổ sung bản ghi đóng góp cá nhân có nguồn.
5. Cập nhật DOCX dựa trên mẫu sau khi duyệt đề cương. Thay danh mục ảnh giữ chỗ bằng sơ đồ và hình đã kiểm chứng.

[Xem thiết kế thực nghiệm](10-experimental-design.md) · [Danh mục hình và bảng](09-figures-and-tables-plan.md) · [48 câu phản biện](11-defense-questions.md) · [Roadmap](12-completion-roadmap.md)

Bộ tài liệu này dừng ở khảo sát, đề cương và thiết kế đánh giá. Tệp Word và mã sản phẩm được giữ nguyên.
