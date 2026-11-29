# Ma trận di trú báo cáo Word sang đề cương mới

Ánh xạ này áp dụng cho phương án B có năm chương. Chương 1 xác định bài toán và công trình liên quan, Chương 2 trình bày yêu cầu và kiến trúc, Chương 3 trình bày thiết kế và hiện thực kiểm chứng hoàn thành, Chương 4 trình bày hiện thực nền tảng và kiểm thử hệ thống, Chương 5 trình bày thực nghiệm. Các đích bên dưới dùng tên nội dung để tránh phụ thuộc số tiểu mục khi chỉnh đề cương. Giữ phương án A ba chương nếu quy định chính thức của Trường Đại học Vinh yêu cầu. [Các phương án](07-thesis-structure-options.md) · [Đề cương](08-thesis-master-outline.md)

## Ánh xạ nội dung

| Nguồn trong Word | Quyết định | Đích phương án B | Phần chuyển hoặc việc sửa | Bằng chứng để chấp nhận |
|---|---|---|---|---|
| Bìa | KEEP | Phần đầu | Giữ nhận diện trường và tên đề tài theo bản giao đề tài, rà soát học kỳ và thông tin hành chính | Mẫu Vinh do khoa xác nhận |
| Phụ bìa, cam đoan, tóm tắt, abstract, từ khóa | ADD | Phần đầu | Bổ sung phần trường yêu cầu. Tóm tắt dùng bài toán, phương pháp, kết quả đã có và giới hạn | Bản quy cách, kết quả Ch.5 |
| Mục lục và danh mục bảng/hình | REWRITE | Phần đầu | Đặt lại heading chương và tiểu mục, caption chuẩn, trường Word và mục số trang | Không trùng 1.8 và không xuất hiện lỗi trường sau cập nhật |
| Lời cảm ơn | KEEP | Phần đầu | Giữ thông tin và giọng người viết, kiểm tra cách xưng hô | Tác giả duyệt |
| Bảng thuật ngữ | REWRITE | Phần đầu | Giữ AI/LLM theo cách dùng. Loại AppSpec, JSONB, Prisma, Next.js và các mục ngoài phạm vi. Thêm TUI, IPC, MCP, LSP và thuật ngữ kiểm chứng thực sự xuất hiện | Tìm ngược từng mục trong thân bài |
| 1.1 và 1.2 | MERGE | Ch.1 · Bối cảnh và động lực | Giữ tình huống đọc, sửa và kiểm thử repository. Dùng ví dụ cụ thể về kết thúc sớm sau sửa nhiều tệp | Nguồn học thuật và nhiệm vụ mẫu |
| 1.3.1 và 1.3.2 | REWRITE | Ch.1 · Mục tiêu và câu hỏi nghiên cứu | Tách mục tiêu xây dựng nền tảng và câu hỏi về bằng chứng hoàn thành, nối từng câu hỏi tới phép đo | Câu hỏi có metric và oracle Ch.5 |
| 1.4.1 và 1.4.2 | KEEP | Ch.1 · Đối tượng và phạm vi | Giữ phạm vi tác nhân terminal, phát triển phần mềm trên repository và ràng buộc không huấn luyện LLM | Snapshot, môi trường và tập tác vụ được chốt |
| 1.4.3 | REWRITE | Ch.1 · Phát biểu bài toán | Định nghĩa nhiệm vụ, điều kiện hoàn thành, lớp bằng chứng và ranh giới đánh giá | Ví dụ mutation có kết quả kiểm thử không đạt và ví dụ thiếu bằng chứng |
| 1.5 | MOVE | Ch.1 · Phương pháp, Ch.5 · Quy trình thực nghiệm | Giữ sơ lược phương pháp tại Ch.1, chuyển đối chứng, protocol và tham số đo tới Ch.5 | Protocol có freeze, nhóm đối chứng và kế hoạch phân tích |
| 1.6.1 và 1.6.2 | MERGE | Ch.1 · Đóng góp | Viết đóng góp chính và tối đa hai phần hỗ trợ kèm giới hạn từng phần | Bảng truy vết từ đóng góp tới mã và thực nghiệm |
| 1.7.1, 1.7.2 và 1.7.3 | REWRITE | Ch.1 · Related work | Giữ đối tượng so sánh, chuyển từ ảnh giao diện sang cơ chế, mốc phiên bản, phạm vi bằng chứng và nghiên cứu công khai | Bảng công trình, bảng đối thủ và danh mục nguồn |
| 1.8 | REWRITE | Ch.1 · Bố cục | Viết lại theo phương án cuối và loại đoạn ứng dụng quản trị, JSONB, AppSpec | Tên, thứ tự và nội dung chương khớp đề cương |
| 2.1.1 và 2.1.2 | MERGE | Ch.1 · Cơ sở khái niệm | Nén thành định nghĩa tác nhân, LLM và tool-use có trích dẫn | Giải thích cần thiết để đọc bài toán |
| 2.1.3 | MOVE | Ch.2 · Vòng lặp và hợp đồng model/tool | Giữ ý lập luận lặp giữa đề xuất và quan sát, chuyển sơ đồ sang đường chạy thật | Một sequence bám event contract |
| 2.2.1 | KEEP | Ch.2 · Ngữ cảnh hệ thống | Giữ lập trình viên, nhà cung cấp mô hình và MCP. Cập nhật actor phê duyệt, tệp và tiến trình ngoài | Ranh giới hệ thống, tin cậy và luồng dữ liệu thống nhất |
| 2.2.2, Bảng 2.1 | REWRITE | Ch.2 · Yêu cầu và Ch.4 · Nghiệm thu | Cho 13 mục có mã và điều kiện đạt, bổ sung FR riêng cho trọng tâm khi chốt | Mỗi FR có nguồn, test và mức bằng chứng |
| 2.2.3 | REWRITE | Ch.2 · Yêu cầu phi chức năng | Chuyển “chính xác”, “an toàn”, “ổn định”, “hiệu năng” thành bất biến hoặc tiêu chí đo cụ thể | Ma trận NFR, test phòng vệ và điều kiện phép đo |
| 2.3.1 | REWRITE | Ch.2 · Kiến trúc | Thay React Ink bằng đường chạy actual CLI–backend–TUI với IPC, các ports và ownership | Entry point, manifest, dependency rules và contract |
| 2.3.2 và 3.2.3 | MERGE | Ch.2 · Agent loop và Ch.3 · Kiểm chứng | Dùng một sequence cho quản lý lượt, streaming, tool và dừng, một state machine riêng cho kiểm chứng. Thay đoạn code dài bằng pseudocode gắn symbol | Các nhánh sửa tiếp, hết ngân sách, hủy và hoàn thành có nguồn/test |
| 2.3.3 và 3.2.9 | MERGE | Ch.2 · Sở hữu dữ liệu, Ch.4 · Lưu trữ và phục hồi | Dùng ERD tinh gọn từ schema sau migration và một trace gián đoạn. DDL dài đưa phụ lục | Phiên, event, checkpoint và side effect có ranh giới rõ |
| 2.3.4 và 3.2.7 | MERGE | Ch.3 · Bằng chứng, Ch.4 · Ngữ cảnh | Giữ loader, lịch sử, bộ nhớ và compaction. Thêm tính mới của bằng chứng, loại lặp, tham chiếu và truy xuất | ADR 0063/0083 được nối với code và regression test |
| 2.3.5 và 3.2.2 | MERGE | Ch.2 · Ranh giới LLM, Ch.4 · Provider | Giữ selection và adapter. Tách triển khai streaming, capabilities và auth khỏi kết quả live. Sửa caption Hình 2.7 | Adapter, routing, manifest và nhật ký nghiệm thu hợp lệ |
| 2.3.6, 3.2.4 và 3.2.5 | MERGE | Ch.2 · Tin cậy, Ch.3 · Receipt, Ch.4 · Thực thi và phân quyền | Từ đoạn code khởi tạo dispatcher và quyền đọc, chuyển sang luồng xét quyền, outcome, receipt, revalidation và sandbox khi bật | Pipeline và test tương ứng, xác định phần cưỡng chế bởi OS |
| 2.3.7 và 3.2.6 | MERGE | Ch.4 · MCP | Dùng nguồn user config, lifecycle auth, công cụ/kết nối/tài nguyên, trạng thái lỗi | Ma trận code/test và trạng thái nghiệm thu |
| 2.3.7 và 3.2.8 | MERGE | Ch.4 · Tác nhân phụ | Tách MCP khỏi tác nhân phụ, giữ bất biến giới hạn slot và giải phóng một lần, mô tả phạm vi quyền | Scheduler/manager và regression hủy, giới hạn và kết quả |
| 2.3.8 và 3.2.1 | REWRITE | Ch.4 · TUI và IPC | Loại InkApp khỏi luồng hiện hành. Dùng sơ đồ tiến trình và ảnh một trace synthetic nếu cần | Entry point chạy được, ảnh UI có revision, không có dữ liệu cục bộ |
| 3.1 và Bảng 3.1 | REWRITE | Ch.4 · Môi trường, Ch.5 · Tái lập | Tách stack/lockfile của sản phẩm khỏi cấu hình host, model, tập nhiệm vụ và chế độ quyền của thí nghiệm | Manifest, lockfile và manifest từng lần chạy |
| Hình 3.2, 3.4, 3.6, 3.8, 3.10–3.14 giữ chỗ | REMOVE | Ch.4 hoặc phụ lục nếu cần | Bỏ ảnh/caption chờ. Chỉ thêm hình giải thích hoặc trace thật có thể tái lập. | Một hình được đọc khi in A4, revision và điều kiện chạy được ghi rõ |
| 3.3.1 và 3.3.2 | ADD | Ch.4 · Kiểm thử hệ thống | Điền kịch bản, bất biến, oracle, điều kiện chạy và kết quả đã có. Danh mục test riêng với lần chạy | Có log/commit và trạng thái test phân biệt fixture với live |
| 3.4.1, 3.4.2 và 3.4.3 | ADD | Ch.5 · Thực nghiệm và thảo luận | Thay các heading trống bằng RQ, đối chứng, số đo, trường hợp lỗi, đe dọa tính hợp lệ và kết quả sau chạy | Kịch bản độc lập, dữ liệu thô và phép phân tích tái lập |
| Kết luận, hạn chế và hướng phát triển | ADD | Kết luận | Trả lời từng RQ bằng phần kết quả đã duyệt, gắn giới hạn và hướng tiếp theo với lỗi quan sát được | Mọi kết luận truy được về Ch.5 hoặc kết quả nghiệm thu |
| Tài liệu tham khảo ASP.NET và đoạn hướng dẫn mẫu | REMOVE | Tài liệu tham khảo | Thay bằng bài báo, chuẩn, tài liệu chính thức và source revision được dùng trong lập luận | Toàn bộ trích dẫn được xác minh và có mục tham khảo tương ứng |
| Phụ lục hiện chưa có | ADD | Phần cuối | Tập kịch bản, schema/contract chọn lọc, hướng dẫn tái lập, kiểm thử và dữ liệu đã làm sạch | Một người khác chạy lại từ commit, manifest và fixture |

Vị trí đoạn, mức độ nghiêm trọng và kiểm kê cụ thể cho từng ảnh/đoạn code nằm trong kiểm toán Word. [Kiểm toán Word](01-current-report-audit.md) · [Kế hoạch hình và bảng](09-figures-and-tables-plan.md) · [Tham khảo](13-references.md)

## Truy vết 13 yêu cầu chức năng trong Bảng 2.1

Mã dưới đây đề xuất cho bản mới. Điều kiện ở đây dùng để thiết kế nghiệm thu, kết quả chỉ được ghi sau khi có lần chạy phù hợp.

| Dòng cũ | Mã mới | Yêu cầu giữ lại | Điều kiện nghiệm thu đề xuất |
|---|---|---|---|
| 1 | FR-01 | Tiếp nhận yêu cầu lập trình | Prompt tạo đúng lượt. Yêu cầu không hợp lệ bị báo lỗi |
| 2 | FR-02 | Điều phối tác nhân AI | Chuỗi model–tool–model dùng kết quả đã chuẩn hóa và có đường dừng hoặc hủy |
| 3 | FR-03 | Quản lý workspace | Xác định workspace và đọc đúng chỉ dẫn dự án trong phạm vi cho phép |
| 4 | FR-04 | Đọc và tìm mã | Nội dung/vị trí trả về khớp fixture, lỗi đọc được phân loại |
| 5 | FR-05 | Tạo và sửa mã | Diff và biên nhận phản ánh thay đổi thực, tệp ngoài phạm vi bị xử lý theo chính sách |
| 6 | FR-06 | Chạy lệnh và kiểm thử | Thu được kết quả thực thi gồm exit, timeout hoặc hủy theo trường hợp |
| 7 | FR-07 | Quản lý mô hình | Chọn mô hình hợp lệ theo account/catalog và phản ánh lỗi xác thực |
| 8 | FR-08 | Quản lý phiên | Khôi phục lịch sử và trạng thái bền từ phiên mẫu, không lặp side effect không chắc chắn |
| 9 | FR-09 | Quản lý ngữ cảnh | Theo dõi budget và giữ khả năng truy xuất bằng chứng trong tình huống nén phù hợp |
| 10 | FR-10 | Công cụ MCP | Nạp nguồn cấu hình phù hợp, khám phá và gọi tool qua kiểm soát quyền |
| 11 | FR-11 | Kiểm soát quyền thực thi | Phản ánh allow/ask/deny và xử lý lại khi điều kiện quyền thay đổi |
| 12 | FR-12 | Theo dõi tiến trình | Sự kiện, thành công/lỗi và trạng thái cuối xuất hiện với ngữ nghĩa nhất quán |
| 13 | FR-13 | CLI/TUI | Hoàn thành kịch bản terminal bằng entry point hiện hành |
| Mới | FR-14 dự kiến | Kiểm chứng hoàn thành theo bằng chứng | Khi thích hợp, bằng chứng hợp lệ cho phép chuyển trạng thái. Thiếu hoặc thất bại có đường xử lý và trạng thái kết thúc phân biệt |

## Phương án dự phòng ba chương

Nếu khoa yêu cầu ba chương, chuyển Ch.1 của B sang Chương 1, kết hợp Ch.2 và phần thiết kế trọng tâm của Ch.3 vào Chương 2. Chương 3 chứa phần hiện thực kiểm chứng, hiện thực nền tảng, kiểm thử và **một mục đánh giá thực nghiệm riêng** với RQ, protocol, kết quả và đe dọa tính hợp lệ. Phụ lục chịu phần chi tiết tái lập để giảm độ dài thân bài. Tiêu chí bằng chứng giữ theo từng cơ chế và kết quả dù cách đánh số thay đổi. [Các phương án](07-thesis-structure-options.md)

## Trình tự áp dụng sau phê duyệt

1. Xác nhận quy cách Trường Đại học Vinh và lựa chọn A hoặc B. Tạo bản DOCX riêng từ mẫu khi tác giả phê duyệt đề cương.
2. Chuyển nội dung KEEP và tạo khung cho các đích còn lại. Tạo mã yêu cầu, caption và trường Word, cập nhật sau khi nội dung ổn định.
3. Thay mô tả và hình lệch snapshot bằng nội dung truy được tới mã hoặc tài liệu công khai. Giữ ghi chú thiết kế đề xuất ở đúng mức bằng chứng.
4. Điền kiểm thử, thực nghiệm và kết luận theo lần chạy đã xác minh, sau đó kiểm tra tính nhất quán giữa RQ, bảng, hình, trích dẫn và phân trang.
