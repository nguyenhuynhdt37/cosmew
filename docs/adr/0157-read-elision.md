# ADR 0157 - Range-aware read elision

Date 2026-12-03. Status implemented in tools and core.

## Decision

`readElision` controls both the bounded text reader and model-visible projection.
`COSMEW_OPT_MODE=off` restores the previous reader and arguments unless the explicit
`COSMEW_OPT_READ_ELISION` override is set. The dispatcher advertises optional
`read.force` while the flag is enabled. A forced read returns the usual page for the
requested range, including existing clipping and continuation limits. The tool result,
journal, and model-message contracts keep their existing schema versions.

Keep edit freshness separate from model visibility. The existing edit ledger requires
the current whole-file hash from a real disk read or a successful tool write. A
streamed page that lacks a whole-file snapshot, an elision, and an overlap response
cannot establish freshness. Text files up to the editable limit (`MAX_PATCH_FILE_BYTES`,
1 MiB) capture a whole-file snapshot on normal non-column reads, including `offset`/`limit`
pages, so ranged exploration can proceed directly to `edit`. Streamed reads past 1 MiB
still save disk I/O and cannot authorize edits. Workspace policy, revalidation, audit, redaction and R01 QA
read attestations stay on the existing dispatcher route. QA reads use the legacy
reader, preserving their full page and structured citation.

The tools layer uses the workspace's verified descriptor. Forward streaming checks
the first 8 KiB for binary and media signatures, scans to the requested line and
reads chunks until the page is bounded by the existing 2,000 lines or 50 KiB of
numbered rows. Scans keep the existing 128 MiB cap. A streamed page whose total is
unknown gives a continuation offset without a line total. Notebooks, media,
directories and negative offsets on files larger than 8 MiB keep the legacy path.
A large forward offset still needs a prefix scan to find line boundaries.

The in-memory visibility ledger is keyed by an opaque context scope, session and
workspace-canonical path. It keeps at most 64 producer entries per scope, with their
call IDs, body and line hashes, observed line numbers, and a file stamp (device,
inode, size, nanosecond mtime and ctime). Whole-file snapshots also supply a content
hash. Every projected range is read from the verified descriptor and the requested
lines are compared by hash. Metadata on its own grants no elision. An exact or
covered range references the visible producer calls and their output IDs when
available, provided the anchor read remains within the recent attention window (at
most 6 intervening assistant tool rounds and 72,000 intervening UTF-8 bytes); once a
prior read drifts past that window, a new reread returns the full page while already
presented elisions stay unchanged in place to preserve prompt cache prefixes. Partial
results include the missing numbered lines and the normal page continuation. Only
numbered lines supplied by that response can become new direct evidence. After a
file change, rereading returns the full updated page rather than a patch delta.
Other changes, missing attestations, redacted bodies, and clipped lines use the
regular page.

`ReadLedger.readCounters()` reports enabled reads, elided and partial pages, retained
counter fields (`delta: 0`), positive result-body bytes saved, and disk bytes avoided
relative to the legacy small-file data read. The disk counter excludes metadata, binary
checks and the legacy sniff overhead. These are local counters and are not usage telemetry.

## Host wiring

Core binds a visibility snapshot to the live `ToolPort.invoke` call object and
session. Existing policy and subagent wrappers forward that object. The binding
expires at the end of invocation, stays outside the model input and journal, and
adds no dispatcher route or package dependency. The dispatcher uses it only
after authorizing and revalidating the read. The optional dispatcher
`readVisibility` callback remains available to other hosts.

Each live conversation has its own scope, including a fresh scope on fork or
reopen. Core indexes the final request that produced the call after history
selection, pruning, compaction and clipping. The producer must have a unique
call ID and a matching body hash. A dispatcher archive suffix can follow the
body, but core leaves archive IDs out of its citations because archive access
can change. The notice gives the path and range for a forced reread. A tool call
without a bound request, including a standalone or recovery read, gets the
regular page.

The dispatcher stages a projection and returns the full authorized page for
history and journal recovery. A fully covered reread uses an `[unchanged]`
notice even for a one-line page. Partial and delta projections must reduce the
body size. Core checks the successful returned page again, including after
adapters add project instructions, and shows the notice only with the archive
handle for that invocation. A failed archive write leaves the full page in
model context. Core pins cited
producers against pruning and clipping while preparing the first request that
can present the notice. Every request checks the relation again after pruning,
compaction and clipping. If a producer is missing or altered, core uses the
regular page or its normal context projection. This also lets compaction work
from the full page and avoids carrying a dependent notice into a recovered
conversation. The in-memory projection table holds at most 64 entries. Core
can release the pins to fit the context window or recover from provider overflow.
With `readElision` enabled, core skips `markUnchanged` for `read`, so a forced
read, media read, or read without an attestation can return its full page.
`markUnchanged` remains available to other filesystem reads and to legacy
`read` when the flag is off. Stagnation tracking still recognizes identical
rereads when the earlier result is visible, independent of presentation.

## Evidence

Local inspection on 2026-12-03 at base revision `751a3e0b`, using
[P01 audit F09](../audits/P01_TOKEN_RUNTIME_AUDIT.md),
[`builtin/read.ts`](../../packages/tools/src/builtin/read.ts),
[`turn-tools.ts`](../../packages/core/src/agent/turn-tools.ts) and
[`turn.ts`](../../packages/core/src/agent/turn.ts).
Contract fixtures exercise the dispatcher, the optional visibility port and real
core turn preparation with SQLite recovery. They cover sibling calls, force,
cross-turn visibility, adaptive pruning, size clipping, compaction, forks and
flag-off behavior. The one-line reread fixture also retrieves the original
page via `tool_output`, and a storage failure fixture keeps the full page in
the model request. The narrow-range fixture records over 7 MB of avoided data
reads on a roughly 7 MiB file. Needs verification — live provider visibility, billed-token and
latency changes, context-integrity benchmark, and host PTY coverage. Structural
outlines proposed in F09 are outside P02's requested behavior.
