# Khoảng trống và lựa chọn đóng góp

Tác nhân sửa kho mã có thể dừng sau khi đọc tệp, ghi được một phần thay đổi hoặc nhận trạng thái tiến trình đang chạy. Các quan sát này có sức chứng minh khác nhau. Bài toán là quản lý nghĩa vụ kiểm chứng trong bộ điều phối và truy vết căn cứ của quyết định kết thúc. SWE-bench và Terminal-Bench đặt oracle ở tầng đánh giá. Agentless dùng xác nhận bản vá theo giai đoạn. Anthropic mô tả duy trì danh sách tính năng và yêu cầu E2E khi làm việc qua nhiều cửa sổ ngữ cảnh. Câu hỏi của đồ án hẹp hơn: ràng buộc từng nghĩa vụ với bằng chứng đúng danh tính và còn hiệu lực có giảm báo hoàn thành sai trong Cosmew hay không, nhất là sau chỉnh sửa, compaction hoặc khôi phục? Chưa đủ căn cứ xác lập tính mới phổ quát. [Công trình liên quan](04-related-work.md) · [Đối chiếu sản phẩm](05-competitive-analysis.md)

## Chấm điểm

Điểm ưu tiên, giả định còn khoảng bốn tuần tập trung và có thể đóng băng bộ tác vụ nhỏ. Sáu tiêu chí lần lượt có mức tối đa 25, 20, 20, 15, 10, 10. Đây là nhận định lập kế hoạch.

| Hướng | Giá trị | Khác biệt | Đo được | Mã sẵn có | Khả thi | Bảo vệ | Tổng | Căn cứ |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| Kiểm chứng hoàn thành theo tác vụ | 23 | 16 | 19 | 14 | 8 | 10 | **90** | Ca phản ví dụ rõ, tách được từng cấu hình. |
| Truy vết yêu cầu–bằng chứng | 23 | 17 | 17 | 9 | 6 | 9 | **81** | Cần cấu trúc hóa yêu cầu và gắn nhãn độc lập. |
| Bảo toàn bằng chứng truy xuất được | 19 | 14 | 18 | 14 | 8 | 8 | **81** | Có archive và test. Kỹ thuật lưu có họ giải pháp đã biết. |
| Khử lặp theo khả năng quan sát | 19 | 15 | 18 | 14 | 8 | 8 | **82** | Tái hiện được mất bằng chứng sau compaction. |
| Khôi phục thực thi bền vững | 20 | 12 | 17 | 13 | 7 | 8 | **77** | Phụ thuộc outcome chưa xác định bên ngoài SQLite. |
| Quyền theo capability | 19 | 9 | 15 | 14 | 6 | 7 | **70** | Giá trị kiến trúc, khó xác lập khác biệt và nghiệm thu đa OS. |
| Render terminal theo nhu cầu | 18 | 12 | 18 | 13 | 6 | 8 | **75** | Cần tách OpenTUI, kiểm soát PTY và khối lượng delta. |
| Chọn phép kiểm theo tác động thay đổi | 22 | 15 | 16 | 5 | 4 | 8 | **70** | Phụ thuộc đồ thị nhiều ngôn ngữ và regression test selection. |
| Định tuyến mô hình thích ứng | 17 | 9 | 13 | 5 | 3 | 5 | **52** | Có chuyển model, còn thiếu chính sách routing và dữ liệu nhiều provider. |

## Hồ sơ ứng viên

| Hướng và nguyên nhân | Hiện trạng, khoảng trống và giải pháp liên quan | Input → output và bất biến | Độ phức tạp, kiểm chứng, rủi ro, công sức |
|---|---|---|---|
| Kiểm chứng hoàn thành. Tín hiệu dừng thiếu ràng buộc với quan sát | Cosmew có receipt, nghĩa vụ lệnh và một lượt sửa có điều kiện. Bổ sung nghĩa vụ định kiểu. So với Anthropic harness, Agentless và benchmark | Yêu cầu cùng event tin cậy → quyết định và lý do. Read chỉ chứng minh nội dung. Lệnh đúng danh tính cần có kết quả cuối | Đo false completion và tỷ lệ giữ lại tác vụ đúng. Rủi ro siết quá mức. Công vừa, bảo vệ bằng trace đối chứng |
| Truy vết yêu cầu. Một tác vụ nhiều tiêu chí | Cosmew gắn path và lệnh. Cần manifest tiêu chí trong pilot. Đối chiếu truy vết yêu cầu và acceptance testing. [Truy vết yêu cầu](13-references.md#r14--requirements-traceability) | Requirement ID, phiên bản artifact, checker → cạnh có provenance. Cạnh kiểm cũ mất hiệu lực sau khi đổi phiên bản | O(E) bộ nhớ cho E cạnh. Đo bao phủ và sai lệch so oracle. Rủi ro rò nhãn, công vừa |
| Bảo toàn dữ liệu. Kết quả bị cắt hoặc nén | Archive giới hạn theo phiên và có retrieval chính sách. Đo eviction và truy xuất. Đối chiếu MemGPT | Payload redact, handle, quyền → trang dữ liệu hoặc lỗi. Handle chịu retention và phạm vi | Hash/lưu theo số byte. Đo tỷ lệ khôi phục đúng dữ liệu. Rủi ro quyền đổi và log dài. Công thấp–vừa |
| Khử lặp. Digest giống dù dữ liệu biến mất khỏi prompt | Cosmew đối chiếu request thực tế sau xử lý. So với chỉ băm và luôn gửi lại. Đối chiếu nén ngữ cảnh | Request gửi đi, kết quả mới → dữ liệu đầy đủ hoặc thông báo lặp. Chỉ rút gọn khi bản đầy đủ còn hiện diện | Tuyến tính theo dữ liệu cần duyệt và băm. Đo token cùng lỗi mất bằng chứng. Rủi ro clipping/media. Công thấp–vừa |
| Khôi phục. Lượt dừng trước khi outcome được biết | Có journal/checkpoint SQLite. Cần fixture khôi phục kèm oracle. Đối chiếu kiến trúc journal/checkpoint | Journal và checkpoint → trạng thái có thể phục hồi. Side effect chưa rõ cần đối soát | Chi phí theo tail và snapshot. Đo recovery và tác dụng phụ trùng. Rủi ro trạng thái ngoài DB. Công vừa |
| Capability. Công cụ cần quyền tương ứng với đích | Có dispatcher, scope, revalidation và sandbox tùy cấu hình. Thêm nghiệm thu phòng vệ trên host. Đối chiếu tài liệu permissions chính thức | Capability, đích, mode và grant → policy decision. Scope hoặc policy đổi có thể làm mất hiệu lực | Đo bác bỏ chính xác và nhầm chặn. Tách chính sách ứng dụng và cưỡng chế OS. Công vừa–cao |
| Terminal. Delta dày làm tăng frame | Có coalescing và lịch flush, native renderer từ OpenTUI. Cần replay PTY chuẩn. Đối chiếu event batching | Delta và input → frame. Giữ thứ tự cùng nội dung cuối | Chi phí theo delta, frame, viewport. Đo p95 và tài nguyên. Rủi ro terminal khác. Công vừa–cao |
| Tác động thay đổi. Chạy cả suite có thể tốn thời gian | Evidence lệnh hiện tại chưa chọn test theo diff. Cần chỉ mục phụ thuộc và fallback. Đối chiếu [regression test selection](13-references.md#r23--regression-test-selection) | Diff và đồ thị → tập test và lý do. Phạm vi không rõ phải có fallback | Duyệt O(V+E) sau lập chỉ mục. Đo lỗi bỏ sót và chi phí. Rủi ro dependency động. Công cao |
| Routing. Chất lượng và giá model biến thiên | Có capability và usage. Cần chính sách chọn model và tập đánh giá đa provider. Đối chiếu [RouteLLM](13-references.md#r22--routellm) | Mô tả, ngân sách, capability → model được phép. Tôn trọng quyền và ngân sách | Chấm k ứng viên thường O(k), ngoài inference. Đo success và cost/task. Nhiễu quota/replay. Công cao |

## Lựa chọn và mô hình tối thiểu

- **Chính · kỹ thuật và phương pháp.** Kiểm chứng hoàn thành theo nghĩa vụ có kiểu dựa trên ADR 0087. Truy vết yêu cầu–bằng chứng thuộc cùng đóng góp. Manifest tiêu chí do người thiết kế pilot chuẩn bị. Tự động phân rã yêu cầu là hướng phát triển.
- **Hỗ trợ 1 · kiến trúc và kỹ thuật.** Vòng đời lưu, truy xuất và khử lặp bằng chứng theo khả năng quan sát, ADR 0063 và 0083.
- **Hỗ trợ 2 · kiến trúc.** Khôi phục checkpoint có nghĩa vụ chưa đóng, kiểm tra trạng thái bên ngoài qua nguồn quan sát hợp lệ.
- **Thực nghiệm và ứng dụng.** Bộ tác vụ gắn nhãn, giao thức tái lập và demo một tác vụ cấp kho mã là đầu ra cần hoàn thành. Chỉ kết luận hiệu quả sau đo.

Mỗi nghĩa vụ ghi ID, tiêu chí, kiểu bằng chứng, phiên bản artifact hoặc danh tính phép kiểm, trạng thái và mốc sự kiện. Nhật ký giữ nguồn phát, phạm vi phiên và đích chuẩn hóa. Event phù hợp chuyển nghĩa vụ mở thành đã thỏa. Một thay đổi tiếp theo có thể hủy hiệu lực phép kiểm gắn với phiên bản cũ. Khi được yêu cầu kết thúc, hệ thống trả các nghĩa vụ chưa thỏa hoặc tập bằng chứng đủ điều kiện. Oracle độc lập vẫn xác định đúng sai nghiệp vụ. Với chỉ mục, xử lý event dự kiến O(k + d + b) với k nghĩa vụ ứng viên, d cạnh bị mất hiệu lực, b bytes cần băm. Lưu O(R + E + P) với R nghĩa vụ, E cạnh và P tham chiếu provenance. Kiểm tra dừng O(R) trong thiết kế tối thiểu. [Tiến độ hiện hành](https://github.com/nguyenhuynhdt37/cosmew/blob/55365104578ac34b2878fba86915fe6ac1a85a08/packages/core/src/agent/progress.ts#L45) · [Điều kiện dừng hiện hành](https://github.com/nguyenhuynhdt37/cosmew/blob/55365104578ac34b2878fba86915fe6ac1a85a08/packages/core/src/agent/turn.ts#L1044) · [Thực nghiệm](10-experimental-design.md)

### Quy tắc chuyển trạng thái đề xuất

~~~text
on_event(event):
    record event identity and provenance once within the session
    invalidate obligations bound to artifact versions superseded by event
    for obligation in index[event.kind, event.identity]:
        if scope_and_version_match(event, obligation) and rule_passes(event, obligation):
            link event to obligation and mark satisfied
    persist the obligation projection for this event

on_stop():
    if any required obligation is open, invalidated or unknown:
        return unfinished with obligation IDs and observed outcomes
    return completion_eligible with evidence references
~~~

Trong phạm vi một journal tuyến tính, giả định event xác thực, phiên bản artifact tăng và phép chuyển trạng thái áp dụng theo thứ tự. Khởi tạo mọi nghĩa vụ bắt buộc ở trạng thái mở. Bước event chỉ tạo satisfied khi quan hệ scope, identity và version hợp lệ, đồng thời loại hiệu lực của cạnh bị supersede. Khi kiểm tra dừng sau bước cuối, mọi nghĩa vụ bắt buộc ở satisfied đều có ít nhất một tham chiếu hợp lệ theo quy tắc cấu hình. Đây là phác thảo chứng minh cho **tính nhất quán của căn cứ dừng**. Khi có event mất, checkpoint lệch journal hoặc thay đổi bên ngoài chưa quan sát được, cần chuyển sang unknown hay đối soát trước khi dùng lại căn cứ. Kiểm thử độc lập và độ bao phủ của manifest quyết định khả năng phát hiện sai nghiệp vụ.
