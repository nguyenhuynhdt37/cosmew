# E2 — Đối chiếu test trước khi gỡ Ink

Đối chiếu revision E1 `852374bd067c156965427df73cc1676122abd228`, ngày 2026-11-29. Mọi đường dẫn bên dưới tương đối với `apps/tui/src/`, trừ đường dẫn `tests/` ghi rõ. Test thuần được chuyển nguyên vẹn tới `core/`; test component/session dùng `renderSolid`/`openSolid` trên renderer thử nghiệm native. Không dùng renderer test làm bằng chứng PTY/OS/live.

**Test chưa ánh xạ: không có.** Selector chuyển tiếp Ink/native bị xóa theo end state ADR 0129; các test đường chạy mặc định và plugin nay kiểm tra Solid duy nhất. Các assertion về logic, permission, cancellation, SDK và khung chữ vẫn được giữ ở test tương ứng.

| Test cũ dưới `ink/` | Test giữ lại / chuyển sang |
| --- | --- |
| `core/overlay.test.tsx` | solid/contexts/providers.test.tsx (overlay lifecycle/disposal) |
| `features/autocomplete/autocomplete.test.tsx` | solid/features/autocomplete/autocomplete.test.tsx |
| `features/background-tasks/background-tasks.test.tsx` | solid/features/background-tasks/background-tasks.test.tsx |
| `features/background-tasks/commands.test.ts` | core/features/background-tasks/commands.test.ts (same pure tests, moved intact) |
| `features/background-tasks/conversation.test.ts` | core/features/background-tasks/conversation.test.ts (same pure tests, moved intact) |
| `features/background-tasks/notifications.test.ts` | core/features/background-tasks/notifications.test.ts (same pure tests, moved intact) |
| `features/background-tasks/output.test.tsx` | solid/features/background-tasks/output.test.tsx |
| `features/commands-panels.test.ts` | core/features/commands-panels.test.ts (same pure tests, moved intact) |
| `features/commands-theme.test.ts` | core/features/commands-theme.test.ts (same pure tests, moved intact) |
| `features/composer/composer.test.tsx` | solid/features/composer/composer.test.tsx |
| `features/composer/keys.test.tsx` | solid/features/composer/keys.test.tsx |
| `features/composer/logic.test.ts` | core/features/composer/logic.test.ts (same pure tests, moved intact) |
| `features/composer/reference-colors.test.ts` | solid/testing/semantic-colors.test.tsx (native colour spans) |
| `features/composer/reference-frames.test.tsx` | solid/features/composer/reference-frames.test.tsx |
| `features/composer/vim.test.ts` | core/features/composer/vim.test.ts (same pure tests, moved intact) |
| `features/diff/colors.test.ts` | solid/features/diff/colors.test.tsx |
| `features/diff/diff.test.tsx` | solid/features/diff/diff.test.tsx |
| `features/diff/interaction.test.tsx` | solid/features/diff/interaction.test.tsx |
| `features/diff/navigation.test.tsx` | solid/features/diff/navigation.test.tsx |
| `features/diff/panel.test.tsx` | solid/features/diff/panel.test.tsx |
| `features/history/history.test.tsx` | solid/features/history/history.test.tsx |
| `features/mcp-manager/manager.test.tsx` | solid/features/mcp-manager/manager.test.tsx |
| `features/mcp-manager/visual.test.tsx` | solid/features/mcp-manager/visual.test.tsx |
| `features/notices/notices.test.tsx` | solid/features/notices/notices.test.tsx |
| `features/onboarding/onboarding.test.tsx` | solid/features/onboarding/onboarding.test.tsx |
| `features/panels/panels.test.tsx` | solid/features/panels/panels.test.tsx |
| `features/paste/paste.test.tsx` | solid/features/paste/paste.test.tsx |
| `features/permissions/permissions.test.tsx` | solid/features/permissions/permissions.test.tsx |
| `features/picker/dialogs.test.tsx` | solid/features/picker/dialogs.test.tsx; solid/features/{permissions,question,models,sessions,themes,memory,agents,skills,help,settings,connect}/*.test.tsx; solid/features/picker/shell-dialogs.test.tsx (the 49 cases split by feature) |
| `features/picker/logic.test.ts` | core/features/picker/logic.test.ts (same pure tests, moved intact) |
| `features/picker/v4-colors.test.ts` | solid/testing/semantic-colors.test.tsx (native colour roles) |
| `features/picker/v4-dialogs.test.tsx` | solid/features/{settings,permissions,question,help}/**/*.test.tsx; solid/features/picker/dialogs.test.tsx (tabs, bounded choices, scopes and explicit approval) |
| `features/plan-approval/plan-approval.test.tsx` | solid/features/plan-approval/plan-approval.test.tsx |
| `features/plan/plan.test.tsx` | solid/features/plan/plan.test.tsx |
| `features/sandbox/dependencies.test.tsx` | solid/features/sandbox/sandbox.test.tsx; solid/features/status/chrome.test.tsx; core/features/sandbox/dependencies.test.ts (denial accounting) |
| `features/sandbox/sandbox.test.tsx` | solid/features/sandbox/sandbox.test.tsx |
| `features/settings/settings.test.tsx` | solid/features/settings/settings.test.tsx |
| `features/startup-gate/gate.test.tsx` | solid/features/startup-gate/gate.test.tsx |
| `features/startup-gate/startup-gate.test.tsx` | solid/features/startup-gate/startup-gate.test.tsx |
| `features/status/chrome.test.tsx` | solid/features/status/chrome.test.tsx |
| `features/status/footer.test.tsx` | solid/features/status/footer.test.tsx |
| `features/subagents/subagents.test.tsx` | solid/features/subagents/subagents.test.tsx |
| `features/themes/logic.test.ts` | core/features/themes/logic.test.ts (same pure tests, moved intact) |
| `features/themes/themes.test.tsx` | solid/features/themes/themes.test.tsx |
| `features/transcript/footer-logic.test.ts` | core/features/transcript/footer-logic.test.ts (5 pure properties); solid/features/transcript/footer.test.tsx (2 render/shell cases) |
| `features/transcript/p2-events.test.tsx` | solid/features/transcript/p2-views.test.tsx |
| `features/transcript/presentation-cache.test.ts` | core/features/transcript/presentation-cache.test.ts (same pure tests, moved intact) |
| `features/transcript/reference-frames.test.tsx` | solid/features/transcript/reference-frames.test.tsx |
| `features/transcript/search.test.ts` | core/features/transcript/search.test.ts (same pure tests, moved intact) |
| `features/transcript/show-all.test.ts` | core/features/transcript/show-all.test.ts (same pure tests, moved intact) |
| `features/transcript/stream-batch.test.ts` | core/features/transcript/stream-batch.test.ts (same pure tests, moved intact) |
| `features/transcript/tool-display.test.tsx` | solid/features/transcript/tool-display.test.tsx |
| `features/transcript/transcript.test.tsx` | solid/features/transcript/transcript.test.tsx |
| `features/transcript/use-transcript.test.tsx` | solid/features/transcript/use-transcript.test.tsx |
| `hooks/keymap/keymap.test.ts` | core/hooks/keymap/keymap.test.ts (same pure tests, moved intact) |
| `render/backend.test.ts` | ../runtime.test.ts; solid/runtime.test.ts; solid/plugin.test.ts (old Ink/native transition selector removed; single Solid runtime is the end state) |
| `testing/agent-conversation.test.tsx` | solid/testing/agent-conversation.test.tsx |
| `testing/agent-live-events.test.tsx` | solid/testing/agent-live-events.test.tsx |
| `testing/background-tasks.test.tsx` | solid/testing/background-tasks.test.tsx |
| `testing/composition-golden.test.tsx` | solid/testing/composition-golden.test.tsx |
| `testing/foundation.test.tsx` | solid/testing/foundation.test.tsx |
| `testing/fullscreen.test.tsx` | solid/testing/fullscreen.test.tsx |
| `testing/integration.test.tsx` | solid/testing/integration.test.tsx |
| `testing/keys.test.tsx` | solid/testing/keys.test.tsx |
| `testing/long-stream-performance.test.tsx` | solid/testing/long-stream-performance.test.tsx |
| `testing/mascot-golden.test.tsx` | solid/testing/mascot-golden.test.tsx |
| `testing/native-pty.test.ts` | ../../../../tests/end-to-end/tui-native-synthetic-pty.test.ts; solid/testing/native-fixture.ts (same synthetic SDK/PTY scenario, host only) |
| `testing/p2-integration.test.tsx` | solid/testing/p2-integration.test.tsx |
| `testing/phase-f-colors.test.ts` | solid/testing/semantic-colors.test.tsx (native colour roles) |
| `testing/plan-editor.test.tsx` | solid/testing/plan-editor.test.tsx |
| `testing/semantic-colors.test.ts` | solid/testing/semantic-colors.test.tsx (native colour roles) |
| `testing/session-mode-banner.test.tsx` | solid/testing/session-mode-banner.test.tsx |
| `testing/settle.test.tsx` | solid/testing/settle.test.tsx |
| `testing/task-notifications.test.tsx` | solid/testing/task-notifications.test.tsx |
| `testing/transcript-performance.test.tsx` | solid/testing/transcript-performance.test.tsx |
| `theme/theme-view.test.tsx` | solid/contexts/providers.test.tsx (preview isolation, identity caching and ANSI cache) |
| `ui/mouse-controls.test.tsx` | solid/ui/mouse-controls.test.tsx |
| `ui/render-cache.test.ts` | core/ui/render-cache.test.ts (same pure tests, moved intact) |
| `ui/text-line.test.ts` | core/ui/text-line.test.ts (same pure tests, moved intact) |

## Các khoảng trống tìm thấy khi đối chiếu

- `ui/mouse-controls.test.tsx`: chuyển cả 5 trường hợp sang Solid. Bổ sung kiểm tra `InputScope` cho mouse, giữ click chỉ đổi highlight và Enter mới thực thi; tránh callback chọn tab hai lần từ hover + click.
- `features/transcript/footer-logic.test.ts`: giữ 5 test thuần (bao gồm thuộc tính ngân sách ô 24–200 cột), chuyển 2 test shell/remap sang Solid.
- `features/mcp-manager/visual.test.tsx`: giữ thêm 3 trường hợp màu dark/light và NO_COLOR mà suite Solid cũ chưa có; kiểm tra màu từng ô native cho marker, số lượng và tên server.
- `theme/theme-view.test.tsx`: test provider Solid đã có preview/cache identity; giữ thêm assertion cache ANSI.
- Test inline React/Ink trong `tests/contracts/cli-commands.test.ts` chuyển thành `solid/features/transcript/selection.test.ts`: Jump to bottom ẩn khi kéo chọn và hiện lại khi thả/xóa selection. Native runtime thay việc reset capture/raw cũ bằng selection lifecycle của renderer.
- `testing/native-pty.test.ts` chuyển sang `tests/end-to-end/tui-native-synthetic-pty.test.ts` để coordinator chạy trên host; fixture dùng `runSolidTui`.
- Tất cả consumer `openInk` trong `tests/` chuyển sang `openSolid`; kiểu session hiện được khai báo độc lập trong harness Solid.

## Golden

`UPDATE_GOLDEN=1` ghi lại 8 frame mascot/composition/permission bằng renderer Solid, chuyển fixture sang `solid/testing/golden-solid/`. Cả 8 frame **giống từng byte** với baseline Ink E1 (24/36/80 cột; tiếng Việt và Nhật vẫn giữ nguyên). Hai fixture `pre-onboarding-{40,80}.txt` cũ không còn consumer: snapshot onboarding/foundation Solid là baseline đang chạy, vì vậy không giữ fixture chết. Các test đối chiếu React trực tiếp trở thành snapshot/text assertion Solid, được review trước khi gỡ runtime cũ.
