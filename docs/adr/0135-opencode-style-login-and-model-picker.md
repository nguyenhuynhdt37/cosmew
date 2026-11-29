# ADR 0135 — OpenCode-style `/login`, unified `/model`, custom provider wizard, and `/switch` removal

Accepted 2026-11-30.

## Context

Cosmew's TUI previously split provider sign-in, account switching, and model selection across `/login` (`/connect`), `/switch` (`/account`), and a single-account `/model` dialog. In addition:

1. Pasting an API key into `TextEntry` silently failed under bracketed paste because OpenTUI delivers bracketed paste through `usePaste` rather than `useKeyboard`, and `TextEntry` ignored `Cmd+V`/`Ctrl+V`/`Ctrl+Shift+V` shortcuts and did not strip surrounding whitespace/newlines or reveal the last 4 characters when masked.
2. `/model` listed only the active account's cached models, requiring users to switch accounts via `/switch` or `Tab` before picking a model, and did not surface recent models or not-connected providers.
3. Custom OpenAI/Anthropic-compatible providers in `/login` lacked an OpenCode-style step-by-step form with non-billable `GET {base}/models` fetching, manual model entry, and edit/remove management directly from `/login`.

### Upstream reference

- **OpenCode** (MIT): https://github.com/sst/opencode
- **Revision:** `45b0c952cf3b8baf857b250f5a620f247b5ac05c`
- **Accessed:** 2026-11-30
- **Files inspected read-only:** `packages/tui/src/component/dialog-integration.tsx`, `packages/tui/src/component/dialog-model.tsx`, `packages/tui/src/ui/dialog-select.tsx`, `packages/tui/src/ui/dialog-prompt.tsx`.
- **Evidence limits:** Reference UX patterns only; no upstream files were copied. Live provider authentication and OS clipboard binaries on Linux/Windows remain `Needs verification`.

## Decision

1. **Public contract bump (`1.74` → `1.75`):**
   - Add optional `recentModels: z.array(selectionSchema).max(20).optional()` to `settingsSchema` in `@cosmew/contracts`. SQLite schema (`13`) and `REMOTE_IPC_PROTOCOL_VERSION` (`2`) remain unchanged.
   - Expose `recentModels()`, `updateProvider(previousId, provider)`, `removeCustomProvider(id)`, and `fetchCustomModels(input, signal)` on `CosmewClient` and wire them across `RemoteCosmewClient`, `CosmewIpcHost`, and `COSMEW_CLIENT_SURFACE`.
   - Add `activate: false` to account connection for saving credentials independently of selection. Add `freshContext` to model selection so a failed selection preserves the existing conversation view.
   - Remove the `/switch` command (and `/account` alias) from `SLASH_COMMANDS`, TUI command router, shell dialog routes, and CLI chat REPL. Keep `/model` (`/models`) and `/login` (`/connect`).

2. **`/login` (`/connect` alias) UX and paste/masking security:**
   - Searchable provider list ordered with popular providers first, connected providers marked `✓`, and custom providers plus `"Custom provider (OpenAI-compatible)"` listed beneath.
   - Selecting a provider opens all supported auth methods directly (API key, OAuth/subscription where supported, environment-variable reference, no-auth where configured) plus Edit/Remove for custom providers and account management when connected.
   - `TextEntry` supports bracketed paste (`usePaste`), single-chunk multi-character input, and `Cmd+V`/`Ctrl+V`/`Ctrl+Shift+V` clipboard text reads (fixed absolute OS binaries without a shell, bounded timeout and size). Surrounding whitespace/newlines are stripped on paste/submit for secrets; masked API key display shows at most the last 4 characters when length exceeds 4 and hides all characters for shorter drafts, never exposing the full key in rendered frames.
   - Enter saves API keys only to the OS keyring via `connectAccount` (no plaintext fallback; failed or cancelled sign-in removes any stored credential). Esc steps back one step (aborting active checks/OAuth challenges). Verification results are shown inline using existing non-billable checks only (never triggering billable generation during login).

3. **Unified `/model` dialog and `/switch` removal:**
   - Single searchable dialog listing models grouped as: **Recent** (top), **Connected providers / accounts**, and **Not-connected providers** (dimmed).
   - Selecting a connected provider's model switches account + model; switching to a different account when an active session has messages keeps ADR 0009 fresh-context rules and presents an explicit confirmation (Start fresh conversation / Continue current conversation / Cancel).
   - Selecting a model from a not-connected provider opens `/login` for that provider and, once authenticated, returns and selects that model.
   - Effort/variant controls remain available directly on the selected row (`←`/`→`, `Ctrl+E` sub-picker) and via `/effort`.

4. **Custom provider persistence and security:**
   - Form steps: display name, slug ID, base URL (`https://` required; `http://` allowed only for loopback hosts `localhost`, `127.0.0.1`, `[::1]`; no embedded credentials, query, fragment, or `file://`), protocol (`chat` / `responses` / `anthropic`), auth (API key in OS keyring with paste, env var name, or none), and models (non-billable `GET {base}/models` with a 15-second deadline, a 4 MiB response bound and `redirect: 'error'`, or manual comma-separated model IDs).
   - Persists only to user-level `~/.cosmew/config.toml` as `[model_providers.<id>]` via `HostConfigStore` (`appendProvider`/`replaceProvider`/`removeProvider` preserving comments and other tables, atomic write + `0600`, never reading from workspace, never writing tokens or secrets to disk). Custom providers appear immediately in `/model` and can be edited or removed from `/login`. Reusing a stored credential for discovery requires the exact configured base URL. Changing the base URL requires signing out saved accounts and removing credential-bearing headers or token commands from the editable entry.

## Consequences

- Users sign in, manage custom gateways, and switch accounts/models through two unified dialogs (`/login` and `/model`).
- Security invariants (ADR 0004, ADR 0009, ADR 0046, ADR 0061, ADR 0112) remain intact: secrets live exclusively in the OS keyring or env references, all errors/frames are redacted, and workspace config files never define providers.
- Existing tests pinning `CONTRACT_VERSION` or `/switch` migrate to `1.75` and `/model`.

[Model provider contract](../contracts/model-provider.md) · [ADR 0009](0009-command-telemetry-and-account-continuation.md) · [ADR 0046](0046-host-provider-config.md) · [ADR 0112](0112-in-place-session-model-switching.md)
