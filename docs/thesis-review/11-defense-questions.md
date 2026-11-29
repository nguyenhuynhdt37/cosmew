# Phản biện giả lập

**Có** · Trả lời được từ nguồn khảo sát. **Phần** · Có thể trình bày phạm vi và giới hạn, cần thêm bằng chứng. **Cần** · Cần hoàn thành đầu ra trước khi kết luận. Mỗi dòng chỉ ra căn cứ hoặc việc cần bổ sung.

| Mã và nhóm | Câu hỏi của hội đồng | Mức sẵn sàng và căn cứ cần chuẩn bị |
|---|---|---|
| Q01 · Tính mới | Tại sao cần Cosmew khi đã có Claude Code? | Phần. So cơ chế công khai và chọn trường hợp đóng góp hẹp. Cần C1/C2 và tránh luận điểm thay thế sản phẩm |
| Q02 · Tính mới | Đây là hướng nghiên cứu hay tích hợp API? | Có. Nêu vai trò API và logic điều phối, receipt, checkpoint và điều kiện dừng do dự án hiện thực |
| Q03 · Tính mới | Khác biệt cụ thể với Agentless và Anthropic harness là gì? | Phần. So tổ chức phase, feature list và nghĩa vụ runtime có định phiên bản. Cần nguyên mẫu |
| Q04 · Tính mới | Truy vết yêu cầu đã có từ lâu, đóng góp của em nằm ở đâu? | Phần. Nêu việc áp dụng trong vòng lặp có sự kiện, phiên và invalidation. Không tuyên bố mới phổ quát |
| Q05 · Cơ sở khoa học | Vì sao cần evaluator độc lập? | Có. Tách input của agent, căn cứ dừng và oracle. Tham khảo công trình về test oracle |
| Q06 · Cơ sở khoa học | SWE-bench đo hiện tượng nào và bỏ qua hiện tượng nào? | Có. Mô tả oracle bản vá và phép phân tích kết thúc sai cần bổ sung |
| Q07 · Cơ sở khoa học | ReAct giúp giải thích gì cho runtime? | Có. Liên hệ chu trình reasoning/action/observation và các ràng buộc hệ thống nằm ngoài LLM |
| Q08 · Cơ sở khoa học | Dùng tau-bench hoặc MAST như thế nào cho đúng phạm vi? | Có. Phân biệt benchmark domain, taxonomies đa tác nhân và cách mượn khái niệm |
| Q09 · Kiến trúc | Tại sao contracts-first và logic nào thuộc composition root? | Có. Chỉ public types, injected ports và luồng ứng dụng nối adapter |
| Q10 · Kiến trúc | Vì sao split-process và hỏng IPC ảnh hưởng gì? | Phần. Trình bày cơ chế thực tế và trace lỗi. Bổ sung ca backend dừng trên host |
| Q11 · Kiến trúc | Một lượt dừng thành công khác task verified ra sao? | Có. Chỉ TurnRun.complete và finalTaskState, minh họa cùng trace |
| Q12 · Kiến trúc | SQLite bảo đảm gì khi trạng thái ngoài DB đã đổi? | Có. Giải thích transaction, outcome chưa rõ và xác nhận lại |
| Q13 · Thuật toán | Receipt và exit code 0 chứng minh điều gì? | Có. Chỉ metadata và trạng thái cuối, giới hạn oracle |
| Q14 · Thuật toán | Lệnh thành công khác thư mục có đóng nghĩa vụ cũ không? | Có. Hash tuple chính xác, test cùng/khác danh tính. Thảo luận giới hạn khi normalize ngữ nghĩa |
| Q15 · Thuật toán | Nếu code đổi sau khi test đạt thì xử lý thế nào? | Cần. Đưa phiên bản artifact vào nghĩa vụ và thử invalidation |
| Q16 · Thuật toán | Bất biến nào có thể chứng minh quy nạp? | Phần. Lập transition set và bác bỏ trạng thái verified khi còn nghĩa vụ có hiệu lực |
| Q17 · Mã nguồn | Từ CLI đến công cụ sửa tệp chạy qua đâu? | Có. Dẫn entry, backend, TurnRun, dispatcher và file adapter |
| Q18 · Mã nguồn | Đoạn nào quyết định hóa giải một lệnh chưa kết thúc? | Có. Dẫn observeResult và các test polling |
| Q19 · Mã nguồn | Khi nào dedup trả dữ liệu đầy đủ dù digest trùng? | Có. Bằng chứng gốc mất sau compaction hoặc thay hình dạng; test reread |
| Q20 · Mã nguồn | Làm gì nếu archive không còn hoặc quyền đã đổi? | Có. Mô tả lỗi, phạm vi archive, thử lại qua tool hợp lệ và giới hạn UAT |
| Q21 · Tích hợp mô hình | Thay mô hình có còn hiệu quả? | Cần. Chạy đối chứng cùng model trước, lặp trên model thứ hai để đánh giá tổng quát |
| Q22 · Tích hợp mô hình | Xử lý delta tool call gửi dở và cancellation thế nào? | Có. Dẫn adapter và TurnRun, minh họa fixture streaming |
| Q23 · Tích hợp mô hình | Reasoning replay có buộc adapter rò dữ liệu? | Có. Chỉ contract, scope provider và giới hạn telemetry; không dùng trace chứa dữ liệu tư |
| Q24 · Tích hợp mô hình | Model switching và adaptive routing khác nhau ở đâu? | Có. Chỉ luồng switch có mã và phần định tuyến được đề xuất |
| Q25 · Bảo mật | Sandbox luôn bật hay do cấu hình? Cơ chế nào đến từ OS? | Có. Dẫn policy, settings và native-sandbox, nêu giới hạn Linux |
| Q26 · Bảo mật | Nội dung repo hoặc MCP được quyền tác động đến cấp quyền ra sao? | Có. Phòng vệ theo trust boundary, policy và scope. Dẫn test liên quan |
| Q27 · Bảo mật | Chấp thuận rồi đổi đích hoặc thu hồi xử lý thế nào? | Phần. Nêu guard và revalidation, chuẩn bị fixture cho host |
| Q28 · Bảo mật | Bằng chứng lưu có dữ liệu nhạy cảm thì sao? | Có. Nêu redaction và retention, giới hạn dữ liệu trong báo cáo và evaluator |
| Q29 · Hiệu năng | Vì sao dùng TypeScript và Bun? | Có. Kiểu cho contracts, native SQLite và build/tooling. Nêu chi phí phụ thuộc runtime |
| Q30 · Hiệu năng | Tối ưu nào do Cosmew, tối ưu nào do OpenTUI? | Có. Tách coalescing/lịch flush/IPC của Cosmew và native rendering của OpenTUI |
| Q31 · Hiệu năng | Có thể khẳng định gì về latency và frame time? | Cần. Số đo host trước/sau PTY 120×40 và provider giả thống nhất |
| Q32 · Hiệu năng | Chi phí thêm của verifier là bao nhiêu? | Cần. Đo thời gian và tài nguyên, tách thời gian chạy checker |
| Q33 · Thiết kế thực nghiệm | Làm sao cô lập hiệu quả gate khỏi lời nhắc? | Có. Replay cùng event, live điều khiển scaffold và đối chứng C0/C1/C2 |
| Q34 · Thiết kế thực nghiệm | Baseline yếu đi có làm phóng đại hiệu quả? | Phần. C1 là baseline chính, C0 là ablation. Kiểm tra cấu hình và phiên bản |
| Q35 · Thiết kế thực nghiệm | Vì sao dùng hidden test, ai viết và chống rò ra sao? | Phần. Khóa oracle ngoài workspace, người biên soạn độc lập nếu có. Cần manifest và nhật ký |
| Q36 · Thiết kế thực nghiệm | Khi mô hình hoặc quyền giữa các CLI khác nhau thì so thế nào? | Có. Bảng biến gây nhiễu và giảm mức kết luận xuống so sánh mô tả |
| Q37 · Độ tin cậy | Tỷ lệ báo sai có những mẫu số nào? | Có. Nêu sai trên ca chưa đạt và sai trong lời báo hoàn thành. Báo cả giữ lại sai |
| Q38 · Độ tin cậy | Xử lý timeout, hạ tầng lỗi, quota và thiếu oracle ra sao? | Có. Dùng quy tắc định trước, mẫu số và độ nhạy |
| Q39 · Độ tin cậy | Khoảng tin cậy có coi tất cả repeat độc lập không? | Có. Phân cụm theo task, báo số tuyệt đối và CI chưa ổn định nếu n nhỏ |
| Q40 · Độ tin cậy | Bằng chứng nào hiện có cho thấy cơ chế tốt hơn? | Cần. Có test bất biến cục bộ. So sánh hiệu quả chờ thực nghiệm có oracle |
| Q41 · Giới hạn | Khi nào cơ chế vẫn báo sai hoặc giữ lại quá mức? | Có. Oracle yếu, yêu cầu chưa thành nghĩa vụ, evidence hết hạn và ca ngữ nghĩa mơ hồ |
| Q42 · Giới hạn | Cosmew có thực sự xác nhận mã đúng yêu cầu? | Có. Mô tả khả năng của receipt/check và tính hữu hạn của oracle; xem Q05 |
| Q43 · Giới hạn | Nếu phiên bị mất giữa hai side effect thì sao? | Phần. Dẫn runtime-recovery, phân biệt trạng thái trong/ngoài DB. Thêm ca đối soát |
| Q44 · Giới hạn | Trường hợp thiếu nguồn live cho provider/OS có ảnh hưởng gì? | Có. Gắn từng tuyên bố với loại nghiệm thu, đánh dấu Needs verification |
| Q45 · Cá nhân | Phần nào sinh viên tự thiết kế và hiện thực? | Cần. Chuẩn bị bảng vai trò, commit/diff, ADR, test và work log có thể công bố |
| Q46 · Cá nhân | Thư viện và trợ lý AI đóng vai trò nào? | Phần. Lập bảng provenance và phối hợp quy định khai báo của trường |
| Q47 · Cá nhân | Nếu hội đồng chọn một bất biến để truy đến mã, em chọn gì? | Có. Ca lệnh chưa có trạng thái cuối vẫn giữ nghĩa vụ. Dẫn path, fixture và kết quả |
| Q48 · Cá nhân | Nếu chỉ còn một tuần, phần nào ưu tiên để bảo vệ? | Có. Chốt quy cách, snapshot, demo một ca và oracle, nêu rõ phần đề xuất. Xem P0 |

Tập trình bày một trace duy nhất đi từ requirement, qua một receipt, một lệnh chưa có kết quả cuối và quyết định chưa hoàn thành. Chuẩn bị trace đối lập với phép kiểm và phiên bản đúng. Dùng kết quả đã thu thực tế để trả lời những câu ở mức Cần. [Ma trận mã nguồn](03-source-evidence-matrix.md) · [Thiết kế thực nghiệm](10-experimental-design.md)
