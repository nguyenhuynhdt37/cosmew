# ADR 0196 - Project-grouped history, project-independent chats, Running view and task sections

Date 2026-12-13. Status implemented. Touches `@cosmew/contracts` (additive), `@cosmew/persistence`, the CLI
composition root and the TUI. No SQLite migration (`user_version` stays 17), no IPC version change
(`REMOTE_IPC_PROTOCOL_VERSION` stays 6), `CONTRACT_VERSION` stays 1.114.

## Problems

1. `/sessions` listed only the current project's sessions, flat, and nothing showed which sessions still had
   work running in the background.
2. History was not grouped by project; `SessionSummary` carried no workspace identity.
3. Chat-only sessions (no folder consent) were bound to the launch directory, so they vanished in any other
   project, and a `NULL` workspace meant "legacy, cannot be resumed".
4. The Tasks panel and the composer mixed subagents and shell commands (for example `npm run dev`) in one flat
   list.

## Decisions

### Workspace identity without a migration

`conversations.workspace` already exists (v10, nullable, canonical path). Values are now:

| Value                                   | Meaning                  | Resumable from                                          |
| --------------------------------------- | ------------------------ | ------------------------------------------------------- |
| canonical path                          | project session          | that project only (unchanged, `assertSessionWorkspace`) |
| `cosmew:global` (`GLOBAL_WORKSPACE_ID`) | project-independent chat | any project                                             |
| `NULL`                                  | legacy, unknown owner    | nowhere (unchanged refusal)                             |

The sentinel is not an absolute path, so it cannot collide with a canonical workspace. Existing rows are
therefore backfilled implicitly: they keep their path or stay `NULL` and are shown as "Unknown project".

`SessionSummary` gains optional `workspace` (only for `scope: 'project'`), `scope` and `activity`. A missing
`scope` (older host) is read as `project`. This is additive, so the contract version is not bumped; consumers
that assumed project-local lists must filter with `isSessionInScope(summary, workspace)`. ACP `session/list`,
the web companion, the SDK quota fallback and the Welcome recent list were updated.

### When a chat becomes global

`openConversation` binds a new session to `GLOBAL_WORKSPACE_ID` when workspace tools are disabled (no folder
consent) and to the canonical workspace otherwise. If tools are enabled before the first message (the TUI
opens a session lazily and consent can arrive first), `promoteEmptyGlobalSession` rebinds an empty global
session to the project before the first turn. A session with history never changes owner. A global session
resumed inside a project gets that project's tools and permissions for the new turns; it keeps its identity.
`assertSessionWorkspace` accepts the sentinel. Forks inherit the source workspace.

Cross-project sessions are listed but not resumable: permissions, checkpoints, sandbox roots and memory are
per canonical workspace (ADR 0061, 0074), and resuming elsewhere would attach another project's history to
this project's tools. The picker shows them dimmed and Enter explains where to open them.

### Running sessions

`SessionActivity { state, startedAt?, shellTasks, agentTasks }` is computed in the CLI `listSessions` port:
turn state comes from `execution_turns` (owner pid alive, orphans are already recovered by the listing), start
time from the turn's first event, shell counts from `BackgroundTasks.runningCounts()` (live runtimes only, a
durable snapshot never proves liveness) and agent counts from the subagent manager, read only for the open session and sessions with a running turn (inspection costs one SQLite read per session, so idle sessions of the 200-row list are not probed; their background agents are not counted). The TUI Running tab
filters on that. `waiting for permission` is derived from the pending permission list, which the SDK scopes to
the current session, so it is only known for the open session. Selecting a Running row resumes it.

### Task sections

`core/features/background-tasks/tasks.ts` classifies a task as `agent`, `shell` or `server`. A running shell is
a `server` when its output shows a local address or listening port, or its command looks like a dev
server/watcher (heuristic, display only; it never changes stop semantics). The panel adds Agents and
"Shell & servers" tabs (keys 4, 5) and group headings when a list mixes kinds. The composer pins agents before
shells with distinct icons, and the header pill shows the per-kind split when wide enough and the split adds up
to the running count.

## Shared studio frame

`ListDetailStudio` groups the panel title, tabs, summary, status and footer around a feature-owned pane. `/resume`
was the first consumer. `StudioTabs.cycleKeys` handles Tab and Shift+Tab when the feature uses ordinary tab cycling.

- `/tasks` uses the shared frame for its split main view and delegates tab cycling to `StudioTabs` in both layouts.
- `/memory` uses the frame for the split overview, lesson list, lesson actions, memory actions and delete confirmation. Its tab keys skip the folder action.
- `/permissions` supplies its filter and diagnostics above the pane and uses its existing tab bindings for Left and Right.
- `/model` uses the shared panel with status in the body. Its tab keys skip the add-model action.
- `/sandbox` uses the shared `DialogFrame` variant, which measures pinned chrome around the scrolling body. Its tab keys retain the keyboard-specific cursor reset and Left/Right support.

`/hooks` uses a one-column manager with a view stack and was left out of this migration.

## Consequences and limits

- `listSessions()` returns up to 200 rows ranked current project and General chats first, then recency; very
  old sessions of busy projects can fall off the picker (unchanged cap).
- Other processes' running turns are detected through `owner_pid`; their background shells and agents are not
  visible, so the Running tab shows only the turn for those.
- Server detection is regex based: a quiet server (no URL in the last 8 KiB of output) with an unusual command
  stays a plain shell.
- Not verified: a real multi-project PTY run and Windows/Linux behavior of the new rows.
