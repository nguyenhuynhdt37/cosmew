# ADR 0151 · Detached local backend

Status: accepted · 2026-12-01

## Scope and transport

On POSIX, the interactive CLI connects to a local backend for the canonical workspace and launch permission arguments. The endpoint suffix is the first 16 hexadecimal characters of SHA-256 over the canonical workspace, a NUL separator, and the serialized permission arguments. The daemon owns the Unix socket and its PID metadata under `<stateDir>/run`. The run directory is owned by the current UID, has mode `0700`, and must be a real directory. The socket and metadata have mode `0600`. The transport uses newline-delimited JSON with an 8 MiB per-frame limit and a bounded write queue.

Each connection negotiates [IPC v6](../contracts/remote-ipc.md). A process that supports idle retirement can retire its own incompatible endpoint when it has no other connections or work. The launcher retries after retirement. When a live peer declines or does not support retirement, the CLI reports a protocol mismatch and points to `--standalone`. A refused socket can be reclaimed after verifying its filesystem identity. The launcher uses a private per-scope advisory lock to serialize startup and stale endpoint cleanup. The kernel releases the lock on process exit.

`--standalone` and `COSMEW_STANDALONE=1` start a private child using Bun IPC and the existing parent-exit lifecycle. Windows uses the same child-process path.

## Detach and reattach

The backend owns the turn, permissions, SQLite writes, and tool execution. Closing the UI disconnects its transport and releases its reverse RPCs. Active turns, goals, scheduled jobs, grants, and pending approvals remain on the backend. Reattached UIs render pending permission, question, and plan dialogs from the snapshot, including the original permission `scopeHash`. Decisions still use the existing backend policy and approval validation.

For a running message stream, including a backend-owned goal or scheduled iteration, each connection can replay a suffix of the emitted model events and then observe live events. The host keeps at most 2,000 events and 2 MiB of encoded data for the active stream. It flushes batched deltas before replay. The snapshot carries the stream ID and a bounded, redacted prompt summary. Stream detach ends observation for the connection. Esc sends cancellation for the shared backend turn. A finished stream is available as session history through the existing SQLite projection.

Each handshaken UI reports terminal focus as in [ADR 0150](0150-desktop-notifications.md). The backend broadcasts desktop notifications to connected UIs and calls the OS notifier once when none is focused, including when all UIs have detached. The desktop notification preference and ID deduplication apply in both modes.

## Idle and recovery

The daemon starts its five-minute idle timer when there are no clients, sends, pending permission or question dialogs, pending plan approval, active goal, active or running scheduled jobs, or running background tasks. Client and backend state changes re-evaluate the timer. Idle expiration, SIGINT, and SIGTERM close backend resources and remove the socket and metadata.

A crash may leave the endpoint files behind. On restart, opening the conversation uses [ADR 0030](0030-durable-conversation-recovery.md). Completed tool results remain in the SQLite journal. A tool with an intent and no confirmed result becomes `EXECUTION_UNKNOWN`, so the user can inspect its effects before continuing. Recovery executes zero completed or interrupted tool calls. The in-memory replay buffer has the lifetime of its backend process.

The in-memory IPC contract suite covers reconnect and prompt retention without sockets. POSIX process, socket permission, and SIGKILL recovery checks are in `tests/end-to-end/detached-backend-reconnect.test.ts`. Host execution is required where the development sandbox denies Unix socket binding.
