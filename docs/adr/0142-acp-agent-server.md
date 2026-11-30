# ADR 0142 — Agent Client Protocol qua `cosmew acp`

Ngày 2026-12-01 · Đã triển khai

## Phạm vi

Editor khởi chạy `cosmew acp` như một subprocess. Kết nối dùng ACP v1 và JSON-RPC 2.0 UTF-8,
mỗi message trên một dòng stdin/stdout. Mỗi dòng tối đa 8 MiB. Dòng JSON hỏng hoặc quá cỡ nhận
`-32700` rồi server đọc tiếp. Request có method chưa biết nhận `-32601`. Stdout dành cho
JSON-RPC, chẩn đoán đi qua stderr. Redactor hiện có xử lý nội dung của cả update, request
ngược và lỗi. ID do client gửi phải giữ nguyên để đối chiếu, nên server từ chối ID chuỗi nếu
redactor phát hiện bí mật.

CLI tạo một SDK client trong cùng process cho mỗi phiên, dùng startup và bước kiểm tra
tài khoản/model của `cosmew exec`, gồm request xác minh nhỏ có thể tính phí. Phiên mới dùng
tài khoản và model đang hoạt động. `session/load` dùng selection của phiên đã lưu và kiểm
tra workspace gốc qua SDK. `authenticate` chấp nhận và trả về rỗng. Khi thiếu selection
hoặc xác minh credentials thất bại, editor nhận lỗi `-32000` hướng dẫn mở `cosmew` và dùng
`/login`. ACP có phiên bản giao thức riêng. Thay đổi nằm trong CLI, giữ nguyên hợp đồng
Cosmew nội bộ, schema lưu trữ và dependency npm.

## Ánh xạ

| Sự kiện hoặc request | ACP v1 |
|---|---|
| Tạo và khôi phục phiên | `session/new` cấp ID. `session/load` phát lại văn bản lịch sử user/agent với ID từng message trước response. Không phát lại tool, provider replay hay bytes ảnh. |
| Prompt editor | `text`, `resource_link`, `image` PNG/JPEG/GIF/WebP qua bộ xác thực ảnh của SDK và `resource`. Link chuyển tên và URI vào prompt, việc đọc hoặc tải tài nguyên vẫn đi qua tool phù hợp. Resource dạng text vào prompt, blob ảnh dùng attachment và blob khác chuyển dưới dạng base64. Audio chưa hỗ trợ. |
| Text và reasoning delta | `agent_message_chunk`, `agent_thought_chunk`. Gộp các delta liên tiếp tối đa khoảng 50 ms và flush trước các sự kiện tiếp theo cần giữ thứ tự. |
| Tool call | `tool_call` dùng các kind `read`, `search`, `edit`, `execute`, `fetch`, `other` theo tên tool. Đường dẫn hiển thị là tuyệt đối, dòng đọc nếu có bắt đầu từ 1. |
| Tool result | `tool_call_update` với `completed` khi thành công và `failed` khi từ chối hoặc lỗi. File receipt có unified hunk được hiển thị bằng diff block theo đoạn có trong receipt, kèm receipt gốc đã redact. Diff block chỉ chứa các dòng hunk hiện có. |
| `plan.updated` và context | `plan` dùng priority `medium`, bỏ mục đã hủy vì ACP chỉ có ba trạng thái. `usage_update` dùng token đã dùng và giới hạn khi Cosmew biết cả hai. |
| Lệnh và quyền | `available_commands_update` sau khi mở phiên, gồm `/help` và `/compact` chạy qua SDK/CLI. `session/set_mode` gọi SDK và phát `current_mode_update`. |
| Kết thúc lượt | `session/prompt` báo `end_turn`, `max_tokens`, `max_turn_requests` hoặc `refusal` theo giới hạn và tín hiệu được core cung cấp. `session/cancel` truyền abort xuống SDK, từ chối phê duyệt đang chờ và trả `cancelled` cho request prompt. |

## Quyền và tích hợp

- `cwd` phải là thư mục đang tồn tại và được chuẩn hóa thành đường dẫn tuyệt đối. Folder
  consent chưa có thì Cosmew trả ID phiên rồi gửi `session/request_permission` cho editor.
  Lượt đầu chờ quyết định. Đồng ý ghi consent theo canonical workspace bằng `trustWorkspace()`
  như TUI. Từ chối, hủy hoặc quá hạn giữ phiên ở chat-only. Consent folder không cấp phép
  cho các thao tác tool riêng lẻ.
- ToolDispatcher tiếp tục validate, áp policy, xin quyền, revalidate và audit. Deny vẫn
  thắng ask và allow. SDK phát `permission.requested` khi cần hỏi và ACP gửi nút duyệt kèm
  chi tiết review, gồm diff/command và cảnh báo thoát sandbox nếu có. SDK không đính kèm ID
  tool call gốc trong event xin quyền, nên ACP dùng một mục riêng cho lần phê duyệt.
- `allow_once` chuyển thành `once`. `allow_always` có nhãn cấp quyền trong phiên Cosmew và
  chuyển thành `session` khi SDK đưa ra lựa chọn đó. ACP không gọi lựa chọn `always` ghi
  rule của TUI. Từ chối, lựa chọn lạ, hủy và hết hạn đều từ chối. Đổi mode thu hồi grant
  phiên và đóng các phê duyệt đang chờ qua SDK.
- Mode ban đầu theo settings với `bypassPermissions` chuyển về `default` trước khi bật
  tool. ACP chỉ cho chuyển `default`, `acceptEdits`, `plan`. Duyệt settings repository
  tiếp tục thực hiện ở TUI theo hash. Workspace ngoài phạm vi và sandbox theo chính sách
  Cosmew hiện hành. Rule legacy trong state người dùng tiếp tục có hiệu lực qua overlay
  trong bộ nhớ. ACP không migrate chúng vào file settings của repository.
- Danh sách `mcpServers` và `additionalDirectories` do editor gửi không cấp quyền. Agent
  báo hướng dẫn dùng `/mcp` hoặc `cosmew mcp import` để cấu hình MCP cấp người dùng. Client
  hỗ trợ `session.notices` nhận `notice`, client cũ nhận thông báo dạng tin nhắn. Agent
  báo `mcpCapabilities.http=false` và `mcpCapabilities.sse=false`. MCP do người dùng
  cấu hình có thể kết nối sau folder consent, mọi tool của chúng vẫn qua ToolDispatcher.
- ACP v1 của Cosmew dùng filesystem, command runtime, sandbox tùy cấu hình và quyền nội
  bộ. Các capability fs/terminal của editor và form hỏi đáp editor chưa được dùng.

## Cấu hình Zed

Đăng nhập và chọn model trong Cosmew. Thêm mục sau trong thiết lập người dùng của Zed rồi chọn
Cosmew trong Agent Panel. Nếu Zed không tìm được executable thì dùng đường dẫn tuyệt đối tới
Cosmew cho `command`.

```json
{
  "agent_servers": {
    "Cosmew": {
      "type": "custom",
      "command": "cosmew",
      "args": ["acp"]
    }
  }
}
```

## Bằng chứng

- Tài liệu ACP revision **v1** tra ngày 2026-12-01 xác nhận framing, handshake, phiên,
  vòng đời tool, tùy chọn phê duyệt, content blocks và capability dành cho notice.
  [Transport](https://agentclientprotocol.com/protocol/v1/transports) ·
  [Schema](https://agentclientprotocol.com/protocol/v1/schema) ·
  [Session setup](https://agentclientprotocol.com/protocol/v1/session-setup) ·
  [Prompt turn](https://agentclientprotocol.com/protocol/v1/prompt-turn) ·
  [Tool calls](https://agentclientprotocol.com/protocol/v1/tool-calls) ·
  [Content](https://agentclientprotocol.com/protocol/v1/content) ·
  [Session modes](https://agentclientprotocol.com/protocol/v1/session-modes)
- Tài liệu trực tuyến Zed và OpenCode, snapshot 2026-12-01, xác nhận khóa `agent_servers`,
  `type: "custom"` trong Zed và pattern lệnh `acp` của OpenCode. Revision commit của các
  trang động **Needs verification**. [Zed Custom Agents](https://zed.dev/docs/ai/external-agents#custom-agents) ·
  [OpenCode ACP](https://opencode.ai/docs/cli/acp/)
- Contract test chạy subprocess CLI thật để kiểm tra handshake, lỗi, framing và stdout, rồi
  dùng luồng in-memory và provider fixture không qua socket để kiểm tra SDK, dispatcher,
  quyền, cancellation và lịch sử. Zed, JetBrains, Neovim, provider live và cách client hiển
  thị hộp thoại folder consent ngay sau `session/new` **Needs verification**.

## Bằng chứng live (2026-12-01)

Driver stdio (như editor) chạy `cosmew acp` với xai/grok-4.7 trên bản sao `~/.cosmew`:
`initialize` → v1, `session/new` → modes default/acceptEdits/plan, folder consent hỏi đúng
đường dẫn workspace, `read` chạy qua dispatcher, hai `session/prompt` kết thúc `end_turn` với câu
trả lời đúng, stdout chỉ có JSON-RPC (0 dòng khác), 7 giây. `usage_update` không được gửi trong
lượt này vì event context không có đủ used/limit cho model đó: **Needs verification**. Zed thật
vẫn **Needs verification**.
