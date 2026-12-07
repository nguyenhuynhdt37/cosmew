![Cosmew](https://cosmew.itup.io.vn/logo.svg)

# Cosmew

**Terminal coding agent with direct provider APIs, explicit permissions, OS sandboxing, MCP management, and subagents.**

[![npm version](https://img.shields.io/npm/v/cosmew?color=d77757&label=npm&style=flat-square)](https://www.npmjs.com/package/cosmew)
[![Website](https://img.shields.io/badge/web-cosmew.itup.io.vn-d77757?style=flat-square)](https://cosmew.itup.io.vn)
[![Runtime](https://img.shields.io/badge/runtime-Bun%201.4.4%20%7C%20TypeScript-111318?style=flat-square)](https://cosmew.itup.io.vn/docs/getting-started/)
[![Node](https://img.shields.io/badge/node-%3E%3D18.0.0-3c873a?style=flat-square)](https://www.npmjs.com/package/cosmew)

[Website](https://cosmew.itup.io.vn) | [Documentation](https://cosmew.itup.io.vn/docs/getting-started/) | [Tiếng Việt](https://cosmew.itup.io.vn/vi/) | [GitHub](https://github.com/nguyenhuynhdt37/cosmew) | [npm](https://www.npmjs.com/package/cosmew)

---

## ![Installation](https://cosmew.itup.io.vn/icons/download.svg) Installation

Install `cosmew` globally via your preferred package manager. The main `cosmew` package bundles a Node launcher (`node >= 18.0.0`) and resolves the matching prebuilt native binary package for your platform automatically.

```bash
# npm
npm install -g cosmew

# bun
bun add -g cosmew

# pnpm
pnpm add -g cosmew
```

Run from source for local development:

```bash
git clone https://github.com/nguyenhuynhdt37/cosmew.git
cd cosmew
bun install
bun run typecheck
```

See the full installation guide at [cosmew.itup.io.vn/docs/getting-started](https://cosmew.itup.io.vn/docs/getting-started/).

---

## ![Capabilities](https://cosmew.itup.io.vn/icons/layers.svg) Core Capabilities

| Capability | Description | Reference |
| :--- | :--- | :--- |
| **Direct Provider Loop** | Cosmew runs its own agent loop, streaming, compaction, and tool execution directly against provider APIs with zero external agent runtimes. | [Providers & Auth](https://cosmew.itup.io.vn/docs/providers-and-auth/) |
| **Unified Tool Pipeline** | Every file, shell, search, and MCP call flows through `ToolDispatcher`: `validate -> normalize -> policy -> approval -> revalidate -> audit -> execute -> redact`. | [Agent Events Contract](docs/contracts/agent-events.md) |
| **Explicit Permission Modes** | Built around `default`, `acceptEdits`, `plan`, and `bypassPermissions` (`--dangerously-skip-permissions`) with `deny > ask > allow > mode` precedence. | [Permissions ADR](docs/adr/0061-claude-code-permissions-and-sandbox.md) |
| **OS Sandbox Isolation** | Optional macOS Seatbelt and Linux bubblewrap enforcement with workspace write scoping and loopback HTTP/CONNECT domain filtering. | [Permissions & Sandbox](https://cosmew.itup.io.vn/docs/permissions-and-sandbox/) |
| **MCP Manager** | User-scoped `~/.cosmew/mcp.json` management for stdio and HTTP servers, OAuth flows, vault bearer credentials, `tool_search`, and `mcp_resource`. | [MCP Manager](docs/delivery/mcp-manager.md) |
| **Subagents & Non-Interactive CLI** | Delegate scoped work via subagents in interactive TUI sessions or run headless tasks with `cosmew exec`. | [CLI & Automation](https://cosmew.itup.io.vn/docs/cli-and-automation/) |

---

## ![CLI Usage](https://cosmew.itup.io.vn/icons/terminal.svg) CLI & Interactive Commands

### Primary CLI Entrypoints

```bash
# Launch the interactive terminal UI (Fullscreen workspace or native-scrollback Inline mode)
cosmew
cosmew --inline
cosmew --fullscreen

# Run non-interactively (headless mode)
cosmew exec "Summarize workspace changes and run tests"

# Headless mode with explicit permission mode and tool filters
cosmew exec --permission-mode acceptEdits --allowedTools "Read,Edit,Bash(bun test:*)" "Fix failing unit tests"

# Manage user MCP servers
cosmew mcp
```

### Interactive Shortcuts & Slash Commands

| Control | Purpose |
| :--- | :--- |
| `Shift+Tab` | Cycle active permission mode (`default -> acceptEdits -> plan`) |
| `Alt+V` / `/view` | Switch between Fullscreen workspace and Inline native scrollback mode (`/inline`, `/fullscreen`) |
| `/permissions` | Inspect and adjust active permission rules and mode |
| `/sandbox` | Configure and enable OS sandbox enforcement for the session |
| `/mcp` | Inspect connected MCP servers, run reconnect/doctor, or manage OAuth state |

See [CLI & Automation](https://cosmew.itup.io.vn/docs/cli-and-automation/) and [Commands & Shortcuts](https://cosmew.itup.io.vn/docs/commands-and-shortcuts/) for additional usage details.

---

## ![Providers and Auth](https://cosmew.itup.io.vn/icons/key-round.svg) Providers & Authentication

Cosmew connects directly to model provider APIs and keeps credentials strictly out of repository files:

- **Direct Provider APIs**: All model turns and tool calls run inside Cosmew's own runtime rather than delegating to third-party agent CLIs.
- **ChatGPT OAuth Login**: Supports API authentication via OAuth stored securely on the host.
- **Custom Model Providers**: Declare custom endpoints in user-level `~/.cosmew/config.toml` under `[model_providers.<id>]` without storing plaintext tokens inside workspaces.

More details:

- [Providers & Auth Matrix](docs/compatibility/providers-auth-matrix.md)
- [Subscription Auth Notes](docs/delivery/subscription-auth.md)
- [Providers & Auth Subsystem](docs/subsystems/providers-and-auth.md)
- [Web Guide](https://cosmew.itup.io.vn/docs/providers-and-auth/)

---

## ![MCP and Extensions](https://cosmew.itup.io.vn/icons/blocks.svg) MCP & Extensions

Cosmew manages Model Context Protocol servers exclusively from user configuration:

- **User-Only Config**: Reads stdio and HTTP MCP server definitions only from `~/.cosmew/mcp.json`; repository MCP definitions are never auto-started.
- **Lifecycle & Auth**: Add, edit, remove, enable/disable, reconnect/doctor, OAuth login/logout/refresh, and vault-backed bearer authentication.
- **Large Catalog Loading**: Automatically switches large tool catalogs to lazy discovery via `tool_search` and reads server resources via `mcp_resource`, both enforced by `ToolDispatcher` and blocked in read-only `plan` mode.

More details:

- [MCP Manager Delivery Spec](docs/delivery/mcp-manager.md)
- [MCP & Subagents Docs](https://cosmew.itup.io.vn/docs/mcp-and-subagents/)

---

## ![Security and Sandbox](https://cosmew.itup.io.vn/icons/shield-check.svg) Permissions, Trust & OS Sandbox

### Settings Precedence & Untrusted Repos

Settings are layered in strict precedence (`local > project > user`):

1. `~/.cosmew/settings.json` (user)
2. `.cosmew/settings.json` (shared project)
3. `.cosmew/settings.local.json` (local project)

Repository settings files are treated as untrusted data by default. Project and local files can tighten rules (`deny`, `ask`, `plan` mode, enabling sandbox), while any rule or setting that widens access (`allow`, `acceptEdits`, `bypassPermissions`, `excludedCommands`, `allowedDomains`, `additionalDirectories`, disabling sandbox) is ignored until explicitly approved against the exact SHA-256 file hash.

### Rule Evaluation & Approval Grants

- **Rule Order**: `deny > ask > allow > mode` (`plan` blocks file edits, shell commands, network, and MCP execution before `allow` rules).
- **Prompt Responses**: Prompts offer `once`, `session`, or `always` (persisting to `.cosmew/settings.local.json`; unsandboxed `dangerouslyDisableSandbox` overrides never allow `always`).
- **Session Grants**: Scoped strictly to capability, target, command, working directory, and sandbox state, and revoked immediately if the mode switches or rules tighten.

### OS Sandbox Enforcement

When `sandbox.enabled` is turned on (via `/sandbox` or trusted settings; disabled by default):

- **Filesystem**: Write access is restricted to the working directory, trusted `additionalDirectories`, and the session temporary directory. `.git`, `.cosmew`, and Cosmew state remain protected.
- **Network**: Processes have no direct internet access; outbound connections route through Cosmew's loopback HTTP/CONNECT proxy, enforcing `sandbox.network.allowedDomains` and blocking private IP resolution while keeping `localhost` direct.
- **Fail-Closed**: If sandbox initialization fails (`SANDBOX_FAILED` / `SANDBOX_UNAVAILABLE`), commands fail rather than silently falling back to unsandboxed execution.

More details:

- [Permissions & Sandbox ADR](docs/adr/0061-claude-code-permissions-and-sandbox.md)
- [Web Security Guide](https://cosmew.itup.io.vn/docs/permissions-and-sandbox/)

---

## ![Architecture](https://cosmew.itup.io.vn/icons/cpu.svg) Workspace Architecture

Cosmew separates orchestration from host privileges across clear module boundaries:

| Layer | Responsibility |
| :--- | :--- |
| **Apps (`@cosmew/cli`, `@cosmew/tui`, `apps/web`)** | CLI entrypoints, interactive terminal UI, and static web documentation portal |
| **Core** | Turn loop, context compaction, subagent coordination, and typed port interfaces |
| **Security** | Rule evaluation, trust verification, `ToolDispatcher` policy pipeline, secrets vault, and OS sandbox |
| **Workspace** | Controlled filesystem operations, path normalization, working directory enforcement, and LSP boundaries |
| **Persistence & Adapters** | Durable session/audit writes and provider protocol translation |

More details:

- [Cosmew CLI & Repository ADR](docs/adr/0103-cosmew-only-cli-and-repository.md)
- [Architecture Dependency Rules](docs/architecture/dependency-rules.md)
- [Agent Events Contract](docs/contracts/agent-events.md)

---

## ![Development](https://cosmew.itup.io.vn/icons/wrench.svg) Development & Verification

Run repository verification checks locally with Bun:

```bash
# TypeScript static typecheck
bun run typecheck

# Formatting and diff checks
bun run lint

# Full test suites
bun run test

# Separate app and integration/PTY suites
bun test apps
bun test tests

# Build static documentation website
bun run web:build
```

See [Test Strategy](docs/delivery/test-strategy.md) for suite coverage and host verification notes.

---

## ![Documentation](https://cosmew.itup.io.vn/icons/book-open.svg) Documentation Index

| Resource | Location |
| :--- | :--- |
| **Repository Documentation Index** | [`docs/README.md`](docs/README.md) |
| **Architecture Decision Records** | [`docs/adr/`](docs/adr/) |
| **Getting Started (Web - EN)** | [cosmew.itup.io.vn/docs/getting-started/](https://cosmew.itup.io.vn/docs/getting-started/) |
| **Getting Started (Web - VI)** | [cosmew.itup.io.vn/vi/docs/getting-started/](https://cosmew.itup.io.vn/vi/docs/getting-started/) |
| **Permissions & Sandbox (Web)** | [cosmew.itup.io.vn/docs/permissions-and-sandbox/](https://cosmew.itup.io.vn/docs/permissions-and-sandbox/) |
| **Providers & Auth (Web)** | [cosmew.itup.io.vn/docs/providers-and-auth/](https://cosmew.itup.io.vn/docs/providers-and-auth/) |
