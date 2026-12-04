# ADR 0158 — Native command output folding and archive search

Date 2026-12-03. Status accepted for implementation. Findings F08 and F10 of the P01 audit.

## Decision

`outputFolding` is enabled by default. `COSMEW_OPT_MODE=off` restores the legacy path unless
`COSMEW_OPT_OUTPUT_FOLD` explicitly overrides it. The dispatcher projects shell results only
after the normal authorization, execution, R01 observation, and archive write. The existing
producer evidence digest, exit status, verification probe, and attestation inputs stay intact.
Command output remains untrusted tool content.

The redacted capture retains terminal redraw frames for paging. The preview resolves bare carriage
returns to the final frame and keeps diagnostic frames, folds consecutive identical lines or blocks,
and recognizes routine progress, package installation, passing tests and compiler statistics.
Diagnostics, location-bearing lines, nearby context and final summaries receive priority over the
requested preview budget. Unknown output and unrecognized failures keep a minimum head and tail
and expand inward from both ends up to the requested preview budget, with explicit middle fold
markers for remaining omitted ranges. If even the protected evidence exceeds the tool-result ceiling, the preview reports
the size of the additional middle cut. Successful archival is required to introduce a fold.
A complete Read page needs no second copy or archive pointer when the dispatcher
can deliver it in full and core has staged no projection. Truncated pages and
pages staged for read elision retain a handle. The archive covers the bounded
read page. To fetch lines past that page, use the continuation offset in `read`.

The existing archive scope, expiry, eviction and authorization rules apply to retrieval, including
grant revocation and source revalidation. Command windows carry a bounded partial line per stream
so a redraw or credential split across polls can be treated together. ANSI controls are stripped
and redaction precedes both storage and folding. Pages represent bare CR as U+240D so archived
frames are visible without driving the display. `tool_output` defaults to 24 KiB, accepts up to
48 KiB, and prefers a nearby line boundary. Offsets count Unicode code points in the current redacted
view. A page can start at a 1-based archive line to retrieve a folded range directly. `query` is
literal by default. With `regex:true` it is a Unicode multiline regular expression.
Each match provides a continuation offset. Regex searches are isolated in bounded Bun workers with
a deadline and cancellation. Authority and the redacted view are rechecked before releasing an
asynchronous search result. Retention is checked again after authorization and after a regex
worker finishes. If the archive expired or was evicted during either wait, retrieval returns
`OUTPUT_UNAVAILABLE`. There is no new dependency or schema version.

The archive remains bounded to 1 MiB per item and 8 MiB per session. An oversized producer can
exceed capture capacity, and incomplete secret fragments may be withheld. The result explicitly
reports those limits. A producer overflow can leave a retained prefix in the archive, so the
preview keeps the runtime's observed head and tail for that case. Full redacted replay applies
within the capture and retention bounds.

## OpenCode comparison and evidence

Inspected OpenCode revision `852d5ed0b30ca84ed0a2cb0c9f68c9e99aeb4252` on 2026-12-03.
Its generic tool-output truncator defaults to 2,000 lines or 50 KiB. It previews the
beginning, attempts to save the full text to a retained file, and adds the coverage and the file
path or storage error to the tool result. Cosmew's projection prioritizes diagnostic and tail
evidence before accounting for discarded lines, and supports scoped retrieval without rerunning
the command. [OpenCode tool-output.ts](https://github.com/anomalyco/opencode/blob/852d5ed0b30ca84ed0a2cb0c9f68c9e99aeb4252/packages/core/src/tool-output.ts)

The contract fixture checks that a 300-pass Bun transcript fits in less than one quarter of its
unfolded UTF-8 size with diagnostic, test summary and R01 evidence preserved. This is a byte
measurement on a deterministic fixture. The exploration fixture crosses the 50 KiB
read cap and follows an import from the archived page to a later source read.
It passed through the provider adapter with injected fetch. Loopback execution
remains Needs verification in the host run. Comparative billed tokens, prompt-cache hit rates,
host PTY timing and live model completion quality are **Needs verification**.
