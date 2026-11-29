# ADR 0130 — Giảm output frame cuộn của Solid

- Ngày: 2026-11-29
- Trạng thái: Accepted; host CPU/PTY: Needs verification
- Tiếp nối: ADR 0129, Phase P4 trong `docs/delivery/tui-v4/native-renderer.md`

## Bối cảnh

Harness `openSolid` 120×40, cùng Markdown và delta 12 ký tự/25 ms của profile,
tái hiện output khoảng 2,9 KB/frame. Native diff phát nhiều CUP/SGR cho từng từ
khi hàng dịch vị trí; spinner chỉ đổi một cell, composer/footer không repaint.
OpenTUI 0.9.9 không cung cấp generic scroll-region transaction với comparison
buffer. Không sửa buffer native hoặc chèn scroll ngoài luồng output của Session.

## Quyết định

`solid/output/frame-output.ts` là Writable adapter bên trong luồng output được
NativeSession sở hữu. Nó chỉ thay một native copy chứa đúng một synchronized
frame hoàn chỉnh bằng chuỗi VT tương đương: so hàng **đủ cell và style**, nhận
vùng dịch lên 1–8 hàng, phát DECSTBM + SU, trả margins về toàn màn hình rồi diff
phần còn lại. Các run cùng style nối qua khoảng trống đã biết; luôn giữ cursor,
foreground/background, attributes và pending-wrap ở cột cuối frame. Bỏ hide cursor lặp, giữ cặp
synchronized-output để scroll và tail là một cập nhật nguyên tử.

Native scene/comparison buffer vẫn nhận frame ban đầu. Adapter giữ shadow riêng
của chuỗi native; output thay thế phải tái tạo cùng terminal screen. Không đổi
transcript projection, không trì hoãn dòng mới hay sao chép Markdown sang một
static/live tree thứ hai. Bottom-follow vẫn dịch đúng vùng ngay khi dòng hoàn
tất; sửa cùng dòng không cuộn. Không có contract công khai mới, dependency mới,
hoặc thay đổi permission boundary.

Giới hạn rõ ràng: chỉ ASCII/BMP rộng một cell và tập CSI/SGR native đã kiểm.
Grapheme phức tạp, combining mark, wide cell, hyperlink, image hoặc control lạ
đi qua nguyên byte và tắt tối ưu cho vòng đời adapter. Copy có nhiều frame hoặc
frame bị chia cũng đi qua nguyên byte; không gom output để chờ delimiter.
Query terminal đã biết không đổi cell chỉ invalidate shadow. Resize bỏ shadow;
suspend/external output không nhận diện được chọn fallback bảo thủ. Chỉ tối ưu copy
≤1 MiB, shadow ≤100.000 cell. Không tuyên bố target byte cho fallback.

Callback của Writable chỉ hoàn tất khi sink thật hoàn tất; lỗi và backpressure
được trả cho NativeSession. Renderer vẫn sở hữu thứ tự và presentation, adapter
không có queue riêng ngoài Writable chuẩn. Runtime giữ resize SIGWINCH, buộc
`remote: false` (wrapper không có identity `process.stdout`), chuyển external
stdout qua interception động của renderer và khôi phục write khi đóng. Việc
bọc stdout chuyển native stdout writer sang custom sink; chi phí JS, terminal
capabilities, resize, suspend và restoration trên PTY host cần coordinator đo.
Host tmux/screen/zellij giữ sink native vì wrapper làm mất host-multiplexer
hints của OpenTUI. Native paint/diff vẫn chạy; không dùng test renderer để suy
ra CPU ≤5%.

## Bằng chứng và giới hạn

Regression kiểm terminal styled cells của **mọi frame** trước/sau bằng VT oracle
độc lập, giữ byte/row budget và same-line invariant; thêm case background/attrs,
residual edits, unsupported protocol, fragments, resize, cursor, sink failure và
external output/suspend routing. Đây không phải bằng chứng OS/live.

Nguồn đọc trực tiếp ngày 2026-11-29: artifact đã cài `@opentui/core@0.9.9`, pin
trong `bun.lock` (integrity bắt đầu `sha512-Dq4pFkTvM6QkQw8lcplnRF1JFbW5vSSY`),
`NativeSession.d.ts`, `renderer.d.ts`, `buffer.d.ts` và `chunk-bun-qkerj9a2.js`
(`NativeSession.writeSink`, `CliRenderer` stdout ownership/remote detection,
frame event sau presentation); upstream <https://github.com/anomalyco/opentui>.
Không xác minh Git commit/tag từ npm artifact. Không thêm dependency.

## P8 — Tái sử dụng bộ nhớ output

Adapter giữ bộ hàng shadow theo kích thước terminal và buffer byte dùng lại.
Mỗi copy tiếp tục đi qua một callback hoàn tất. Với fd stdout của TTY POSIX
đang rảnh, copy tới 4.096 byte đi thẳng qua write đồng bộ. Phần còn lại của
short write và các tình huống backpressure dùng stream đã mượn. Số đo và
giới hạn PTY host nằm ở [Phase P8](../delivery/tui-v4/native-renderer.md#phase-p8).
