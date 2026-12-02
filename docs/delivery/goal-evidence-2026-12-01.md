# Bằng chứng tổng hợp — MCP dễ dùng, tối ưu token so với OpenCode, UX cho người không chuyên

Ngày 2026-12-01. Tài liệu gom các bằng chứng đã đo trong phiên làm việc này (commit trên `dev` trừ khi ghi
khác). Số đo "chars/4" là ước tính token cùng một cách đếm cho mọi công cụ, không phải token tính phí;
số đo live ghi rõ là live.

## 1. MCP dễ cấu hình cho người không chuyên

Trước đây: phải tự sửa `mcp.json`, không nhập được biến môi trường từ `/mcp`, sửa server local làm mất env,
không dán được snippet README, không lấy lại server đã cấu hình ở công cụ khác, bí mật nằm plaintext.

| Commit | Thay đổi |
|---|---|
| `47310f02` | Dán URL / lệnh `npx`·`uvx`·`docker` / JSON README / TOML Codex → tự nhận diện; Import từ Claude Code, Claude Desktop, Cursor, Codex, VS Code, Gemini, OpenCode (chỉ file cấp user); bí mật vào keychain (`cosmew-keyring:<uuid>`), `${VAR}` từ shell; `cosmew mcp import/env` |
| `04ac801b` | `/mcp` mới: màn hình rỗng giải thích 1 câu + 4 lựa chọn; Paste → xem trước → xác nhận rõ cái gì sẽ chạy; Import nhiều server bằng checklist; trình sửa biến môi trường che bí mật; lỗi bằng lời dễ hiểu + phím sửa nhanh (thiếu Node.js/uv/Docker, thiếu key, 401/403/404, TLS) |
| `725d10d4` | Sửa sau khi chạy TUI thật trong PTY: nút Confirm mặc định quay lại (Enter lặp vô hạn) → giờ là hành động chính; "stdio/HTTP" → "Local/Remote"; "Disabled" → "Ready to connect"; câu xoá dễ hiểu |

Bằng chứng PTY + keychain macOS thật (ADR 0139): Import từ config Codex → Connect → server nhận đúng giá trị
`${VAR}`; `mcp.json` chỉ chứa tham chiếu keychain; Remove để lại 0 giá trị trong keychain. Trên máy người
dùng thật, quét đọc-only nhận đúng 8 server Codex + 1 server VS Code.

Màn hình rỗng (`docs/delivery/tui-v4/ux-audit/frames/u3/mcp-empty-80x24.txt`):

```text
  MCP servers
  MCP servers give Cosmew extra tools, like GitHub, a browser or a database.
  ❯ Paste a link or setup command…
    Import 2 servers from Codex, Claude Desktop
    Browse recommended servers…
    Set up manually…
  ↑/↓ move · Enter select · Esc close
```

## 2. Token: Cosmew so với OpenCode 2.4.1 (cùng kịch bản, `scripts/token-bench.ts`)

Hai lượt: grep → read → read → edit → trả lời; read → edit → trả lời. Provider giả OpenAI-compatible cục bộ.

| | Cosmew lúc đầu | sau fix regex (`323b57b8`) | sau T1 (`f674135b`) | sau R05+R07 | OpenCode 2.4.1 |
|---|---:|---:|---:|---:|---:|
| Tổng token input | 85,4k | 58,7k | **50,3k** | **50,4k** | 82,2k |
| Token không cache | 9,0k | 8,6k | **7,6k** | **7,6k** | 12,0k |
| Request đầu | 4,8k | 4,8k | **3,7k** | 3,75k | 7,7k |
| Tái dùng prefix | 89,4% | 85,3% | 84,9% | 84,9% | 85,4% |

→ Cosmew dùng ít hơn OpenCode **~39%** token input và **~37%** token không cache. R05/R07 không làm tăng
(+0,24%). Live xai/grok-4.7 (`cosmew exec`, 4 request): cache read **98,0%**, USD 0,018.

## 3. Hiệu năng giao diện (PTY 120×40, `.superpowers/profile/bench.ts`, 2 lượt mỗi bên)

| | Cosmew | OpenCode 2.4.1 |
|---|---:|---:|
| CPU cả cây khi stream + gõ | 11–20% | 23–24% |
| CPU cả cây phần stream còn lại | 8,3–8,4% | 11–13,4% |
| Byte xuất terminal | ~177 KB | ~2,16 MB |
| RAM | 272–304 MB | 422–579 MB |
| Sẵn sàng | 2,6 s | 6,4–8,0 s |

## 4. Tính năng bù khoảng trống với OpenCode

`/undo` một bước + `/redo` (`24290fa4`), `cosmew acp` cho editor (`fe5f7815`, chạy live với grok qua stdio),
tự format file sau khi sửa (`76b52a7d`, live với Prettier thật), `/login` 286 provider từ snapshot models.dev
(`f29154b8`).

## 5. R05 / R07 (độ tin cậy dài hạn)

- R05 (`eae12665`, ADR 0145): 11 kịch bản qua luồng thật, request bắt tại `fetch` — B0 3/11 → B1 11/11; bằng
  chứng đúng 4/9 → 9/9; không cắt âm thầm khi quá cửa sổ (`CONTEXT_LIMIT`).
- R07 (`e4556544`, ADR 0146): demo TUI thật 3 session (model kịch bản, host thật) — tự học sau lần lặp thứ 2
  (`💡 Cosmew learned: Verify with bun test before claiming completion.`), nhắc đúng lúc ở cuối request,
  `Not verified: bun test has not passed since the last change.` khi model vẫn không kiểm, tự nâng lên
  `check`. Fixture context dài: nhắc nằm trong 256 token cuối 3/3 (JIT) so với 0/3 (MEMORY.md).

## 6. Giới hạn trung thực

- So sánh token với OpenCode dựa trên provider giả (chars/4); chưa có phép đo live OpenCode cùng tài khoản.
- Chưa có kiểm thử người dùng thật (user study) cho UX; bằng chứng là frame PTY/golden và lần chạy TUI thật.
- Linux/Windows (sandbox, keychain, PTY) và live OAuth/MCP server bên thứ ba: Needs verification.
- R01 đang làm trên `feat/r01-verification` (giai đoạn 1 xong: `2a6e8ed1`).
