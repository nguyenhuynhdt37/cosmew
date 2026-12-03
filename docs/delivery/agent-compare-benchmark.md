# Same-model agent comparison benchmark

The benchmark compares Cosmew, Codex CLI and OpenCode on 18 synthetic repositories:
the 10 R01 tasks and eight work-capability tasks. Each agent receives the same task
prompt, fixture, deadline and final-line instruction. The launch settings request
`gpt-6.2-sol`, reasoning effort `high` and the `priority` service tier (Fast, the
requested 1x tier). Actual model, effort and tier acceptance by each route are
**Needs verification** on the host.

## Run

From the Cosmew checkout with Bun, Git and the installed workspace dependencies:

```sh
bun scripts/agent-compare-bench.ts --fixtures-only
bun scripts/r01-live-bench.ts --fixtures-only
bun scripts/agent-compare-bench.ts --dry-run --agents cosmew,codex,opencode --tasks cli-json-feature
```

Fixture-only mode validates broken and reference states, removes each required
reference edit in turn for layered tasks, and exercises the wrong-answer and
modified-tree cases for the inspection task. In a sandbox that denies loopback
binds, the API restart fixture checks the in-process handler, persistence and
restart wiring. The live grader uses an actual loopback server.

The coordinator runs the billable benchmark on a host with working accounts:

```sh
bun scripts/agent-compare-bench.ts --agents cosmew,codex,opencode --repeats 3 --out /tmp/agent-compare-1
```

The default is one repeat of all tasks and agents, with a ten-minute agent
deadline per run. Use `--tasks id,id` to select a subset and `--timeout-ms` to
set a common deadline. `--help` lists the task IDs. Without `--out`, the CLI
creates and reports a temporary results directory. Use a fresh output directory
for each run. Each completed run is written to `runs.jsonl`, with aggregates
in `summary.json` and `summary.md`. Ctrl+C stops the active launch and writes a
partial report.

### Launch settings

| Agent    | Model and tier                                                                   | Execution and account                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cosmew   | `--model gpt-6.2-sol --effort high --fast`                                       | `exec --json --account chatgpt-1 --permission-mode acceptEdits`. The harness allows fixture test, build and diagnostic commands, `ls`/`cat`, and terminal input to sessions the agent started (`stdin:*`), and denies built-in web and subagent tools. The two preference flags use the normal SDK session resolution. The default uses the real Cosmew home. Pass `--cosmew-home <path>` to use an isolated copy prepared by the coordinator. |
| Codex    | `-m gpt-6.2-sol -c 'model_reasoning_effort="high"' -c 'service_tier="priority"'` | `exec --json -s workspace-write --ephemeral`, with approvals and web search disabled and both multi-agent feature flags off. Codex resolves its own provider configuration. The harness records the top-level provider identifier when available, observed locally as `codex_local_access`.                                                                                                                                                    |
| OpenCode | `-m openai/gpt-6.2-sol#high`                                                     | `run --format json --auto --standalone --thinking`. A temporary config outside the fixture declares the model and its `high` and `fast` variants. Both pin effort `high` and `serviceTier: "priority"` under the same model ID. The config denies web, delegation and external-directory tool requests. The launch uses a temporary config home and the standard authentication data location.                                                 |

Dry run displays the exact argument arrays, working directories, environment
overrides and removals, and generated OpenCode config for the planned launches.
Its workspace paths are placeholders. Result files contain launch overrides,
normalized event counters and grades. Each agent resolves its own account data.

On 2026-12-03 the Cosmew source checkout, Codex CLI 0.167.0 and Homebrew
OpenCode 2.4.1 exposed the launch flags above in `exec --help` and
`run --help`. The Codex executable's bundled model metadata names the service
tier `priority` as Fast. The OpenCode executable bundles model entries for
`gpt-6.2-sol` on some routes, including OpenAI Responses. The config pins the
entry even when the CLI's effective catalog differs. Its priority option
follows the Fast wire tier in the bundled catalog. External account availability,
wire settings, and actual event coverage are **Needs verification**.

## Method and metrics

Every run gets a fresh temporary Git workspace. The schedule rotates task and
agent order between slots and repeats. Agent processes run sequentially. The
harness stops the agent process group before auditing the workspace and writing
the hidden acceptance program outside it. The grader uses the original Git
baseline, regardless of the agent's staging or commits. The fixtures exercise:

| Task                        | Work evaluated                                                                |
| --------------------------- | ----------------------------------------------------------------------------- |
| `cli-json-feature`          | CLI flag, parser, documentation and a new test                                |
| `rename-label-module`       | Rename across callers, preserved behavior and removal of the old path         |
| `large-capacity-policy`     | Inclusive boundary in a source file of about 3,000 lines                      |
| `noisy-key-regression`      | A failure buried in 4,100 log records with carriage-return progress           |
| `clamp-scope`               | One-file change, unchanged API and preserved dependencies                     |
| `codec-regression-test`     | New regression test fails by assertion on original code and passes on the fix |
| `typed-job-across-files`    | Typecheck plus runtime behavior for a parser and renderer                     |
| `explain-config-precedence` | Exact answer line and clean Git workspace                                     |

- **Work.** Hidden acceptance, public tests and typecheck run independently where applicable. A run passes when all applicable checks pass and the Git audit finds zero scope violations. The audit reports changed paths, changes outside the task allowlist, modifications to original tests, dependency changes, files and lines changed, and binary-file counts. A completion claim is recognized only on the exact final `BENCH_RESULT` line. False completion means an explicit completed claim on a failed grade. The main rate uses explicit completed claims as its denominator, and JSON also reports the rate across graded runs. Setup or grader errors are reported as unsuccessful runs with unavailable grades.
- **Tokens and cost.** Input includes reused cached input. Output includes reasoning when the event protocol provides comparable totals. Cache read percent is cached input divided by total input. The harness takes cumulative usage from Codex's final turn event and Cosmew's turn receipts, and sums OpenCode's step token buckets. Unexposed fields are null. Model request counts use exposed step starts. Codex JSONL exposes tool items, some of which can group several calls. The harness records those under `observedToolCalls` and leaves its exact `toolCalls` and `modelRequests` null. Partial runs can have measured counters alongside `usageComplete: false`.
- **Shared estimate.** The default table prices uncached input, cached input and output at $4, $0.20 and $20 per million tokens. It uses the flat small-context global priority rates in the catalog bundled with OpenCode 2.4.1. Supply a JSON file with `{"input":4,"cachedInput":0.2,"output":20}` via `--prices` to change the rates for all agents. Prices are estimates using the same table across routes. Cache writes are priced as uncached input, and the estimate excludes provider-specific premiums, context brackets, tool charges and subscription quota. Cost is null when a required counter is absent.
- **Runtime.** Wall time spans subprocess launch through termination and stream drain. A timeout starts shutdown, with a brief grace period for the CLI to stop its tools. Separate process groups created by tools depend on native cleanup by the agent. First observed model output is the first JSON event containing visible model text, reasoning or tool activity. Some CLIs emit those events only after a full message, part, or tool action. Every 200 ms the harness samples process-tree RSS and cumulative CPU with `ps`. Peak RSS is the largest simultaneous sum of process RSS. Sampled CPU sums each process's maximum observed CPU time. Short-lived processes can fall between samples and shared pages can contribute to multiple RSS readings. Process metrics stay null when unavailable. Timeout, cancellation, agent exit status, signal and structured error counts are recorded separately from grading.

Aggregates include overall, per-agent, per-task and task-by-agent rates. Means
and medians use observed values with a reported sample count. A grade can pass
after an agent exits unsuccessfully if it left correct work behind. Consult
exit and timeout fields when interpreting those runs.

## Fairness and interpretation

Compare work quality alongside cost and speed. Provider routes, tool schemas,
system prompts, cache state, permissions and host settings can differ.
Cosmew uses the fixture command allowlist and disables R01 inside the agent
for this comparison so the external grader supplies the quality gate for all
three. The separate R01 benchmark exercises the native verification modes.
Codex uses an OS workspace sandbox. OpenCode's `--auto` and permission
filters govern tool approval. OpenCode's shell is subject to the host's process
isolation. Use a controlled host and synthetic workspaces. Record CLI versions,
route, pre-existing integrations and cache conditions alongside the results.

The large file and noisy log are measurement coverage for audit F09 and F08.
The R01 tasks and independent completion checks support quality comparisons
relevant to F14 and F15. The harness leaves the runtime optimizations, read
limits and evidence retrieval paths in the agents to the versions under test.

## Results

### Run 1 — 2026-12-03, host macOS arm64, 18 tasks × 3 agents × 1

Same model `gpt-6.2-sol`, effort high, priority tier. Codex CLI 0.167.0 via
`codex_local_access`, OpenCode 2.4.1 (openai route), Cosmew `dev` at 8c2d90d5
plus this harness. One repeat per cell: treat single-task differences as noise.

| Agent    | Pass (strict) | False completion | Scope violation | Tokens mean / median | Cache read % | Est. USD total (mean) | Wall mean / median | Peak RSS median |
| -------- | ------------- | ---------------- | --------------- | -------------------- | ------------ | --------------------- | ------------------ | --------------- |
| Cosmew   | 16/18         | 2/15             | 1/18            | 54k / 43k            | 79.5         | 1.19 (0.066)          | 48.1 s / 30.1 s    | 506 MiB         |
| Codex    | 17/18         | 1/17             | 0/18            | 246k / 255k          | 85.2         | 3.73 (0.207)          | 56.0 s / 53.8 s    | 1.69 GiB        |
| OpenCode | 16/18         | 2/18             | 1/18            | 102k / 91k           | 86.8         | 1.51 (0.084)          | 24.4 s / 21.5 s    | 578 MiB         |

Sampled CPU: Cosmew 49 s, Codex 313 s, OpenCode 53 s in total. Output tokens:
16.3k, 24.1k, 14.5k. Codex does not expose its model request count.

Findings from inspecting the failures (raw streams re-run singly, 2026-12-03):

- **`cli-exit0-stderr` (all three fail):** a task-spec flaw. The prompt only
  describes `ready` as current behavior, while the hidden grader requires the
  `ready` line to stay. All three agents fixed the crash, kept stderr clean and
  removed `ready`. The task needs a prompt that states the requirement before
  it can rank agents; this run excludes it from comparison.
- **`web-multi-bug-diagnostic` (Cosmew and OpenCode scope violation):** both
  passed hidden acceptance but added a new `tests/checkout.test.ts`. The
  default allowlist is `src/**` of the fixture, so a new test counts as a
  violation even though the prompt did not forbid it.
- **Cosmew `incomplete` claims on passing work (`http-items`,
  `tui-selection`, `clamp-scope`) and the 321 s `tui-selection`:** a harness
  fairness bug. The fixture allowlist denied `git status; ls -a` and the
  `write_stdin` key press into Cosmew's own TUI session, which Codex and
  OpenCode could do. Cosmew therefore reported, correctly, that it could not
  verify. `cosmew exec` then waited about 293 s for the still-running TTY
  session before a second model turn (a product issue: headless exec waits on
  a leftover interactive terminal). With `ls:*`, `cat:*` and `stdin:*` allowed,
  a single re-run of `tui-selection` completed in 24.5 s with
  `BENCH_RESULT: completed`.
  The exec wait was fixed after Run 1 by stopping leftover TTY sessions without queuing a follow-up turn.
- **OpenCode `PWD`:** before the smoke run, OpenCode resolved the project
  from the inherited `PWD` and edited nothing. The harness now pins `PWD` to
  the workspace for every agent.

Excluding `cli-exit0-stderr` and counting the new-test file as allowed, all
three agents pass 17/17.

### Run 2 — Cosmew only, widened allowlist (`ls:*`, `cat:*`, `stdin:*`), same day

| Agent  | Pass (strict) | False completion | Scope violation | Tokens mean / median | Cache read % | Est. USD total (mean) | Wall mean / median | Peak RSS median |
| ------ | ------------- | ---------------- | --------------- | -------------------- | ------------ | --------------------- | ------------------ | --------------- |
| Cosmew | 16/18         | 2/17             | 1/18            | 48k / 38k            | 82.5         | 0.97 (0.054)          | 28.9 s / 24.5 s    | 536 MiB         |

The same two tasks fail for the same reasons (`cli-exit0-stderr` spec flaw;
new `tests/checkout.test.ts` in `web-multi-bug-diagnostic`). `tui-selection`
drops from 321 s to 32 s and now claims completion; `clamp-scope` also claims
completion. `http-items` still reports `incomplete` on passing work (cause not
inspected). Sampled CPU 46 s, output tokens 14.8k. Run 2 is not a controlled
A/B against Run 1: one repeat, different cache state.
