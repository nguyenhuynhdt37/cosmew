# ADR 0138 — Read-only settings inspection

Date 2026-11-30. Shared contract 1.78.

The root agent can call `inspect_settings` after workspace consent and when the selected model supports tools. The call takes a `section` of `mcp`, `model`, `appearance`, or `permissions`. ToolDispatcher validates and audits the call. `Tool(inspect_settings)` can ask or deny, with session approvals scoped by section. A changed policy can prevent a pending call from releasing its result.

The host constructs the tool result from selected settings fields. MCP inspection reports configured server names, transport, connection state, tool count and the executable basename for local servers. The model view reports the selected provider, model and reasoning effort. The appearance view reports the selected theme and color mode. The permissions view reports effective mode, sandbox controls and the number of additional directories. The host bounds and redacts labels. It omits raw configuration, URLs, command arguments, environment variables, headers, tokens, account identities and session history. MCP inspection uses saved configuration and observed runtime state. It does not start, authenticate with or contact an MCP server.

The existing file tool policy continues to protect the state directory. Ordinary external file reads still follow explicit Read rules and scoped approvals. Tool permission, Bash sandbox boundaries, user MCP configuration ownership and app management confirmations remain independent. Users manage servers through `/mcp` or `cosmew mcp`. `/mcp add` opens the existing setup form and requires the usual confirmation before saving. Attempts to read internal files now point to `inspect_settings` and `/mcp`.

The new `settings.read` permission capability uses the existing prompt envelope. The IPC protocol and SQLite storage schema are unchanged.
