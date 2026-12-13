# ADR 0086 — Resumable first-run onboarding

Accepted 2026-11-21. Amends ADR 0014 and ADR 0075.

[ADR 0197](0197-tui-display-language.md) adds a display-language picker before the theme step for new users.

Cosmew's first interactive launch asks the user to select a theme, offers the shared Connect flow with
`Skip for now`, and shows security notes. Enter acknowledges the notes. The existing folder consent
dialog follows for an untrusted workspace. The user can open the TUI without an account. Help, non-TTY
output and `fyn exec` omit onboarding.

The user settings file records each completed step in `onboardingCompleted` (`theme`, `auth`, `security`)
through the existing atomic file writer. A restarted run uses the first outstanding step. Existing
users with an account and a saved theme begin at the security notes. An account already present
satisfies the authentication step. Unreadable or read-only settings allow session-only progress. A
corrupt file starts with defaults and retains its original contents in the existing backup on a
successful write. Folder consent continues to be persisted separately by workspace.

Evidence inspected 2026-11-21 from the installed Claude Code `~/.local/share/claude/versions/2.1.330`
using Python byte regexes. Byte offsets 337653811–337654520 show conditional `preflight`, unconditional
`theme`, conditional `api-key` and `oauth` (including `allowContinueWithoutLogin`), unconditional
`security`, and conditional `terminal-setup`. Offsets 337613408 and 337652728–337653430 show
“Let's get started.”, “To change this later, run /theme”, “Security notes:”, “Claude can make mistakes.”,
and “Due to prompt injection risks, only use it with code you trust”. Cosmew adapts the safety wording
and uses its Connect feature instead of Claude's provider-specific steps. `/terminal-setup` still
reports “Not implemented”. Upstream offers Esc to “continue without logging in” (offset 330434288).
Cosmew uses an explicit “Skip for now” row as requested.

## First interactive message

Amended 2026-11-30. After folder consent, Enter uses the locally selected account and model
to start the real TUI turn. The former first-send generation probe has been removed.
When an account or selection is missing, the TUI opens `/login` or `/model` and keeps the
draft and attachments. Provider authentication, model and billing failures from the real
turn appear in the transcript with recovery guidance. Billing can include a redacted provider
hint. The submitted text remains available in prompt history. Esc cancels the actual turn.

OpenCode source inspected on 2026-11-30 at revision `9268e29823012e527d1b5ed98e3201cbedaafb4c`.
The integration dialog syncs provider and model metadata after connecting. The composer checks
local model availability, admits the user's prompt to the session, and the runner handles provider
errors from that prompt's stream. [Integration dialog](https://github.com/anomalyco/opencode/blob/9268e29823012e527d1b5ed98e3201cbedaafb4c/packages/tui/src/component/dialog-integration.tsx) · [Composer](https://github.com/anomalyco/opencode/blob/9268e29823012e527d1b5ed98e3201cbedaafb4c/packages/tui/src/component/prompt/index.tsx) · [Runner step](https://github.com/anomalyco/opencode/blob/9268e29823012e527d1b5ed98e3201cbedaafb4c/packages/core/src/session/runner/step.ts)

`cosmew exec` reuses a recent account and selection verification or verifies before starting its turn.
Provider billing is non-retryable. Headless verification emits `PROVIDER_BILLING` in the existing failure format and exits with
status 3. `cosmew model doctor --generate` reports the same billing code and optional safe hint.
[ADR 0163](0163-exec-cached-account-verification.md)
