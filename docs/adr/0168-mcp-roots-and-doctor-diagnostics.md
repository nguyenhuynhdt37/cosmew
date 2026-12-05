# ADR 0168: Safe MCP `roots` Protocol & Passive `/doctor` Runtime Diagnostics

- **Status:** Accepted
- **Date:** 2026-12-05
- **Contract version:** `1.108` (unchanged; additive runtime/SDK ports only)
- **Related:** [ADR 0044](0044-user-mcp-servers-and-transport-adapter.md), [ADR 0061](0061-claude-code-permissions-and-sandbox.md), [ADR 0067](0067-working-directory-scope-and-outside-paths.md), [ADR 0068](0068-user-mcp-json-management.md), [ADR 0102](0102-mcp-manager.md), [ADR 0121](0121-mcp-prompts-media-notifications-and-provenance.md), [ADR 0167](0167-universal-plugin-format-and-remote-marketplace.md), [AGENTS.md](../../AGENTS.md)

## Context

1. **MCP `roots` capability gap:** Configured MCP servers (both Streamable HTTP and stdio) previously received `{capabilities: {}}` during initialization. Servers that scope filesystem or repository inspection tools via MCP `roots/list` and `notifications/roots/list_changed` could not discover the active Cosmew workspace or trusted `/add-dir` directories, while naive root advertisement risked leaking sensitive host directories (`~/.cosmew`, `~/.ssh`, `~/.aws`, `.git`, or untrusted repository `settings.json` `additionalDirectories`).
2. **Incomplete `/doctor` and `cosmew doctor` diagnostics:** `FutrynClient.diagnose()` previously reported only active account validation and `~/.cosmew/config.toml` issues, omitting sandbox/permission posture, untrusted repository settings/hooks warnings, plugin/hook/LSP extension counts, passive MCP server status, and session KV-cache telemetry.

## Decision

### 1. Opt-In, Security-Filtered MCP `roots` (`@cosmew/mcp`, `apps/cli`)

- **Transport-agnostic opt-in (`packages/mcp/src/client.ts`, `servers.ts`, `index.ts`):**
  - Export `McpRoot` (`{ uri: string; name?: string }`), add `roots?: () => readonly McpRoot[]` to `McpClientOptions` and `McpHubOptions`, and add `notifyRootsChanged(): Promise<void>` on `McpClient`, `LiveServer`, and `McpHub`.
  - When `roots` is provided, both HTTP (`McpClient`) and stdio (`connectStdio`) initialize with `{capabilities: {roots: {listChanged: true}}}` and handle `ListRootsRequestSchema` (`roots/list`).
  - When `roots` is omitted (including `WebSearchClient` and legacy callers), clients continue advertising `{capabilities: {}}` for strict backward compatibility.
- **Strict workspace root filtering (`apps/cli/src/bootstrap/startup.ts`, `mcp-manager.ts`):**
  - `trustedMcpRoots()` aggregates `[canonicalWorkspace, ...permissionSettings.snapshot().additionalDirectories]` across open workspace clients (inheriting `FilePermissionSettings`'s SHA-256 trust filter so unapproved repo `additionalDirectories` are excluded).
  - Every candidate path is resolved with `realpathSync.native` and must be an existing directory. Any candidate containing `.git` or `.cosmew` path segments, matching or residing under the Cosmew state directory, denied by `evaluateRead('.', canonical, {stateDirectory})`, or matching/residing under `SENSITIVE_HOME_PATHS` (`~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.cosmew`, keychains, browser profiles, etc.) is excluded.
  - Surviving paths convert to deduplicated `file://` URIs via `pathToFileURL(canonical).href` (capped at 64 roots), with `name` passed through `terminalText(redactor.text(...))`.
  - `syncMcpRoots()` tracks URI set changes across client creation, `/add-dir` (`addAdditionalDirectory`), `trust` approvals, and `onConfigChange` updates, calling `mcpManager.notifyRootsChanged()` only when the effective URI set changes.

### 2. Passive Runtime Diagnostics & Cache Telemetry in `/doctor` (`@cosmew/sdk`, `apps/cli`)

- Add optional `runtimeDiagnostics?(): string[]` on `FutrynBackendPorts` (`packages/sdk/src/client.ts`) and expose session-aggregated `cacheReadTokens` and `cacheWriteTokens` on `summarizeUsage` (`packages/sdk/src/telemetry.ts`).
- `startup.ts` implements `runtimeDiagnostics()` purely from passive in-memory/local state:
  - `Sandbox & permissions`: active permission mode, OS sandbox enabled/disabled state, trusted `additionalDirectories` count, and warnings for `pendingTrust` files or `untrustedHooksCount > 0`.
  - `Extensions`: `pluginManager.snapshot()` installed/enabled/awaiting-trust counts, `hookExecutor.snapshot()` active hook count, and configured LSP server count (`buildServerSpecs(hostLoaded.lspServers).length`).
  - `MCP`: **strictly passive** summary from `mcpHub.snapshot()` (counts by connection state plus `problems`), never calling `connect()` or spawning any stdio/HTTP server during `/doctor` or `cosmew doctor` (preserving the invariant at `startup.ts`).
- `FutrynClient.diagnose()` wraps `runtimeDiagnostics()` and `this.usage()` in defensive `try/catch` blocks, sanitizes every line through `this.ports.sanitizeText`, appends `Cache telemetry` (`input=...`, `cacheRead=...`, `cacheWrite=...`, and `hit N%` when `inputTokens > 0 && cacheRead != null`), preserves the leading account/`Host config problems` lines, and never swallows `validateAccount` errors (such as `FutrynError('UNSUPPORTED')`).

## Consequences

- Compliant MCP servers receive accurate, live-updated workspace roots without ever gaining visibility into sensitive directories, `.git`/`.cosmew` internals, or unapproved repository settings.
- `WebSearchClient` and existing remote search endpoints retain identical handshake capabilities (`{}`).
- `/doctor` and `cosmew doctor` (`--json` included) surface actionable security, extension, MCP, and KV-cache diagnostics while remaining strictly passive toward MCP servers.
