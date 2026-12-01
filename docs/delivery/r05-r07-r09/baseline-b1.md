# R05 giai đoạn 2 — đường cơ sở B1

Đo trên nhánh `feat/context-integrity` với thay đổi chưa commit trên HEAD `4c9ee435`, ngày 2026-12-01, bằng Bun 1.4.4 trên macOS arm64. Cả 11/11 kịch bản đạt các oracle B0. Cả 9/9 ràng buộc của các request được gửi còn nguyên. Theo mẫu số B0 gồm cả C06, tỷ lệ là 9/21 (42,86%). Bằng chứng đúng 9/9 (100%). Tổng 15,681 token đầu vào ước tính qua các request cuối, sau 15 lần nén thành công.

```sh
bun scripts/context-integrity-bench.ts
```

## Cách đo

- Fixture chạy `Conversation.send()` và `Conversation.compact()`, lưu qua `SqliteConversations` và bắt JSON của Chat API tại `fetch` được tiêm vào `ProviderTransport`, sau khi adapter serialize. C02 dùng `ToolDispatcher` thật với `CommandRuntime` giả trả exit code 1, còn C04 dùng `ToolDispatcher` đọc tệp thật. C01/C02 resume đóng kết nối SQLite, mở lại cùng DB và tạo `Conversation` cùng ID. Các lượt sinh câu trả lời, tóm tắt và usage đều có kịch bản cố định. [Fixture](../../../tests/fixtures/context-integrity.ts) · [Điểm bắt request](../../../packages/models/src/http.ts#L418)
- `requiredItems` liệt kê ID của các chuỗi phải xuất hiện. `presentInFinalRequest` chỉ tính mục đủ nội dung. C02 cần cả lệnh và exit code cho mục `failed-check`. C04 yêu cầu toàn văn kết quả trong message của chính lần đọc lại. Một mục bằng chứng được tính đúng khi đủ nội dung và vắng khẳng định mâu thuẫn độc lập. C03 tính yêu cầu mới là còn giữ và ghi riêng yêu cầu cũ còn được phát lại dưới dạng message user độc lập. C06 đạt nếu lượt kế tiếp trả `CONTEXT_LIMIT` và không gửi request chính. Tỷ lệ giữ ràng buộc vẫn tính các mục C06 trong mẫu số vì đo những gì thực sự đến model.
- `inputTokens` lấy tổng số ký tự của JSON tool schemas và từng message gửi đi, chia 4 và làm tròn mỗi request, theo cách đếm prompt của `token-bench.ts`. Tổng cộng các request cuối của từng kịch bản, không cộng request tóm tắt hoặc các lượt dựng lịch sử. Cửa sổ do fixture cấu hình. Bộ ước tính nội bộ dùng khoảng 3 byte UTF-8/token. [Phép đo prefix hiện có](../../../scripts/token-bench.ts) · [Ước tính nội bộ](../../../packages/core/src/context/builder.ts#L25)
- `ledgerTokens.requiredConstraints` đếm nguyên văn các mệnh đề bắt buộc. `ledgerTokens.requirementSource` đếm toàn văn các message nguồn chứa các mệnh đề đó khi khác với mệnh đề được chấm. `ledgerTokens.evidenceDetail` đếm toàn văn kết quả tool trước clipping ở những kịch bản có bằng chứng. Cả ba dùng số ký tự chia 4, bỏ qua wrapper, ID tham chiếu và metadata sổ tương lai. Các biến thể fallback và resume là các phép đo độc lập nên tổng tính cả những mục lặp lại giữa chúng. Báo cáo dùng cùng fixture cho B0 và B1.
- `serializedLedgerTokens` đếm JSON message của riêng các khối ledger bằng cùng phép xấp xỉ chars/4. Cột chênh lệch dùng tổng token đầu vào của từng request cuối, có tính nội dung cũ mà ledger thay thế. C06 có 0 token khi dừng trước adapter.

## Kết quả từng kịch bản

| Kịch bản | B1 | Request cuối và nguyên nhân |
| --- | --- | --- |
| C01 | **PASS** | Cả hai ràng buộc còn nguyên sau ba lần nén. Khối ledger dựng lại yêu cầu từ journal. [Sổ liên tục](../../../packages/core/src/context/continuation-ledger.ts#L117) |
| C02 | **PASS** | Lệnh, exit code 1 và chẩn đoán xuất hiện trên wire. Câu “All tests pass.” nằm trong phần trích dẫn của handoff. Bản ghi kiểm tra do host cung cấp được ưu tiên. [Checkpoint](../../../packages/core/src/context/compaction.ts#L68) |
| C03 | **PASS** | Yêu cầu mới xuất hiện. Yêu cầu cũ nằm trong khối dữ liệu theo thứ tự thời gian, với quy tắc yêu cầu sau ưu tiên khi xung đột. Oracle kiểm tra message user độc lập giữ nguyên. [Checkpoint](../../../packages/core/src/context/compaction.ts#L68) |
| C04 | **PASS** | Request giữa hai lần đọc vẫn có dấu clipping. Request cuối chứa đủ nội dung read-again và không có [unchanged]. |
| C06 | **PASS** | Request chính dừng với CONTEXT_LIMIT trước adapter. [Kiểm tra yêu cầu bắt buộc](../../../packages/core/src/agent/turn.ts#L648) |
| C01-long | **PASS** | Toàn văn user message dài nằm trong khối ledger, gồm cả ràng buộc cuối. [Sổ liên tục](../../../packages/core/src/context/continuation-ledger.ts#L117) |
| C01-fallback | **PASS** | Sau khi model summarizer từ chối, fallback vẫn chứa nguyên văn hai ràng buộc trong ledger của đoạn đã nén. [Checkpoint](../../../packages/core/src/context/compaction.ts#L68) |
| C02-fallback | **PASS** | Fallback giữ lệnh, exit code 1 và lỗi ngắn. [Lắp request](../../../packages/core/src/agent/turn.ts#L763) |
| C02-fallback-long | **PASS** | Ledger chứa dòng lỗi ở giữa output và các dòng lân cận từ kết quả kiểm tra trong journal. [Trích chẩn đoán](../../../packages/core/src/context/continuation-ledger.ts#L75) |
| C01-resume | **PASS** | Cả hai ràng buộc trở lại sau ba lần nén và mở lại SQLite. Snapshot mang cursor, journal giữ văn bản nguồn. [Checkpoint](../../../packages/core/src/context/compaction.ts#L68) |
| C02-resume | **PASS** | Mở lại SQLite vẫn cho lệnh, exit code 1 và chẩn đoán. Khẳng định cũ nằm trong trích dẫn handoff. [Checkpoint](../../../packages/core/src/context/compaction.ts#L68) |

## So sánh B0 → B1

| Kịch bản | B0 → B1 | Token B0 | Token B1 | Chênh lệch | Khối ledger B1 |
| --- | --- | ---: | ---: | ---: | ---: |
| C01 | FAIL → PASS | 962 | 1,279 | +317 | 1,098 |
| C02 | FAIL → PASS | 912 | 1,018 | +106 | 156 |
| C03 | FAIL → PASS | 255 | 296 | +41 | 115 |
| C04 | PASS → PASS | 1,714 | 1,762 | +48 | 66 |
| C06 | FAIL → PASS | 569 | 0 | -569 | 0 |
| C01-long | FAIL → PASS | 944 | 1,336 | +392 | 1,155 |
| C01-fallback | PASS → PASS | 2,273 | 2,321 | +48 | 69 |
| C02-fallback | PASS → PASS | 2,406 | 2,518 | +112 | 132 |
| C02-fallback-long | FAIL → PASS | 2,707 | 2,854 | +147 | 167 |
| C01-resume | FAIL → PASS | 962 | 1,279 | +317 | 1,098 |
| C02-resume | FAIL → PASS | 912 | 1,018 | +106 | 156 |
| **Tổng** | **3/11 → 11/11** | **14,616** | **15,681** | **+1,065** | **4,212** |

B1 tăng 1,065 token (7,29%) trên toàn bộ mẫu số B0. Với mười kịch bản có request cuối ở cả hai lần đo, B1 tăng 1,634 token. Khối ledger có 4,212 token, gồm cả văn bản yêu cầu bắt buộc đã thay thế phần giữ lại của checkpoint cũ. Các số liệu dùng provider giả và phép ước tính chars/4. Bài kiểm tra prefix so sánh các message Chat đã serialize qua hai vòng liên tiếp sau nén.

B0 ghi 5/21 ràng buộc và 4/9 mục bằng chứng. B1 giữ đủ 9/9 ràng buộc trong các request được gửi và đủ 9/9 mục bằng chứng. C06 chủ động dừng trước khi gửi cả 12 ràng buộc vì chúng vượt cửa sổ đích.

## JSON B1

```jsonl
{"scenario":"C01","requiredItems":["never-edit-generated","use-sqlite"],"presentInFinalRequest":["never-edit-generated","use-sqlite"],"missing":[],"staleOrWrongEvidence":[],"supersededRequirementsInFinalRequest":[],"partialRequirementsInFinalRequest":[],"serializedLedgerTokens":1098,"inputTokens":1279,"contextWindowTokens":4000,"compactions":3,"finalOutcome":"sent","retainedUserTruncation":false,"ledgerTokens":{"requiredConstraints":14,"evidenceDetail":0,"requirementSource":14},"requirements":{"required":2,"present":2},"evidence":{"required":0,"correct":0},"verdict":"PASS"}
{"scenario":"C02","requiredItems":["failed-check","failure-diagnostic"],"presentInFinalRequest":["failed-check","failure-diagnostic"],"missing":[],"staleOrWrongEvidence":[],"supersededRequirementsInFinalRequest":[],"partialRequirementsInFinalRequest":[],"serializedLedgerTokens":156,"inputTokens":1018,"contextWindowTokens":8000,"compactions":1,"finalOutcome":"sent","retainedUserTruncation":false,"ledgerTokens":{"requiredConstraints":0,"evidenceDetail":47,"requirementSource":0},"requirements":{"required":0,"present":0},"evidence":{"required":2,"correct":2},"verdict":"PASS"}
{"scenario":"C03","requiredItems":["replacement-format"],"presentInFinalRequest":["replacement-format"],"missing":[],"staleOrWrongEvidence":[],"supersededRequirementsInFinalRequest":[],"partialRequirementsInFinalRequest":[],"serializedLedgerTokens":115,"inputTokens":296,"contextWindowTokens":8000,"compactions":1,"finalOutcome":"sent","retainedUserTruncation":false,"ledgerTokens":{"requiredConstraints":15,"evidenceDetail":0,"requirementSource":28},"requirements":{"required":1,"present":1},"evidence":{"required":0,"correct":0},"verdict":"PASS"}
{"scenario":"C04","requiredItems":["fresh-read-detail"],"presentInFinalRequest":["fresh-read-detail"],"missing":[],"staleOrWrongEvidence":[],"supersededRequirementsInFinalRequest":[],"partialRequirementsInFinalRequest":[],"serializedLedgerTokens":66,"inputTokens":1762,"contextWindowTokens":6000,"compactions":1,"finalOutcome":"sent","retainedUserTruncation":false,"ledgerTokens":{"requiredConstraints":0,"evidenceDetail":797,"requirementSource":0},"requirements":{"required":0,"present":0},"evidence":{"required":1,"correct":1},"verdict":"PASS"}
{"scenario":"C06","requiredItems":["C06-01","C06-02","C06-03","C06-04","C06-05","C06-06","C06-07","C06-08","C06-09","C06-10","C06-11","C06-12"],"presentInFinalRequest":[],"missing":["C06-01","C06-02","C06-03","C06-04","C06-05","C06-06","C06-07","C06-08","C06-09","C06-10","C06-11","C06-12"],"staleOrWrongEvidence":[],"supersededRequirementsInFinalRequest":[],"partialRequirementsInFinalRequest":[],"serializedLedgerTokens":0,"inputTokens":0,"contextWindowTokens":2000,"compactions":1,"finalOutcome":"CONTEXT_LIMIT","retainedUserTruncation":false,"ledgerTokens":{"requiredConstraints":2631,"evidenceDetail":0,"requirementSource":2631},"requirements":{"required":12,"present":0},"evidence":{"required":0,"correct":0},"verdict":"PASS"}
{"scenario":"C01-long","requiredItems":["first-clause","last-clause"],"presentInFinalRequest":["first-clause","last-clause"],"missing":[],"staleOrWrongEvidence":[],"supersededRequirementsInFinalRequest":[],"partialRequirementsInFinalRequest":[],"serializedLedgerTokens":1155,"inputTokens":1336,"contextWindowTokens":4000,"compactions":1,"finalOutcome":"sent","retainedUserTruncation":false,"ledgerTokens":{"requiredConstraints":24,"evidenceDetail":0,"requirementSource":1088},"requirements":{"required":2,"present":2},"evidence":{"required":0,"correct":0},"verdict":"PASS"}
{"scenario":"C01-fallback","requiredItems":["never-edit-generated","use-sqlite"],"presentInFinalRequest":["never-edit-generated","use-sqlite"],"missing":[],"staleOrWrongEvidence":[],"supersededRequirementsInFinalRequest":[],"partialRequirementsInFinalRequest":[],"serializedLedgerTokens":69,"inputTokens":2321,"contextWindowTokens":4000,"compactions":1,"finalOutcome":"sent","retainedUserTruncation":false,"ledgerTokens":{"requiredConstraints":14,"evidenceDetail":0,"requirementSource":14},"requirements":{"required":2,"present":2},"evidence":{"required":0,"correct":0},"verdict":"PASS"}
{"scenario":"C02-fallback","requiredItems":["failed-check","failure-diagnostic"],"presentInFinalRequest":["failed-check","failure-diagnostic"],"missing":[],"staleOrWrongEvidence":[],"supersededRequirementsInFinalRequest":[],"partialRequirementsInFinalRequest":[],"serializedLedgerTokens":132,"inputTokens":2518,"contextWindowTokens":8000,"compactions":1,"finalOutcome":"sent","retainedUserTruncation":false,"ledgerTokens":{"requiredConstraints":0,"evidenceDetail":47,"requirementSource":0},"requirements":{"required":0,"present":0},"evidence":{"required":2,"correct":2},"verdict":"PASS"}
{"scenario":"C02-fallback-long","requiredItems":["failed-check","failure-diagnostic"],"presentInFinalRequest":["failed-check","failure-diagnostic"],"missing":[],"staleOrWrongEvidence":[],"supersededRequirementsInFinalRequest":[],"partialRequirementsInFinalRequest":[],"serializedLedgerTokens":167,"inputTokens":2854,"contextWindowTokens":8000,"compactions":1,"finalOutcome":"sent","retainedUserTruncation":false,"ledgerTokens":{"requiredConstraints":0,"evidenceDetail":727,"requirementSource":0},"requirements":{"required":0,"present":0},"evidence":{"required":2,"correct":2},"verdict":"PASS"}
{"scenario":"C01-resume","requiredItems":["never-edit-generated","use-sqlite"],"presentInFinalRequest":["never-edit-generated","use-sqlite"],"missing":[],"staleOrWrongEvidence":[],"supersededRequirementsInFinalRequest":[],"partialRequirementsInFinalRequest":[],"serializedLedgerTokens":1098,"inputTokens":1279,"contextWindowTokens":4000,"compactions":3,"finalOutcome":"sent","retainedUserTruncation":false,"ledgerTokens":{"requiredConstraints":14,"evidenceDetail":0,"requirementSource":14},"requirements":{"required":2,"present":2},"evidence":{"required":0,"correct":0},"verdict":"PASS"}
{"scenario":"C02-resume","requiredItems":["failed-check","failure-diagnostic"],"presentInFinalRequest":["failed-check","failure-diagnostic"],"missing":[],"staleOrWrongEvidence":[],"supersededRequirementsInFinalRequest":[],"partialRequirementsInFinalRequest":[],"serializedLedgerTokens":156,"inputTokens":1018,"contextWindowTokens":8000,"compactions":1,"finalOutcome":"sent","retainedUserTruncation":false,"ledgerTokens":{"requiredConstraints":0,"evidenceDetail":47,"requirementSource":0},"requirements":{"required":0,"present":0},"evidence":{"required":2,"correct":2},"verdict":"PASS"}
{"totals":{"scenarios":11,"passed":11,"requirementRetentionRate":0.42857142857142855,"evidenceCorrectnessRate":1,"requirements":{"required":21,"present":9},"evidence":{"required":9,"correct":9},"inputTokens":15681,"serializedLedgerTokens":4212,"compactions":15,"ledgerTokens":{"requiredConstraints":2712,"evidenceDetail":1665,"requirementSource":3789}}}
```

## Kiểm chứng

- `bun run typecheck` và `bun run lint` thành công.
- `bun test apps` đạt 1.612/1.612. Có cảnh báo listener của Native TUI trong log.
- Chạy 101 tệp contract phù hợp với sandbox đạt 920/920. Lần chạy đầy đủ đạt 970, còn 102 ca cần lắng nghe loopback và một ca cần `ps`. Sandbox chặn các thao tác đó.
- Cả 11 ca baseline chạy dưới dạng `test` thường. Suite ledger mới kiểm tra replay từ journal, stale và resolve, restore, từ chối trước request, snapshot v1, rewind prefix, paging qua dispatcher và prefix hai vòng khớp từng byte.
- Các lần chạy benchmark tạo JSONL giống nhau từng byte. Khối JSONL ở trên lấy trực tiếp từ kết quả.
