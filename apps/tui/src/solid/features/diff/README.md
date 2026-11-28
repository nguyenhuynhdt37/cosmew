# Solid diff port

`ToolDiff`, `Diff` and `DiffSidePanel` mirror the Ink views. Receipt parsing,
workspace serialization, row construction, comparison labels, panel sizing,
file markers and path clipping are imported from the shared Ink logic module.
`useDiff(() => open)` exposes `report()` and `error()` signals with asynchronous
`refresh(base)`, preserving the current source while a new report is pending.
The host owns overlay lifecycle and the clipboard callback.

Keys use the central DiffDialog/DiffPanel contexts, including Ctrl+X B for
Current/Uncommitted/Branch cycling. Mouse tests use native hit testing and send
wheel events sequentially, matching terminal input order. Static frame
comparisons cover 40/80/120 columns; native span tests cover theme colors.
