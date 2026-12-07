# ADR 0181: GUI-Level Native Terminal UX — First-Class Inline and Fullscreen Modes

- **Date**: 2026-12-08
- **Status**: Accepted
- **Scope**: `@cosmew/sdk`, `apps/cli`, `apps/tui`, PTY E2E tests
- **Contract impact**: Additive optional user preference (`displayMode: 'fullscreen' | 'inline'`, default `'fullscreen'`) and `/view` slash command (`/inline`, `/fullscreen` aliases); no breaking wire/event contract changes (`CONTRACT_VERSION` unchanged).

## Context & Upstream UX Research

Modern AI coding assistants span graphical desktop/web applications and terminal clients. To bring GUI-level clarity, discoverability, workflow quality, and beginner-first usability to Cosmew without imitating web widgets, we studied official documentation and public UX patterns of Claude Code and OpenAI Codex (accessed 2026-12-07):

- **Claude Code CLI & Desktop/Web**: https://docs.anthropic.com/en/docs/claude-code/interactive-mode, https://docs.anthropic.com/en/docs/claude-code/overview, https://docs.anthropic.com/en/docs/claude-code/settings
- **OpenAI Codex CLI & App**: https://developers.openai.com/codex/cli, https://github.com/openai/codex

Key interaction principles extracted (adapted to terminal-native text-first ergonomics rather than graphical widgets):

1. **First-class linear scrollback alongside interactive workspace**: Terminal users expect native scrollback, selection, and copy (`Cmd+C` / `Ctrl+Shift+C`) in Inline mode without giving up Studios, diff review, session switching, or permission clarity.
2. **Immediate orientation**: New users must immediately see where to type, what Cosmew is ready to do, how to invoke commands (`/`), files (`@`), palette (`Ctrl+K`), permissions (`Shift+Tab`), and display mode (`/view`, `Alt+V`).
3. **Truthful live progress & post-turn diff accountability**: During a turn, communicate concrete active tool operations (`Reading …`, `Editing …`, `Running …`, parallel `(+N more)`) rather than generic placeholders; after file edits settle, present a scannable `Δ Changed N files (+A -D)` summary with discoverable `/diff` and `/undo` actions.
4. **Clean Fullscreen workspace context without dashboard clutter**: Show a single-row, low-overhead context header (`Cosmew · folder · session · Δ files · tasks · Fullscreen`) once conversation begins on tall terminals (`rows >= 18`), disappearing on narrow/short terminals (`rows < 18`) and during Welcome/Overlays.
5. **Text-first native visual language**: Replace web-style rounded card enclosures and panel fills on the home surface with hairline horizontal rules (`─`), aligned columns, semantic text roles, and high-contrast readability under `NO_COLOR=1`.

## Architectural Decisions

### 1. Single Shared Codebase & `DisplayModeProvider`

Both modes share the exact same Solid + OpenTUI shell (`SolidApp`, `SolidShell`), SDK state, `ToolDispatcher` security pipeline, commands, keymap, and Studio components.

- **Preference & Launch precedence**: CLI flags (`--inline`, `--fullscreen`, `--view <inline|fullscreen>`) > environment (`COSMEW_DISPLAY_MODE`) > persisted `~/.cosmew/settings.json` (`displayMode`) > default (`'fullscreen'`). Conflicting or invalid values exit `64` (`INVALID_INPUT`).
- **Runtime switching**: `/view [inline|fullscreen|toggle|status]`, aliases `/inline` and `/fullscreen`, `/config` → `General` → `Display mode`, global keybinding `Alt+V` (`Opt+V` on macOS, `app:toggleDisplayMode`), and clickable footer/header chips switch live without restarting the session and persist to `~/.cosmew/settings.json`.

### 2. First-Class Inline Mode via OpenTUI `split-footer` + Native Scrollback

Built on `@opentui/core@0.9.9` (`screenMode: 'split-footer'`, `externalOutputMode: 'capture-stdout'`, `useMouse: false`) and `@opentui/solid@0.9.9` (`writeSolidToScrollback`):

- **Zero alternate screen & zero mouse hijacking**: Starting or chatting in Inline mode never emits `\x1b[?1049h` (alternate screen) or `\x1b[?1000h` (mouse capture). Native terminal scrollback, drag-to-select, and clipboard copy work natively at all times.
- **Exact-once scrollback commits (`useInlineScrollback`)**: The native-terminal `WelcomeHero` and each settled `TranscriptItem` (`!streaming && !commandPending`) commit once into native scrollback via `writeSolidToScrollback`. Only active streaming turns stay inside the live `split-footer`, collapsing the live region back to the compact composer (~6–7 rows) when idle.
- **Deterministic dynamic footer sizing (`computeInlineFooterHeight`)**: Adjusts `renderer.footerHeight` smoothly within `[5, terminalRows - 1]` for idle, multiline drafting, autocomplete, live streaming tails, plans, shortcuts, search, and in-context permission/question/theme prompts without vertical thrashing.
- **Temporary fullscreen round-trips (`temporaryFullscreen`)**: Opening any Full-Screen Studio (`/model`, `/resume`, `/diff`, `/config`, `/help`, `/mcp`, `/plugins`, `/skills`, `/permissions`, `/sandbox`, `Ctrl+K`) or the detailed transcript viewer (`Ctrl+O`) transitions `externalOutputMode = 'passthrough'` → `screenMode = 'alternate-screen'` (with mouse enabled inside the Studio), and returns via `screenMode = 'split-footer'` → `externalOutputMode = 'capture-stdout'` (`useMouse = false`) on `Esc`, preserving `parkedSplitScrollback`.
- **`FrameOutput` surface bypass (`setBypass` + `invalidate`)**: Bypasses alt-screen VT scroll-region compaction while `surfaceMode === 'split-footer'` and cleanly resets the shadow screen (without permanently flagging `unsupported`) when switching back to `alternate-screen`.

### 3. Fullscreen Workspace Enhancements & Zero Hot-Path Overhead

- **`FullscreenContextHeader`**: Single-row, 2-Yoga-node strip with precomputed click hit ranges (`sessions`, `diff`, `tasks`, `view`) and structural memo equality (`headerLayoutEquals`) so 50ms streaming status ticks trigger **0** extra repaints (`P6` verified: `103` loops for `101` emitted frames).
- **Truthful live progress (`describeActiveProgress`)**: Derives spinner verbs directly from pending `ToolCall`s (single or parallel `(+N more)`) and real provider phases (`Responding`, `Thinking`, `Running tools`, `Working`).
- **Turn file-change summary (`summarizeTurnFileChanges`, `formatTurnFileChanges`)**: Aggregates deduplicated committed edits (`status === 'ok' || code === 'PARTIAL_APPLY'`), excluding streaming, read-only, or denied operations, rendered as `Δ Changed N files (+A -D): ... · /diff to review · /undo to revert`.
- **Beginner-first polish**: Quick `s` skip (Auto) on onboarding theme selection (preserving `Esc` backward/exit semantics), concise keybindings hint in `SecurityNotes`, clearer composer placeholder (`Ask anything, or type / for commands, @ for files`) and `queue/steer` busy cue, and accented actionable recovery lines on turn errors.

## Feature Parity Matrix & Terminal Constraints

| Workflow | Inline Mode | Fullscreen Mode | Notes / Terminal Constraint |
| --- | --- | --- | --- |
| Start & onboarding (`WelcomeHero`, `StartupGate`) | Native scrollback + live `split-footer` | Alternate screen | Identical text-first native visual language |
| Streaming turns, live progress & file-change summary | Live tail in `split-footer`, settled turns committed to native scrollback | Virtualized sticky `<scrollbox>` | Both preserve zero-frame idle and responsive typing |
| Scrolling & text selection / copy | Native terminal scrollback & drag-to-copy always active (`useMouse: false`) | Mouse wheel / PgUp / PgDn + `Ctrl+Q` native selection toggle | Genuine terminal trade-off: Inline keeps mouse free for terminal scrollback |
| In-context permissions, questions, plan approval, `/theme` | Dynamic expanded `split-footer` (no alt-screen) | In-context overlay over transcript | Preserves full security confirmation & highlight-only `OptionList` |
| Diff inspection (`/diff`) | Full-Screen `DiffDialog` Studio (temporary alt-screen) | Side panel (`>= 110` cols) or `DiffDialog` (`< 110` cols) | Side-by-side split pane requires full-screen viewport ownership |
| Full-Screen Studios (`/model`, `/resume`, `/config`, `/mcp`, `/plugins`, `/skills`, `/permissions`, `/help`, `Ctrl+K`) | Temporary alt-screen with `parkedSplitScrollback` restore on `Esc` | Native alt-screen | Full feature parity across all Studios |
| Detailed transcript (`Ctrl+O`) | Temporary alt-screen, returns to `split-footer` on `Esc` | Native alt-screen | Full parity |
| Mode switching (`/view`, `/inline`, `/fullscreen`, `Alt+V`, `/config`) | Live switch + persisted | Live switch + persisted | Switching Fullscreen → Inline replays conversation into scrollback |

## Security Invariants Preserved

- All tool executions continue through `ToolDispatcher` without bypass.
- Repository settings/plugins/hooks SHA-256 trust gating remains untouched; no repository file can self-approve or weaken defaults.
- Permission, trust, and destructive dialogs keep safe defaults (`No`) and highlight-only navigation (`OptionList`).
- `CredentialVault` and `Redactor` boundaries remain unchanged; control sequences in tool arguments are sanitized before display in live progress verbs.

## Host Benchmark Evidence (macOS arm64, PTY `120×40`, 1,246 Markdown deltas)

Measured on the host after `bun run build:tui` using the same synthetic provider scenario (`bun .superpowers/profile/bench.ts cosmew` for Fullscreen; identical 120×40 PTY harness with `--inline` for Inline):

| Metric | Baseline Fullscreen (2 samples) | New Fullscreen (2 samples) | New Inline `--inline` (2 samples) |
| --- | --- | --- | --- |
| Alt-screen / Mouse capture | Yes / Yes | Yes / Yes | **No (`false`) / No (`false`)** |
| Typing latency median (during stream) | `5 ms` (`[0..14]`) | **`5 ms`** (`[0..31]`, `[0..22]`) | **`5 ms`** (`[0..29]`) |
| `stream rest` `mainCpuPct` | `4.0%–4.5%` | **`3.7%–3.9%`** (-9%) | **`3.4%–3.6%`** (-17%) |
| `stream rest` `treeCpuPct` | `6.8%–7.4%` | **`6.1%–6.3%`** (-12%) | **`5.9%–6.0%`** (-16%) |
| `stream rest` frames / bytes | `308–322` / `172.6–173.2 KB` | **`313–315` / `172.1–172.9 KB`** | `318` / `847.6–853.6 KB` (`FrameOutput` bypass + full colored scrollback commit ≈ `27 KB/s`) |
| `idle 3s` / `idle after 3s` | `0 frames, 0 B` | **`0 frames, 0 B`** | **`0 frames, 0 B`** |
| Process RSS | `266.7–284.8 MB` | **`239.4–258.4 MB`** (-10%) | `327.1–327.7 MB` (single-shot 40-section scrollback commit surface) |
| Startup `measure-tui-startup.ts` | — | `backendConsentOverheadMs: -171 ms` (`withinTarget: true`) | `firstScreenMs: 2100–2127 ms`, `readyMs: 2528–2548 ms` |

TUI performance test suites (`performance`, `long-stream-performance`, `transcript-performance`, `native-tail-publish`, `markdown-performance`, `primitives-performance`, `measure-work`, `frame-diff` P4/P5/P6/P8): **all passing** (`0` scene nodes / 200 deltas, `0` remounts, `0` layout measures/frame, `69 B` tail edit, `103` loops for `101` emitted frames in P6).

## Structured First-Time-User Walkthrough (Internal Verification — Not External User Testing)

To evaluate beginner-first usability without claiming external user studies, we ran a structured internal walkthrough across 15 workflows via automated Solid tests, 138 UX-audit frames (`40×15`, `80×24`, `120×40`), and real macOS PTY E2E tests (`tests/end-to-end/tui-inline-pty.test.ts`):

1. **First launch & onboarding**: Theme preview offers `s skip (Auto)` while keeping `Esc` exit; `SecurityNotes` surfaces `Shift+Tab`, `Esc`, `/view`, and `?`; workspace trust keeps `No, exit` default.
2. **Initial orientation**: `WelcomeHero` shows status (`● Ready` / `/login` / `/model`), `WORKSPACE` (including `View`), `QUICK START`, and `RECENT SESSIONS` in clean native terminal rules without web cards.
3. **First message & composer discovery**: Placeholder prompts `Ask anything, or type / for commands, @ for files`; hints show `ctrl+k palette`, `/`, `@`, `Shift+Tab`.
4. **Live progress & streaming**: Spinner displays concrete active tool (`Reading …`, `Editing …`, `(+N more)`) or real phase (`Thinking`, `Responding`); typing remains responsive (`5 ms` median).
5. **In-context permission approval**: Verified on real PTY in Inline mode (`Write file` for `inline-note.txt`) inside expanded `split-footer` without entering alt-screen or enabling mouse capture.
6. **File-change summary & diff review**: Completed edit turns show `Δ Changed N files (+A -D): ... · /diff to review · /undo to revert`; `/diff` opens side panel in wide Fullscreen or `DiffDialog` Studio in Inline/narrow terminals.
7. **Interruption & continuation**: `Esc` interrupts safely and prompts `Type to redirect, or /undo to revert`; typing while busy clearly indicates `queue/steer`.
8. **Session management & resumption**: `/resume` opens Session Studio; exit prints `Resume this session with: cosmew --resume <id>`; Fullscreen header displays workspace & session title.
9. **Command discovery**: `/`, `Ctrl+K` Command Palette, `?` quick shortcuts (includes `alt+v` / `opt+v`), and `/help` (General tab explains Inline vs Fullscreen and quick-jump pills include `/view`).
10. **Model & effort switching**: `/model`, `Alt+P`, `/effort` work identically across both modes (temporary alt-screen round-trip from Inline).
11. **Mode switching (`Inline` ↔ `Fullscreen`)**: Verified via `--inline`, `--fullscreen`, `--view`, `COSMEW_DISPLAY_MODE`, `/view`, `/inline`, `/fullscreen`, `Alt+V`, and `/config` → `Display mode`, persisted in `~/.cosmew/settings.json`.
12. **Detailed inspection (`Ctrl+O`)**: Verified round-trip from Inline `split-footer` → temporary alt-screen → `split-footer`.
13. **Error recovery**: Actionable next-step lines (`Use …`, `Run …`, `Wait …`, `Check …`) are accented for rapid scanning; verified across all error recovery classes in `ux-audit.test.ts`.
14. **Narrow terminals (`40×15`) & `NO_COLOR=1`**: Verified in both Fullscreen UX audit frames (context header auto-hides below 18 rows so mascot/transcript never clip) and real Inline PTY test (`40×15`, `NO_COLOR=1`).
15. **Clean shutdown**: Double `Ctrl+C` exits `0`, restores terminal cleanly, preserves Inline scrollback, and prints the resume command.

## Verification References

- Unit & Solid tests: `apps/tui/src/core/features/transcript/progress.test.ts`, `apps/tui/src/solid/shell/inline-mode.test.tsx`, `apps/cli/src/interactive-options.test.ts`, `apps/tui/src/solid/testing/frame-diff.test.tsx`, `apps/tui/src/solid/testing/ux-audit.test.ts`.
- Real macOS PTY E2E: `tests/end-to-end/tui-inline-pty.test.ts`.
- Note on Linux bubblewrap/PTY & Windows ConPTY for `split-footer`: `Needs verification` on non-macOS hosts (CI runs Linux quality checks; macOS PTY verified locally).
