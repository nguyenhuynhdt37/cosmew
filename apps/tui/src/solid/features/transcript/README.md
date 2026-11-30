# Solid transcript port

`TranscriptItem`, `UserMessage` and `Transcript` mirror the Ink feature's public
presentation props. `useTranscript()` retains a reactive `items` getter and the
same begin/event/finish/reset/command methods. Replay, reducer, stream batching,
citations, tool segmentation, prompt runs and clocks are imported from the Ink
feature's shared pure modules.

`TranscriptViewport` adds native sticky scrolling, measured item offsets and
logical placeholders. More than twelve items use a viewport range with six rows
of overscan. While reading history, the first visible row anchors this range.
Changes to the range from native size notifications are applied after the frame,
once the scrollbox has finished measuring. Task notification height estimates
use the displayed summary. Height caches are keyed by item identity and separated by compact
and detailed mode; width and duration-preference changes invalidate them.
`ui/windowed-rows` also bounds expanded output, Markdown, code fences and diff rows while
retaining their logical height. Standalone views render every requested row.

The viewer owns Scroll/Transcript actions in the central keymap; its nested
`Transcript` disables the standalone activity shortcuts so Ctrl+O reaches the
host. Detailed mode provides search, prompt anchors, activity folding, legend,
footer and host callbacks for editor/scrollback actions. Search construction and
query scans reuse the cancellable shared helpers. Overlays disable viewer keys.

The transitional Solid shell mounts the ports and restored history; provider
turn orchestration, startup and the backend process remain later migration work
under ADR 0129. Features do not start a provider request or decide permissions.

Tests use `renderSolid`, port the Ink behavior/reference assertions and compare
Ink/native plain-text frames at 40/80/120 columns. Native span assertions cover
light/dark user, tool outcome and diff tokens. Viewport tests exercise 1,500
items, placeholders and measurement, resizing, sticky/detached append, mouse,
remapped keys, full output and search/prompt navigation. Host PTY performance and
live-provider acceptance remain **Needs verification**.
