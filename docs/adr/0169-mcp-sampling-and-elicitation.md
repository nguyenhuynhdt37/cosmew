# ADR 0169: Safe MCP `sampling` (`sampling/createMessage`) & `elicitation` (`elicitation/create`)

- **Status:** Accepted
- **Date:** 2026-12-05
- **Contract version:** `1.108` (unchanged; host runtime + `@cosmew/mcp` extension only)
- **Related:** [ADR 0042](0042-plan-and-user-input-tools.md), [ADR 0044](0044-user-mcp-servers-and-transport-adapter.md), [ADR 0061](0061-claude-code-permissions-and-sandbox.md), [ADR 0068](0068-user-mcp-json-management.md), [ADR 0121](0121-mcp-prompts-media-notifications-and-provenance.md), [ADR 0168](0168-mcp-roots-and-doctor-diagnostics.md), [AGENTS.md](../../AGENTS.md)

## Context

Configured MCP servers using Model Context Protocol (SDK v1.32.2) previously received `{capabilities: {}}` (or `{roots: {listChanged: true}}` per ADR 0168), lacking server-to-client `sampling/createMessage` and `elicitation/create` (`form` and `url` modes). Enabling these capabilities naively would expose serious security risks:

1. **Unbounded or recursive LLM sampling:** Without strict limits and consent, an untrusted MCP server could trigger costly model completions, inject `includeContext` (`thisServer` / `allServers`) to exfiltrate conversation history, invoke arbitrary tools (`params.tools`), or nest sampling requests recursively.
2. **Unsupervised user elicitation & unsafe URLs:** Form elicitation could spoof prompts or exceed UI bounds, while URL elicitation could launch `javascript:`, `file:`, credential-bearing, or unencrypted remote HTTP URLs without explicit human approval.

## Decision

### 1. Opt-In Transport Validation & Normalization (`@cosmew/mcp`)

- Add `packages/mcp/src/sampling-elicitation.ts` with typed payloads (`McpSamplingRequest`, `McpSamplingResult`, `McpElicitationRequest`, `McpElicitationResult`, `McpElicitationFormSchema`, `McpElicitationFormProperty`) and `McpHandlerError` so `@cosmew/cli` remains decoupled from `@modelcontextprotocol/sdk` types.
- **Capability handshake (`client.ts`, `servers.ts`):**
  - `buildMcpClientCapabilities` advertises `{roots: {listChanged: true}}`, `{sampling: {}}`, and `{elicitation: {form: {applyDefaults: true}, url: {}}}` only for handlers explicitly supplied by the host. `WebSearchClient` and callers without handlers retain `{}`.
  - `registerMcpClientHandlers` installs `CreateMessageRequestSchema`, `ElicitRequestSchema`, and `ElicitationCompleteNotificationSchema` uniformly for both Streamable HTTP (`McpClient`) and Stdio (`connectStdio`), combining session `lifetime.signal`, SDK `extra.signal`, and bounded timeouts (`MCP_TIMEOUT_MS` for sampling; `MCP_ELICITATION_TIMEOUT_MS = 120_000` for interactive elicitation).
- **Hard sampling bounds (`parseSamplingRequest`):**
  - Reject `params.task`, `params.tools`, and `params.toolChoice` with `InvalidParams`.
  - Enforce `1..32` messages, `<= 64 KiB` total text, `<= 24 KiB` `systemPrompt`, clamp `maxTokens` into `[1, 4096]`, and ignore `includeContext` completely so host conversation history never leaves the session.
  - Accept only `text` and `image` blocks (`image` restricted to `user` messages, validated via `validateMcpMediaAttachment` with secret rejection), rejecting `audio`, `tool_use`, `tool_result`, and resource payloads with `InvalidParams`.
- **URL & form elicitation validation (`parseElicitationRequest`, `validateElicitationUrl`, `buildElicitationQuestionPages`, `parseElicitationAnswers`):**
  - URL mode permits only `https:` or loopback `http:` (`localhost`, `127.0.0.1`, `[::1]`, `::1`) with no embedded `username`/`password`.
  - Form mode caps schemas at `12` properties, maps properties into paged `UserQuestion[][]` groups of up to 3 questions compatible with `FutrynClient.askUser`, supports empty-property confirmation, optional field skipping (`applyDefaults: true`), enum/`oneOf`/multi-select `array`/`boolean`/`number`/`integer`/`string` constraints, and validates user answers strictly before returning `accept` (or `decline` on dismiss/invalid values, `cancel` when headless/aborted).

### 2. Host Permission Policy & Model Execution (`apps/cli`)

- `McpManager` (`apps/cli/src/bootstrap/mcp-manager.ts`) forwards `onSampling`, `onElicitation`, and `onElicitationComplete` to `McpHub`.
- **`onSampling` (`apps/cli/src/bootstrap/startup.ts`):**
  - Enforces a recursion guard (`mcpSamplingDepth < 1`), requires an active workspace client with `toolsEnabled()`, rejects `plan` and `review` modes (and `permissionMode === 'plan'`), and honors `Mcp` `deny` rules on `mcp__<server>` and `mcp__<server>__sampling`.
  - Requests user consent via `client.requestPermission` (`capability: 'mcp.call'`, `ruleTool: 'Mcp'`, `ruleTarget: mcp__<server>__sampling`, offering `'always'` only when `isSafeAlwaysRule` passes) with redacted prompt previews and `maxTokens` metadata.
  - Resolves model preferences hints via `resolveSubagentModel` (falling back to the active session/router selection), executes `redactModel(modelPort(...)).stream(...)` with `tools: []`, `maxOutputTokens: req.maxTokens`, and framed untrusted instructions, and records token/cost attribution via `attributeUsage`.
- **`onElicitation` (`apps/cli/src/bootstrap/startup.ts`):**
  - Honors `Mcp` `deny` rules on `mcp__<server>` and `mcp__<server>__elicitation` by returning `{action: 'decline'}`.
  - Form mode checks `client.userInputReady()` (returning `{action: 'cancel'}` when headless) and collects answers page-by-page via `client.askUser`.
  - URL mode revalidates the URL, returns `{action: 'cancel'}` when headless/unavailable, requires explicit confirmation via `client.requestPermission` with `ignoreAllowRules: true` and `decisions: ['once', 'session']` (never auto-allowed), and opens the URL via `openMcpUrl` (`services.openMcpURL ?? openExternalURL`).

## Consequences

- Compliant stdio and Streamable HTTP MCP servers can safely run `sampling/createMessage` and `elicitation/create` (`form` and `url`) flows under Cosmew's permission model.
- Built-in `WebSearchClient` and unconfigured callers continue advertising `{}` capabilities.
- External servers remain isolated from session history, tools, recursive sampling, unapproved URL navigation, and secret leaks.
