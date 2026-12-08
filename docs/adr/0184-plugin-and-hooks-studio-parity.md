# ADR 0184: Plugin Studio & Hooks Studio Parity with MCP Studio

- **Status:** Accepted
- **Date:** 2026-12-08
- **Contract Version:** `1.111` (additive extension over `1.110`)
- **Related:** ADR 0061 (Permissions & Settings Trust), ADR 0102 (MCP Manager), ADR 0125 (User Plugins), ADR 0164 / 0165 (Hooks Runtime), ADR 0167 (Plugin Marketplaces), ADR 0175 / 0178 / 0179 (Studio TUI Chrome)

## Context

Cosmew's MCP Studio (`ADR 0102`, `ADR 0175`, `ADR 0178`) established a gold-standard user workflow: curated recommended entries available immediately (`0ms`), always-visible clickable `SearchBox` with live online registry search, multi-tool `Import`, `doctor` diagnostics with quick fixes, rollback history, and OS keyring credential storage.

By contrast, Plugins and Hooks had critical usability and interoperability gaps:

1. **Plugins:**
   - Opening `/plugin` showed an empty `Installed` screen and an empty `Browse` state with no curated catalog, no always-visible search box, no live online search, and no import flow (even when `~/.claude/plugins/installed_plugins.json` or `~/.codex/plugins/` already existed locally).
   - Real-world plugins in `anthropics/claude-plugins-official` failed installation due to overly tight package limits (`256 KiB`/file and `256` files blocked `figma`, `notion`, `vercel`, `cloudflare`), strict rejection of benign in-root symlinks (`supabase`), `.git` directories in local checkouts, pure-skills repositories without `plugin.json`, single-file `.md` manifest entries, root `plugin.json` taking precedence over `.claude-plugin/plugin.json`, and dropped `strict: false` / inline `skills` / `lspServers` marketplace metadata.
   - Plugin-provided MCP servers could not resolve `${ENV}` credentials or store user-supplied env/headers: `McpManager.resolveSpec` skipped value resolution for `configurationOrigin === 'plugin'`, causing literal `${TOKEN}` 401 failures, while `set-env`/`set-headers` threw `UNSUPPORTED`.
   - Marketplace indexing always ran full `git clone` (up to 45s) with `http.followRedirects=false`, breaking renamed GitHub repositories and slowing discovery.
2. **Hooks:**
   - Although `HookExecutor` already supported all 20 lifecycle events and 5 handler types (`command`, `mcp_tool`, `http`, `prompt`, `agent`), the user surface was read-only: `/hooks` had no CRUD, no curated templates, no `enabled?: boolean` toggle, no import, no dry-run/live tester, no `hooksManager`/`manageHooks` SDK/RPC surface, and no `cosmew hooks` CLI.

## Decisions

### 1. Additive Public Contracts (`CONTRACT_VERSION = '1.111'`)

- Extended `packages/contracts/src/plugins.ts` with `PluginCatalogItem`, `PluginImportSource`, `PluginDoctorReport`, `npm` install source, `lsp` grant/count metadata, rollback metadata (`rollbackCount`, `previousVersion`), and 6 new `PluginManagementAction` variants (`recommended`, `search`, `import-scan`, `import`, `doctor`, `rollback`).
- Extended `packages/contracts/src/hooks.ts` with optional `enabled?: boolean` across all 5 `HookHandlerDefinition` variants, `ConfiguredHook`, and `HookSummaryView`.
- Added `packages/contracts/src/hooks-management.ts` (`ManagedHookView`, `HooksManagerSnapshot`, `HookTemplate`, `HookImportSource`, `HookTestResult`, `HookManagementAction`, `HookManagementResult`) and optional hook CRUD methods on `PermissionSettingsPort`.
- Exposed `hooksManager()` and `manageHooks(action, signal)` on `FutrynClient` and registered both in `COSMEW_CLIENT_SURFACE` for full Remote IPC parity.

### 2. Real-World Plugin Compatibility & Security Bounds (`@cosmew/workspace`, `apps/cli`)

- Raised package limits to `MAX_PLUGIN_FILE_BYTES = 2 MiB`, `MAX_PLUGIN_TOTAL_BYTES = 32 MiB`, and `MAX_PLUGIN_FILES = 1500` while preserving bounded hashing and copy staging.
- Ignored `.git` during source scanning, rejected `node_modules`, and allowed in-root regular-file symlinks during source scanning only when `realpathSync` stays strictly inside `canonicalRoot`; `copyPluginDirectorySafe` materializes them as regular files and validates the destination with `{rejectAllSymlinks: true}` so installed plugins remain symlink-free and TOCTOU-safe.
- Prioritized agent-specific manifests (`.cosmew-plugin`, `.claude-plugin`, `.codex-plugin`, `.cursor-plugin`, `.gemini-plugin`) ahead of root `plugin.json`, enabled inferred manifests for asset-bearing pure-skills/hooks/MCP repositories, supported single `.md` file entries, and extracted `parseMarketplaceManifestJson` with full `strict: false`, inline overlay, `lspServers`, and `npm` source support.
- Added fast HTTPS manifest fetching (`raw.githubusercontent.com`) with bounded reads, DNS SSRF checks, and fallback to hardened Git clone; added pre-flight redirect-safe HTTPS resolution (max 3 hops, every hop validated via `validateRemoteGitUrl` + `assertPublicRemoteGitDns`) while keeping `git clone -c http.followRedirects=false`; added `--ignore-scripts` npm tarball installation verified against `https://registry.npmjs.org` and SHA-512 integrity.
- Added curated popular plugins (18 entries), unified online search (registered marketplaces + auto-cached official catalog + optional GitHub repository search), user-home plugin importer (`claude-code`, `codex`, `cursor`, `gemini`), `doctor`, and 5-snapshot `rollback` history preserving SHA-256 trust review (`trust-changed` on content change).

### 3. Safe Plugin MCP Credential Vault (`apps/cli/src/bootstrap/mcp-manager.ts`)

- Preserved the invariant that plugin-declared MCP entries never read ambient host `process.env` implicitly.
- Allowed user-explicit `set-env`, `set-headers`, and `secure-env` overrides for `configurationOrigin === 'plugin'` servers backed by `FileMcpAuthStore` (OS keyring) and `~/.cosmew/plugin-mcp-values.json` (keyring references only, mode `0o600`).
- Resolved plugin-declared keys with an empty environment `{}` (surfacing explicit `Missing value for <key>` diagnostics instead of sending literal `${VAR}` tokens) and resolved user-authored overrides via vault + host env. Uninstalling a plugin cleans up its stored MCP server overrides.

### 4. Hooks CRUD, Curated Templates, Importer, Sandboxed Tester & CLI

- Implemented atomic `listHooks`, `addHook`, `updateHook`, `removeHook`, and `setHookEnabled` on `FilePermissionSettings` with a hard **Zero Auto-Trust** invariant: writes to `project` or `local` repository settings never call `trust()` automatically (`preserveTrust: false`), so new or re-enabled repo hooks always require explicit SHA-256 approval.
- Added 14 curated cross-platform hook templates (`CURATED_HOOK_TEMPLATES`) and 20-event sample input builders (`buildSampleHookInput`) in `@cosmew/tools`, plus `parseHooksSnippet` in `@cosmew/security`.
- Added `HookExecutor.testHook` supporting zero-execution `dry-run` validation (matcher, URL SSRF, `PATH` binary check) and isolated `live` testing (blocked in `plan` mode, fail-closed OS sandbox when `sandbox.enabled === true`, full secret redaction).
- Added `HooksManager`, `discoverHookImports` (user-home `~/.claude/settings.json` and `~/.codex/hooks.json` via `O_NOFOLLOW` bounded reads; workspace `.claude/settings.json` strictly opt-in and flagged untrusted), and `cosmew hooks` CLI (`list`, `templates`, `search`, `install`, `add`, `edit`, `enable`, `disable`, `remove`, `test`, `import`, `validate`).

### 5. Studio TUI Parity (`apps/tui`)

- Upgraded **Plugin Studio** to 5 tabs (`Installed`, `Browse`, `Install`, `Import`, `Marketplaces`) with curated entries available on open, always-visible clickable `SearchBox`, category/marketplace pills, GitHub search, `Doctor`, `Rollback`, and post-trust MCP handoff.
- Built **Hooks Studio** (`apps/tui/src/solid/features/hooks-manager/`) with 5 tabs (`Configured`, `Templates`, `Add`, `Import`, `Events`), Guided Form + Paste JSON, Dry-Run/Live Test subflow, and graceful `LegacyHooksDialog` fallback for backends without `hooksManager`.

## Security Invariants Preserved

- Repository settings and repository plugins remain untrusted data; zero auto-trust on repo writes or imports.
- Plugin executables (`hooks`, `mcpServers`, `lspServers`) remain paused until exact SHA-256 approval, including after `import`, `update`, and `rollback`.
- All network discovery endpoints enforce public HTTPS + DNS SSRF validation, bounded reads, and metadata-only handling (never executing remote catalog metadata).
- Plugin MCP servers never read ambient `process.env` without explicit user override.
- Live hook tests respect `plan` mode and fail-closed OS sandbox containment, with full output redaction.
