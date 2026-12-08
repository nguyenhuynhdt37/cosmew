# ADR 0182: Mid-Turn Compaction Persistence, Large-Window Soft Cap, Token Efficiency, and Editorial UI Craft

- **Status:** Accepted
- **Date:** 2026-12-08
- **Contract version:** `1.110` (unchanged; internal-only enhancements across `@cosmew/core`, `@cosmew/tools`, `@cosmew/workspace`, and `apps/cli`; zero new dependencies or SQLite schema migrations)
- **Related:** [ADR 0052](0052-headless-exec-and-sdk-interactions.md), [ADR 0054](0054-model-compaction.md), [ADR 0056](0056-skills-discovery-and-mediated-invocation.md), [ADR 0061](0061-claude-code-permissions-and-sandbox.md), [ADR 0063](0063-retrievable-tool-evidence-and-context-continuation.md), [ADR 0112](0112-in-place-session-model-switching.md), [ADR 0170](0170-token-optimization-and-over-optimization-audit.md), [ADR 0180](0180-agent-persistence-context-fidelity-and-quality.md), [AGENTS.md](../../AGENTS.md)

## Context & Live Benchmark Evidence

Following [ADR 0180](0180-agent-persistence-context-fidelity-and-quality.md), we evaluated Cosmew on a live 25-task end-to-end application benchmark (**EduTok-100**, building and iterating on a full-stack short-form educational video web application across multi-turn sessions) comparing OpenAI GPT and Google Gemini models side by side. Five concrete runtime and product issues surfaced from trace logs, billing totals, and human UI review:

1. **Mid-turn compaction loss across turns (T22–T24):**
   - Previously, `TurnProjector.compactWithModel()` persisted snapshots to SQLite only when compaction ran *before* the first tool round (`!inTurn`). Mid-turn auto-compactions (`steps.length > 0`) were held strictly in memory (`this.base`) and discarded when the turn finished.
   - During long tool-heavy turns (T22–T24 in EduTok-100), the next turn reloaded the uncompacted journal from SQLite, immediately hit the compaction threshold again, and triggered **3× repeated model compactions** over largely overlapping history—wasting tokens, latency, and summary fidelity.
2. **Runaway input tokens on 1M-token context windows:**
   - Auto-compaction fired at `this.window * 0.85`. On a `1_000_000`-token model (Gemini), proactive compaction did not trigger until `850_000` tokens.
   - Across 25 multi-round tasks without early compaction, cumulative prompt replay ballooned to **159.9M input tokens** even though working context rarely needed more than ~260K tokens at once. Shrinking `this.window` directly was unacceptable because legitimate large single-turn inputs (e.g. ~320K tokens) must still fit without false `CONTEXT_LIMIT` failures.
3. **Avoidable shell polling loops and cold subagent fan-out on OpenAI GPT:**
   - Despite `EXEC_LIMITS.defaultYieldMs = 60_000`, GPT frequently passed explicit `yield_time_ms: 1000` on ordinary build/test commands and then polled `write_stdin` repeatedly—observing **22 polling rounds** for a single command—while `EXEC_LIMITS.pollDefaultYieldMs` was only `5_000` ms.
   - GPT also spawned **8 cold-prefix subagents** for small, single-file, or sequential edits where each child paid full cold-cache prefix ingestion costs instead of finishing directly in the warm parent turn.
4. **Visual craft gap ("AI slop" vs. restrained editorial UI):**
   - Side-by-side human review of EduTok-100 outputs found that while Gemini delivered thorough functional wiring, its web UI defaulted to generic "AI slop": 3–4 competing neon accents, unmotivated glassmorphism/blur, stacked badge clutter, transient toasts occluding modal/drawer `×` close buttons, native `<video><track default>` captions colliding with custom subtitle overlays, and clipped filter chips in split-view layouts—compared to GPT's calmer editorial hierarchy.
5. **Headless `cosmew exec` concurrency & non-interactive TTY bugs:**
   - Running parallel `cosmew exec --account ... --model ...` benchmark harnesses caused cross-process selection bleed because `runExec()` mutated global active account/default model settings via `client.useAccount()` / `client.selectModel()`.
   - Running `cosmew exec --json` inside a PTY host (`stdin.isTTY === true`) still set `interactive = true`, causing unapproved tool calls to block waiting on `[y/N]` prompts instead of failing closed immediately in machine-readable mode.

## Decision

We ship five targeted, zero-migration improvements that preserve `CONTRACT_VERSION` (`1.110`), KV-cache prefix stability, and every security/permission boundary.

### 1. Atomic Post-Commit Persistence for Mid-Turn Compaction (`packages/core/src/agent/turn-projector.ts`, `turn.ts`)

- Introduce `PendingMidTurnCompaction` staged on `TurnProjector` whenever `compactWithModel()` succeeds with `inTurn === true` (`steps.length > 0 || this.base !== undefined`). Each successful mid-turn compaction overwrites `pendingMidTurnCompaction` so multiple compactions within one turn always retain the **latest** handoff, `anchorStep`, `consumedSteps`, `consumedSnapshot`, `priorNormalizedCount`, and optional `ledger`.
- Call `this.projector.commitMidTurnCompaction(state.messages, this.carried.length)` exclusively from `TurnRun.complete()` **after** `store.complete(...)` commits durable history—never from `failure()`, `settleInterrupted()`, or `cleanup()`. Aborted, failed, or cancelled turns therefore never persist an uncommitted or corrupt snapshot and leave any prior durable snapshot intact.
- Inside `commitMidTurnCompaction()`:
  - Re-read post-commit messages via `store.recover?.(host.id)` when available so message normalization and key shapes match `--resume` byte-for-byte.
  - Resolve the exact `coveredCount` via `resolveCoveredCount()` (direct index check against `anchorStep`, falling back to unique `toolCallId` lookup via `findUniqueToolResultIndex()` and anchored occurrence matching if journal reconstruction elides in-memory-only messages), ensuring at least the final assistant answer stays uncovered (`coveredCount < normalizedAll.length`) and never splitting an assistant/tool pair (`normalizedAll[coveredCount]?.role !== 'tool'`).
  - Build `modelSnapshot(covered, pending.handoff, pending.retainedUserRequests)`, bind `continuationCursor` when a ledger is active, enforce monotonic progression (`throughRevision > minThrough`), and self-verify with `useContextSnapshot(normalizedAll, snapshot)` confirming exact tail preservation before calling `store.saveContextSnapshot?.(host.id, snapshot)`.

### 2. Large-Window Proactive Auto-Compaction Soft Cap (`packages/core/src/context/model-compaction.ts`, `turn-projector.ts`, `index.ts`)

- Export `AUTO_COMPACT_LARGE_WINDOW_MIN = 300_000`, `AUTO_COMPACT_TOKEN_CAP = 260_000`, and `autoCompactThreshold(window)` from `@cosmew/core`:
  - Returns `0` for `window <= 0`, `NaN`, or `-Infinity`, and `260_000` for `+Infinity`.
  - Computes `fractionLimit = Math.floor(window * AUTO_COMPACT_FRACTION)` (`0.85`), returning `fractionLimit` for `window <= 300_000` and `Math.min(fractionLimit, AUTO_COMPACT_TOKEN_CAP)` for `window > 300_000`.
  - The threshold is continuous and monotone: `200_000 -> 170_000`, `300_000 -> 255_000`, `300_001 -> 255_000`, reaching the `260_000` cap at `305_883` and holding at `260_000` across `1_000_000` and `1_048_576`.
- `TurnProjector.prepareRequest()` switches only the **proactive auto-compaction trigger** to `measure() >= autoCompactThreshold(this.window)`. `this.window` itself remains the full usable model window (`contextLimit - maxOutputTokens`), so pressure recuts (`this.window * 0.85`), tool-withdrawal reserve checks, and hard `CONTEXT_LIMIT` checks (`used >= this.window`) continue permitting legitimate large single-turn inputs (e.g. ~320K tokens on a 1M window).

### 3. Shell Polling & Subagent Delegation Efficiency (`packages/tools/src/exec/command.ts`, `handlers/stdin.ts`, `handlers/agent.ts`, `packages/core/src/agent/prompt-profiles.ts`)

- Raise `EXEC_LIMITS.pollDefaultYieldMs` from `5_000` ms to `15_000` ms while preserving `defaultYieldMs = 60_000` and `stdinDefaultYieldMs = 250`.
- Sharpen wire-compact parameter descriptions without exceeding descriptor byte budgets (`tests/contracts/token-overhead-budget.test.ts`):
  - `exec_command.yield_time_ms`: instructs models to omit it for normal build/test/typecheck/git commands (1-round `60000ms` default) and reserve `2000-5000` exclusively for interactive/server launches.
  - `write_stdin.yield_time_ms`: documents `write 250, poll 15000` and explicitly instructs omitting it or using `>=10000` on empty-char polls to avoid 1-second loops.
- Add `AGENT_DELEGATION_DISCIPLINE` (`composeAgentDescription()` in `packages/tools/src/handlers/agent.ts`), prepended to both default and custom agent tool descriptions (capped at `1_950` chars), reserving subagents for genuinely independent multi-file parallel workstreams or heavy read-only exploration and explicitly warning against cold context prefixes for single files or small sequential edits.
- Extend the `openai-gpt` profile in `packages/core/src/agent/prompt-profiles.ts` with capability-gated directives reinforcing `yield_time_ms` omission (`canExec`) and disciplined subagent usage (`canWrite`).

### 4. Editorial Anti-Slop UI Craft & Built-In `frontend-design` System Skill (`packages/workspace/skills/frontend-design/SKILL.md`, `packages/core/src/agent/prompt-profiles.ts`)

- Bundle a new built-in system skill at `packages/workspace/skills/frontend-design/SKILL.md` (`4,773` bytes), automatically discovered by `SkillCatalog` alongside `skill-creator` (`source: 'system'`, `visibility: 'on'`, zero default prompt bloat when no user/project skills exist because `renderSkillCatalog` continues suppressing system-only catalog banners while keeping explicit `skill {name: "frontend-design"}`, `/frontend-design`, and `$frontend-design` loads mediated through `ToolDispatcher`).
- The skill defines five concrete visual-engineering standards directly addressing the EduTok-100 findings:
  1. **Visual Restraint & Color System (Anti-Slop):** single cohesive primary accent (`--accent` / `--on-accent`, WCAG contrast), 3–4 layered neutral surfaces with 1px hairline borders, semantic feedback-only status colors, zero unmotivated neon/glassmorphism/blur.
  2. **Editorial Typography & Whitespace:** at most two typefaces, clear text contrast tiers, one dominant focal stage.
  3. **Component Density & Navigation Hygiene:** quiet chrome, 2–3 metadata signals per card (no nested badges), `min-w-0` / intentional truncation.
  4. **Overlays, Media & Split-View Layout Discipline:** explicit z-index layering with non-occluding toasts that never cover modal/drawer `×` buttons, no `<track default>` native captions colliding with custom `<video>` subtitle overlays, and clean `1280px` / `375px` split-view and filter-chip overflow.
  5. **Pre-Ship UI Self-Audit:** 5-point verification checklist covering tokens/contrast, keyboard/focus, loading/empty/error/boundary states, responsive overlays, and clean runtime.
- Upgrade `modelFamilyGuidance()` (`canWrite` craft line) to reference `frontend-design` and encode the same anti-slop / overlay / `<track default>` / split-view discipline, plus a concise `gemini` addendum emphasizing restrained editorial density alongside thorough implementation.
- Measured 23-tool `explorationGuidance` sizes remain deterministic, KV-cache stable, and well inside the `9,200`-byte (`9,600`-byte ceiling) budget: `6,830` B (`openai-gpt`), `6,712` B (`anthropic-claude`), `7,016` B (`gemini`), and `6,623` B (`default`).

### 5. Headless `cosmew exec` Isolation & Non-Interactive Guard (`apps/cli/src/exec.ts`)

- **Session-scoped `--account` / `--model` selection (`applyExecSelection`):** resolves target account and model onto the exec client using `client.selectModel(targetModel, {..., scope: 'session'})` rather than mutating persisted global defaults, allowing concurrent `cosmew exec` processes to target distinct accounts/models safely.
- **Strict non-interactive guard for `--json` and non-TTY stderr (`execCli`):** tightens `interactive` to `!!process.stdin.isTTY && !!process.stderr.isTTY && !options.json && options.prompt !== '-'`, guaranteeing machine-readable `--json` runs never block on `[y/N]` prompts even when launched under a PTY.

## Security & Architecture Invariants Preserved

- **Durable journal immutability:** Mid-turn compaction persistence writes only `context_snapshots` metadata (`throughRevision`, `sourceHash`, `summary`, `retainedUserRequests`, optional `ledger`) after `store.complete()`; raw durable conversation messages and tool evidence remain untouched in SQLite.
- **Fail-closed durability:** Failed, interrupted, or cancelled turns never invoke `commitMidTurnCompaction()`; invalid/mismatched boundaries or `useContextSnapshot()` mismatches are silently skipped rather than writing corrupt state.
- **Permission & skill mediation:** `frontend-design` is read-only static system data resolved via `SkillCatalog` and mediated by `ToolDispatcher` with zero authority escalation (`allowed-tools` remains ignored).
- **Prefix cache & wire determinism:** `modelFamilyGuidance()` remains 100% static per `(family, capabilities)` and byte-identical across repeated rounds and dynamic `mcp__*` activation; `r01-verification` wire baselines were refreshed solely for the intentional `exec_command.yield_time_ms` and `openai-gpt` yield directives (event hashes unchanged).
- **No contract or storage break:** `CONTRACT_VERSION` stays `'1.110'`; no new external dependencies or SQLite migrations are introduced.

## Verification & Needs Verification

### Automated Contract Verification

- `tests/contracts/compaction-midturn-and-softcap.test.ts`:
  - `autoCompactThreshold()` edge cases (`<= 0`, `NaN`, `±Infinity`, `200_000`, `300_000`, `300_001`, `305_882`, `305_883`, `1_000_000`, `1_048_576`).
  - Large-window (`1_000_000`) proactive compaction at `260_000` (with tools retained) vs. single ~320K-token input succeeding without false `CONTEXT_LIMIT` (`limitTokens === 1_000_000`).
  - Real SQLite `SessionStore` close-and-reopen durability for single mid-turn compaction, double mid-turn compaction (latest handoff wins), post-compaction tail preservation, zero redundant summary calls on the subsequent turn, and abort/cancellation safety (both clean-slate and preserving an earlier durable checkpoint).
  - `EXEC_LIMITS.pollDefaultYieldMs === 15_000`, `exec_command` / `write_stdin` / `agent` descriptor checks, `modelFamilyGuidance` determinism and Gemini/GPT directives, and `frontend-design` system skill discovery/loading via `SkillCatalog` and `ToolDispatcher`.
- `tests/contracts/headless-run.test.ts`: concurrent session-scoped `--account`/`--model` isolation and non-interactive `--json` denial under `stdin.isTTY === true`.
- `tests/contracts/skills.test.ts`, `tests/contracts/r01-verification.test.ts`, `tests/contracts/token-optimization-review.test.ts`, `tests/contracts/token-overhead-budget.test.ts`, `tests/contracts/wave1-guidance.test.ts`, `tests/contracts/prefix-cache-stability.test.ts`, `tests/contracts/compaction-restart-tail.test.ts`, `tests/contracts/model-compaction.test.ts`: all verified green.

### Needs Verification

- **Live re-run on EduTok-100 (Gemini 1M & OpenAI GPT):** Quantifying actual post-change cumulative input-token reduction (vs. 159.9M baseline), polling-round reduction (vs. 22 polls), subagent spawn count (vs. 8 cold subagents), elimination of T22–T24 3× repeated compaction, and human visual review of Gemini web UI outputs with `frontend-design` remains **Needs verification** on live provider endpoints.
