# ADR 0140: Giảm chi phí schema tool trên mỗi request

- Ngày: 2026-12-01
- Trạng thái: Đã triển khai

## Quyết định

- Chọn schema theo model ID khi mở phiên với model đó. GPT, o-series, Codex và ID chưa
  nhận diện vẫn được cung cấp `apply_patch`. Các họ đã nhận diện như Claude, Gemini và
  DeepSeek dùng `edit`, `multiedit`, `write`. Giao thức OpenAI-compatible có thể phục vụ
  nhiều họ model nên không dùng nó để suy ra họ. Host vẫn gọi `apply_patch` qua
  ToolDispatcher khi tạo file lệnh.
- Cố định thứ tự, mô tả và schema của các tool mặc định từ request đầu tiên có tool, xuyên
  suốt các vòng và lượt của phiên với cùng model. Giữ quy tắc hiện hành cho đồng ý workspace,
  chế độ chỉ đọc, model không hỗ trợ tool và lượt chốt khi hết ngân sách/cửa sổ. MCP, danh mục
  skill và tool phụ thuộc UI tiếp tục phản ánh trạng thái hiện tại. Guidance lấy tên từ danh sách
  gửi trong request.
- Rút gọn mô tả, giữ schema xác thực, quyền, sandbox và cảnh báo về dữ liệu không tin cậy.
  Hoãn lọc LSP theo binary. Resolver thử cả server cục bộ trong project con, nên kiểm tra
  ở gốc hoặc trên PATH có thể bỏ sót server đang hoạt động. Dò đủ các project con cần thêm
  quá trình quét workspace.

## Kiểm chứng

`bun scripts/token-bench.ts cosmew` chạy tác vụ hai lượt qua provider OpenAI-compatible giả và
ước tính token bằng số ký tự JSON chia 4. Baseline trên host ngày 2026-12-01 có 8 request chính,
58,7k token đầu vào, 8,6k token ngoài tiền tố trùng. Request đầu khoảng 4,8k, với schema tool
khoảng 3,9k và system prompt khoảng 0,85k. Số liệu sau thay đổi, đo trên host ngày 2026-12-01 bằng `bun scripts/token-bench.ts cosmew` (cùng kịch bản, chars/4): 8 request chính, tổng input **50,3k** (trước 58,7k), chưa cache **7,6k** (trước 8,6k), request đầu **3,7k** (trước 4,8k), schema tool **2,9k** (trước 3,9k), system 0,84k. OpenCode 2.4.1 cùng kịch bản: 82,2k tổng, 12,0k chưa cache, request đầu 7,7k. Model id của bench là `bench-model` (không nhận diện được họ model) nên vẫn giữ `apply_patch`; với model không phải OpenAI, schema tool còn khoảng 2,6k.

Đo bổ sung trong cùng process qua fake `fetch` và adapter thật, dùng cùng ID `bench-model` và
20 tool như baseline. Stub báo command runtime và LSP khả dụng để giữ đủ schema, không khởi chạy
chúng. Mảng tool trên wire giảm từ 3.910,75 xuống 2.874,75 token ước tính (26,49%), dưới mục tiêu
2.900. Fixture chứng minh kích thước payload và contract test so sánh byte qua nhiều vòng và lượt.
Ký tự chia 4 chỉ là ước tính, không phải token tính phí. Hit rate và hành vi của provider thật:
**Needs verification**.

## Bằng chứng live (2026-12-01)

`cosmew exec` thật trên xai/grok-4.7 (bản sao `~/.cosmew`, workspace tạm, 2 lượt: đọc
`src/tax.ts` rồi sửa `rate`), số do provider trả về, cộng dồn 4 request: input 33.832 token,
cache read 33.152 (**98,0%**), mỗi request 8,3–8,6k token với 111–233 token không cache, chi phí
ước tính USD 0,018. Lượt đọc→sửa→trả lời giữ prefix ổn định qua cả hai lượt. Input thật lớn hơn
bench (8,3k so với 3,7k) vì state người dùng có thêm catalog skill, plugin và hướng dẫn. Chưa có
phép đo live OpenCode cùng tài khoản (không chép credential sang công cụ khác): so sánh hai
công cụ chỉ dựa trên bench fake provider ở trên.
