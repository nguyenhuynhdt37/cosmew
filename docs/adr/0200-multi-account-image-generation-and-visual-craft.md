# ADR 0200: Tạo ảnh đa tài khoản (`generate_image`), ưu tiên 4 tầng và nâng cấp Adaptive Visual Craft

## Trạng thái

Đã chấp nhận (`CONTRACT_VERSION = '1.116'`, 30 built-in tools; CLI, SDK, Remote IPC, slash command `/image-model` và bộ kiểm thử hợp đồng đã triển khai; xác minh live trên từng endpoint bên thứ ba được ghi nhận "Needs verification").

## Bối cảnh

So sánh thực tế giữa Gemini GUI và Cosmew/Hannes trên các tác vụ xây dựng ứng dụng web, landing page và giao diện sản phẩm cho thấy hai khoảng cách rõ rệt:

1. **Thiếu công cụ tạo ảnh raster bản địa cho agent:** Khi dựng giao diện web, agent buộc phải vẽ minh họa `<svg>` thủ công thô ráp hoặc để khung gradient giữ chỗ vì không có tool sinh ảnh tích hợp. Trong khi đó, người dùng Cosmew thường đã đăng nhập nhiều tài khoản từ nhiều nhà cung cấp cùng lúc (Google Gemini, OpenAI, OpenRouter, custom OpenAI-compatible gateway như `agy-ultra`, xAI, Anthropic…), kể cả khi tài khoản đang hoạt động của phiên chat (ví dụ Anthropic) không hỗ trợ tạo ảnh.
2. **Chỉ dẫn thẩm mỹ giao diện quá thiên về một cực tối giản:** Chỉ dẫn cũ trong `packages/core/src/agent/prompt-profiles.ts` và skill hệ thống `packages/workspace/skills/frontend-design/SKILL.md` khóa chặt vào phong cách tối giản phẳng ("restrained editorial density", "zero neon, glassmorphism, or badge clutter"). Quy tắc đó phù hợp cho IDE/dashboard nhưng lại kìm hãm chất lượng thị giác của landing page, portfolio, ứng dụng tiêu dùng và trang thương hiệu vốn cần chiều sâu ánh sáng, gradient có chủ đích, typography biểu cảm và hình ảnh nghệ thuật đồng bộ bảng màu.

## Quyết định

### 1. Hợp đồng phiên bản `1.116` và công cụ `generate_image`

- Tăng `CONTRACT_VERSION` lên `'1.116'` (`packages/contracts/src/models/provider.ts`) và bổ sung module hợp đồng `packages/contracts/src/tools/image-generation.ts` định nghĩa `IMAGE_ASPECT_RATIOS`, `IMAGE_QUALITIES`, `IMAGE_MIME_TYPES`, `IMAGE_SELECTION_SOURCES`, `IMAGE_WIRE_KINDS`, `imageModelCandidateSchema`, `ImageModelStatus`, `ImageGenerationRequest`, `ImageGenerationResult`, và `ImageGenerationPort`.
- Mở rộng `settingsSchema` thêm trường tùy chọn `imageSelection?: Selection | null` (`packages/contracts/src/models/settings.ts`), ràng buộc cùng bất biến `validAccount` như `selection`. Khi `AccountManager.logout()` đăng xuất tài khoản đang được ghim, `settings.imageSelection` tự động dọn về `null` để giữ schema luôn hợp lệ.
- Bổ sung built-in tool thứ 30 `generate_image` (`capability: 'fs.write'`) vào `ToolDispatcher` (`packages/tools/src/handlers/workflow/image-generation.ts`). Tool tự động ẩn khỏi danh mục gửi model khi không có tài khoản hỗ trợ tạo ảnh nào đang đăng nhập hoặc khi bị chặn bởi rule `Tool(generate_image)` deny.

### 2. Hệ thống ưu tiên 4 tầng đa tài khoản

`discoverImageCandidates` và `resolveImageCandidate` (`packages/models/src/image/catalog.ts`) quét toàn bộ tài khoản đủ điều kiện (`status !== 'logged-out' && status !== 'invalid'`) thuộc provider hỗ trợ tạo ảnh (loại trừ `anthropic`, `bedrock`, `vertex-anthropic`), thu thập ứng viên từ catalog đã xác thực (`catalogVerified: true`), `provider.models`, và preset chính thức khi catalog trống.

Thứ tự phân giải nguồn (`IMAGE_SELECTION_SOURCES`):

`explicit > pinned > config > active-account > priority-ranked`

1. **`explicit`**: tham số `account`/`model` (gồm cú pháp `<alias-or-provider>:<modelId>`) truyền trực tiếp trong lần gọi tool.
2. **`pinned`**: cặp `{accountId, modelId}` người dùng ghim trong `settings.imageSelection`.
3. **`config`**: cấu hình cấp người dùng `[model_routing].image_model` trong `~/.cosmew/config.toml`.
4. **`active-account`**: tài khoản đang hoạt động của phiên nếu tài khoản đó hỗ trợ tạo ảnh.
5. **`priority-ranked`**: xếp hạng tất định theo 4 tầng ưu tiên và điểm số (`score`):
   - **Tier 1 (Google Gemini / Vertex, điểm 90–100):** `gemini-3+ pro image` (100), `gemini-3+ image` (98), `gemini-2.5 image` (96), Gemini image khác (94), `imagen-4+` (93), `imagen-3` (90).
   - **Tier 2 (OpenAI / ChatGPT API / Azure, điểm 78–88):** `gpt-image-1.5+` (88), `gpt-image` (84), `gpt-image-1-mini` (82), `dall-e-3` (80), khác (78).
   - **Tier 3 (OpenRouter & Custom OpenAI-compatible Gateways, điểm 65–75):** Gemini image qua gateway (75, ví dụ `ag/gemini-3-pro-image` trên `agy-ultra`), `gpt-image` (72), `imagen` (70), Flux/Ideogram/Seedream/Recraft/SDXL/SD3 (68), khác (65).
   - **Tier 4 (xAI, điểm 55–62):** `grok-imagine` (62), `grok-2-image` (58), khác (55).
   - Khi hòa điểm, phân xử tất định theo `tier`, `catalogVerified`, `accountStatus` (`valid > unvalidated`), `activeAccount`, `accountAlias`, `modelId`, `accountId`.

### 3. Bốn Wire Adapters qua `ProviderTransport`, chống SSRF và kiểm tra Magic Bytes

`invokeImageWire` (`packages/models/src/image/wire.ts`, cùng codec tại `wire-codecs.ts`) định tuyến mọi yêu cầu qua `ProviderTransport` hiện có (giữ nguyên xác thực origin, `redirect: 'error'`, timeout kẹp trong dải `120–300s` (`MIN_IMAGE_WIRE_TIMEOUT_MS = 120_000`, `MAX_IMAGE_WIRE_TIMEOUT_MS = 300_000`), trần wire `maxWireBytes = Math.ceil(maxBytes * 4 / 3) + 256 KiB` để vừa đủ payload base64 cho ảnh tối đa `20 MiB` cộng envelope JSON, tự làm mới credential trên HTTP 401 khi hỗ trợ, và redaction lỗi) với 4 giao thức:

- **`gemini-native`**: `POST /models/<model>:generateContent` với `generationConfig.responseModalities: ['IMAGE', 'TEXT']` và tùy chọn `imageConfig.aspectRatio`; trích `inlineData`/`inline_data` base64 cùng văn bản `revisedPrompt`.
- **`gemini-imagen`**: `POST /models/<model>:predict` với `instances: [{prompt}]`, `parameters: {sampleCount: 1, aspectRatio?}`; trích `predictions[0].bytesBase64Encoded`.
- **`openai-images`**: `POST /images/generations` (dùng cho OpenAI/Azure/xAI và các OpenAI-compatible gateways như 9Router/LiteLLM, bao gồm `ag/gemini-3.1-flash-image`), ánh xạ `aspect_ratio` sang kích thước chuẩn theo model (`1536x1024`/`1024x1536` cho `gpt-image*`, `1792x1024`/`1024x1792` cho `dall-e-3` và `16:9`/`9:16`), ánh xạ `quality` theo model qua `mapOpenAIImageQuality` (`gpt-image*`: `high` → `'high'`, `standard` → `'medium'`; `dall-e-3`: `high` → `'hd'`, `standard` → `'standard'`; model khác không gửi trường `quality`), đặt `response_format: 'b64_json'` cho model không phải `gpt-image*`; trích `data[0].b64_json`.
- **`chat-modalities`**: `POST /chat/completions` (dùng cho OpenRouter) với `modalities: ['image', 'text']`, `image_config.aspect_ratio`; trích `data:image/*;base64,...`, `inline_data`, hoặc `b64_json`.

Bất biến chống SSRF và kiểm tra dữ liệu nhị phân:

- **Chỉ nhận dữ liệu inline base64 / `b64_json` / `data:image/*;base64,...`:** Mọi phản hồi chỉ chứa URL `http(s)://...` bên ngoài đều bị từ chối cứng bằng `CosmewError('PROTOCOL')`; Cosmew không bao giờ tự động `fetch` đường dẫn do provider trả về.
- **Kiểm tra Magic Bytes hai lớp:** `sniffImageBytes` (ở wire adapter) và `sniffImageMimeType` (trước khi ghi đĩa) xác thực header nhị phân thực sự của PNG, JPEG, WebP, GIF — từ chối payload giả mạo (HTML/JSON/text được mã hóa base64) và không ghi gì xuống đĩa.
- **Giới hạn cứng 20 MiB:** Cả kích thước ảnh đã giải mã (`MAX_IMAGE_GENERATION_BYTES = MAX_ATTACHMENT_BYTES`, với trần HTTP wire `maxWireBytes` bằng `4/3 + 256 KiB`) và kích thước tệp nhị phân ghi đĩa (`MAX_BINARY_IMAGE_BYTES`) đều bị chặn tối đa `20 MiB`.

### 4. Fail-Explicit mặc định và `image_fallback` opt-in

`ImageGenerationRouter` (`packages/models/src/image/main.ts`) áp dụng chiến lược **fail-explicit mặc định** (`image_fallback = false`):

- Khi ứng viên được chọn gặp lỗi (HTTP 429, hết hạn mức, lỗi mạng, lỗi giao thức…), router **dừng ngay và không âm thầm gọi sang tài khoản thứ hai**, tránh phát sinh chi phí ngoài ý muốn hoặc chuyển dữ liệu prompt sang nhà cung cấp khác mà người dùng chưa đồng ý. Thông báo lỗi nêu rõ `accountAlias (providerId/modelId)` bị lỗi, gợi ý tối đa 3 ứng viên khả dụng khác và hướng dẫn chuyển bằng `/image-model`.
- Chỉ khi người dùng chủ động bật `[model_routing].image_fallback = true` trong `~/.cosmew/config.toml` (và lần gọi không chỉ định tường minh `explicit`), router mới thử lần lượt các ứng viên tiếp theo trong danh sách xếp hạng.

### 5. Bất biến bảo mật `ToolDispatcher` và ghi tệp nhị phân nguyên tử

Mọi lần gọi `generate_image` đi qua `imageWritePolicyHandler` (`packages/tools/src/authorizers/image-auth.ts`) và `writeBinaryFileSecure` (`packages/workspace/src/fs/binary-files.ts`):

- **Chế độ `plan` / `analysisOnly` / `sandbox.readOnly` và bộ lọc chỉ đọc `@cosmew/agents`:** Từ chối cứng `MODE_RESTRICTED` ngay tại cổng quyền — 0 lần gọi `port.generate()`, 0 lần hỏi duyệt, 0 byte ghi đĩa. Đồng thời `generate_image` được đưa vào `forbiddenTools` của các hồ sơ tác nhân con chỉ đọc (`explore`, `plan` tại `packages/agents/src/profiles/builtins.ts`) và `WRITE_RULE_TOOL_NAMES` (`packages/contracts/src/permissions/rules.ts`).
- **Chế độ `default` & nhánh duyệt quyền riêng `Generate image and write file`:** Kích hoạt `approve()` với `capability: 'fs.write'`, `tool: 'generate_image'`, nhánh duyệt quyền riêng `action: 'Generate image and write file'` (`apps/cli/src/permissions/approval-reasons.ts`) đính kèm `extraRule: {tool: 'Tool', target: 'generate_image'}` và `diffPreview` đã redact/sanitize ký tự điều khiển hiển thị đường dẫn đích, chế độ `overwrite`, tài khoản/provider/model `[source]` và trích đoạn prompt. Nếu người dùng từ chối thì không gọi API.
- **Chế độ `acceptEdits` & `bypassPermissions`:** Tệp thường trong thư mục làm việc được duyệt qua bảng chế độ (`permissionModeDecision('acceptEdits', 'edit') === 'allow'`), nhưng mọi rào chắn bảo mật cốt lõi vẫn giữ nguyên:
  - `.git/**`, `.cosmew/**` (cùng `.hannes/**`, `.futryn/**`), và `stateDirectory` bị từ chối cứng (`DENIED`).
  - Tệp có tên bí mật trong workspace (`secret-file-write`, ADR 0191 như `.env`, `secret.key`): **luôn hỏi người dùng**, không bị `acceptEdits` hay rule `Edit`/`Tool` allow bỏ qua.
  - Đường dẫn ngoài thư mục làm việc (`outside-writable-roots`): hỏi duyệt kèm cờ `review: {outsideWorkspace: true}` (chỉ rule `Edit` allow tường minh cho đường dẫn đó mới miễn hỏi).
  - `Tool(generate_image)` deny chặn cứng và ẩn khỏi `descriptors()` qua `isToolUnconditionallyDenied`; `Tool(generate_image)` ask ép hỏi (`requiresApproval` + `ignoreAllowRules` + `extraRule`) kể cả trong `acceptEdits` lẫn `bypassPermissions`, không thể vượt qua bằng chế độ bypass.
- **Revalidation hai chặng (`revalidateBeforeWrite`) & ghi nguyên tử descriptor-relative chống symlink escape:** Trước khi gọi provider, kiểm tra lại quyền chưa bị siết, grant chưa bị thu hồi và ứng viên account/model chưa đổi (`imageWriteScopeKey`). Sau khi nhận ảnh từ provider và xác thực magic bytes, gọi hậu kiểm `prepared.revalidateBeforeWrite?.()` trước khi chạm đĩa để chặn trường hợp chế độ quyền, rule hoặc grant thay đổi trong lúc chờ mạng. Khi ghi đĩa, `writeBinaryFileSecure` (`packages/workspace/src/fs/binary-files.ts` + `posix-native.ts`) dùng chuỗi syscall descriptor-relative `openat` (`O_NOFOLLOW`), kiểm tra mọi thư mục cha và tệp đích không phải symlink (`UNSAFE_PATH`), fail-fast `STALE_CONTENT` khi `overwrite: false` qua `assertBinaryWriteTargetAvailable` trước khi gọi provider, ghi qua tệp tạm `O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW` (`0600`), áp `fchmod`/`fsync` bảo toàn permission mode gốc của tệp đích hiện có khi ghi đè (`overwrite: true`), và xuất bản nguyên tử bằng `linkat` (hoặc `renameatx_np` với `RENAME_EXCL` trên Darwin cho filesystem không hỗ trợ hardlink) / `renameat`.

### 6. Ba lớp điều khiển cho người dùng

1. **`~/.cosmew/config.toml` (`[model_routing]`):** Khóa `image_model` (hỗ trợ `<modelId>` hoặc `<alias-or-provider>:<modelId>`) và `image_fallback` (boolean, mặc định `false`). Parser thuần `loadHostModelRouting` báo diagnostic khi sai kiểu mà không làm hỏng phần còn lại; chỉ đọc từ thư mục state người dùng, bỏ qua file trong repository không tin cậy, và áp dụng live không cần khởi động lại.
2. **CLI:** `cosmew models image [list | use <model> [--account <alias-or-id>] | clear] [--json]` và lệnh chat `/image-model [list|status|clear|auto|<ref>]`.
3. **TUI / SDK / Remote IPC:** Slash command `/image-model` (alias `/imgmodel`, overlay `image-models`) trong `SLASH_COMMANDS` kèm dialog `ImageModelDialog` (`apps/tui/src/features/models/views/image-model-dialog.tsx`), đồng bộ `imageModelStatus` qua `RemoteStateSnapshot` (có fallback `emptyImageModelStatus()` trong `RemoteSnapshotCache.init()` để giữ `REMOTE_IPC_PROTOCOL_VERSION = 6`), và đăng ký `selectImageModel` trên `COSMEW_CLIENT_SURFACE` dạng `rpcCallable: true, mutatesState: true` để TUI/client từ xa gọi bất đồng bộ qua `callClient` / `remote.call` tới `CosmewIpcHost`.

### 7. Nâng cấp Adaptive Visual Craft

Cập nhật `packages/core/src/agent/prompt-profiles.ts` và `packages/workspace/skills/frontend-design/SKILL.md`:

- **Hai chế độ nghệ thuật thích ứng:**
  - **Mode A — Calm Editorial / Product Utility** cho IDE, dashboard, inbox, công cụ quản trị, tài liệu: bề mặt trung tính phân tầng, một màu nhấn chính, độ quét thông tin rõ ràng.
  - **Mode B — Expressive / Brand-Rich Visuals** cho landing page, portfolio, ứng dụng tiêu dùng, chiến dịch, media: ánh sáng & chiều sâu có chủ đích, gradient/lớp kính kiểm soát tương phản (`>= 4.5:1`), display typography biểu cảm và điểm nhấn trung tâm rõ nét.
- **Tích hợp Generated Visual Assets (`generate_image`):** Hướng dẫn chọn đúng bối cảnh gọi `generate_image` thay cho SVG minh họa thô hoặc hộp giữ chỗ trống, checklist prompt (chủ thể/bố cục/khoảng an toàn, ánh sáng/tâm trạng, bảng màu bám CSS tokens, chất liệu đồng bộ, tránh chữ nhiễu/watermark, khớp `aspect_ratio` và `quality: "high"` cho hero), cùng fallback CSS sạch khi tool không khả dụng.
- **Bảo toàn kỷ luật kỹ thuật & KV prompt cache:** Giữ nguyên chuẩn tương phản `>= 4.5:1` / `>= 3:1`, `non-occluding overlays/toasts`, không đặt `<track default>` trùng phụ đề tùy chỉnh, khớp viewport `1280×800` & `375px` (2-pane từ `lg:` `>=1024px`, media 9:16 vừa khung `800px`, `whitespace-nowrap shrink-0`), và `Pre-Ship UI Self-Audit` kèm tự đánh giá ảnh chụp khi có browser/screenshot tool. `modelFamilyGuidance` vẫn tĩnh 100% và giống nhau từng byte theo từng cặp `(family, capabilities)` để bảo toàn KV cache.

## Đánh đổi & Phạm vi kiểm chứng

- **Từ chối URL ảnh bên ngoài (SSRF):** Một số gateway hoặc endpoint chỉ trả `url` mà không trả `b64_json`/base64 sẽ bị từ chối với `PROTOCOL`. Đánh đổi này là có chủ đích để giữ tuyệt đối bất biến không tự động fetch URL bất kỳ từ phản hồi model/provider.
- **Ghi đè mặc định (`overwrite = true`):** Cho phép agent tinh chỉnh nhiều vòng trên cùng một đường dẫn tài sản mà không tạo rác tệp trùng tên; người dùng hoặc agent vẫn có thể truyền `overwrite: false` để bảo vệ tệp hiện có.
- **Kiểm chứng:** Bộ kiểm thử hợp đồng và bảo mật `tests/contracts/image-generation.test.ts` xác minh 4 tầng xếp hạng đa tài khoản, 4 wire adapters qua `ProviderTransport` với HTTP mock, chống SSRF & magic bytes, fail-explicit/opt-in fallback, toàn bộ cổng bảo mật `ToolDispatcher` + `writeBinaryFileSecure` trên thư mục tạm thực tế, và parser `[model_routing]`. Xác minh live trên từng API thực của Google Gemini, OpenAI, OpenRouter, xAI và custom gateway: **Needs verification**.
