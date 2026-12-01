# R01 — Adaptive Evidence-Driven Verification Engine (AEDVE): thiết kế

Cập nhật 2026-12-01. Giai đoạn 1–3 đã triển khai trong [ADR 0147](../../adr/0147-host-verification.md). Nguồn: khảo sát chỉ đọc A3 (`survey.md`, bằng chứng
`file:dòng`), ghi chú nghiên cứu (`related-work.md`), R05 (ADR 0145) và thiết kế R07.

## 1. Bài toán và nguyên tắc

Agent báo "xong" trong khi sản phẩm chưa đạt yêu cầu. Test/build/lint pass hay tool call thành công không đồng
nghĩa chức năng đúng. Nghiên cứu gần đây (xem `related-work.md`) cho thấy: agent tự kiểm vẫn hay sai; LLM làm
giám khảo có nhiễu và thiên kiến xác nhận; verifier kiểm ít → dương tính giả.

Nguyên tắc thiết kế (rút từ yêu cầu + nghiên cứu):
1. **Lời khẳng định của model là giả thuyết.** Phán quyết "đã kiểm chứng" chỉ dựa trên bằng chứng host quan
   sát được (exit code + assertion thật, phản hồi HTTP, ô màn hình PTY, ảnh chụp), gắn với đúng phiên bản mã.
2. **Không tự bịa tiêu chí.** Tiêu chí bắt buộc đến từ yêu cầu của user (sổ R05) hoặc nguồn user dẫn chiếu
   (test, spec, issue). Model chỉ được *đề xuất* tách nhỏ; tiêu chí mơ hồ không được chặn hoàn thành.
3. **Model tự chủ, host bảo đảm.** Model tự chọn cách kiểm, tự sửa; host giữ tính toàn vẹn của bằng chứng,
   trung thực của trạng thái, quyền, sandbox, ngân sách và điểm dừng. Không áp workflow cứng.
4. **Off = hành vi hiện tại byte-for-byte.** Có test so khớp request trên transport.
5. **Hữu hạn.** Mọi vòng kiểm–sửa có ngân sách và điều kiện dừng; không vòng vô hạn.

## 2. Phương án và tự phản biện

| Phương án | Ưu | Nhược | Kết luận |
|---|---|---|---|
| A. Mở rộng Stop hook | Nhỏ, tận dụng hook có sẵn | Phán quyết, ngân sách, chống sửa test thành quy ước rời; khó benchmark | Giữ làm cơ chế phụ cho kiểm riêng của user |
| B. Bộ điều khiển host trong lượt (verification controller) | Một chỗ sở hữu tiêu chí/bằng chứng/ngân sách/kết luận; dùng lại dispatcher, R05, R07 | Implementer có thể thiên kiến khi đề xuất probe | **Chọn làm nền** |
| C. B + verifier con (context mới, tool hạn chế) | Độc lập hơn cho tiêu chí mơ hồ/rủi ro cao (R04) | Tốn token, thêm vòng đời, vẫn phải xác thực bằng chứng | Thêm ở giai đoạn 3, chỉ khi số đo chứng minh đáng |

Phản biện chính đã xử lý:
- *"Kiểm thêm sẽ tốn token vô ích"* → tái dùng bằng chứng đã có trong sổ R05 trước; chỉ probe khi có khoảng
  trống; Adaptive chỉ kiểm sâu tiêu chí rủi ro; đo chi phí trong benchmark.
- *"Chặn nhầm làm phiền"* → phân biệt `fail` (sản phẩm sai), `unknown` (thiếu bằng chứng), `blocked` (thiếu
  khả năng/quyền). Strict yêu cầu bằng chứng cho mọi tiêu chí. Adaptive chỉ yêu cầu kiểm sâu ở tiêu chí phù hợp.
- *"Model sửa test cho pass"* → đóng băng digest của oracle khi tiêu chí được chấp nhận; ghi chép mọi lần sửa
  test/fixture/runner; test bị sửa mất vai trò oracle độc lập (vẫn được sửa hợp lệ bằng quyền thường).
- *"Câu 'xong' đã stream ra người dùng trước khi kiểm"* → ở chế độ bật, câu trả lời cuối là **tạm thời**; host
  công bố trạng thái phán quyết (TUI/SDK/JSONL) và nếu thất bại thì tiếp tục lượt để sửa; không âm thầm xoá
  chữ đã hiện, mà đánh dấu bị thay bằng phán quyết của host.
- *"Kiểm 'trang tải được' không phải test"* → probe phải gắn với tiêu chí cụ thể và đúng bản build (run marker).

## 3. Mô hình dữ liệu

| Kiểu | Trường chính |
|---|---|
| `Criterion` | id, version, outcome quan sát được, binding \| candidate, nguồn (R05 requirement id/span/digest hoặc file:dòng+revision), bề mặt (code/cli/http/tui/web/desktop), oracle refs |
| `VerificationPlan` | criteria versions, target revision/env, mode, ngân sách dự trữ/còn lại, probe ứng viên + lý do |
| `Probe` | criteria được phủ, capability, lời gọi có kiểu (qua dispatcher), kỳ vọng/oracle, ràng buộc target, chi phí ước tính, deadline, cleanup |
| `Evidence` | probe/call/journal ref, thời điểm, fingerprint target + oracle, kết quả có kiểu, assertion, digest, excerpt/archive ref, độ tươi (dùng lại sổ R05) |
| `Verdict` | mỗi tiêu chí `pass`/`fail`/`unknown`/`blocked` + evidence ids + lý do; tổng hợp, lý do dừng, ngân sách đã dùng |

## 4. Bốn chế độ

| Chế độ | Hành vi |
|---|---|
| **Off** (mặc định) | Đường hiện tại, không chỉ dẫn/schema/sự kiện/journal mới; test byte-identical |
| **Light** | Dùng lại bằng chứng có sẵn; lấp khoảng trống bằng probe rẻ nếu còn ngân sách; công bố lỗi đã biết và gắn nhãn tiêu chí chưa kiểm |
| **Strict** | Mọi tiêu chí binding phải có bằng chứng tươi, phù hợp trước khi "verified"; hành vi runtime ưu tiên probe trực tiếp; thiếu → incomplete/blocked rõ ràng; exec trả mã khác 0 khi chưa đạt |
| **Adaptive** | Ước lượng rủi ro theo tiêu chí (bề mặt người dùng yêu cầu, phạm vi diff, interface công khai, persistence/policy, oracle độc lập, bằng chứng hiện có); kiểm sâu/độc lập chỉ ở nơi tăng độ tin cậy đáng kể; công bố lý do và khoảng trống |

Ngân sách: giao giữa ngân sách người dùng đặt và giới hạn lượt hiện có (token, thời gian, tool call, chi phí);
Adaptive giai đoạn 3 dùng ngưỡng xác định để có thể lặp lại phép đo đối chứng. Tất cả chế độ bật có trần hữu hạn. Dừng khi đạt ngưỡng, khi không
probe nào cải thiện kết quả, khi hết ngân sách/khả năng, hoặc khi cùng lỗi lặp với đầu vào không đổi.

## 5. Probe theo bề mặt

| Bề mặt | Hôm nay | Cần thêm |
|---|---|---|
| CLI/test/library | `exec_command` qua dispatcher, exit code có kiểu | Gắn kết quả với assertion thật + revision; phát hiện test bị skip |
| HTTP/API cục bộ | `web_fetch` chặn loopback (đúng cho web công khai) | Probe HTTP cục bộ có phân quyền, chỉ tới server do chính phiên khởi động (run marker), không mở rộng web_fetch |
| TUI | PTY thật nhưng output bị bỏ ANSI | Probe PTY trả ảnh chụp ô ký tự có giới hạn (tái dùng mô hình `TerminalScreen`), phím/resize trên phiên sở hữu |
| Web (JS) | Chỉ qua MCP do user cấu hình (Playwright/Chrome DevTools) | Capability-gated: dùng nếu có, ghi rõ khi không có; không tự cài trình duyệt |
| Desktop | Không có | Ngoài phạm vi giai đoạn đầu (cần đồng ý OS) — ghi `blocked` |

Mọi probe đi qua ToolDispatcher và policy hiện có; probe không tăng quyền; nội dung trang/terminal là dữ liệu
không tin cậy, không thể sửa tiêu chí/phán quyết.

## 6. Giai đoạn triển khai và nghiệm thu

1. **Bộ điều khiển + phán quyết + Off parity**: controller chỉ tạo khi bật; tiêu chí từ R05; phán quyết từ bằng
   chứng có sẵn; trạng thái tạm thời của câu trả lời cuối; `/config` + footer + SDK/IPC + JSONL exec; chống sửa
   oracle. Nghiệm thu: Off byte-identical; khẳng định giả của model; ngữ cảnh bị nén; steer mâu thuẫn; ghi bị từ
   chối; ghi trong lúc check chạy; chạy sai cwd; huỷ; khôi phục.
2. **Probe runtime**: CLI/library, HTTP cục bộ có run marker, ô màn hình PTY; MCP trình duyệt capability-gated.
   Nghiệm thu bằng process thật: server cũ, sẵn sàng vs thoát, không TTY, sandbox lỗi, timeout, dọn dẹp.
3. **Adaptive + verifier con + hợp nhất R07**: xếp hạng probe theo giá trị/chi phí; verifier con khi đáng;
   bài học R07 ảnh hưởng chọn probe nhưng không tạo/yếu tiêu chí. Nghiệm thu: sửa oracle, sửa test hợp lệ, tool
   output độc hại, vượt ngân sách con, phán quyết mâu thuẫn, flaky, sửa lặp thất bại.

## 7. Benchmark đối chứng

Kết quả suite có kiểm soát và cách chạy lại nằm ở [benchmark.md](benchmark.md).

Cùng model, effort, tool, quyền, máy và snapshot; chạy cặp Off/Light/Strict/Adaptive, đảo thứ tự, lặp. Provider
kịch bản cho parity/giao thức; model thật (grok-4.7, ngân sách nhỏ) cho hành vi. Tách tập hiệu chỉnh và tập đánh
giá. Họ tác vụ có oracle ẩn với implementer: CLI, library, web/API (server cục bộ + run marker), TUI (PTY + kiểm
ô ký tự). Gồm cả sản phẩm đúng, gần đúng, test fail/skip, sai target, bằng chứng cũ, flaky, bị từ chối quyền,
thiếu khả năng. Chỉ số: tỷ lệ báo hoàn thành sai, hoàn thành đúng, chặn nhầm, token, thời gian, CPU/RAM.

## 8. Giới hạn trung thực

Desktop và trình duyệt first-party ngoài phạm vi đầu. Kết quả benchmark dùng để đo chất lượng bằng chứng.
Reviewer chỉ nhận gói bằng chứng và kết quả reviewer phụ thuộc vào các quan sát host cung cấp.
Trên Linux, probe không gửi byte đánh thức nếu bảng đã hiện đúng tuple `ESTABLISHED`. Hai lần đọc procfs
vẫn có thể bỏ sót thay đổi thoáng qua của tập `SO_REUSEPORT` hoặc trạng thái TCP vì procfs không xác nhận
nguyên tử kết nối đang chờ thuộc inode listener nào.

Ghi qua shell được kiểm tại các mốc lấy fingerprint. Khi workspace không có Git, chỉ oracle đã ghim
nằm trong phạm vi quan sát. Tệp bị ignore, thay đổi bên ngoài workspace và ghi rồi hoàn tác giữa hai
mốc có thể bị bỏ sót. Verdict công bố coverage của lần lấy mẫu.

## 9. Trạng thái triển khai

- **Giai đoạn 1 (contract 1.86).** Bộ điều khiển host, bằng chứng từ journal, oracle được ghim và
  Off parity.
- **Giai đoạn 2 (contract 1.87).** ToolDispatcher thu thập tổng kết runner, HTTP trên listener thuộc
  task cùng phiên, ô màn hình PTY và quan sát MCP trình duyệt. `/verify` hiện bằng chứng theo tiêu chí.
  Mỗi quan sát dùng thế hệ ghi, định danh đích và assertion từ yêu cầu gốc để đối chiếu. ADR 0147
  mô tả marker, giới hạn và các trường hợp cần kiểm chứng thêm. Xem [báo cáo triển khai giai đoạn 2](../../../report-r01p2.md).
- **Giai đoạn 3 (contract 1.88).** Adaptive đọc sổ R05 và tín hiệu R07 để xếp mức rủi ro theo từng tiêu chí
  và toàn lượt. Chạy thấp như Light. Khoảng trống cơ học ở mức trung bình/cao có thể dùng một đợt sửa như
  Strict. Tái dùng bằng chứng mới đủ sức chứng minh và bỏ qua request bổ sung khi đã đạt. CLI reviewer dùng
  một request cô lập, chỉ đọc gói quan sát có giới hạn. Khi reviewer mâu thuẫn với host, verdict giữ phán quyết
  của host và kèm ghi chú bất đồng. Câu ghép Việt/Anh có thể yêu cầu cả sửa tệp và chạy lệnh. Oracle sửa đúng
  yêu cầu có trạng thái `authorized_edit`, và kết quả trái ngược cùng thế hệ ghi có dấu `flaky`. Số đo
  dùng provider kịch bản. Hiệu quả reviewer với provider live cần nghiệm thu riêng.

- **Ghi qua shell (contract 1.90).** Thay đổi thấy từ Git status, HEAD hoặc hash oracle làm bằng chứng
  trước đó cũ, kể cả khi lệnh kiểm tự ghi. Các mốc ngoài tool được ghi bền vững. Xem phần bổ sung trong
  [ADR 0147](../../adr/0147-host-verification.md#bổ-sung-r01--ghi-qua-shell-contract-190).

## 10. Probe đa nền tảng

| Nền tảng | HTTP loopback đã triển khai | PTY và bằng chứng |
| --- | --- | --- |
| macOS | `lsof` hệ thống kiểm nhóm tiến trình và TCP peer của đúng socket đã mở. | **Đã xác minh live trên host macOS arm64** (HTTP loopback thật + native PTY thật). |
| Linux | Cả hai bảng TCP/TCPv6 phải cho thấy đúng một listener khớp địa chỉ (kể cả wildcard) trước và sau khi kết nối. Cùng inode, PID giữ socket và start tick của PID đó lẫn PID gốc, cùng quyền task còn hiệu lực, mới cho phép gửi 1 byte method để đánh thức `TCP_DEFER_ACCEPT`. Kiểm peer `ESTABLISHED` trước khi gửi phần còn lại. `lsof` chỉ dự phòng cho kiểm tra peer. | **Đã xác minh live (2026-12-01):** 212 pass, 0 fail (11 Windows-only skip) trên `oven/bun:1.4.4` (cài `git`, không `lsof`), gồm HTTP loopback `/proc` với kiểm tra hai lần, workspace fingerprint và native Linux PTY. |
| Windows | Trên x64/arm64, dùng native `System32\iphlpapi.dll` (`GetExtendedTcpTable`) và `kernel32.dll` (Toolhelp32 + `GetProcessTimes`) kiểm bảng TCP và cây tiến trình chống PID reuse; fallback PowerShell `Get-NetTCPConnection`/`Win32_Process` + `netstat.exe`. | **Đã xác minh live trên GitHub Actions `windows-latest` (2026-12-01, run `46655435349`, commit `06bf33ec`):** 219 pass, 5 POSIX-PTY skip, 0 fail trong 78.53s (gồm HTTP loopback CRUD/foreign rejection, native NTFS `SecureFiles` + R07 và workspace fingerprint). Windows PTY vẫn báo `UNSUPPORTED` theo khả năng runtime. |

Cả ba đường kiểm xác nhận listener trước khi kết nối và peer của chính kết nối đó trước khi gửi yêu cầu HTTP đầy đủ.
Windows thử cấp phát PTY của Bun và báo `UNSUPPORTED` nếu runtime không cấp phát được. Contract 1.89 nhận
đường dẫn oracle tương đối có dấu gạch chéo ngược, chuẩn hóa khi đối chiếu lần ghi và nhận tên runner
Windows trong ngữ pháp lệnh kiểm đơn giản. Off giữ hành vi và phong bì JSONL 1.85.

## Hardening R01

- Công cụ theo bề mặt yêu cầu: HTTP/browser và task nền mở `verify_http`, terminal mở
  `verify_terminal`, yêu cầu thiếu phép kiểm hoặc vòng sửa mở `verification_plan`. Gợi ý chạy
  kiểm chứng đi ở cuối tin nhắn để giữ system instruction ổn định.
- Reviewer Adaptive mặc định tắt. Khi bật bằng `verification.independentReview`, reviewer dùng
  selection của lượt hiện tại. Phiên giữ các tiêu chí và oracle khi đổi model, tính lại ngân sách
  theo cửa sổ của model mới.
- Verdict lưu workspace digest trong `verification.completed`. Mốc đầu lượt sau khi mở lại phiên
  đối chiếu digest để đánh dấu bằng chứng cũ. Trạng thái thể hiện phép kiểm sử dụng oracle người dùng
  yêu cầu sửa và ứng viên đã kiểm với oracle độc lập.
- HTTP hỗ trợ CRUD với JSON và xác nhận quyền sở hữu socket cho lần gửi duy nhất. Browser loopback
  cần HTTP probe cùng origin và thế hệ ghi, URL từ snapshot phải đúng và chứa literal đã yêu cầu.
  Server có thể cung cấp thêm run marker.
- Chạy `bun scripts/r01-live-bench.ts` để so sánh Off, Adaptive và Strict với provider đã cấu hình.
  [Phương pháp đo và giới hạn](benchmark.md)
