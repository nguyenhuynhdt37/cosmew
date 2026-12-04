# ADR 0150 — Desktop notifications and terminal focus

Date: 2026-12-01. Status: Accepted. Remote IPC v6.

## Decision

The SDK emits transient desktop notifications for tool approval, user questions, plan review,
turn completion and failure, and goal completion, block and budget limit. Cancellation stays
silent. A backend-owned cache retains the 512 most recently seen notification IDs for the
backend's lifetime. Disabled notifications skip the cache. Plan notifications identify the
proposal and revision because each new proposal starts at revision 1.

The payload contains a redacted workspace basename and a fixed lifecycle summary. Approval
summaries use capability labels. The protocol carries a backend session ID, or an empty string
for a workspace-level prompt before session creation. The Settings toggle is on by default and
persists as `desktopNotifications` in the user settings file.

IPC v6 streams notifications and accepts focus transitions. Solid uses OpenTUI's focus and blur
events to send OSC 9 while the terminal is unfocused and supports terminal control sequences.
The runtime enables DECSET 1004 because OpenTUI can start by querying mode support without
enabling it. OpenTUI parses subsequent focus reports. The optional IPC background
callback and CLI OS notifier are available for detached-run composition. The CLI notifier uses
fixed AppleScript or `notify-send` with argument vectors and a two-second timeout. The JSONL
headless envelope retains its existing versions.

Both CLI backends attempt OS delivery whenever no attached terminal reports
having focus. An explicit focus report suppresses OS delivery until the terminal
reports blur or detaches. This gives terminals that omit focus reports a native
delivery path and keeps OSC 9 tied to an explicit blur.

## Verification

OpenTUI 0.9.9, `@opentui/core/chunk-bun-qkerj9a2.js` focus handler and
`@opentui/core-darwin-arm64/libopentui.dylib` DECSET sequences, inspected 2026-12-01.
Display in a desktop notification center needs verification on a live macOS or Linux desktop.
