# Đề cương báo cáo đồ án Cosmew

**Tên trên bìa hiện có** — Thiết kế và xây dựng nền tảng tác nhân trí tuệ nhân tạo hỗ trợ phát triển phần mềm. Giữ tên này cho đến khi có xác nhận của khoa. Phương án B dự kiến 54–73 trang phần chính, chưa tính đầu/cuối và phụ lục. Dùng nguồn nội bộ ở ma trận bằng chứng và mã hình/bảng ở danh mục kèm theo. Các nguồn học thuật theo tên được tra trong danh mục tham khảo. Các đề mục dưới đây là chỉ dẫn biên soạn để duyệt. [Ma trận nguồn](03-source-evidence-matrix.md) · [Hình và bảng](09-figures-and-tables-plan.md) · [Tài liệu tham khảo](13-references.md)

## Phần đầu

| Mục, mục đích và luận điểm | Bằng chứng và tài liệu | Hình, bảng, công thức | Độ dài, trọng tâm và phụ thuộc |
|---|---|---|---|
| Bìa và phụ bìa. Xác lập tên, loại học phần, đơn vị, thông tin hành chính | Mẫu Word và quy định Đại học Vinh cần xác nhận | Mẫu bìa của trường | 1–2 trang, bắt buộc. Chờ xác nhận quy cách |
| Cam đoan và cảm ơn. Nêu trách nhiệm về nguồn, thư viện và hỗ trợ thực tế | Quy định trường, nhật ký đóng góp và danh mục dependency | Không cần minh họa | 1–2 trang, bắt buộc theo mẫu. Chờ xác nhận mẫu |
| Tóm tắt tiếng Việt, Abstract, từ khóa. Nêu bài toán, phương pháp, đánh giá và kết quả đã đo | Chương 3, chương 5, đối chiếu thuật ngữ với công trình liên quan | Một đoạn mỗi ngôn ngữ | 1–2 trang, cao. Hoàn thiện sau khi có số liệu |
| Mục lục và danh mục hình, bảng, thuật ngữ. Định vị phát biểu và dữ liệu | Heading/caption thực tế, hợp đồng và định nghĩa trong báo cáo | Danh mục cập nhật bằng trường Word | 2–4 trang, hành chính. Sau dàn trang |

## Chương 1 · Bài toán và công trình liên quan

| Tiểu mục và mục đích | Nội dung, luận điểm và nguồn | Hình, bảng, công thức | Trang, bảo vệ và phụ thuộc |
|---|---|---|---|
| 1.1 Bối cảnh và động lực | Phân biệt LLM, tác nhân, harness và evaluator. Dẫn trace có đọc tệp hoặc lệnh chưa xong từ task-verification. Đọc ReAct, SWE-agent | H1.1, chuỗi từ yêu cầu đến phản hồi | 1–2, cao. Có ngay |
| 1.2 Phát biểu bài toán | Định nghĩa task, điều kiện dừng, bằng chứng và oracle. Trace TS/Go và lệnh khác trong progress.ts, turn.ts. Đối chiếu Agentless | B1.1, bảng outcome và trạng thái | 2, rất cao. Có ngay |
| 1.3 Công trình và hệ thống liên quan | So sánh ReAct, SWE-agent, Agentless, OpenHands, MemGPT, SWE-bench, Terminal-Bench, τ-bench, Anthropic harness và CLI. Đọc 04–05 | B1.2, so sánh biên cơ chế | 3–4, cao. Chốt phạm vi nguồn |
| 1.4 Khoảng trống, RQ và phạm vi | Giảm báo sai, giữ khả năng mở lại bằng chứng, khôi phục nghĩa vụ. Nêu giả thuyết và yếu tố ngoài phạm vi. ADR 0063/0083/0087 và 06 | B1.3, RQ → luận điểm → phép đo | 2, rất cao. Chốt phạm vi |
| 1.5 Đóng góp và tổ chức báo cáo | Tách phần đã hiện thực, phần đề xuất và phần sẽ đo. Nêu một đóng góp chính và hai hỗ trợ, đối chiếu Ch. 3 và 5 | Biểu đồ liên hệ chương ở mức tùy chọn | 1, cao. Cập nhật sau kết quả |

## Chương 2 · Yêu cầu và kiến trúc hệ thống

| Tiểu mục và mục đích | Nội dung, luận điểm và nguồn | Hình, bảng, công thức | Trang, bảo vệ và phụ thuộc |
|---|---|---|---|
| 2.1 Tác nhân, ca sử dụng và phạm vi | Người dùng, mô hình, kho mã, công cụ, dịch vụ MCP. Kế thừa bảng yêu cầu đã rà trong Word. Tham khảo SWE-agent ACI và tài liệu MCP | H2.1, B2.1 | 2, cao. Chốt định nghĩa |
| 2.2 Yêu cầu và tiêu chí nghiệm thu | Chuẩn hóa RF/RNF, tách điều kiện thành công độc lập với tín hiệu nội bộ. Dẫn task-verification, runtime-recovery, contract events | B2.2 yêu cầu–mã–test–oracle | 2–3, rất cao. Nghiệm thu repo có sẵn, oracle đề xuất |
| 2.3 Kiến trúc tổng thể và ranh giới | Monorepo, composition root, ports và các adapter. Lần từ apps/cli/src/backend-host.ts qua core, SDK và TUI. Đối chiếu quy tắc phụ thuộc | H2.1–H2.2, bảng ownership ở B2.2 | 2–3, cao. Có ngay |
| 2.4 Phiên, vòng lặp và sự kiện | Quan hệ session/turn, stream, gọi công cụ, queue, steering, cancellation và kết thúc. packages/core/src/agent/turn.ts và contracts. Liên hệ ReAct, ACI | H2.3 sequence và trạng thái | 3–4, cao. Có ngay |
| 2.5 Ranh giới quyền và mô hình đe dọa | Cấp quyền, thu hồi, kiểm lại, audit và lỗi đóng. Phân biệt policy với Seatbelt/bubblewrap khi được cấu hình. Xác định biên MCP và nội dung không tin cậy. packages/tools/src/orchestrator.ts, packages/security/src/tool-policy.ts, native-sandbox.ts | H2.4, B2.3 | 2–3, cao. Giới hạn theo nền tảng |
| 2.6 Dữ liệu bền vững | SQLite, checkpoint, journal, archive, phiên/fork. packages/persistence/src/database.ts và journal-reconstruction.ts. Đối chiếu workflow recovery | H2.5 ERD chọn các thực thể chính | 1–2, cao. Xác nhận schema tại snapshot |

## Chương 3 · Thiết kế và hiện thực cơ chế kiểm chứng

| Tiểu mục và mục đích | Nội dung, luận điểm và nguồn | Hình, bảng, công thức | Trang, bảo vệ và phụ thuộc |
|---|---|---|---|
| 3.1 Mô hình bằng chứng | Phân lớp quan sát nội dung, receipt, kết quả cuối tiến trình và oracle nghiệp vụ. Dẫn progress.ts, ADR 0087 và Agentless | B3.1 loại và giới hạn chứng minh | 2, rất cao. Có ngay |
| 3.2 Cơ chế hiện hành | Tìm path, nhận receipt, nghĩa vụ lệnh, pending và giới hạn một lượt sửa. Giải thích HTML mới là trường hợp riêng. Phân biệt checkpoint và turn outcome | H3.1, B3.2. Pseudocode bám progress.ts/turn.ts | 2–3, rất cao. Có ngay |
| 3.3 Thiết kế truy vết đề xuất | Manifest, kiểu obligation, provenance và phiên bản artifact. Phép kiểm chọn trước cho pilot. Dùng yêu cầu/kiểm thử chấp nhận làm nền tảng | H3.2, B3.2. Quan hệ R × E, transition và boolean điều kiện dừng | 2–3, rất cao. Phụ thuộc duyệt và triển khai |
| 3.4 Bất biến và phân tích | Scope mismatch, invalidation, trạng thái không biết, overflow, dừng và phục hồi. Chứng minh quy nạp theo event cho bất biến riêng, phản ví dụ cho giới hạn | B3.2. Dự kiến O(k+d+b) mỗi event | 2–3, rất cao. Chứng minh theo thiết kế đã chốt |
| 3.5 Vòng đời bằng chứng | Archive phân trang, digest trước metadata archive, đối chiếu với request sau clipping/compaction, phép đọc lại có quyền. ADR 0063/0083, TurnTools, archive và test | H3.3, B3.1. Pseudocode đối chiếu bằng chứng còn hiển thị | 2–3, cao. Mã có sẵn, số liệu cần đo |
| 3.6 Khôi phục và ca minh họa | Giữ nghĩa vụ qua restart. Phân biệt commit SQLite với kết quả tiến trình. Đối chiếu checkpoint-store.ts và runtime-recovery. Dùng trace tuần tự của một tác vụ | H3.4, B3.2. Ví dụ một nghĩa vụ còn mở trước/sau restart | 2, cao. Ca nâng cao phụ thuộc P1 |

## Chương 4 · Tích hợp nền tảng và kiểm thử hệ thống

| Tiểu mục và mục đích | Nội dung, luận điểm và nguồn | Hình, bảng, công thức | Trang, bảo vệ và phụ thuộc |
|---|---|---|---|
| 4.1 Môi trường, tổ chức và triển khai | TypeScript/Bun, package boundaries, dependency catalog, entry CLI và script build. Giải thích lựa chọn kiểu dữ liệu và trade-off hệ sinh thái | B4.1 cấu hình và phiên bản | 1–2, vừa. Chốt SHA phát hành |
| 4.2 Adapter mô hình | Chuẩn hóa streaming, capability, login, reasoning replay, usage, context limits và model switching. packages/models/src/adapter.ts, registry.ts và provider tests. Đọc tài liệu provider | B4.2 capability, loại bằng chứng và giới hạn live | 2, cao. Live riêng nếu nghiệm thu |
| 4.3 Nạp, lắp ghép và thu gọn ngữ cảnh | Project instructions, tìm mã theo nhu cầu, token budget, memory, compaction và fallback. packages/workspace/src/project-context.ts, context/model-compaction.ts. Đối chiếu MemGPT | Dùng lại H3.3, B4.2 | 2–3, cao. Đo token do provider báo ở Ch. 5 |
| 4.4 Tool, quá trình nền và mở rộng | Registry, filesystem/LSP, patch, shell/PTY và giám sát, MCP auth/discovery, skills/hooks/plugins, subagent. Dẫn dispatcher, packages/mcp, packages/agents và kiểm thử | H4.1, B4.2, scope matrix | 2–3, cao. Ghi rõ triển khai một phần |
| 4.5 CLI, SDK, IPC và TUI | Backend split-process, SDK remote, Solid/OpenTUI, frame batching, cache/viewport. ADR 0128–0131 và frame-output.ts. Ghi rõ ranh giới thư viện | H4.2, B4.1. p95 chỉ ở phụ lục đo host | 2–3, vừa. Không suy từ frame golden sang tốc độ |
| 4.6 Kiểm thử và kịch bản nghiệm thu | Contract, unit, integration, e2e, native, PTY, phòng vệ, live và CI. Dẫn suite có chạy và status. Minh họa tác vụ với oracle và một restart | B4.3 hợp đồng–test–môi trường–kết quả | 2–3, cao. Demo/host bổ sung P0/P1 |

## Chương 5 · Thực nghiệm, đánh giá và thảo luận

| Tiểu mục và mục đích | Nội dung, luận điểm và nguồn | Hình, bảng, công thức | Trang, bảo vệ và phụ thuộc |
|---|---|---|---|
| 5.1 Câu hỏi và giả thuyết | Phát biểu theo hướng kiểm định, gắn RQ1–RQ3 với cơ chế. Đối chiếu Ch. 1, Ch. 3, SWE-bench, Terminal-Bench | B1.3, H5.1 | 1, rất cao. Cho phép giả thuyết bị bác bỏ |
| 5.2 Môi trường, tập tác vụ và oracle | Snapshot, model, effort, quyền, seed, chi phí, chỉ số, biến gây nhiễu. Giải thích hidden tests và hồ sơ gắn nhãn. Nguồn Ch. 4 và benchmark | B5.1, B5.2 | 2–3, rất cao. Cần bộ dữ liệu đóng băng |
| 5.3 Thiết kế đối chứng | Gate tắt, ADR 0087, gate định kiểu. Replay đồng nhất trước live. Ablation context và recovery. Đối thủ nếu cấu hình so sánh được | H5.1, B5.3. Ghép cặp theo task và seed | 2–3, rất cao. Cần harness đánh giá |
| 5.4 Kết quả, ablation và chi phí | Tóm tắt theo nhóm tác vụ, trade-off stop sai/giữ nhầm/thời gian. Lấy số từ trace, oracle và usage đã kiểm tra | H5.2, B5.4. Công thức và CI trong 10 | 3–4, rất cao. Chờ số đo |
| 5.5 Sai hỏng, độ tin cậy và giới hạn | Phân loại lỗi oracle, nhầm scope hoặc phiên bản, evidence unavailable, lỗi môi trường và ảnh hưởng model. Kiểm tra dị biệt giữa task | H3.4, B5.5. Trình bày denominators theo strata | 2–3, rất cao. Cần phân tích trace có kiểm soát dữ liệu |

## Phần cuối

| Mục và mục đích | Bằng chứng và tài liệu | Hình, bảng, công thức | Độ dài, bảo vệ và phụ thuộc |
|---|---|---|---|
| Kết luận và hướng phát triển | Trả lời từng RQ theo dữ liệu, nhắc trade-off. Nêu tính năng chưa nghiệm thu và khả năng tổng quát hóa | Bảng ngắn RQ → kết luận nếu cần | 2–3 trang, rất cao. Sau thực nghiệm |
| Tài liệu tham khảo | Nguồn đã kiểm, định dạng theo trường, pin revision đối với code | Danh mục trích dẫn đã đối soát | 2–4 trang, cao. Chốt chuẩn trích dẫn |
| Phụ lục A · Thuật toán và cấu trúc dữ liệu | ADR, event/types thực tế và thiết kế đề xuất có nhãn rõ | Pseudocode đầy đủ, bảng schema và bất biến | 3–5 trang, cao. Sau khi chốt thiết kế |
| Phụ lục B · Hồ sơ kiểm thử và tái lập | Manifest, phiên bản, lệnh, schema dữ liệu tổng hợp và chính sách loại ca | Bảng case ID và cấu hình. Trace đã lược dữ liệu nhạy cảm | 4–8 trang, cao. Chờ artifact thực nghiệm |
| Phụ lục C · Kiến trúc bổ sung và triển khai | Contract/SDK, MCP, đối chiếu provider và sơ đồ chi tiết nếu cần | H4.1 chi tiết, bảng API cần thiết | 2–4 trang, vừa. Phụ thuộc phiên bản nộp |

Tổng trang được tính lại khi chốt quy cách. Các bảng kế hoạch không thay thế mục lục chính thức. Kịch bản demo có thể cần một trang phụ lục vận hành, cùng commit, cấu hình và oracle tái lập.
