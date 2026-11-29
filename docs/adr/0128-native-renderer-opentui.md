# ADR 0128 — Renderer native (OpenTUI) sau một facade kiểu Ink

> **Đã thay thế bởi [ADR 0129](0129-solid-opentui-split-process.md), E2 (2026-11-29).** UI chỉ còn Solid + OpenTUI; facade và dependency chuyển tiếp đã bị xóa. Nội dung dưới giữ làm lịch sử.


- **Trạng thái**: Đã chấp nhận (2026-11-29)
- **Hợp đồng chia sẻ**: không đổi (chỉ thay renderer của `apps/tui`)
- **Dependency mới**: `@opentui/core` 0.9.9, `@opentui/react` 0.9.9 (MIT; binary dựng sẵn qua optionalDependencies cho darwin/linux/linux-musl/win32 × x64/arm64)
- Sửa đổi một phần ADR 0059 (Ink là renderer duy nhất).

## 1. Bối cảnh (đo ngày 2026-11-28/29)

Profile tiến trình TUI thật trong PTY 120×40, provider giả stream markdown mỗi 25 ms
(`.superpowers/profile/run.ts`, `analyze.ts`; máy tải 11–20):

| | Kết quả |
|---|---|
| Stream | 35–38% một nhân CPU; ~42 khung/giây × ~8 ms CPU/khung; ~1 MB ghi ra terminal cho ~15 KB chữ |
| Gõ phím khi stream | trung vị 26 ms (React dev), 9 ms (React production) |
| Phân bổ CPU khi stream (prod) | Ink dựng chữ/output 38%, Yoga 11%, React 7%, backend chung luồng ~15%, UI Cosmew ~15% |

Ink dựng lại chuỗi ANSI của mọi dòng mỗi khung bằng JS; CLI chạy React bản development; mỗi delta stream vẽ một khung.

## 2. Quyết định

1. **Facade** `apps/tui/src/ink/render/` xuất API Ink mà Cosmew dùng (`Box`, `Text`, `Static`, `measureElement`,
   `DOMElement`, `Key`, `useInput`, `usePaste`, `useStdin`, `useStdout`, `useApp`, `render`, `renderToString`).
   Không file nào ngoài facade được import `ink` trực tiếp.
2. **Hai backend** sau facade: `native` (OpenTUI: bộ đệm ô trong Zig, diff theo ô, layout native) là mặc định
   cho phiên tương tác có TTY; `ink` giữ cho `ink-testing-library`, golden frame, khung không-TTY và
   `renderToString`. `COSMEW_RENDERER=ink|native` để chọn tay / chẩn đoán.
3. **Việc độc lập renderer**: CLI chạy React production (`NODE_ENV=production` trước khi nạp React, trừ test);
   gom delta stream thành tối đa ~20 khung/giây cho phần đang stream; bỏ đọc file settings mỗi lần render
   (`usePermissions`).
4. **Mục tiêu nghiệm thu** (cùng kịch bản đo): CPU khi stream ≤ 10% một nhân, gõ phím trung vị ≤ 16 ms,
   cuộn ≤ 16 ms, không mất tính năng (toàn bộ test hiện có pass trên backend `ink`, test PTY pass trên `native`).

## 3. Phương án bị loại
- Viết lại toàn bộ UI sang `@opentui/solid`: nhanh thêm phần React (~7%) nhưng phải viết lại mọi component và test.
- Tự viết lõi native (Zig/Rust + FFI): phải tự đóng gói 8 binary; OpenTUI đã có.
- Chỉ tối ưu Ink (cache dòng): ước tính dừng ở ~10% CPU, không đạt "native".

## 4. Hệ quả
- Hai backend phải cho cùng hành vi; test PTY chạy trên `native`, test component trên `ink`.
- OpenTUI là 0.x: khóa phiên bản chính xác; nâng cấp phải đo lại.
- Màu thật, chuột, clipboard và IME trên từng terminal với backend native: Needs verification.
