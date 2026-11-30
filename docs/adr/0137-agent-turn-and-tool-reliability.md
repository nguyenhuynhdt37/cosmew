# ADR 0137 — Agent turn recovery and tool evidence

Date 2026-11-30. Shared contract 1.77. The changes use the existing conversation journal, tool-output archive and dispatcher authorization. No new dependencies or storage migration.

## Upstream reference

Inspected OpenCode `dev` at `9268e29823012e527d1b5ed98e3201cbedaafb4c` on 2026-11-30. Its step runner distinguishes context overflow, retryable stream failures and output limits. Its shell and tool-output services retain output outside the inline model response. Its file tools normalize line endings and resolve anchored edits. [Step runner](https://github.com/anomalyco/opencode/blob/9268e29823012e527d1b5ed98e3201cbedaafb4c/packages/core/src/session/runner/step.ts) · [Shell tool](https://github.com/anomalyco/opencode/blob/9268e29823012e527d1b5ed98e3201cbedaafb4c/packages/core/src/tool/plugin/shell.ts) · [Tool output](https://github.com/anomalyco/opencode/blob/9268e29823012e527d1b5ed98e3201cbedaafb4c/packages/core/src/tool-output.ts) · [Edit](https://github.com/anomalyco/opencode/blob/9268e29823012e527d1b5ed98e3201cbedaafb4c/packages/core/src/tool/plugin/edit.ts) · [Patch](https://github.com/anomalyco/opencode/blob/9268e29823012e527d1b5ed98e3201cbedaafb4c/packages/core/src/tool/plugin/patch.ts)

## Shell evidence

Authorized `exec_command` requests opt into capture when the dispatcher has an archive port. The native runtime retains up to 1 MiB of raw output per launch or `write_stdin` collection window in memory. The existing head and tail budget still bounds inline output. The dispatcher strips terminal controls and redacts the captured streams before persistence, creates the evidence digest and attaches the scoped `tool_output` reference. Partial capture is marked in the retrieval metadata. Access still goes through the original session and permission checks. Expiry and size limits follow [ADR 0063](0063-retrievable-tool-evidence-and-context-continuation.md).

`CommandRequest.captureOutput` and `CommandOutcome.capturedOutput` are optional fields on the command runtime port. The capture is processed inside the dispatcher. Public tool results retain the existing schema.

## Turn recovery

An output-length finish preserves the partial response and completed tool results. An argument fragment cut by the output limit is discarded before dispatch. The loop can request up to two consecutive continuations. Exhaustion reports `OUTPUT_LIMIT` through the existing turn error envelope. The normal turn budget and cancellation still apply.

An overflow reported before model output can trigger one forced compaction and retry if automatic compaction is enabled and the resulting request is smaller. Context pressure is recalculated after reducing evidence. Summary requests shrink older history first and use a separate output budget for the handoff. Stream retries use the configured per-response retry budget, preserve completed tool results and discard provisional response text. [OpenCode runner](https://github.com/anomalyco/opencode/blob/9268e29823012e527d1b5ed98e3201cbedaafb4c/packages/core/src/session/runner/llm.ts) · [OpenCode compaction](https://github.com/anomalyco/opencode/blob/9268e29823012e527d1b5ed98e3201cbedaafb4c/packages/core/src/session/compaction.ts)

## File and search tools

The model receives up to 24 LSP diagnostics of up to 768 UTF-8 bytes each with the compact file-change receipt. The receipt reports any omitted diagnostics. Edit compares logical lines across mixed CRLF and LF files, preserving the matched line endings for each replacement. An insertion-only patch hunk uses its explicit anchor. Explicit end-of-file hunks still append.

Case-only patch moves validate and authorize both paths. Darwin can recase an existing entry on a case-insensitive volume with a descriptor-relative exclusive rename. Case-sensitive volumes use the existing add and delete operations. File mode, applied-change receipts and checkpoint reversal follow the normal patch path. Native recasing on case-insensitive Linux volumes remains **Needs verification**.

When a glob or grep supplies a literal directory, discovery applies that scope before the shared listing cap. Git ignore checks apply to both indexed and fallback discovery. The glob reports an incomplete listing when the scan reaches its cap.

## MCP and provider reliability

The model adapter and dispatcher accept valid draft-07 MCP schema assertions and isolate schema identities per tool. In an established HTTP session, an HTTP 404 invalidates the connection. A dead stdio worker also invalidates its registration. The hub attempts one fresh connection and catalog discovery per server per 30 seconds. The failed tool call is reported to the model and only a new authorized call can run on the refreshed connection. [OpenCode MCP client](https://github.com/anomalyco/opencode/blob/9268e29823012e527d1b5ed98e3201cbedaafb4c/packages/core/src/mcp/client.ts) · [Connection lifecycle](https://github.com/anomalyco/opencode/blob/9268e29823012e527d1b5ed98e3201cbedaafb4c/packages/core/src/mcp/connection.ts)

Bedrock's signed request counts the explicit thinking budget against the selected output limit. The provider transport honors `retry-after-ms` up to 30 seconds. Provider and MCP recovery are covered with local fixtures. Live third-party MCP and Bedrock acceptance remain **Needs verification**. [OpenCode retry handling](https://github.com/anomalyco/opencode/blob/9268e29823012e527d1b5ed98e3201cbedaafb4c/packages/core/src/model-retry.ts)
