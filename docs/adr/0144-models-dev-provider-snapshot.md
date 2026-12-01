# ADR 0144 — Snapshot provider models.dev cho `/login`

Ngày 2026-12-01 · Đã triển khai

## Bối cảnh

Người dùng cần tìm provider theo tên và đăng nhập mà không phải tự tra base URL. Nếu
Cosmew lấy địa chỉ đăng nhập từ catalog mạng mỗi lần chạy, một catalog bị sửa có thể
chuyển API key sang máy chủ khác. Cosmew đóng gói danh sách địa chỉ trong mã nguồn để
review thay đổi đích gửi trước khi phát hành.

## Quyết định

- Chỉ nhập bản ghi có ID hợp lệ, tên hiển thị tối đa 100 ký tự in được và URL HTTPS
  cụ thể. Bỏ qua URL có thông tin đăng nhập, query, fragment hoặc placeholder. ID
  trùng preset hay ID dành riêng được bỏ qua. `@ai-sdk/openai-compatible` dùng Chat
  Completions, `@ai-sdk/openai` dùng Responses và `@ai-sdk/anthropic` dùng Messages.
  Snapshot giữ tên biến môi trường, URL tài liệu hợp lệ và số model đã công bố.
- Registry ưu tiên cấu hình cấp người dùng khi trùng ID với snapshot. `/login` hiển thị
  provider phổ biến trước, rồi nhóm **More providers (models.dev)** xếp theo tên.
  Danh sách dùng picker hiện có, chỉ dựng các dòng trong khung nhìn. Chọn provider
  sẽ hiện địa chỉ nhận key, các tên biến môi trường gợi ý và hai cách đăng nhập
  bằng keyring hoặc tham chiếu biến môi trường.
- Khi đăng nhập, backend lưu định nghĩa provider với URL đã duyệt. Các lần cập nhật
  snapshot chỉ tác động đến provider chưa lưu. Lúc kiểm tra đăng nhập, adapter gọi
  `GET {base}/models` qua transport hiện có, với redirect bị từ chối. Bước chọn
  provider không gọi mạng. Dữ liệu model tải từ models.dev chỉ bổ sung metadata
  cho các model đã khám phá. Request metadata không nhận credential và không đặt
  đích gửi credential.
- Contract **1.82** thêm trường tuỳ chọn `Integration.modelsDev` chứa
  `{modelCount, env}`. SDK và TUI dùng trường này để nhận diện entry mà backend
  có thể đăng ký từ snapshot. Wire shape của event và schema lưu trữ giữ nguyên.

## Cập nhật snapshot

1. Tải [api.json](https://models.dev/api.json) vào một file cục bộ và ghi ngày truy cập UTC.
2. Chạy `bun scripts/import-models-dev-providers.ts <path-to-api.json> <YYYY-MM-DD>`.
   Script in số entry được nhập và số entry bị loại theo lý do. Header lưu URL nguồn,
   ngày truy cập, SHA-256 của file tải về và lệnh tạo.
3. Review diff của `packages/models/src/models-dev-providers.ts`. Đối chiếu host và
   path mới hoặc thay đổi với tài liệu chính thức của provider, cùng protocol và tên
   biến key. Xác minh lý do các mục được thêm hoặc gỡ. Chạy test importer, registry và
   đăng nhập trước khi đưa snapshot vào bản phát hành.

## Nguồn và giới hạn kiểm chứng

- Snapshot ngày 2026-12-01 có SHA-256
  `508893cf48a18dbc83b0f9f1c047cca064de3e288914d1f35c9a37fdecb7d87c`.
  Nhập 286/323 entry, bỏ 5 ID trùng preset, 23 SDK ngoài allowlist và 9 URL không
  hợp lệ. Fireworks có ID `fireworks-ai`. Hai mục Groq và DeepInfra thiếu trường
  `api` và khai báo SDK riêng nên nằm ngoài tập nhập. [Nguồn](https://models.dev/api.json)
- UX tham chiếu OpenCode theo revision `45b0c952cf3b8baf857b250f5a620f247b5ac05c`,
  truy cập 2026-11-30 theo ADR 0135. [ADR 0135](0135-opencode-style-login-and-model-picker.md)
- Fixture kiểm tra lọc URL, precedence, khung TUI, request khám phá và lưu key.
  Live auth, danh sách model thực tế, hỗ trợ request và quyền truy cập của từng
  provider vẫn **Needs verification**.
