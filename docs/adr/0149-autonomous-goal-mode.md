# ADR 0149 — Autonomous Goal Mode

Date: 2026-12-01. Status: Accepted. Contract 1.86. Remote IPC v5.

## Decision

`/goal [--max-turns N] [--max-cost USD] [--max-time 30m] <objective>` starts an
autonomous goal in the active session. `/goal` and `/goal status` show progress.
`/goal pause` or Esc pauses the goal and cancels in-flight work. `/goal resume`
continues a paused goal with its progress and remaining budget. `/goal clear`
cancels the run and removes its stored state. The TUI footer shows active and
paused progress from client state revisions.

The additive SQLite table `session_goals` stores one goal per conversation.
Reading an active goal owned by a previous backend process downgrades it to
`paused`. The user explicitly resumes work after a restart.

## Completion and limits

1. The **Host Mechanical Gate** checks recorded command outcomes and the host
   verification verdict at zero additional model tokens. Open failing checks or
   a failed or modified-oracle verdict require another turn. These checks use
   the R05 command evidence and R01 verification criteria.
   [Continuation ledger](0145-continuation-ledger.md) · [Host verification](0147-host-verification.md)
2. The **Independent Read-Only Evaluator** makes a separate request on the active
   session model with `tools: []`. It judges the objective against the latest
   response and bounded, redacted host evidence. Its validated verdict is
   `done`, `continue` or `blocked`, and its usage is recorded for the session.

Two consecutive no-progress turns after the initial evidence fingerprint stop
the goal as `blocked`. The guard looks for repeated evidence with no recorded
file changes. The budget caps are `maxTurns`, `maxDurationMs` and optional
`maxEstimatedCostUSD`. Reaching a cap stops further turns as `budget_limited`.
The runner checks these caps before admitting the next turn. Elapsed time and
estimated spend can cross their thresholds during in-flight work.

Goal turns retain the session's permission and sandbox policy and go through
ToolDispatcher. Plan mode remains read-only. In non-TTY exec, requests that
require user approval are refused when no approved rule covers them.

## Headless exit codes

| Code | `cosmew exec --goal` outcome |
| ---- | ---------------------------- |
| 0    | Completed                    |
| 4    | Blocked or budget limited    |
| 1    | Error or cancellation        |
| 64   | Invalid arguments            |

Real-provider overnight runs are marked **Needs verification**.
[Goal runner tests](../../tests/contracts/goal-runner.test.ts) · [SDK and IPC tests](../../tests/contracts/goal-sdk-ipc.test.ts)
