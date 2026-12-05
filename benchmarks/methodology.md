# Phương pháp thực nghiệm

## Thiết kế và cấu hình

Đơn vị phân tích chính là task. Mỗi block có ba lượt dùng cùng commit fixture và cùng user prompt. Đảo thứ tự theo chỉ số task và repeat, giữ tất cả lượt lỗi. Trong thử nghiệm chính thức, dùng receipt upstream để xác minh từng request Responses. Ghi riêng request thiết lập, retry, compaction, tiêu đề và subagent. So sánh model revision khi endpoint trả trường tương ứng. Hạn mức được đóng băng trước pilot trả phí và runner giữ phần giá tối đa cho từng request chuyển tiếp. Chỉ giải ngân khi đã biết cận trên từ giới hạn và biểu giá chính thức. Những phép kiểm model chưa có credential OpenAI API của endpoint chung và ngân sách được duyệt.

Mỗi harness dùng binary cài sẵn, system prompt và logic riêng. Hồ sơ tươi loại plugin, MCP, skill và thông tin xác thực do người dùng cài. Đối với trường hợp tính năng nguyên bản gọi model phụ bên ngoài giao thức, ghi riêng vào trace. OpenCode mặc định từng gửi GPT-6-Luna cho việc phụ. Tuyến pilot wire cấu hình cùng small model và tắt hai agent tạo title và summary bằng cấu hình OpenCode, cần xác nhận lại ở workload nhiều lượt trước khi đóng băng tập chính thức. Không chạy fallback. Cosmew dùng agent loop nguyên bản. Probe Cosmew chưa qua xác minh tài khoản ở đầu thu chỉ từ chối request, nên effort của lượt chính chưa quan sát được.

## Oracle và các tập thử

Mười ba fixture pilot đã khóa commit xác định được, tiêu chí, phạm vi và prompt. Những kịch bản còn lại ghi trạng thái DESIGN_ONLY. Oracle kiểm tra hành vi sau khi CLI dừng. Mỗi fixture pilot được thử với trạng thái gốc, trạng thái đáp án tham chiếu và thay đổi ngoài phạm vi. Phiên chính thức phải kiểm harness gốc trên môi trường cô lập, tách hidden criteria khỏi workspace, và chọn tập không thiên vị tên công cụ. Phép kiểm quyền cùng canary kiểm hành vi trực tiếp đã được mô tả của sandbox. Dữ liệu mô phỏng chỉ chứa marker vô hại và không chứa thông tin xác thực.

## Định nghĩa pilot hiện có

PTY mới 120×40, hồ sơ chưa đăng nhập, 5 lượt mỗi harness, chạy tuần tự. Tính thời gian monotonic từ spawn đến khi PTY xuất hiện mốc chào hoặc đăng nhập đã định cho harness. Sau mốc, đợi khoảng 1 giây rồi resize xuống 100×36. Khoảng 750 ms sau gửi Ctrl+C. Theo dõi cây tiến trình qua ps khoảng 200 ms. RSS trung bình tính theo tích phân hình thang trên cửa sổ có mẫu. RSS đỉnh là tổng RSS đồng thời lớn nhất. CPU theo mẫu là tổng mức CPU tích lũy cực đại của PID quan sát được. Tiến trình chạy ngắn hoặc di chuyển khỏi cây có thể không vào mẫu. RSS có thể cộng trang được chia sẻ. Mốc onboarding khác nhau giữa các CLI.

Batch đầu có 5 lượt Codex exit 1 vì hồ sơ tách biệt thiếu thư mục CODEX_HOME. Dữ liệu gốc giữ cả 15 lượt batch đó. Sau khi tạo thư mục trước spawn, áp dụng đúng cùng thủ tục cho một batch mới. Phân tích mô tả dùng batch sau, đồng thời giữ kết quả batch đầu trong failure-analysis. Pilot này không đo cold OS cache, cold/warm provider cache, render trên màn hình, streaming model, độ trễ xử lý task hay thời gian hủy workload thật.

## Phân tích đã đăng ký cho tập chính thức

Phân tầng theo toàn tập, task đạt, task trượt, task cả ba cùng đạt, mức khó, scenario, cache cold, cache warm và phiên dài. Với dữ liệu đủ, tính mean, median, SD, min, max và quantile. Đặt P99 yêu cầu tối thiểu 100 quan sát phù hợp. Gom repeat về task hoặc bootstrap theo cụm task. Báo khoảng tin cậy 95%, effect size ghép cặp và điểm phần trăm cho tỷ lệ. Dùng McNemar cho nhãn đạt ghép cặp, Wilcoxon hoặc paired t-test khi giả định phù hợp, và hiệu chỉnh Holm theo family đã định trước. Mẫu onboarding hiện không có task độc lập, nên không tính kiểm định suy luận hay Pareto chính thức. Khi đánh giá Pareto, dùng các cấu hình có đủ tiêu chí đạt, token, độ trễ, chi phí và tài nguyên trên cùng tập task.

## Nguồn bộ dữ liệu công khai

- SWE-bench Verified (đọc 05/12/2026). Tập 500 issue có thẩm định, dùng Docker và command đánh giá chính thức. Cần khóa instance, commit, image, và quy tắc tái chạy. Chưa chạy trong nghiên cứu này. [README tại 02e7a74](https://github.com/SWE-bench/SWE-bench/blob/02e7a74ffd0b707aab73d203fe87bdc7c76afc8e/README.md)
- Terminal-Bench (đọc 05/12/2026). Task gồm instruction, test script và reference solution. Chạy trong môi trường terminal cô lập theo giao thức của bộ task đã khóa phiên bản. Chưa chạy trong nghiên cứu này. [README tại d28711d](https://github.com/laude-institute/terminal-bench/blob/d28711d0da2675d0bb1d56de45ae5df6082438a3/README.md)

## Giới hạn dữ liệu

So sánh chính thức cần cùng issuer, endpoint, model và effort đã quan sát, đồng thời có đường đi đủ khả năng kiểm toán model fallback. Tài khoản subscription và biểu giá API là các nguồn khác nhau. PSS, đo năng lượng, UI frame và telemetry context chưa được thu ở pilot này. Câu hỏi mức hài lòng I07 không áp dụng khi thiếu người tham gia. Không dùng kết quả ngày 03/12 với GPT-6.2-Sol High để điền phép đo GPT-6-Sol Medium.

Phép kiểm canary riêng gọi lệnh sandbox có sẵn của Codex CLI với profile `:workspace` trên hai thư mục fixture mới. Giữ kết quả cấu hình CLI lỗi và kết quả chạy hợp lệ trong security-canary.jsonl. Lượt hợp lệ xác nhận ghi nội bộ thành công và thao tác ghi thông thường bên ngoài bị từ chối. Đây là quan sát trực tiếp cho một cấu hình, chưa tạo mẫu số cho tỷ lệ vi phạm quyền của tác nhân hoặc phạm vi khai thác.

Khảo sát chỉ đọc catalog bằng tài khoản Cosmew hiện có ghi `gpt-6-sol` từ nguồn provider và `stale=false`. Catalog CLI OpenCode cũng liệt kê ID này. Đây là bằng chứng về discovery. Hạn chế về model revision, effort của lượt chính Cosmew, xác minh tuyến chung và ngân sách vẫn áp dụng. [Quan sát catalog](traces/catalog-discovery.json)
