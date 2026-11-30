# ADR 0136 — Measured TUI context and catalog-priced usage

Status: accepted, 2026-11-30.

## Upstream evidence

OpenCode (MIT) at revision `45b0c952cf3b8baf857b250f5a620f247b5ac05c`, accessed 2026-11-30 in a clean local reference checkout. The evidence is source inspection. Live billing, providers and OpenCode terminal frames remain Needs verification. [Repository and revision](https://github.com/sst/opencode/tree/45b0c952cf3b8baf857b250f5a620f247b5ac05c)

- Context uses the last assistant step carrying usage within the active context boundary. The prompt footer and sidebar consume the same projection. [Context formula](https://github.com/sst/opencode/blob/45b0c952cf3b8baf857b250f5a620f247b5ac05c/packages/tui/src/util/session.ts) · [Boundary selector](https://github.com/sst/opencode/blob/45b0c952cf3b8baf857b250f5a620f247b5ac05c/packages/client/src/solid/usage.ts) · [Prompt footer](https://github.com/sst/opencode/blob/45b0c952cf3b8baf857b250f5a620f247b5ac05c/packages/tui/src/feature-plugins/prompt/footer.tsx) · [Sidebar](https://github.com/sst/opencode/blob/45b0c952cf3b8baf857b250f5a620f247b5ac05c/packages/tui/src/feature-plugins/sidebar/context.tsx)
- Step accounting accepts reported charges or prices token buckets from the catalog. The root session totals the family. The model picker displays base rates and the context window. [Pricing](https://github.com/sst/opencode/blob/45b0c952cf3b8baf857b250f5a620f247b5ac05c/packages/core/src/session/usage.ts) · [Session cost projection](https://github.com/sst/opencode/blob/45b0c952cf3b8baf857b250f5a620f247b5ac05c/packages/client/src/solid/data.ts#L1791-L1798) · [Catalog](https://github.com/sst/opencode/blob/45b0c952cf3b8baf857b250f5a620f247b5ac05c/packages/core/src/models-dev/v1.ts) · [Model picker](https://github.com/sst/opencode/blob/45b0c952cf3b8baf857b250f5a620f247b5ac05c/packages/tui/src/component/model-options.tsx)
- Transcript usage is opt-in for ordinary steps and inline for compaction. The mini footer receives usage at the step boundary. [Transcript](https://github.com/sst/opencode/blob/45b0c952cf3b8baf857b250f5a620f247b5ac05c/packages/tui/src/routes/session/index.tsx) · [Mini stream](https://github.com/sst/opencode/blob/45b0c952cf3b8baf857b250f5a620f247b5ac05c/packages/tui/src/mini/stream-v2.transport.ts) · [Stats](https://github.com/sst/opencode/blob/45b0c952cf3b8baf857b250f5a620f247b5ac05c/packages/tui/src/feature-plugins/system/stats-data.ts)

## Decision

Use the last measured parent response for compact context chrome and use attributed receipts for session accounting. Token totals use Cosmew's inclusive input/output contract. Catalog estimates require a known rate for each nonempty bucket. Reported USD takes precedence and unknown billing coverage suppresses the compact dollar amount. Explicit context resets expire the last response after compaction. Keep the usable-window estimate and operational threshold in ADRs 0054/0063.

Use the composer footer for the compact projection. SDK usage notifications coalesce for 100 ms. Transcript metadata and chrome updates share the existing 100 ms in-line publication clock, including in the split-process UI. Semantic boundaries can flush the pending frame. Existing transcript controls and usage diagnostics remain available. [Parity script](../delivery/tui-v4/opencode-usage-parity.md)

Contract 1.76 adds optional measured response context to turn receipts and adds a response-context projection and token subtotal to SDK usage. Existing receipts load with the field absent and have no measured response display until new data arrives. No SQLite migration is required.
