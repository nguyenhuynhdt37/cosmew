# ADR 0131 — Nhịp stream theo dòng hiển thị và buffer native cho block Markdown mở

- **Trạng thái** Đã chấp nhận (2026-11-29). Kết quả benchmark host P5 chờ coordinator.
- **Liên quan** [ADR 0129](0129-solid-opentui-split-process.md), [ADR 0130](0130-streaming-terminal-frame-output.md)
  và [hợp đồng IPC v2](../contracts/remote-ipc.md).

## Bối cảnh

Profile host sau P4 ghi khoảng 1,3 ms trong vòng vẽ OpenTUI và 1,2 ms cập nhật Solid
cho mỗi lần publish. Phần lớn công việc của Solid nằm ở block Markdown đang mở.
Ở backend, mỗi fragment đi qua IPC riêng kèm một thông báo activity lặp lại.
Ở UI, mỗi snapshot thay cả snapshot object và đánh thức các vùng đọc trạng thái.
Xem kịch bản và số đo trong [Phase P5](../delivery/tui-v4/native-renderer.md#phase-p5--giảm-cpu-khi-stream).

## Quyết định

1. **IPC v2.** Host giữ một nhóm delta liền kề cùng loại cho mỗi stream. Host nối
   text theo thứ tự và gửi sau tối đa 50 ms. Đổi loại, sự kiện khác, reverse RPC
   cho prompt, kết thúc, lỗi và hủy đều flush phần đang giữ. Shutdown gửi phần
   còn lại và `stream-end` trước khi đóng host. Cùng phase và detail chỉ phát
   một thông báo activity trong mỗi đoạn liên tiếp. `seq` của IPC đếm bản tin
   sau khi gom. Hình dạng bản tin và hợp đồng provider, journal, SDK
   `CONTRACT_VERSION = 1.72` và headless JSONL giữ nguyên.
2. **Nhịp UI.** Transcript dùng cửa sổ 100 ms cho nội dung tăng trong cùng dòng.
   Dấu xuống dòng và wrap theo chiều rộng transcript, ranh giới phần trả lời,
   cập nhật ngữ nghĩa, resize, cuộn và phím đều flush trước paint tiếp theo.
   Spinner và mascot trong shell dùng cùng thời điểm publish, có heartbeat
   khi stream im lặng. Nếu có text đang chờ lúc heartbeat chạy, cùng frame vẽ
   text và animation.
   Cửa sổ IPC 50 ms vẫn giới hạn nhịp gửi định kỳ. Ranh giới tức thời có thể
   vượt nhịp định kỳ khi provider gửi nhiều dòng liên tiếp. Việc đo ngắt dòng
   mềm dùng chiều rộng cell của dòng nguồn hiện tại, nên markup phức tạp có thể
   báo ngắt sớm hoặc muộn hơn bố cục Markdown đã định dạng.
3. **Tail native.** Marked tiếp tục phân tích cú pháp và xác định ranh giới,
   kể cả reference tới muộn. Mỗi phần trả lời đang mở có một
   `TextBufferRenderable` dùng chung `TextBufferView`. Projection thuần dựng
   chữ hiển thị. Nếu projection mới giữ nguyên prefix, node gọi `TextBuffer.append`
   với đúng phần tăng thêm. Khi cú pháp, wrap hoặc resize sửa prefix, node đặt lại
   cùng buffer. Khi block chốt, token vào cây Markdown bình thường một lần.
   Bản hiển thị tạm dùng màu chữ chung của answer hoặc reasoning. Bold, italic,
   strike, màu và underline của link, màu heading và list marker, syntax highlight
   đều áp dụng khi chốt. List lồng giữ thụt dòng, quote dùng ký tự viền. Table và
   fence diff/patch hiển thị dòng nguồn tạm thời rồi lấy layout của renderer
   chuẩn khi chốt. Nội dung của block đã chốt hiển thị như Markdown thường.
4. **Snapshot có revision.** Remote bỏ revision trùng/cũ, giữ identity của field
   bằng nhau và báo tập field đổi cho observer. UI reconcile status theo field.
   Thông báo phase khi đang stream cập nhật trực tiếp phase để hiển thị activity
   kịp thời. Các getter và projection cần snapshot khác chỉ được đánh thức khi
   có revision mới với dữ liệu đổi.

Giữ rebuild cây Markdown theo fragment sẽ tiếp tục trả chi phí Solid và native
span mỗi lần. Dựng tail từ nguồn Markdown thô sẽ làm lộ cú pháp cho các trường
hợp phổ biến đã phân tích được. Projection dùng quy tắc inline hiện tại để giữ
chữ của paragraph, heading, list và fence, đồng thời giao lại toàn bộ định dạng
cho renderer khi block chốt.

## Nguồn upstream và nghiệm thu

Đã đọc ngày 2026-11-29 tại <https://github.com/anomalyco/opentui>, các path
`packages/core/src/text-buffer.ts`, `edit-buffer.ts`,
`renderables/{Text,TextBufferRenderable,Code}.ts` và `NativeScene.ts` trong
`sourcesContent` của artifact npm `@opentui/core@0.9.9`. Revision được pin bằng
integrity trong `bun.lock` bắt đầu `sha512-Dq4pFkTvM6QkQw8lcplnRF1JFbW5vSSY`.
`TextRenderable.content` thay cả text của scene. `TextBuffer.append` hỗ trợ
ghi phần tăng thêm trên `TextBufferView`; kiểu scene `text_view` theo
`CodeRenderable` nối view vào đo và vẽ native. `EditBuffer` còn quản lý cursor
và thao tác editor. Git tag/commit khớp npm artifact và tương thích host ngoài
macOS vẫn **Needs verification**.

Các test socket-free xác minh thứ tự IPC, flush khi hủy, cell buffer, nhịp và
số lần tính lại. CPU toàn cây ≤8%, CPU UI ≤5%, gõ phím median ≤10 ms và độ mượt
trên host chờ benchmark PTY do coordinator chạy.

## P6 — Invalidation theo thay đổi thực và cache biên dịch ngoài state

- Text native đang compose hoặc nhận kích thước trong một lượt paint dùng chính
  lượt đó để áp dụng nội dung mới. Adapter không yêu cầu thêm một lượt paint cho
  cùng node. Viewport theo sự kiện selection và kích thước thật. Thay object
  transcript có cùng phạm vi hiển thị không tự đặt lịch layout.
- Markdown đang mở nhận dữ liệu qua callback theo item và part. Chừng nào tập
  token đã chốt không đổi, callback chỉ ghi chữ hiển thị vào buffer native.
  Cây transcript công bố snapshot theo nhịp 500 ms và công bố ngay khi bắt đầu
  part, chốt block hoặc chuyển trạng thái. Search, export và Ctrl+O có thể đồng
  bộ trước khi đọc. Spinner dùng tối đa 8 tick/giây, gộp với lượt publish khi
  có chữ. Logo trong welcome của shell đứng yên để idle không đánh thức renderer.
- `bun run build:tui` tạo cache JavaScript theo hash nguồn và fingerprint trình
  biên dịch trong `XDG_CACHE_HOME/cosmew/solid/.cosmew` hoặc `~/.cache/cosmew/solid/.cosmew`.
  CLI tải các module khi cần. Cache miss trong checkout phát triển dùng Babel
  với cấu hình cố định. Highlighter dùng core highlight.js đã pin và nạp grammar
  theo ngôn ngữ fence hoặc diff.
- Backend kiểm revision SQLite ở mỗi chunk nhận được. Kết quả policy được dùng
  lại cho đúng transport trong cùng revision. Thay credential, provider hoặc
  trạng thái đăng xuất vẫn chặn chunk tiếp theo. SDK provider vẫn parse SSE và
  xác thực payload tại biên. Receipt, journal và IPC giữ nguyên định dạng.

Đã đối chiếu ngày 2026-11-29 với `renderer.ts`, `NativeScene.ts`,
`Renderable.ts` và `renderables/{Text,TextBufferRenderable,ScrollBox}.ts` trong
source map của npm `@opentui/core@0.9.9` theo integrity ở trên. Native scene có
thể gọi `sceneFrameStep` nhiều lần trong một frame để hoàn thành layout và xử lý
callback host. Kết quả socket-free và phần host **Needs verification** nằm trong
[Phase P6](../delivery/tui-v4/native-renderer.md#phase-p6).

Nguồn đọc ngày 2026-11-29 gồm `@ai-sdk/provider-utils@5.0.81` và
`@ai-sdk/openai-compatible@3.0.92` (hàm `createEventSourceResponseHandler` và
adapter Chat, `dist/index.js` trong artifact npm đã pin), cùng registry
`highlight.js@10.7.3/lib/index.js` và renderer span trong `lib/core.js`.
Git commit tương ứng của AI SDK **Needs verification**.
[AI SDK](https://github.com/vercel/ai) · [highlight.js 10.7.3](https://github.com/highlightjs/highlight.js/tree/10.7.3)

## P8 — Cửa sổ hàng Markdown đã chốt

Shell mount vùng trả lời đầu ở ranh giới bắt đầu lượt. Markdown có thể ghi
phần đã chốt vào một buffer native chứa các hàng trong viewport và hai
hàng đệm mỗi phía. Layout giữ chiều cao toàn phần để cuộn và tìm kiếm.
Cây Markdown tổng quát tiếp tục phục vụ block có bố cục phức tạp. Snapshot
delta chỉ công bố khi cần cho ranh giới ngữ nghĩa hoặc nơi đang đọc, như
tìm kiếm đang mở. Hạn publish dòng mới dành thời gian cho khung 60 Hz.
Xem [Phase P8](../delivery/tui-v4/native-renderer.md#phase-p8).
