# ADR 0148 — Session Fast Mode

Date: 2026-12-01. Status: implemented. Contract 1.85.

Fast Mode starts off and is kept in memory for the selected session. Users control it with
`/fast [on|off|status]` or Alt+O in the TUI. The SDK reports `fastMode` and
`fastModeSupported`, and `setFastMode(enabled)` changes the mode while idle.
The IPC snapshot carries the status fields and uses the existing RPC message format.

The turn forwards optional `ModelRequest.fastMode` on provider requests, including continuations.
The adapter maps it to OpenAI Priority on supported OpenAI and ChatGPT models and to Anthropic
Fast Mode on the direct Anthropic protocol. The adapter contract tests capture the serialized
requests. Live provider availability and account eligibility: **Needs verification**.
[Adapter](../../packages/models/src/adapter.ts) · [Contract tests](../../tests/contracts/fast-mode.test.ts)

The baseline is commit `bd7591c1`. The shared contract advances from 1.84 to 1.85, with
IPC protocol 3, existing headless event payloads and existing storage schema.
