# Phase P2 — Nhịp stream và output khi cuộn (2026-11-29)

`createClientState` gom cả `streaming` và `reasoning` tối đa một lần mỗi 50 ms.
Deadline bắt đầu từ delta đầu, không trượt theo delta sau. Semantic events và
snapshot thay đổi trạng thái vẫn publish ngay; unmount hủy timer. Backend không
gửi snapshot cho từng reasoning delta, giống đường text delta đã có; mọi event
vẫn chuyển qua IPC nguyên thứ tự. `state-changed` không đi qua bộ gom này.
Renderer giữ target/max 60 fps để phím không đợi deadline stream.

Test `contexts/client-pacing.test.tsx` dùng SDK fixture thật, fake timer và IPC
host/client trong bộ nhớ: 1.000 delta/giây tạo đúng 20 publication; 1.000 reasoning
events vẫn được observer nhận đủ, không có snapshot cho delta, còn snapshot
`state-changed`/`done` tới ngay. Native key test phát Enter khi stream đang chờ,
kiểm handler chạy trước publication rồi kiểm frame đã đổi. Các test này chứng
minh batching và đường input, không phải nghiệm thu latency/CPU trên PTY host.

## Output khi append xuống dưới viewport

`testing/scroll-output.test.tsx` đo byte ANSI thật qua Writable của native
renderer, không đếm ký tự trong cell buffer. Fixture 120×40 có header 3 hàng,
transcript 32 hàng, composer 5 hàng; code fence đang stream có 60 dòng rồi thêm
một dòng. Animation tắt. Native verifier mặc định của test renderer vẫn bật.

- Output của một append làm viewport cuộn một dòng: **1.171 bytes**.
- 30 hàng chồng giữa hai frame dịch đúng một hàng; dòng mới xuất hiện.
- Header/composer giữ nguyên và không được gửi lại trong output append.
- Mục tiêu **<500 bytes/frame chưa đạt**. Test chỉ giới hạn output dưới mức
  repaint cả màn hình; assertion đó không phải assertion đạt mục tiêu 500 byte.

## Khả năng dependency đã cài

Nguồn đọc ngày 2026-11-29, package `@opentui/core@0.9.9`, pin tại `bun.lock`
(integrity bắt đầu `sha512-Dq4pFkTvM6QkQw8lcplnRF1JFbW5vSSY`), upstream
<https://github.com/anomalyco/opentui> (`packages/core`, package pin là revision
được kiểm tra; không xác minh Git commit/tag từ npm artifact):

- `apps/tui/node_modules/@opentui/core/renderables/ScrollBox.d.ts` và
  `chunk-bun-qkerj9a2.js`: `stickyScroll`, `stickyStart`, `scrollTo` và
  `viewportCulling` điều khiển scene scroll/layout. Cosmew đã dùng native
  scrollbox với sticky bottom và culling. Không có option bật ANSI scroll-region
  diff cho scrollbox.
- `NativeSession.d.ts`, `renderer.d.ts`, `zig.d.ts`: frame request được trả về
  nguyên vẹn; không có generic rectangular-scroll output control. `viewport-scroll`
  trong `NativeSessionSplitControl` phục vụ transition của split/footer mode,
  không phải API tối ưu một transcript nằm giữa header và composer.
- `buffer.d.ts`, `OptimizedBuffer.withBuffers`: `current` là buffer so sánh của
  encoder, không được bảo đảm là frame cuối đã hiện; `next` bị clear sau encode.
  Drawing của session cần scene ticket hợp lệ. Tự chèn ANSI scroll và sửa buffer
  so sánh không có giao dịch native công khai để giữ chúng đồng bộ khi frame bị
  skip, output pending, resize hay lỗi.

Không sửa dependency/native binary hay chèn ANSI ngoài native session trong lần
này. Muốn đạt mục tiêu chung cho một dòng append cần native diff nhận ra hàng
dịch và phát scroll-region đồng bộ với comparison buffer, hoặc một output adapter
có parser/frame ownership đầy đủ cho style, grapheme, hyperlink, image và
backpressure. Khả năng đó chưa được triển khai/xác minh. Không suy ra mục tiêu
output khi cuộn từ test sửa tail trên cùng một dòng (69 bytes trước đây).
