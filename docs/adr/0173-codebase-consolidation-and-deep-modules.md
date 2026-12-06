# ADR 0173 — Tái cấu trúc gọn nhẹ mã nguồn và tách sâu các mô-đun lớn

- **Trạng thái:** Đã chấp nhận
- **Ngày:** 2026-12-06
- **Hợp đồng chia sẻ:** Giữ nguyên `CONTRACT_VERSION` (`1.108`) và public API của `@cosmew/contracts`; không thêm cạnh phụ thuộc mới.
- **Liên quan:** [ADR 0161](0161-retire-automated-verification-qa.md), [ADR 0165](0165-complete-hook-handlers-and-events.md), [ADR 0167](0167-universal-plugin-format-and-remote-marketplace.md), [dependency-rules.md](../architecture/dependency-rules.md), [AGENTS.md](../../AGENTS.md)

## Bối cảnh

Qua nhiều đợt phát triển nối tiếp (verification QA, giao diện TUI Solid, hooks đầy đủ, plugin/marketplace, IPC tách tiến trình), codebase tích tụ một số lớp phức tạp không còn cần thiết:

1. Mã nguồn thừa của tính năng QA tự động đã ngừng hỗ trợ theo [ADR 0161](0161-retire-automated-verification-qa.md), engine hình nền/mouse TUI cũ và các thành phần Web UI dư thừa.
2. Các nhánh rẽ điều kiện theo cờ runtime legacy đã mặc định bật ở `persistence` và `code-intel`, khiến cùng một tác vụ tồn tại hai đường thực thi.
3. Một số lỗi biên giới bền vững và bảo mật cần khóa chặt: thiếu xóa `redo_snapshots` khi xóa session (lỗi FK), và thiếu redaction nhất quán cho đầu ra CLI plugin.
4. Một số điểm trùng lặp và mô-đun phình to: hàm `parseHookHandlerDefinition` kiểm tra thủ công kéo dài trong `packages/contracts/src/hooks.ts`, logic tính SHA-256 thư mục plugin lặp trong `packages/workspace/src/plugins.ts`, boilerplate IPC trên SDK, và các God modules (`turn.ts`, `orchestrator.ts`, `startup.ts`, `client.ts`, `use-composer.ts`, `shell.tsx`).

## Quyết định

Đợt tái cấu trúc được tổ chức theo các làn độc lập nhằm giảm độ phức tạp mà vẫn bảo toàn tuyệt đối ranh giới kiến trúc và an ninh:

1. **Dọn mã chết, gỡ nhánh legacy và vá lỗi bền vững/redaction (Wave 1):**
   - Gỡ bỏ dead code QA tự động (`verification-explorer.ts`, `verification-browser-config.ts`, `verification-visual.ts` và các bộ test QA đã ngừng hỗ trợ), `wallpaper.ts`, `mouse-input.ts`, các view TUI không còn dùng, cùng các component UI thừa trong `apps/web`.
   - Loại bỏ các nhánh rẽ cờ runtime legacy đã mặc định bật trong `checkpoint-store.ts`, `session-store.ts`, `packages/code-intel/src/lsp.ts` và `rpc.ts`, hợp nhất về một đường thực thi chuẩn.
   - Vá lỗi ràng buộc khóa ngoại trong `packages/persistence/src/session-store.ts` bằng cách xóa bản ghi `redo_snapshots` theo `target_session_id` khi xóa hội thoại, và áp dụng `Redactor`/`registerConfigSecrets` + `redactJsonValue` cho đầu ra văn bản lẫn JSON của `apps/cli/src/plugin-cli.ts`.

2. **Thu gọn hợp đồng, Zod parser cho hooks và khử trùng lặp plugin (Wave 2):**
   - Chuyển `McpServersSnapshot` từ `packages/contracts/src/hooks.ts` sang `packages/contracts/src/mcp-management.ts` (vẫn re-export nguyên vẹn qua `packages/contracts/src/index.ts`).
   - Thay thế hàm `parseHookHandlerDefinition` viết tay bằng các Zod schemas khai báo (`z.discriminatedUnion` cho 5 loại handler `command`, `mcp_tool`, `http`, `prompt`, `agent`) kết hợp `validateHookHttpUrl`, dùng chung helper tính timeout và chuyển đổi `hookDefinitionToConfigured` trong khi giữ nguyên 100% thông báo lỗi, giá trị chuẩn hóa và kết quả trả về.
   - Rà soát `packages/contracts/src/verification.ts`: bảo toàn các schema đọc lịch sử/cấu hình QA theo [ADR 0161](0161-retire-automated-verification-qa.md), chỉ gỡ các hằng và type thừa có 0 caller sau Wave 1 (`VERIFICATION_BROWSER_ENGINES`, `DEFAULT_QA_VIEWPORTS`, `VerificationBrowserEngine`, `VerificationBrowserProfile`, `VerificationBrowserViewport`, `ProbeKind`).
   - Hợp nhất logic tính SHA-256 danh sách tệp plugin (`hashScannedPluginFiles`) và việc nạp tài sản JSON/kiểm tra đường dẫn thực (`loadPluginJsonAsset`, `isRealEntry`) trong `packages/workspace/src/plugins.ts`, giữ nguyên toàn bộ ngữ nghĩa tin cậy SHA-256 và thông báo chẩn đoán.

3. **IPC hướng dữ liệu trên SDK và bổ dọc các God modules:**
   - Chuẩn hóa lớp IPC trên `@cosmew/sdk` theo hướng mô tả dữ liệu (data-driven) để giảm mã lặp khi ánh xạ RPC và đồng bộ snapshot.
   - Bổ dọc có kỷ luật các mô-đun lớn (`packages/core/src/agent/turn.ts`, `packages/tools/src/orchestrator.ts`, `apps/cli/src/bootstrap/startup.ts`, `packages/sdk/src/client.ts`, `apps/tui/src/solid/features/composer/use-composer.ts`, `apps/tui/src/solid/shell.tsx`) thành các mô-đun sâu nội bộ trong từng package với trách nhiệm tách bạch, giữ nguyên entry công khai của từng package.

## Bất biến bắt buộc giữ nguyên

- **Chuỗi kiểm soát `ToolDispatcher`:** Mọi tool call (kể cả qua plugin, MCP hoặc hook) vẫn đi qua đầy đủ `validate → chuẩn hóa path → policy → duyệt → revalidate → audit → chạy → redact`; không cho phép đường gọi vòng sau khi tách `orchestrator.ts` hay `startup.ts`.
- **Dependency DAG ([dependency-rules.md](../architecture/dependency-rules.md)):** Không phát sinh cạnh phụ thuộc mới giữa các package; `@cosmew/contracts` không phụ thuộc package nội bộ nào (`token-optimization.ts` giữ nguyên tại `contracts` vì `sdk` không được import `core`); không deep-import file private giữa các package.
- **Khả năng tương thích dữ liệu:** Giữ nguyên schema SQLite, định dạng IPC và khả năng đọc các cấu hình/verdict QA cũ theo [ADR 0161](0161-retire-automated-verification-qa.md).

## Hệ quả

- Giảm đáng kể mã chết, logic rẽ nhánh legacy và sự trùng lặp giữa các tầng hợp đồng/workspace/CLI.
- Cấu trúc từng package rõ ràng hơn cho cả lập trình viên và coding agent mà không ảnh hưởng tới hợp đồng công khai hay bất biến bảo mật.
- Mỗi wave tái cấu trúc chỉ được hoàn tất khi `typecheck`, `lint`, `bun test apps` và `bun test tests` đều xanh trên host.
