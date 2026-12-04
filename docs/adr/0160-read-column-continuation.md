# ADR 0160 - Read column continuation

Date 2026-12-03. Status accepted. Shared contract 1.101.

Line paging limits the text delivered to the model. An offset advances by line, so it
cannot recover text omitted from a wide line. `read` accepts an optional `column` for
one plain-text line. `offset` must be positive and `limit` may be omitted or set to one.
Start at column 1 on a clipped line and use the returned continuation on the same line.
The cursor counts 1-based UTF-16 code units in the redacted text. A later call reads the
current file and applies the current redaction. If the source changes, start again at column 1.

The tool reuses the authorized, verified text scanner. For files up to 8 MiB it redacts
the complete selected line before splitting it into numeric column pages. Pages never
exceed 2,000 UTF-16 code units or split surrogate pairs. This mode establishes neither a
whole-file edit snapshot nor a read-elision producer. It is available when the read-elision
flag is off. Existing line, directory, notebook and media reads retain their result shapes.

For larger files the CLI provides a stateful redactor and session identity. The same scanner
serves ordinary forward reads and selected column reads. It reads up to 1 MiB per call after
the file header and returns an opaque `cursor` while work remains. It can keep seeking a line
past the old 128 MiB scan window and can continue within that line past 8 MiB. Ordinary forward
reads can also follow the cursor without knowing the next line number. The host emits the
remaining visible text of a wide row before it advances to the next row. The response can contain
only a progress cursor while the scanner seeks or consumes a redacted span. The redactor keeps
line breaks inside masked registered values so that source line numbers remain accurate. Pass
the same file path and returned cursor to continue. Small files, negative offsets and automated
verification reads retain their existing behavior.

Each continuation authorizes the canonical target through `ToolDispatcher`, reopens the
file and verifies the device, inode, size and change times. Cursor state stays in memory
within the dispatcher and holds at most 16 active scans, expiring after ten minutes of
inactivity. A token is single-use. Conversation changes, revocation, changed policy,
redactor registrations and file replacement invalidate pending content. To resume work
after invalidation or restart, issue a new read at the desired line or column. The host
finalizer verifies the source again before publishing the next cursor and uses only text already emitted by
the stateful redactor. Cursor pages never establish an edit preimage. No journal, IPC or
JSONL envelope change is required.

The next quality measurement is retrieval recall on wide files and folded logs, using an
independent grader on the same task, model route and reasoning effort. Compare task success,
uncached input and extra retrieval calls. Extend the multi-turn suite with cases that depend
on supplied skill or file context from a previous turn before changing its retention policy.
More aggressive compression and pruning need results on those cases first.

The context-integrity benchmark reports retention both across all scenarios for historical
comparison and under `totals.sent` for requests actually sent. `contextLimitScenarios`
counts blocked requests separately. The token benchmark forwards `COSMEW_OPT_MODE` to
the Cosmew child so an on/off comparison exercises the selected mode.

Local evidence on 2026-12-03 at base `8c2d90d5` uses the dispatcher contract fixtures for
recovery, Unicode, redaction, authorization and edit freshness. Model-driven retrieval recall
and live provider token usage are **Needs verification**.
