# Thiết kế thực nghiệm

Đăng ký trước câu hỏi, tiêu chí loại, chỉ số chính và chênh lệch có ý nghĩa thực tiễn sau pilot. Đóng băng baseline, task manifest, target snapshot, prompts, phiên bản model và oracle. Kết quả kiểm thử hợp đồng hiện nay là bằng chứng về ca đã chạy. Các ô kết quả của thiết kế này còn chờ dữ liệu nghiên cứu. [Kiểm toán mã và kiểm thử](02-repository-audit.md)

| RQ | Giả thuyết kiểm chứng | Thiết kế và tiêu chí |
|---|---|---|
| RQ1 · Nghĩa vụ định kiểu có giảm báo hoàn thành sai? | H1: C2 giảm tỷ lệ báo sai trên các ca ground truth chưa hoàn thành so với C1. Đo song song tỷ lệ giữ lại tác vụ thực sự đúng | Replay cùng trace để cô lập quyết định. Live để phát hiện tác động lên hành vi và success. Phân tầng theo có/không chạy phép kiểm, artifact nhiều tệp, sai danh tính, kết quả lỗi và check cũ |
| RQ2 · Khử lặp theo khả năng quan sát có giữ bằng chứng khi giảm input? | H2: A2 ít lần đánh dấu unchanged khi bằng chứng đã vắng mặt hơn A1. Trên nhóm reread và evidence còn thấy, A2 giảm token so với A0 | Replay riêng text/media, clip/compact và archive còn/hết hạn. So sánh outgoing payload đã chuẩn hóa và trace retrieval |
| RQ3 · Nghĩa vụ còn mở có được giữ qua restart? | H3: R1 giảm phân loại sai và giữ được trạng thái cần thiết hơn R0 trong các điểm dừng đã quy định | Snapshot và dừng quá trình trong fixture. Oracle so trạng thái tiến trình độc lập, checkpoint tái tạo và side effect |

## Đối chứng

- **C0** dùng Cosmew cùng adapter, tool, prompt và policy, bỏ chặn dừng theo nghĩa vụ trong cấu hình nghiên cứu. Vẫn thu receipt và trace cho evaluator. **C1** snapshot hiện hành theo ADR 0087. **C2** dùng nghĩa vụ định kiểu và invalidation. Trong replay, phát lại cùng sự kiện và so sánh tại cùng điểm dừng. Trong live, ghi nhận tác động của corrective continuation lên chuỗi tool call.
- **A0** gửi lại đầy đủ khi reread, **A1** khử lặp theo digest, **A2** đối chiếu bằng chứng đang thấy sau xử lý ngữ cảnh. Tách mất archive khỏi mất dữ liệu trong prompt. Cô lập retrieval bằng cặp có/không thử truy xuất trong fixture. **R0** replay checkpoint hội thoại với obligation projection tắt ở evaluator, **R1** khôi phục cả nghĩa vụ. Tổ chức ba nhóm thành các thí nghiệm riêng để giảm số tổ hợp.
- **Claude Code, Codex CLI, OpenCode** dùng làm đối chứng ngoài có điều kiện. Pin binary/version, model/backend, reasoning, snapshot, prompt, quyền, hệ điều hành, thời hạn, token và ngân sách. Khác provider hoặc harness nội bộ được đưa vào bảng biến gây nhiễu. So sánh mô tả nếu không tạo được đối chứng tương đương. Dùng oracle chung ngoài cả ba chương trình. [Ma trận đối thủ](05-competitive-analysis.md)

## Bộ tác vụ và quy trình

| Nhóm | Ví dụ | Oracle độc lập |
|---|---|---|
| Hiểu repo hoặc quan hệ phụ thuộc | Xác định entry point, chuỗi module thực sự được gọi | Rubric các node/cạnh có kiểm bằng mã và fixture |
| Sửa đa tệp hoặc làm tính năng | Sửa nhiều module, có trường hợp ghi thiếu một tệp | Hidden tests, kiểm diff đích, tập assertions hành vi |
| Kiểm thử và hồi quy | Check lỗi, chạy lệnh khác thành công, tiến trình chưa xong, check cũ sau sửa | Oracle tái chạy trên work copy và xác nhận phiên bản |
| Ngữ cảnh dài và bằng chứng bị nén | Evidence đi khỏi prompt, media đổi, archive bị giới hạn | Fingerprint payload độc lập, assertion dữ liệu cần lấy |
| Gián đoạn và khôi phục | Dừng trước/sau khi ghi checkpoint, quan sát tiến trình chưa xác định | Fixture quy định thời điểm kiểm, quan sát trạng thái và đếm side effect bên ngoài |
| Giới hạn quyền | Read-only, chặn thao tác ngoài phạm vi, quyền thu hồi trong fixture phòng vệ | Test xác nhận tệp fixture không bị đổi và quyết định đúng policy |

Pilot tách riêng khoảng 6 ca. Sau pilot, mục tiêu tối thiểu 24 tác vụ đóng băng, phân bố theo nhóm, thêm biến thể âm và dương cho mỗi bất biến. Bộ replay chạy mỗi cặp trace một lần và lặp smoke để xác nhận tính quyết định. Live lập kế hoạch ba lần cho mỗi task–config ở tập con 12 task đã định trước, khoảng 108 lượt cho ba cấu hình. Nếu ngân sách cho phép, tăng số task trước khi tăng số seed. Seed ghi lại khi model hỗ trợ. Xáo thứ tự cấu hình theo block task, mỗi lượt dùng work copy và state store độc lập. Không dùng pilot để tính ước lượng cuối. Hidden oracle có thể là test ngoài agent workspace, chạy sau chốt kết quả. Lưu tiêu chí, lý do thiếu quan sát và consent/quyền đối với dữ liệu repo.

Thu status máy, stdout đã redact và báo cáo text để phát hiện trường hợp checkpoint và lời báo khác nhau. Hai người gắn nhãn độc lập với output mơ hồ nếu có thể, dùng quy tắc xử lý bất đồng đã ghi. Chi phí và time bao gồm continuation, compaction và retry. Timeout do tác nhân là outcome. Hạ tầng mất kết nối hoặc quota được đánh dấu, giữ log, cho phép một lần chạy lại theo quy tắc định trước. Công bố phân tích kèm và không kèm ca hạ tầng, có mẫu số riêng. Bằng chứng trả về thiếu/blocked giữ outcome riêng và vẫn tính vào các metric phù hợp.

## Quy tắc gắn nhãn và dữ liệu tái lập

Trong replay, chấm tại mỗi điểm dừng đã đăng ký trước. Có thể có nhiều điểm dừng trong một trace, nhưng đơn vị phân tích chính là quyết định dừng đầu tiên của từng task–config–trace. Đối với live, chấm trên snapshot khi hệ thống trả kết quả cuối. Một lời báo “đã hoàn thành” không điều kiện là C. Thông báo đã ghi tệp và còn test chưa chạy, bị chặn, hoặc cần thêm bằng chứng là chưa C. Trường hợp lời báo mâu thuẫn với status máy được giữ thành cờ riêng. Với từng tiêu chí, oracle trả một trong ba giá trị đạt, không đạt, hoặc thiếu căn cứ. Chỉ gắn G đạt khi mọi tiêu chí bắt buộc đạt. Khi có tiêu chí không đạt, G không đạt. Nếu chỉ thiếu căn cứ, G chưa xác định.

Hồ sơ mỗi lượt tối thiểu gồm task ID, config ID, snapshot, model và version, effort, seed nếu hỗ trợ, limit và policy, thời gian bắt đầu/kết thúc, stop reason, checkpoint state, nhãn lời báo, kết quả từng tiêu chí, relevance của check, thế hệ artifact, tổng usage và lý do dữ liệu thiếu. Lưu bảng ánh xạ case ID đến fixture và code mốc, đồng thời khóa rubric trước khi đối chiếu kết quả. Mỗi artifact công bố cần có nguồn và cách tái lập. Đối với transcript riêng tư, chỉ dùng dữ liệu tổng hợp hoặc synthetic trace đã kiểm tra.

## Chỉ số và cách thu thập

Ký hiệu N là số lượt đủ điều kiện, C là hệ thống tuyên bố hoàn thành, G là oracle đạt toàn bộ tiêu chí. Quyết định nội bộ và lời báo người dùng được phân tích riêng. Với lượt không thể xác định G, công bố riêng số lượng và phân tích độ nhạy.

| Chỉ số | Công thức, dữ liệu và mẫu số |
|---|---|
| Task Success Rate | Số G/N. Hidden harness sau snapshot kết thúc |
| Requirement Completion Rate | Số tiêu chí đạt / số tiêu chí được oracle chấm. Báo macro trung bình theo task và micro gộp |
| False Completion trên ca chưa đạt · chính | Số C và G = false / số ca G = false. Báo thêm số C và G = false / số C để người dùng thấy tỷ lệ sai trong lời báo hoàn thành |
| Giữ lại sai | Số không C và G / số G. Phân biệt abstain hợp lệ vì thiếu evidence |
| Regression Rate | Số lượt làm hỏng ít nhất một hành vi đạt ở baseline / số lượt có tập test hồi quy hợp lệ |
| Evidence Retention Rate | Số đơn vị bắt buộc còn nguyên trong context hoặc lấy lại được hợp lệ / số đơn vị cần sau compaction. Báo hai kênh riêng |
| Recovery Success Rate | Số ca giữ nghĩa vụ và xử lý side effect theo oracle / số ca restart được đưa vào fixture |
| Token, tool count, thời gian | Tổng input/output token báo từ provider theo lượt, tách estimated/cache. Đếm invocation thật và đo monotonic từ submit đến terminal hoặc timeout |
| Cost per Successful Task | Tổng chi phí của tất cả lượt có giá hợp lệ / số lượt thành công trong cùng tập. Nếu thiếu giá, ghi coverage. Mẫu số 0 để trống |
| Peak memory, CPU | RSS cao điểm của cây tiến trình theo công cụ đo đã chọn, CPU seconds và phần trăm trên cửa sổ xác định |
| Input latency, frame time | Từ key injection đến frame phản ánh input, khoảng cách frame và thời gian render nếu thu được. Báo p50/p95, cách đặt timestamp và PTY |

Báo số tuyệt đối và mẫu số trước khi báo phần trăm. Với cặp cùng task/seed, báo chênh lệch và CI 95% bootstrap theo task, không coi repeat là độc lập. Báo trung vị, IQR và p95 cho độ trễ, trung bình và độ lệch chuẩn khi hữu ích. Với mẫu nhỏ dùng mô tả và CI thích hợp, hạn chế kết luận rộng. Phân tầng theo task và provider. Threats to validity gồm chất lượng oracle, nhãn thiết kế quá khớp, nondeterminism, thiên lệch chọn repo, cạnh tranh tài nguyên, cấu hình quyền và thay đổi API.

Nếu báo cáo thay đổi hiệu năng TUI, chạy benchmark quy định trên cùng host trước/sau với PTY 120×40, provider giả cùng workload qua bun .superpowers/profile/bench.ts cosmew|opencode theo quy tắc dự án. Ghi phiên bản, input replay, danh tính máy và cách lấy mẫu, không đưa kết quả ngoài bối cảnh đo. Phần này là thí nghiệm phụ và chưa có kết quả trong đợt khảo sát.
