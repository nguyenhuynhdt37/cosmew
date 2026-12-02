# ADR 0154 - Live cache diagnostics and scoped project instruction reads

Date 2026-12-03. Status accepted. Shared contract 1.99.

## Cache diagnostics and feature flags

Each live conversation compares consecutive main requests before sending them to the model adapter.
It canonicalizes tools, instructions and messages, and identifies the leading project messages.
Object keys are sorted and arrays retain their order. The longest common prefix is measured in
UTF-16 code units and divided by the previous comparable prefix length. The terminal message-array
delimiter is excluded so an exact append scores 1. A first request has a ratio of 0 and no prior
invalidation. Tool, system and project changes take precedence. Compaction, observed tool-output
rewrites and ephemeral notice drift identify changes within history.

The conversation keeps one canonical baseline in memory and exposes only counters and reason codes
for the last 256 completed main requests. A request that fails or is preempted is still the baseline
for the next request once it has reached the sampler. Diagnostic records require a provider
completion event. Summary and reviewer requests are outside the main sampler. When input tokens
are available, derived uncached tokens subtract cache-read tokens with a floor of zero and use
zero for an omitted cache-read count. Raw omitted counters and explicitly reported costs stay
unavailable in the corresponding diagnostic fields.

The flags are owned by contracts and re-exported by core. Defaults are enabled. The master switch
can disable them and a recognized per-flag value takes precedence. Phase 0 exposes these controls
for subsequent optimization work. Cache diagnostics use the existing model request and have no
provider, IPC, journal or headless event fields.

## Project instruction reads

The project loader supplies the read kind through the composition root to ToolDispatcher.
Instruction filenames remain the default. Rules are restricted to Markdown under the project
rule directories with at most four nested directories. The loader resolves imports relative to
their source and enforces its existing recursive depth and byte limits. The dispatcher checks
the workspace boundary independently of additional working directories. It evaluates both the
requested path and its canonical target, requires automatic allow, revalidates policy and the
path, and uses the workspace's verified open. Protected state, sensitive paths and binary data are
excluded. Instruction audit records carry bounded, redacted targets and omit file contents.

The pruning protection list uses the registered names `update_plan` and `request_user_input`.
