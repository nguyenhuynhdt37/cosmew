# ADR 0155 - Stable prompt prefix and context safety

Date 2026-12-03. Status accepted.

Each turn reads the current project context, skill catalog, context notes and memories. Edits to
project instructions, including nested overrides, and to memories can appear on the next request
of a live session. When these sources are unchanged, they produce the same project-prefix bytes.

With `COSMEW_OPT_STABLE_PREFIX`, the opening input's resolved skill bodies and file mentions,
plus `SessionStart` and `UserPromptSubmit` hook context, travel as user-role messages immediately
before that input. Resolved blocks for carried inputs precede their corresponding input. Mid-turn
model compaction retains those pairs in the active request. These opening and carried blocks are
turn-local and are never persisted to conversation history or the journal. Journal schema and
recovery behavior stay the same. Skill bodies for steering delivered during an active turn still
enter that turn's steps with the steering message. [ADR 0056](0056-skills-discovery-and-mediated-invocation.md)

Under context pressure, output truncation preserves the live fork's exact inherited prefix and
allocates the remaining context to the child suffix. Foreground subagent result compaction keeps
deduplicated archive references and limits surrounding prose to the existing character budget.
When the references alone exceed that budget, their size determines the result's minimum length.

`COSMEW_OPT_PROVIDER_CACHE` retains the latest sampled tool header for a tool-free final request
and sends optional `ModelRequest.toolChoice: 'none'`. The runtime withdraws execution offers and
rejects unexpected calls before dispatch. Calls in authorization-only reporting are ignored as
before. OpenAI Responses, Chat and Anthropic retain their schemas on the wire. The Bedrock Converse
SDK translates `none` into a request without `toolConfig`, so Bedrock does not retain the tool schema
prefix for this request. Wire behavior was checked with local fixtures. Live provider billing and
cache reuse are Needs verification.

`COSMEW_OPT_TOOL_SCHEMA` fixes the deferred search description and orders live MCP descriptors by
activation within the session. The master switch `COSMEW_OPT_MODE=off` restores the legacy request
layout, tool withdrawal and MCP ordering for subsequent turns. In the legacy layout, the opening
and carried context blocks are appended to the project messages for that turn.

Phase 1 is additive within the base contract version 1.99. The working tree's version 1.100
belongs to the separate QA-budget work.

Inspected 2026-12-03 in the pinned SDK distributions under `packages/models/node_modules/@ai-sdk`:
`openai/dist/index.js` 4.0.118, `openai-compatible/dist/index.js` 3.0.92,
`anthropic/dist/index.js` 4.0.105 and `amazon-bedrock/dist/index.js` 5.0.142.
