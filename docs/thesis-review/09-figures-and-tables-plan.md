# Kế hoạch hình vẽ và bảng biểu

Dùng vector cho sơ đồ và biểu đồ, nhãn tiếng Việt, giữ tên symbol khi giúp đối chiếu mã. Bố cục ngang khoảng 16:9 khi quan hệ chạy trái–phải và đọc được ở khổ A4. Khi in thử, kiểm tra chữ, chú giải, ký hiệu trên bản xám và caption. Dùng nét khác nhau cho dữ liệu bền vững và delta, hoặc cho đường hiện thực và đường đề xuất. Tách sơ đồ vượt quá một lập luận. [Đề cương](08-thesis-master-outline.md) · [Ma trận mã nguồn](03-source-evidence-matrix.md)

| Mã và mục | Loại, mục đích | Thành phần và quan hệ | Nguồn |
|---|---|---|---|
| H1.1 · 1.1 | Sequence tối giản. Nêu vấn đề báo xong sớm | Yêu cầu → ghi tệp → lệnh chạy → điểm dừng → oracle | task-verification.test.ts, tình huống unresolved check |
| H2.1 · 2.1–2.3 | C4 Context. Xác lập phạm vi | Người dùng ↔ Cosmew, Cosmew ↔ provider/MCP, Cosmew ↔ kho mã | CLI entry, models adapter, orchestrator |
| H2.2 · 2.3 | C4 Container kiêm deployment cục bộ | TUI → SDK → tiến trình backend → ports → adapters/SQLite. Chú thích ranh giới tiến trình | backend-host.ts, packages/sdk/src/remote, ADR 0129 |
| H2.3 · 2.4 | Sequence có vùng trạng thái | Submit → stream → dispatch → result → lặp/dừng. Nhánh steering và cancellation | packages/core/src/agent/turn.ts, agent events, turn-tools.ts |
| H2.4 · 2.5 | Data flow với trust boundary | Policy ứng dụng, chấp thuận, kiểm lại, executor, sandbox khi bật và proxy. Biên người dùng/MCP | orchestrator.ts, tool-policy.ts, native-sandbox.ts |
| H2.5 · 2.6 | ERD chọn lọc | Session, message, checkpoint, tool output, audit và khóa liên kết được xác minh | packages/persistence/src/database.ts và store tương ứng |
| H3.1 · 3.2 | State machine hiện hành | Task unfinished, matches receipt, pending check, continuation có điều kiện, verified. Biểu diễn turn receipt riêng | progress.ts, TurnRun.finalTaskState, ADR 0087 |
| H3.2 · 3.3 | State machine đề xuất | Open, satisfied, invalidated, unknown. Edge theo event scope/version và oracle độc lập | 06 và thiết kế sẽ được duyệt |
| H3.3 · 3.5 | Pipeline bằng chứng và compaction | Redact → digest/archive → clip/compact → đối chiếu outgoing → đọc lại nếu cần. Hiển thị đường truy xuất có kiểm quyền | TurnTools, output-archive.ts, ADR 0063/0083 và tests |
| H3.4 · 3.6 | Sequence khôi phục | Journal → đóng tiến trình → mở phiên → kiểm tra checkpoint/outcome → quyết định | checkpoint-store.ts, journal-reconstruction.ts, runtime-recovery.test.ts |
| H4.1 · 4.4 | Sequence MCP hoặc subagent | Client → discovery/registry → dispatcher → server, nhánh quyết định quyền. Subagent là panel riêng nếu cần | packages/mcp/src/client.ts, packages/agents/src/subagents.ts |
| H4.2 · 4.5 | Pipeline IPC/render | Backend delta → SDK → projection → frame scheduling → OpenTUI → terminal. Ghi phần thư viện | frame-output.ts và ADR 0128–0131 |
| H5.1 · 5.1–5.3 | Sơ đồ thực nghiệm ghép cặp | Snapshot → cấu hình ngẫu nhiên thứ tự → agent → chốt trạng thái → oracle → phân tích | 10-experimental-design.md, manifest tương lai |
| H5.2 · 5.4 | Biểu đồ kết quả, sau khi đo | Chênh lệch ghép cặp có CI, denominators, kết quả theo strata và trade-off latency | Dữ liệu thực nghiệm đã đóng băng |
| A.H1 · phụ lục | Biểu đồ PTY tùy chọn | p50/p95 độ trễ và frame time, CPU/RSS, mỗi điểm gắn cấu hình và phase | bench host và replay chỉ khi có số trước/sau |

| Mã | Nội dung và cột chính |
|---|---|
| B1.1–B1.3 | Quan sát và giá trị chứng minh · So sánh cơ chế và biên bằng chứng · RQ, giả thuyết, outcome, oracle |
| B2.1–B2.3 | Actor và ca sử dụng · RF/RNF, package, test và tiêu chí nghiệm thu · Mối đe dọa, kiểm soát, tầng cưỡng chế và điều kiện |
| B3.1–B3.2 | Kiểu event, provenance, hàm quyết định và giới hạn · Chuyển trạng thái, input, expected và source |
| B4.1–B4.3 | Phiên bản runtime/build · Adapter, tool, hồ sơ mở rộng và trạng thái · Kiểm thử, môi trường, dữ liệu, kết quả, phạm vi |
| B5.1–B5.2 | Environment, model, snapshot, repeat và budget · Task ID, nhóm, điều kiện, oracle và chính sách lỗi |
| B5.3–B5.5 | Biến thay đổi ở từng đối chứng · Mẫu số, ước lượng hiệu ứng, CI, chi phí · Sai hỏng, trace, nguyên nhân và ảnh hưởng |
| A.B1–A.B3 | Event/API cần trích · Test cases và quy trình tái lập · Bench tổng hợp nếu đã đo |

Chỉ tách riêng Use Case Diagram, sơ đồ đa tác nhân, vòng đời MCP hoặc sơ đồ progressive exploration khi có luận điểm cần đọc ở chương tương ứng. H2.1 cùng B2.1 đủ để giải thích nhóm vai trò cơ bản.
