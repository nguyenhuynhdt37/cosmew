# ADR 0133 — Settings compatibility and fatal startup cleanup

Accepted 2026-11-29.

An earlier build wrote `Account.verifiedModels` into the settings document. The startup write
that initializes the ChatGPT host identifier validates the stored document first, so the strict
account schema refused to open affected state.

Contract 1.74 accepts and preserves `verifiedModels` as an optional array of at most 200 model
IDs. The field is reserved and has no runtime behavior. The persisted settings and SQLite
schema versions and the IPC protocol version stay the same. If stored settings fail validation,
`STORAGE` carries the first offending path without values and the CLI shows it in the startup
diagnostic.

On fatal startup failure the launcher releases IPC and reaps its child before reporting the
error. If a connected child cannot shut down during failed startup, the launcher gives it
500 ms before killing it. Terminal cleanup restores cooked mode and releases the input handle
after draining late replies. The CLI closes stdin, drains the diagnostic with a bounded wait
and exits with status 1, or 130 for cancellation.

[Settings contract](../contracts/sessions-and-storage.md) · [IPC process model](0129-solid-opentui-split-process.md)
