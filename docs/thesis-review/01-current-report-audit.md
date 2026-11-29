# Kiểm toán bản báo cáo Word hiện tại

## Tệp khảo sát và cách đọc

Ngày khảo sát 29/11/2026. Khi tìm cả tệp ẩn và tệp Git bỏ qua trong `docs/`, chỉ tìm được một gói Word dùng cho đồ án là `NguyenXuanHuynh.dotx`. Tệp chưa được Git theo dõi và có nội dung báo cáo thực tế. SHA-256 khi đọc là `6742b92491987fe0c2025be7508e586fc401ac0a05e757f936f13749f201f7d1`. Không có bản DOC, DOCX hoặc PDF khác trong phạm vi này. Bản Word khảo sát

Đọc trực tiếp gói OOXML và toàn bộ phần nội dung trong `word/document.xml`, gồm nội dung bảng, mã hiển thị, heading, trường mục lục và caption. Kiểm tra `word/styles.xml`, các thành phần header/footer, ghi chú và đối chiếu các quan hệ ảnh với 15 tệp PNG trong `word/media/`. Chỉ số **P** bên dưới là thứ tự 1-based của phần tử `w:p` trong `word/document.xml`, tính cả đoạn trong bảng và đoạn trống. Tài liệu có 1.069 phần tử này. Số trang lưu trong metadata hoặc trường mục lục chỉ phản ánh lần lưu trước. Phân trang và kết quả cập nhật trường trong Microsoft Word chưa được nghiệm thu. Bản Word khảo sát

## Nhận diện và trình bày

- Bìa ghi **Trường Đại học Vinh**, **Trường Kỹ thuật và Công nghệ**, **Khoa Công nghệ thông tin**. Loại tài liệu ghi **Báo cáo học phần Thực tập và Đồ án tốt nghiệp**. Tên đề tài trên bản hiện tại là **Thiết kế và xây dựng nền tảng tác nhân trí tuệ nhân tạo hỗ trợ phát triển phần mềm**. Bìa có logo, thông tin giảng viên hướng dẫn và sinh viên, địa danh Nghệ An và mốc tháng 12/2026. Cần đối chiếu tên đề tài với quyết định giao đề tài trước khi nộp. Bìa, P1–P36
- Thiết lập quan sát được gồm khổ A4, lề trái khoảng 3 cm, phải 2 cm, trên và dưới 2,5 cm, viền trang đầu và trang đầu khác phần còn lại. `NormalWeb` khai báo Times New Roman 12 pt, `Normal` dùng Calibri 10,5 pt cho ký tự Latin theo style XML, các style heading dùng cỡ 14 pt và font theme. Định dạng trực tiếp có thể ghi đè style. Quy cách chính thức của Trường Đại học Vinh, số chương bắt buộc và danh sách trang đầu cần xác nhận với khoa. Thiết lập trong bản Word
- Bản hiện tại có ba chương thân bài, tiếp theo là kết luận và tài liệu tham khảo. Phần đầu có mục lục, danh sách bảng, danh sách hình, lời cảm ơn và bảng thuật ngữ. Qua các phần OOXML đã đọc, chưa thấy trang phụ bìa, lời cam đoan, tóm tắt tiếng Việt, abstract hoặc từ khóa. Các vùng P1–P134 và P1058–P1069

## Bảng kiểm toán

Mức **Rất cao** áp dụng khi lỗi có thể làm sai luận điểm, bằng chứng, hoặc kết quả bảo vệ. **Cao** áp dụng khi nội dung thiếu căn cứ, sai phiên bản hoặc thiếu tiêu chí nghiệm thu. **Vừa** áp dụng cho lỗi cấu trúc, trình bày hoặc phạm vi, và **Thấp** cho phần có thể giữ với rà soát hành chính. P chỉ vị trí trong bản Word. Đích theo tên chủ đề của phương án B, đối chiếu số mục sau khi duyệt đề cương. Bản Word khảo sát · [Ma trận di trú](14-report-migration-matrix.md)

| Mục hiện tại | Nội dung | Vấn đề | Bằng chứng | Mức độ | Hướng xử lý | Vị trí mới |
|---|---|---|---|---|---|---|
| Bìa | Nhận diện trường, đề tài, hướng dẫn, sinh viên | Cần kiểm tra bản phê duyệt và quy cách khoa | P1–P36 | Thấp | KEEP bìa nhận diện, rà soát thông tin | Phần đầu |
| Trang đầu chưa có | Phụ bìa, cam đoan, tóm tắt, abstract và từ khóa | Mẫu hiện tại chưa cho biết trường yêu cầu những phần nào | P1–P134 | Cao | ADD theo quy định, soạn tóm tắt sau kết quả | Phần đầu |
| Mục lục và danh mục | Mục lục tự động tối đa hai cấp, danh sách hình và bảng theo style | 1.8 lặp trong mục lục lưu sẵn, lỗi `No table of contents entries found.`, Heading cấp chương không đồng nhất | P37–P95, P135, P216, P423 | Cao | REWRITE style, caption và trường Word, cập nhật sau khi dàn trang | Phần đầu |
| Lời cảm ơn | Sáu đoạn cảm ơn và mở bối cảnh cá nhân | Một số câu mang giọng khẳng định đồ án đã hoàn tất | P98–P104 | Thấp | KEEP, rà soát theo tiến độ trước khi nộp | Phần đầu |
| Bảng thuật ngữ | 12 mục, gồm AI, GenAI, LLM, AppSpec, JSONB, ORM, CRUD, Prisma, Next.js | Còn thuật ngữ từ đề tài xây dựng ứng dụng quản trị, thiếu thuật ngữ dùng trong nghiên cứu | P106–P132 | Cao | REWRITE theo thuật ngữ thực sự xuất hiện | Phần đầu |
| 1.1 và 1.2 | Nhu cầu hiểu, sửa, kiểm thử mã nguồn bằng tác nhân hỗ trợ | Nhiều câu lặp về thao tác thủ công và giới hạn mô hình hỏi đáp, thiếu nguồn | P137–P146 | Vừa | MERGE thành động lực dựa trên tài liệu và tình huống dự án | Ch.1 · Bối cảnh |
| 1.3.1 và 1.3.2 | Mục tiêu tổng quát và danh sách mục tiêu xây dựng hệ thống | Mục đích nghiên cứu chưa có phép đo, điều phối và tích hợp được nêu như mục tiêu ngang hàng | P147–P159 | Cao | REWRITE tách mục tiêu nền tảng, câu hỏi nghiên cứu và tiêu chí đánh giá | Ch.1 · Mục tiêu và câu hỏi |
| 1.4.1 và 1.4.2 | Đối tượng, phạm vi terminal và ranh giới với việc huấn luyện mô hình | Cần khóa đối tượng là tác vụ trên repository, phạm vi môi trường và baseline | P160–P167 | Vừa | KEEP phạm vi tổng quát, thêm điều kiện và giả định đánh giá | Ch.1 · Phạm vi |
| 1.4.3 | Bài toán hỗ trợ lập trình qua nhiều bước | Còn là danh sách chức năng, thiếu đầu vào, đầu ra, oracle và trường hợp không đủ bằng chứng | P168–P176 | Rất cao | REWRITE phát biểu bài toán hoàn thành tác vụ và phạm vi kiểm chứng | Ch.1 · Bài toán |
| 1.5 | Khảo sát, phân tích, thiết kế, triển khai, kiểm thử và đánh giá | Chưa nêu baseline, câu hỏi, dữ liệu và phương pháp đối chứng | P177–P185 | Cao | REWRITE phương pháp ở Ch.1, MOVE thiết kế chi tiết sang Ch.5 | Ch.1 và Ch.5 |
| 1.6.1 và 1.6.2 | Ý nghĩa khoa học và thực tiễn | Lập luận chung, không có đường dẫn rõ từ cơ chế đến hiệu quả quan sát | P186–P190 | Cao | MERGE với đóng góp, tách cơ chế đã có khỏi giả thuyết | Ch.1 · Đóng góp |
| 1.7.1–1.7.3 | Codex, Claude Code và OpenCode, mỗi hệ thống một ảnh minh họa | Ảnh giao diện chỉ chứng minh biểu hiện một phiên, không định danh bản CLI hoặc chứng minh cơ chế, thiếu nghiên cứu học thuật | P191–P207, ảnh 2–4 | Cao | REWRITE so sánh theo cơ chế, nguồn công khai và giới hạn chứng cứ | Ch.1 · Công trình liên quan |
| 1.8 | Tóm tắt ba chương | Còn nói về ứng dụng quản trị, JSONB, AppSpec và giao diện động, dự báo kết quả kiểm thử hiện chưa có | P208–P213 | Rất cao | REWRITE khi đề cương đã duyệt, REMOVE đoạn thuộc đề tài khác | Ch.1 · Bố cục |
| 2.1.1–2.1.3 | Định nghĩa tác nhân, GenAI/LLM, kỹ thuật tool-use và vòng lặp | Thiếu trích dẫn và đường dẫn từ khái niệm đến ràng buộc hệ thống, trùng luồng tại 2.3.2 | P218–P234 | Vừa | MERGE phần cơ sở cần thiết, chuyển chi tiết triển khai theo phân hệ | Ch.1 · Cơ sở và Ch.2 · Kiến trúc |
| 2.2.1 | Lập trình viên, nhà cung cấp mô hình, máy chủ MCP | Cần phạm vi tin cậy theo luồng dữ liệu và vai trò bên phê duyệt | P237–P243, Hình 2.2 | Vừa | KEEP tác nhân chính và tích hợp, chỉnh ca sử dụng theo phạm vi | Ch.2 · Ngữ cảnh hệ thống |
| 2.2.2 | 13 yêu cầu chức năng, từ yêu cầu tự nhiên đến TUI | Chưa có mã truy vết, trường hợp biên, tiêu chí đạt hoặc test | P244–P287, Bảng 2.1 | Cao | REWRITE thành FR-01–FR-13 và thêm yêu cầu truy vết kiểm chứng nếu chọn | Ch.2 · Yêu cầu và Ch.4 · Nghiệm thu |
| 2.2.3 | Chính xác, an toàn, bảo toàn mã, ổn định, hiệu năng, mở rộng và khả dụng | Định tính, chưa có kịch bản/điều kiện đo, style `NormalWeb` khiến không tham gia outline chuẩn | P288–P297 | Cao | REWRITE tiêu chí đo, tách bất biến với mục tiêu hiệu năng | Ch.2 · Thuộc tính chất lượng |
| 2.3.1 | Kiến trúc năm nhóm thành phần | Vẽ CLI/TUI chung, mô tả React Ink đã cũ, thiếu composition root, quyền sở hữu runtime và IPC | P300–P309, Hình 2.3 | Rất cao | REWRITE thành sơ đồ tiến trình, package boundary, ports và event contract | Ch.2 · Kiến trúc |
| 2.3.2 | Mười bước xử lý yêu cầu, mô tả lặp, quyền, thất bại và dừng | Tên mục giới hạn vào “tạo ứng dụng”, giai đoạn cuối gắn hết tool call với kết thúc mà chưa nêu kiểm chứng hoàn thành | P311–P325, Hình 2.4 | Rất cao | REWRITE sequence theo luồng thật, dẫn sang state machine kiểm chứng | Ch.2 · Agent loop và Ch.3 · Vòng đời kiểm chứng |
| 2.3.3 | SQLite, file bộ nhớ, hội thoại, journal, checkpoint và audit | DDL và sơ đồ phải khớp migration, mô tả “khôi phục” chưa phân định replay hội thoại và side effect | P326–P335, Hình 2.5 | Cao | MERGE với 3.2.9, dùng ERD phạm vi hẹp và trạng thái lỗi | Ch.2 · Sở hữu dữ liệu và Ch.4 · Khôi phục |
| 2.3.4 | Hướng dẫn workspace, lịch sử, bộ nhớ, compaction | Bỏ qua vòng đời evidence, tiêu chí loại lặp và đường lấy lại bằng chứng | P336–P346, Hình 2.6 | Rất cao | MERGE với 3.2.7, bổ sung cơ chế và giới hạn ADR 0063/0083 từ code/test | Ch.3 · Bằng chứng và Ch.4 · Ngữ cảnh |
| 2.3.5 | Model Router, adapter, auth, streaming | Caption Hình 2.7 sao từ Hình 2.6, danh sách tích hợp chưa tách khả năng adapter, auth và nghiệm thu live | P347–P357, Hình 2.7 | Cao | MERGE với 3.2.2 và sửa caption, dùng bảng giao thức theo provider | Ch.2 · Ranh giới LLM và Ch.4 · Provider |
| 2.3.6 | Dispatcher, đánh giá quyền, xác nhận, kiểm tra lại, sandbox và audit | Quy trình chưa làm rõ kiểm tra ứng dụng và cưỡng chế OS, ranh giới hành vi theo chế độ và cấu hình | P358–P369, Hình 2.8 | Cao | MERGE với 3.2.4/3.2.5, đối chiếu luồng phòng vệ và kiểm thử | Ch.2 · Ranh giới tin cậy và Ch.4 · Tools và quyền |
| 2.3.7 | MCP stdio/HTTP, tool dispatcher, Subagent Manager và Scheduler | Gộp hai vòng đời độc lập, còn mỏng về discovery theo nhu cầu, quyền nguồn cấu hình, kết thúc nhiệm vụ | P370–P380, Hình 2.9 | Cao | MOVE chi tiết sang hiện thực, MERGE với 3.2.6 và 3.2.8 | Ch.4 · MCP và tác nhân phụ |
| 2.3.8 | Mockup tương tác, transcript, diff viewer, composer, trạng thái | Hình có 12 số đánh dấu, bảng giải thích chỉ có 11 mục và gọi là Bảng 2.1 đã dùng, UI chưa có phép thử theo bản hiện hành | P381–P421, Hình 2.10 | Cao | REWRITE theo ảnh synthetic ở bản chốt và kiến trúc IPC, bỏ ảnh có dữ liệu cục bộ | Ch.4 · TUI |
| 3.1 | Monorepo, Bun, TypeScript, SQLite và bảng phiên bản | React/Ink đã cũ, mô tả “tích hợp sandbox” cần điều kiện bật, phiên bản bảng phải theo snapshot nghiệm thu | P425–P475, Bảng 3.1 | Cao | REWRITE pin manifest, lockfile, OS và cấu hình nghiệm thu | Ch.4 · Môi trường và Ch.5 · Tái lập |
| 3.2.1 | CLI/TUI, `InkApp`, gốc provider và vùng nhập | Dẫn đường dẫn đã lỗi thời và ảnh giữ chỗ, chưa có split process, IPC và rendering thực tế | P478–P508, ảnh 15 | Rất cao | REWRITE theo entry point Solid/OpenTUI và hình trace đã lọc dữ liệu | Ch.4 · TUI |
| 3.2.2 | `ModelRouter.select()` kiểm tra account/catalog rồi lưu lựa chọn | Trích đoạn chưa chứng minh streaming, auth hoặc hỗ trợ mô hình thực tế, ảnh giữ chỗ | P509–P563, mã tại 3.2.2 | Cao | MERGE với 2.3.5, giữ ví dụ ngắn có revision | Ch.4 · Provider |
| 3.2.3 | `TurnRun.loop()` gồm khởi tạo, steering, sampling, retry và complete | Chưa có điều kiện chuyển corrective continuation, bằng chứng và dừng, hình giữ chỗ | P564–P625, mã tại 3.2.3 | Rất cao | REWRITE state machine và ranh giới quyết định bên runtime | Ch.2 · Agent loop và Ch.3 · Kiểm chứng |
| 3.2.4 | `ToolDispatcher` đăng ký handler, định tuyến và giao orchestrator | Trích đoạn dài nhưng chưa đi vào receipt, lifecycle lỗi/hủy và quan hệ với kiểm chứng | P626–P673, mã tại 3.2.4 | Cao | MERGE với 2.3.6, giải thích bằng sequence và một trace mẫu | Ch.3 · Receipt và Ch.4 · Tools |
| 3.2.5 | `evaluateRead()`, allow/ask/deny, ứng dụng sandbox | Đoạn mã hàm đọc chỉ minh họa một guard, chưa đủ làm chứng cứ cho toàn pipeline hoặc OS | P674–P737, mã tại 3.2.5 | Rất cao | MERGE với 2.3.6, kiểm tra chính sách cấu hình, phạm vi và test phòng vệ | Ch.4 · Phân quyền và sandbox |
| 3.2.6 | `McpHub` kết nối và gọi tool | Ví dụ chỉ mô tả luồng cơ bản, ảnh giữ chỗ, thiếu lifecycle auth/quản lý và tài nguyên | P738–P825, Đoạn mã 3.6 | Cao | MERGE với 2.3.7, tách bằng chứng MCP theo cơ chế | Ch.4 · MCP |
| 3.2.7 | `ProjectContextLoader`, ngân sách đọc chỉ dẫn, `FileMemories` | Dung lượng loader khác ngân sách ngữ cảnh mô hình, ảnh giữ chỗ, thiếu bằng chứng xem lại sau compaction | P826–P880, Đoạn mã 3.7 | Cao | MERGE với 2.3.4, làm rõ đơn vị và ranh giới bằng chứng | Ch.3 · Bằng chứng và Ch.4 · Ngữ cảnh |
| 3.2.8 | `SubagentScheduler.tryReserveSlot()`, release idempotent | Đoạn mã chỉ thể hiện quản lý slot, chưa đủ chứng minh các nhiệm vụ phối hợp đúng/rẻ hơn, ảnh giữ chỗ | P881–P958, Đoạn mã 3.8 | Cao | MERGE với 2.3.7, dùng sequence giao việc–nhận kết quả–hủy | Ch.4 · Tác nhân phụ |
| 3.2.9 | DDL phiên, lượt, event, checkpoint và hình resume dự kiến | DDL chỉ là ảnh chụp phần khởi tạo, thiếu migration/ranh giới consistency và bằng chứng sự cố | P959–P1041, Đoạn mã 3.9 | Cao | MERGE với 2.3.3, chuyển trích DDL dài sang phụ lục sau đối chiếu | Ch.4 · Lưu trữ và khôi phục |
| 3.3.1 và 3.3.2 | Hai heading kiểm thử | Chưa có kịch bản, kết quả, trạng thái host hay môi trường chạy | P1043–P1048 | Rất cao | ADD ma trận yêu cầu–test, bằng chứng nghiệm thu theo mức | Ch.4 · Kiểm thử hệ thống |
| 3.4.1–3.4.3 | Ba heading kết quả, ưu điểm, hạn chế | Chưa có đo lường hay phân tích thất bại | P1049–P1057 | Rất cao | ADD thiết kế thực nghiệm, điền kết quả sau khi chạy | Ch.5 · Đánh giá |
| Kết luận và hướng phát triển | Ba heading kết quả, hạn chế, triển vọng | Chưa có nội dung để trả lời câu hỏi nghiên cứu | P1058–P1062 | Rất cao | ADD kết luận sau nghiệm thu | Kết luận |
| Tài liệu tham khảo | Ba ví dụ ASP.NET Core và hai dòng hướng dẫn mẫu | Các ví dụ không phục vụ luận điểm về coding agent | P1063–P1068 | Cao | REMOVE ví dụ, ADD công trình và tài liệu đã xác minh có trích trong bài | Tài liệu tham khảo |
| Phụ lục | Chưa có | Thiếu tập lệnh tái lập, cấu hình và kết quả chi tiết | P1069 và hết gói | Cao | ADD phụ lục bằng chứng đã khử dữ liệu nhạy cảm và quy trình tái lập | Phần cuối |

## Kiểm kê bảng, hình và mã minh họa

Có **10 bảng vật lý**. Năm bảng dùng cho thông tin bìa (4 hàng), thuật ngữ (13 hàng), yêu cầu chức năng (14 hàng), thành phần UI (12 hàng) và môi trường phát triển (11 hàng). Năm bảng còn lại là các ô định dạng mã trong các tiểu mục 3.2.1–3.2.5, chưa có caption “Đoạn mã” như các đoạn sau. Bốn đoạn mã 3.6–3.9 nằm trong các đoạn văn thường. Số thứ tự bảng hiện tại không thể tái sử dụng nguyên trạng vì các bảng nội dung và chỗ tham chiếu dùng style/caption khác nhau. Các bảng và đoạn mã trong tệp Word

| Media trong Word | Nội dung quan sát | Quyết định |
|---|---|---|
| `image1.png` | Logo Trường Đại học Vinh trên bìa | KEEP theo mẫu được khoa chấp thuận |
| `image2.png`–`image4.png`, Hình 1.1–1.3 | Ảnh giao diện Codex, Claude và OpenCode | REMOVE khỏi lập luận so sánh kỹ thuật, chỉ lưu nếu thực sự cần minh họa giao diện kèm nguồn, phiên bản và phạm vi |
| `image5.png`, Hình 2.1 | Hình khái niệm về tác nhân, vòng lặp, mô hình, công cụ và kết quả. Gói có bản nhúng, đồng thời trường `INCLUDEPICTURE` trỏ URL dạng blob | MERGE với sơ đồ vòng lặp, dùng nguồn hình tự chứa và nguồn trích dẫn |
| `image6.png`, Hình 2.2 | Use case với lập trình viên, provider và MCP | KEEP các tác nhân và vẽ lại nếu đưa vào bản in |
| `image7.png`, Hình 2.3 | Kiến trúc tổng thể năm nhóm thành phần | REWRITE để thể hiện CLI, TUI, backend, IPC và ownership |
| `image8.png`, Hình 2.4 | Sequence nhiều cột cho vòng lặp | REWRITE thành luồng tiêu biểu có nhánh lỗi và điểm kiểm chứng |
| `image9.png`, Hình 2.5 | ERD quản lý phiên và công cụ | REWRITE từ khóa và quan hệ sau migration, tách phần chi tiết sang phụ lục |
| `image10.png`, Hình 2.6 | Tải ngữ cảnh, rút gọn, gọi LLM, lưu và lặp | REWRITE tách pipeline biên dịch ngữ cảnh và vòng đời evidence |
| `image11.png`, Hình 2.7 | Chuỗi tích hợp model adapter, caption hiện nay mô tả nhầm quản lý ngữ cảnh | REWRITE caption và đối chiếu adapter thực tế |
| `image12.png`, Hình 2.8 | Định tuyến công cụ, giám sát quyền, phê duyệt, thực thi và audit | REWRITE ranh giới kiểm tra ứng dụng/OS và nhánh lỗi |
| `image13.png`, Hình 2.9 | Hai nhánh MCP và tác nhân phụ | MOVE sang Ch.4 và tách hai nhánh nếu từng vòng đời cần minh họa |
| `image14.png`, Hình 2.10 | Phác thảo UI có 12 nhãn. Trong ảnh có chi tiết phiên chạy, đường dẫn cục bộ và hội thoại | REWRITE với fixture và ảnh đã kiểm tra dữ liệu trước khi sử dụng, đồng bộ số nhãn |
| `image15.png`, nhãn Hình 3.2 trong ảnh | Hình giữ chỗ ghi cần ảnh chụp thực tế | REMOVE placeholder, chỉ chèn ảnh sau nghiệm thu |
| Hình 3.4, 3.6, 3.8, 3.10–3.14 | Tám caption chờ ảnh cho model, agent loop, tool, quyền, MCP, context, subagent và resume | REMOVE chỗ giữ sẵn, ADD có chọn lọc một trace tái lập và hình có chức năng giải thích |

| Đoạn mã cũ | Chủ đề đã đọc | Xử lý |
|---|---|---|
| Mã tại 3.2.1 | `InkApp`, nhiều provider React/Ink | REMOVE khỏi luồng hiện hành |
| Mã tại 3.2.2 | `ModelRouter.select()`, account/catalog và mutation store | Dùng trích đoạn ngắn theo revision nếu nó giúp giải thích điều kiện chọn model |
| Mã tại 3.2.3 | `TurnRun.loop()`, begin/steering/sample/retry/complete | Dùng pseudocode và state machine Ch.3, giữ liên kết tới symbol |
| Mã tại 3.2.4 | `ToolDispatcher`, registry, router và orchestrator | Dùng sequence cho trách nhiệm, input, outcome và receipt |
| Mã tại 3.2.5 | `evaluateRead()`, chính sách đọc nội bộ | Chỉ minh họa một phần chính sách ở tầng ứng dụng, dẫn tiếp quy trình vây quanh |
| 3.6 | `McpHub.tools/connect/call` | Giữ ý tưởng vòng đời, bổ sung auth, discovery và tài nguyên bằng các nguồn riêng |
| 3.7 | `ProjectContextLoader`, ngân sách byte và phạm vi tra cứu | Tách rõ với số token request và phép đo compaction |
| 3.8 | `SubagentScheduler.tryReserveSlot()` và release | Giữ bất biến giải phóng slot một lần, đặt phần code dài ở phụ lục nếu cần |
| 3.9 | DDL khởi tạo settings, conversations, messages, receipts, lượt, event, checkpoint | Dùng schema sau migration và ví dụ recovery, kèm bản DDL ngắn nếu cần |

## Đối chiếu với mã nguồn và các thiếu hụt trọng yếu

1. Tuyên bố React/Ink ở 2.3.1, Bảng 3.1 và 3.2.1 lệch luồng chạy chính tại snapshot. `runTuiWithBackendProcess` khởi tạo backend qua `spawnBackendProcess`, sau đó nạp Solid ở tiến trình TUI. Manifest TUI khai báo SolidJS và OpenTUI. Các ảnh và mô tả giao diện phải gắn với cấu hình mới và điều kiện tái lập. [Điểm vào CLI](https://github.com/nguyenhuynhdt37/cosmew/blob/55365104578ac34b2878fba86915fe6ac1a85a08/apps/cli/src/index.ts) · [Tiến trình giao diện](https://github.com/nguyenhuynhdt37/cosmew/blob/55365104578ac34b2878fba86915fe6ac1a85a08/apps/cli/src/interactive-entry.ts) · [Manifest TUI](https://github.com/nguyenhuynhdt37/cosmew/blob/55365104578ac34b2878fba86915fe6ac1a85a08/apps/tui/package.json)
2. Các symbol về model, agent loop, dispatcher, quyền đọc, McpHub, nạp chỉ dẫn và lập lịch vẫn có đầu mối mã. Các đoạn trích bản hiện tại cần kiểm chứng lại từng dòng, phạm vi thay đổi và hành vi ở snapshot chốt. Ví dụ, đoạn `evaluateRead()` cho thấy đánh giá chính sách đọc ở tầng ứng dụng. Bằng chứng sandbox phải lấy ở tầng runner và nghiệm thu OS tương ứng. [Ma trận bằng chứng](03-source-evidence-matrix.md) · [Chính sách đọc](https://github.com/nguyenhuynhdt37/cosmew/blob/55365104578ac34b2878fba86915fe6ac1a85a08/packages/security/src/tool-policy.ts)
3. Bản DDL trích tại 3.2.9 chỉ minh họa một phần khởi tạo. Ví dụ định danh workspace của `conversations` được thêm ở migration sau. ERD cần xuất phát từ schema sau migration và chỉ rõ quan hệ nào do DB, quan hệ nào do mã bảo toàn. [Migration persistence](https://github.com/nguyenhuynhdt37/cosmew/blob/55365104578ac34b2878fba86915fe6ac1a85a08/packages/persistence/src/database.ts)
4. Nội dung “kiểm tra kết quả” xuất hiện nhiều ở 1.4.3, 2.3.2 và 3.2.3 nhưng chưa có phân biệt kết thúc luồng model, nhận được biên nhận công cụ, thỏa điều kiện vận hành và đáp ứng ngữ nghĩa yêu cầu. Đây là điểm đứt chính của luồng bài toán → thiết kế → hiện thực → đánh giá. Cần mô hình hóa bằng chứng và dùng oracle độc lập tại Ch.5. [ADR kiểm chứng](https://github.com/nguyenhuynhdt37/cosmew/blob/55365104578ac34b2878fba86915fe6ac1a85a08/docs/adr/0087-task-aware-verification.md) · [Thiết kế thực nghiệm](10-experimental-design.md)
5. Các phần nói nhiều lần về phối hợp model–tool, kết nối model, công cụ/quyền, SQLite và nạp ngữ cảnh. Mỗi cơ chế nên có một mô tả kiến trúc ngắn tại nơi định nghĩa ranh giới, một diễn giải hiện thực tại nơi trình bày invariant và các liên kết tới test. Số đo, giới hạn và trường hợp lỗi nằm trong phần đánh giá với điều kiện chạy cụ thể. [Kiến trúc đề xuất](08-thesis-master-outline.md)

## Mức độ sẵn sàng

Bìa, phạm vi tổng quát, danh sách tác nhân và nhóm yêu cầu chức năng có giá trị làm đầu vào. Cần xử lý trước các nội dung lạc đề và lệch snapshot, sau đó xây truy vết cho yêu cầu, cơ chế, test và câu hỏi nghiên cứu. Bản hiện tại thiếu nội dung ở phần kiểm thử, đánh giá và kết luận. Các phần này cần kết quả xác minh thực tế để hoàn thiện. [Lộ trình hoàn thiện](12-completion-roadmap.md)

Tại thời điểm khảo sát, kiểm toán giới hạn trong gói Word đã cung cấp và đối chiếu read-only với đường chạy/symbol trong checkout. Không có văn bản chính thức của Trường Đại học Vinh trong gói đang xét. Quy định về số chương, mục đầu, đánh số trang và mẫu nộp còn chờ xác nhận. Không thay đổi tệp Word trong đợt khảo sát.
