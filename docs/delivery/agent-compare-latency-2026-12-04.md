# Độ trễ first-output của Cosmew: phân rã theo mốc (2026-12-04)

Bối cảnh: trong benchmark ngày 2026-12-03 ([báo cáo](agent-compare-report-2026-12-03.md)), Cosmew có first model output
chậm nhất (median 10,0 s, Codex 7,3 s, OpenCode 4,1 s). Lần đo này dùng công cụ mới:

- `COSMEW_EXEC_TIMINGS=1` cho `cosmew exec --json`: thêm một dòng `exec.timings` cuối output (không chứa nội dung).
- `bun scripts/bench/prepare-cosmew-home.ts --to <dir>`: tạo bản sao home chỉ gồm `provider-auth.sqlite` (snapshot qua
  `VACUUM INTO`, kể cả WAL), `config.toml` và `settings.json` rỗng. Bản sao không có `mcp.json`, `mcp-auth` hay plugin.
  Bản sao giữ tham chiếu thông tin xác thực nên đã bị xoá ngay sau khi chạy.

## Cấu hình

- Ngày chạy: 2026-12-04. Commit chứa công cụ đo: `e1ac05f0` (nhánh `dev`). Harness chạy từ working tree, có phần harness
  chưa commit.
- Chỉ chạy Cosmew: `gpt-6.2-sol`, effort `high`, `--fast` (priority), tài khoản `chatgpt-1`. Đây là tài khoản đã được duyệt
  riêng cho benchmark cùng model.
- Task: `http-items`, `cli-argument`, `pagination`, mỗi task 1 lần. Lệnh:
  `bun scripts/agent-compare-bench.ts --agents cosmew --cosmew-home <copy> --tasks http-items,cli-argument,pagination`.

## Kết quả

Cả 3 lượt đều Strict Pass, không có lượt nào báo sai là đã xong. `http-items` báo `completed` và đạt.

| Chỉ số (mean / median, n=3) | Giá trị           |
| --------------------------- | ----------------- |
| Total tokens                | 28 160 / 30 010   |
| Cache read                  | 66,0 % / 75,1 %   |
| Est. USD                    | 0,0467 / 0,0419   |
| Wall                        | 21,0 s / 22,1 s   |
| Peak RSS                    | 263 MiB / 254 MiB |

Mốc thời gian (ms từ lúc tiến trình khởi động, mean / median):

| Mốc                            | Mean   | Median |
| ------------------------------ | ------ | ------ |
| Parse xong CLI                 | 254    | 234    |
| Dựng Application               | 18     | 18     |
| **Xác minh tài khoản/model**   | 5 044  | 3 677  |
| MCP settle (home không có MCP) | 0,7    | 0,7    |
| Request model đầu tiên         | 5 722  | 4 323  |
| Byte phản hồi đầu tiên         | 7 073  | 6 072  |
| Đầu ra đã giải mã đầu tiên     | 8 785  | 7 684  |
| Provider wait (cả lượt)        | 13 349 | 14 911 |
| Tools (cả lượt)                | 811    | 1 027  |
| Teardown                       | 13     | 12     |

## Nhận định

1. Bước xác minh tài khoản/model trước lượt (`verifyHeadlessSelection` → `client.verifyAccount`, cùng
   `refreshModelMetadata`, ADR 0086) chiếm khoảng 3,7–5 s. Đây là phần lớn khoảng cách first-output so với Codex và
   OpenCode, vì hai agent này gửi request của lượt ngay. Bước này gồm một request nhỏ tới provider và có thể tính phí.
2. Phần còn lại hợp lý. Từ request đầu tới byte đầu khoảng 1,4–1,8 s, phụ thuộc provider. Từ byte đầu tới đầu ra giải
   mã đầu tiên khoảng 1,6 s, là phần reasoning ở effort `high`. Bootstrap, MCP và teardown đều dưới 0,3 s.
3. Không còn MCP của người dùng nên RSS median giảm từ 536 MiB (lượt chạy lại ngày 2026-12-03) xuống 254 MiB. Lượt chạy
   không ghi vào `~/.cosmew` thật nên không còn làm hỏng test isolation guard của các phiên test chạy song song.

Hướng cải thiện (chưa làm): bỏ qua bước xác minh trong `exec` khi tài khoản và model đã được xác minh gần đây, hoặc chạy
xác minh song song với request đầu tiên và huỷ lượt nếu xác minh thất bại. Thay đổi này đụng tới ADR 0086 nên cần một ADR
bổ sung.

Giới hạn: chỉ có n=3, một tài khoản, một mạng. Chưa đo lại Codex và OpenCode trong cùng phiên. Số liệu ở đây chỉ dùng để
định hướng, không thay thế baseline 3 agent × 3 lần.
