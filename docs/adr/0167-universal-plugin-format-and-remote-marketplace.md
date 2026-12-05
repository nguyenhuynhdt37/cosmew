# ADR 0167: Universal Multi-Harness Plugin Format & Native Internet Marketplace Loading

- **Status:** Accepted
- **Date:** 2026-12-05
- **Contract version:** `1.108` (additive over `1.107`)
- **Related:** [ADR 0120](0120-executable-hooks-and-prompt-caching.md), [ADR 0125](0125-plugin-host-and-in-session-automation.md), [ADR 0165](0165-complete-hook-handlers-and-events.md), [AGENTS.md](../../AGENTS.md)

## Context

Ecosystem plugin packages and hook configurations have converged across **Claude Code**, **OpenAI Codex CLI**, and **DeepSeek Harness (`dsh`)**, yet Cosmew previously:
1. Recognized only `plugin.json`, `.cosmew-plugin/plugin.json`, and `.claude-plugin/plugin.json` manifests (omitting Codex `.codex-plugin/plugin.json`, `plugin.toml`, `.codex/mcp.json`, and `${CODEX_PLUGIN_ROOT}` / `${CODEX_PLUGIN_DATA}` variables).
2. Supported only local filesystem `cosmew plugin install <path>`, without native installation from GitHub shorthands (`owner/repo`, `github:owner/repo/subpath#ref`), HTTPS Git URLs, `plugin@marketplace`, marketplace catalogs (`.claude-plugin/marketplace.json`, `.agents/plugins/marketplace.json`), or provenance-tracked `update`.
3. Required exact/wildcard hook matchers (`Bash|Edit`, `*`), while external hook files commonly use anchored regex notation (`"^Bash$"`, `"^(Bash|Edit)$"`, `"^mcp__github__.*"`), `dsh` event aliases (`PreToolExecution`, `PostToolExecution`, `PostToolExecutionFailure`, `SessionStop`), shorthand `{matcher, command}` entries, or standalone `hooks.json` files.

## Decision

### 1. Native Multi-Harness Plugin Formats (`@cosmew/workspace`, `@cosmew/tools`)
- **`parsePluginDirectory`** supports JSON manifests (`plugin.json`, `.cosmew-plugin/plugin.json`, `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json`) and TOML manifests (`.codex-plugin/plugin.toml`, `plugin.toml` via built-in `Bun.TOML.parse`, zero new dependencies), including Codex `[plugin]` table unwrapping, `mcp_servers`, `.codex-plugin/hooks.json`, and `.codex/mcp.json`.
- **Variable & Env Compatibility:** `${CODEX_PLUGIN_ROOT}` expands alongside `${CLAUDE_PLUGIN_ROOT}` / `${COSMEW_PLUGIN_ROOT}` / `${PLUGIN_ROOT}`; runtime hook environments set `CODEX_PLUGIN_ROOT`, `CODEX_PLUGIN_DATA`, and `CODEX_PROJECT_DIR` alongside `CLAUDE_*` and `COSMEW_*`, with `${CODEX_PLUGIN_DATA}` expanded in command/HTTP/MCP inputs.
- **Deliberate Exclusion (OpenCode JS/TS Plugins):** In-process TypeScript/JavaScript plugins executing directly inside the agent host process remain intentionally excluded because they violate Cosmew's process/vault/sandbox isolation invariants ([AGENTS.md](../../AGENTS.md)).

### 2. Multi-Harness Hooks, Anchored Matchers & Standalone `hooks.json` (`@cosmew/contracts`, `@cosmew/security`, `apps/cli`)
- **`normalizeHookEventName` & `normalizeHookMatcherEntry`** map `dsh` aliases (`PreToolExecution` -> `PreToolUse`, `PostToolExecution` -> `PostToolUse`, `PostToolExecutionFailure` -> `PostToolUseFailure`, `SessionStop` -> `SessionEnd`) and normalize shorthand `{matcher, command}` objects.
- **Linear-Time `O(n)` Anchor Matcher:** `matchesHookMatcher` and `matchesHookEventMatcher` evaluate single-level `^(A|B)$` alternations, `^` / `$` anchors, and `.*` wildcards via deterministic linear character matching — never constructing dynamic `RegExp` from untrusted inputs (zero ReDoS risk).
- **Standalone `hooks.json`:** `FilePermissionSettings` loads optional `<stateDirectory>/hooks.json` (user, trusted) and `<project>/.cosmew/hooks.json` (repository — strictly gated in `pendingTrust` behind explicit SHA-256 approval via `trustedProjectSettings`, counted in `untrustedHooksCount`, and tracked for `ConfigChange`).

### 3. Native Marketplace Catalogs & Hardened Remote Git Fetching (`@cosmew/workspace`, `apps/cli`, TUI)
- **`parseMarketplaceDirectory`** reads Claude Code (`.claude-plugin/marketplace.json`), OpenAI Codex (`.agents/plugins/marketplace.json`), and Cosmew (`.cosmew-plugin/marketplace.json`) catalogs supporting `relative path` (`metadata.pluginRoot` + `./plugins/...`), `local`, `git-subdir`, `url`/`git`, and `github` entries while rejecting path traversal (`..`).
- **Hardened Git Cloner (`cloneGitRepositoryHardened`):**
  - Strictly enforces public `https://` URLs with no embedded credentials, blocking `http://`, `ssh://`, `git://`, `file://`, loopback, RFC 1918 private ranges, and cloud metadata IPs (`169.254.169.254`), plus strict Git ref validation against `-flag` injection (`allowLocalGitPaths` is a test-only seam).
  - Spawns `git` with cleared `GIT_*` environment variables, `GIT_TERMINAL_PROMPT=0`, `--literal-pathspecs`, `-c core.fsmonitor=false`, `-c core.hooksPath=/dev/null`, `-c core.symlinks=false`, `-c filter.lfs.smudge=`, `-c filter.lfs.process=`, `-c filter.lfs.required=false`, `-c protocol.allow=never`, `-c protocol.https.allow=always`, `--depth 1`, `--single-branch`, and `--no-recurse-submodules`.
  - Records HEAD commit SHA, deletes `.git/` immediately before package/marketplace inspection, and scans extracted files with `copyPluginDirectorySafe` (no symlinks, `<= 256` files, `<= 4 MiB`).
- **CLI, SDK & TUI Management:** `cosmew plugin` (`install`/`add`, `update`, `marketplace list|add|remove|refresh`), `/plugin`, IPC `managePlugin`, and `PluginsDialog` (`u` update + marketplaces view) share provenance records stored in `plugins.json` and `<stateDirectory>/marketplaces/<name>.json`. Updating any plugin whose SHA-256 changes automatically transitions its trust state to `'trust-changed'`, pausing all `hooks` and `mcpServers` until the user approves the new SHA-256 hash.

- **Mở rộng quy mô Marketplace, ghim `sha`, sự kiện thứ 20 `PostToolBatch` & TUI Management:**
  - Nâng giới hạn `parseMarketplaceDirectory` lên `MAX_MARKETPLACE_MANIFEST_BYTES = 4 MiB` và `MAX_MARKETPLACE_PLUGINS = 2048` (`plugins.json` tối đa `8 MiB`) để nạp trọn vẹn các danh mục lớn như `anthropics/claude-plugins-official` (`316+` plugins) mà không cắt ngưỡng ở `256`.
  - `git-subdir` và `git-url` marketplace entries hỗ trợ ghim commit `sha` (40-hex): `cloneGitRepositoryHardened` chạy `git fetch --depth 1 --no-tags origin <sha>` và `checkout --detach --force <sha>` với toàn bộ cờ git làm cứng trước khi xoá `.git/`.
  - Bổ sung sự kiện vòng đời thứ 20 `PostToolBatch` (alias `PostToolExecutionBatch`, unblockable) bắn ngay sau khi một batch tool calls kết thúc kèm `tool_batch: {count, tool_names, failed_count}` và tiêm `PostToolBatch hook context`.
  - `HooksSnapshot` bổ sung `installedCounts`, `untrustedRepoCount`, `untrustedPluginCount`, `diagnostics`, và `HOOK_EVENT_DESCRIPTIONS` cho cả 20 sự kiện.
  - Trên TUI, `PluginsDialog` tích hợp trực tiếp **Browse marketplaces**, **Manage marketplaces** (`m`), thêm nhanh `anthropics/claude-plugins-official`, tìm kiếm catalog (`/`), cài đặt qua `Enter` và tự mở menu `Trust plugin (SHA-256)` kèm danh sách grants; `HooksDialog` mặc định hiển thị bảng 20 lifecycle events (`Installed` / `Active` / mô tả), chế độ chuyển `v`, cảnh báo `⚠` diagnostics và phím `b` mở nhanh tab `Plugins`.

## Consequences
- Users can drop in Claude Code, Codex CLI, and `dsh` plugins/marketplaces directly from GitHub or HTTPS Git repositories without format conversion.
- Every security boundary of ADR 0061, ADR 0125, and `AGENTS.md` (untrusted repo SHA-256 gate, zero Git hook execution during clone, SSRF blocking, and automatic trust revocation on updates) remains intact.
