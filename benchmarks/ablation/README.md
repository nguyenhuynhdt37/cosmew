# Thiết kế ablation Cosmew

Cấu hình flag đối chiếu tại checkout revision aeae82348fb24071349fa611603a9584a4e27ad0. Các đường thực thi đã tìm thấy bao gồm ổn định prefix, thứ tự schema, pruning xét cache, cache phía provider, output folding, read elision và runtime nhẹ. Flag R01 efficiency có khai báo trong contracts. Chưa tìm được call site dùng flag đó để đổi hành vi trong main loop ở revision này. Các arm R01 dùng chế độ xác minh cơ học hiện còn hỗ trợ. QA subagent đã được gỡ theo ADR 0161. AB05, AB07 và AB08 cần xác minh một công tắc tách được duy nhất cơ chế trước khi chạy.

Dùng bản Cosmew đóng băng trong nhánh hoặc thư mục thử nghiệm khi cần xây dựng arm, giữ nguyên checkout sản phẩm, task và ngân sách. Luân phiên thứ tự arm và tách cache nếu quan sát được. Chưa chạy ablation trên GPT-6-Sol Medium. Không khẳng định cơ chế nào cải thiện độ đo từ danh sách cấu hình.
