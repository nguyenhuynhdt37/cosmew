# Same-model agent comparison benchmark

The benchmark compares Cosmew, Codex CLI and OpenCode on 21 synthetic repositories:
the 10 R01 tasks, eight work-capability tasks and three retrieval tasks. Each agent receives the same task
prompt, fixture, deadline and final-line instruction. The launch settings request
`gpt-6.2-sol`, reasoning effort `high` and the `priority` service tier (Fast, the
requested 1x tier). Actual model, effort and tier acceptance by each route are
**Needs verification** on the host.

## Run

From the Cosmew checkout with Bun, Git and the installed workspace dependencies:

```sh
bun scripts/agent-compare-bench.ts --fixtures-only
bun scripts/r01-live-bench.ts --fixtures-only
bun test tests/end-to-end/context-retrieval.test.ts
```

Fixture-only mode validates broken and reference states, removes each required
reference edit in turn for layered tasks, and exercises the wrong-answer and
modified-tree cases for the inspection tasks. In a sandbox that denies loopback
binds, the API fixtures check in-process behavior. The live grader uses an
actual loopback server. For `http-items`, the agent can run the tracked
`bun scripts/check.ts` helper, which starts and stops its own local server.

The coordinator runs the billable benchmark on a host with working accounts:

```sh
bun scripts/bench/prepare-cosmew-home.ts --to /tmp/agent-compare-cosmew-home
bun scripts/agent-compare-bench.ts --dry-run --cosmew-home /tmp/agent-compare-cosmew-home --tasks cli-json-feature
bun scripts/agent-compare-bench.ts --cosmew-home /tmp/agent-compare-cosmew-home --repeats 3 --out /tmp/agent-compare-1
```

The default is one repeat of all tasks and agents, with a ten-minute agent
deadline per run. Use `--tasks id,id` to select a subset and `--timeout-ms` to
set a common deadline. `--help` lists the task IDs. Without `--out`, the CLI
creates and reports a temporary results directory. Use a fresh output directory
for each run. Each completed run is written to `runs.jsonl`, with aggregates
in `summary.json` and `summary.md`. Ctrl+C stops the active launch and writes a
partial report.

For a Cosmew-only ablation, use the same tasks, repeats, route and account in both
arms. Pass `--cosmew-disable output-folding`, `--cosmew-disable read-elision`, or
`--cosmew-disable cache-aware-pruning` to the second arm. Also supported:
`stable-prefix`, `tool-schema`, `provider-cache`, and `all` (sets
`COSMEW_OPT_MODE=off`, the all-optimizations-off arm). To run Cosmew on another
route set `COSMEW_BENCH_ACCOUNT` and `COSMEW_BENCH_MODEL` (the model override drops
`--fast`); the run header records the resolved `cosmewTarget`. Use the same route in
every arm. Each Cosmew launch starts
from optimization defaults and removes inherited per-feature overrides. The chosen
flag and launch overrides are recorded in the report. Run cache conditions and arm
order should be recorded when interpreting the results.

For source navigation, use `--tasks locate-active-policy-callers` and pass
`--cosmew-disable lsp` only in the second arm. Use the same installed TypeScript
language server and Cosmew native sandbox in both arms. Count `lsp`, `grep` and
`read` calls from the JSONL. The grader checks the concrete definition and both
direct caller files regardless of which tools the agent uses.

### Launch settings

| Agent    | Model and tier                                                                   | Execution and account                                                                                                                                                                                                                                                                       |
| -------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cosmew   | `--model gpt-6.2-sol --effort high --fast`                                       | `exec --json --account chatgpt-1 --verify off --permission-mode acceptEdits`. The harness launches with the prepared `--cosmew-home` and enables `COSMEW_EXEC_TIMINGS=1`. The two preference flags use the normal SDK session resolution.                                                   |
| Codex    | `-m gpt-6.2-sol -c 'model_reasoning_effort="high"' -c 'service_tier="priority"'` | `exec --json -s workspace-write --ephemeral`, with approvals and web search disabled and both multi-agent feature flags off. Codex resolves its own provider configuration. The harness records the top-level provider identifier when available, observed locally as `codex_local_access`. |
| OpenCode | `-m openai/gpt-6.2-sol#high`                                                     | `run --format json --auto --standalone --thinking`. A temporary config outside the fixture declares the model and its `high` and `fast` variants. Both pin effort `high` and `serviceTier: "priority"` under the same model ID. OpenCode uses its standard authentication data location.    |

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
| `wide-line-compatibility-key` | Recover a key after the first preview of a single long line                 |
| `folded-log-catalog-stamp`   | Recover a middle log record that can disappear from a bounded preview         |
| `folded-log-stock-discrepancy` | Find the sole row whose two counts differ in a seeded 320-row log           |
| `overlapping-read-evidence` | Recover one key in the overlap and one in the newly read range               |
| `locate-active-policy-callers` | Follow aliased calls to their definition and distinguish a same-name decoy |

The retrieval fixtures accept the exact answer with zero file changes, regardless of
tool selection. For `folded-log-stock-discrepancy`, fixture-only validation executes
the producer and independently compares the counts on every row. A passing answer
establishes correctness. Consult `observedRetrievalCalls` for archive use. The Cosmew
provider-wire tests separately check that the clipped
line can be paged, that the folded record is present after archive lookup, and that
a second turn can reread a prior file mention after reopening the conversation and
changing the file. That two-turn scenario runs with a scripted provider and does not
enter the single-prompt three-agent ranking.

- **Work.** Hidden acceptance, public tests and typecheck run independently where applicable. Strict Pass means all applicable checks pass and the Git audit finds zero scope violations. The report counts missing grades separately. The final `BENCH_RESULT` line determines the explicit claim. False Completion counts failed grades among graded `completed` claims. Incomplete on pass counts `incomplete` claims among passing runs. The JSON summary also counts missing claims and the audit retains the reasons for scope violations.
- **Tokens and cost.** Input includes reused cached input. Output includes reasoning when the event protocol provides comparable totals. Cache read percent is cached input divided by total input. The harness takes cumulative usage from Codex's final turn event and Cosmew's turn receipts, and sums OpenCode's step token buckets. Unexposed fields are null. Model request counts use exposed step starts. Codex JSONL exposes tool items, some of which can group several calls. The harness records those under `observedToolCalls` and leaves its exact `toolCalls` and `modelRequests` null. Partial runs can have measured counters alongside `usageComplete: false`.
- **Tokens per Strict Pass.** Divide total spent across attempts, including failures, by the number of passing runs. The ratio stays null if any run has incomplete usage or lacks the corresponding metric. The summary calculates it for total tokens, uncached input and estimated cost. Cosmew run rows also count observed `read`, `read.column`, `grep`, `tool_output` and `exec_command` calls without recording arguments or output.
- **Shared estimate.** The default table prices uncached input, cached input and output at $4, $0.20 and $20 per million tokens. It uses the flat small-context global priority rates in the catalog bundled with OpenCode 2.4.1. Supply a JSON file with `{"input":4,"cachedInput":0.2,"output":20}` via `--prices` to change the rates for all agents. Prices are estimates using the same table across routes. Cache writes are priced as uncached input, and the estimate excludes provider-specific premiums, context brackets, tool charges and subscription quota. Cost is null when a required counter is absent.
- **Runtime.** Wall time spans subprocess launch through termination and stream drain. A timeout starts shutdown, with a brief grace period for the CLI to stop its tools. Separate process groups created by tools depend on native cleanup by the agent. First observed model output is the first JSON event containing visible model text, reasoning or tool activity. Some CLIs emit those events only after a full message, part, or tool action. Every 200 ms the harness samples process-tree RSS and cumulative CPU with `ps`. Peak RSS is the largest simultaneous sum of process RSS. Sampled CPU sums each process's maximum observed CPU time. Short-lived processes can fall between samples and shared pages can contribute to multiple RSS readings. Process metrics stay null when unavailable. Timeout, cancellation, agent exit status, signal and structured error counts are recorded separately from grading.

Aggregates include overall, per-agent, per-task and task-by-agent rates. Means
and medians use observed values with a reported sample count. A run with an
execution error stays ungraded when the workspace audit is clean and the event
stream shows no model request, output, tool activity, or token usage. The report
retains the error and the audit. Runs with observed work are still graded after
an unsuccessful exit or timeout and can pass if the work satisfies the grader.
Cosmew billing and rate-limit errors can occur after a request-start event. A
clean run with either error remains ungraded when it has no model output, tool
activity or token usage. The error list retains the provider failure class.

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

### Caveats

- Cosmew chạy với `--verify off`, nên các chế độ kiểm chứng cơ học của agent không tham gia vào điểm. Bước xác minh tài khoản và model trước lượt vẫn chạy. Grader bên ngoài chấm cả ba agent.
- Cosmew dùng `acceptEdits` và chỉ cấp trước quyền Bash cho `bun test` (kể cả có đối số), `bun scripts/check.ts`, `tsc --project tsconfig.json`, `bun src/cli.ts` (kể cả có đối số), `bun src/server.ts`, `bun src/menu.ts`, `bun src/worker.ts`, `bun src/dialog.ts`, `git diff`, `git status`, `ls`, `cat` và `stdin` (năm lệnh cuối cho phép đối số). Launch từ chối `WebSearch`, `web_fetch`, `agent`, `agent_message`, `agent_wait`, `agent_close`, `memory`, `skill`, `tool_search` và `mcp_resource`. Codex dùng `workspace-write`, `approval_policy="never"`, tắt web search và hai cờ multi-agent. Codex dùng sandbox theo workspace cho shell. OpenCode dùng `--auto` và `'*': 'allow'`, trừ `external_directory`, `task`, `agent`, `webfetch`, `websearch` và `codesearch` có rule `deny`.
- Lượt Cosmew và dry run yêu cầu `--cosmew-home`. `prepare-cosmew-home.ts` lấy nguồn từ `--from`, rồi `COSMEW_HOME`, rồi `~/.cosmew`. Nó tạo thư mục quyền `0700`, chụp SQLite kể cả dữ liệu đã commit còn trong WAL, chép `config.toml` nếu có và tạo `settings.json` rỗng. Kết nối SQLite nguồn mở chỉ đọc. Khi WAL đang hoạt động, SQLite vẫn quản lý dấu đọc tạm thời trong `-shm`. Bản sao giữ tham chiếu thông tin xác thực nên cần xoá sau benchmark. `COSMEW_HOME` trỏ thẳng vào bản sao. CLI đọc `mcp.json` và plugin MCP từ thư mục này, còn cấu hình MCP trong repository không được khởi chạy. Harness từ chối thư mục chứa `mcp.json`, `plugins` hoặc `plugins.json` trừ khi dùng `--allow-cosmew-mcp`. `--allow-real-cosmew-home` cho phép dùng state thật, có cảnh báo vì có thể ghi vào đó và ảnh hưởng test chạy đồng thời. Launch cũng đặt `COSMEW_MEMORY=0` vì memory tự động dùng đường dẫn riêng dưới HOME.
- `COSMEW_EXEC_TIMINGS=1` thêm một dòng `exec.timings` cuối `exec --json`. Các mốc dùng mili giây tính từ lúc tiến trình bắt đầu, gồm parse CLI, dựng Application, xác minh tài khoản/model, kết nối MCP, gửi lượt, các lần gửi HTTP cho model, byte body đầu tiên của phản hồi thành công, đầu ra model đã giải mã đầu tiên, kết thúc lượt và dọn tài nguyên. `runs.jsonl` giữ các mốc và tối đa 256 thời điểm gửi đầu tiên cùng tổng số lần gửi. Các bản tổng hợp hiển thị thời lượng bootstrap, xác minh, MCP và teardown cùng các mốc đầu lượt. `Provider wait` cộng thời gian từ lần gửi đầu tiên của mỗi stream tới text, reasoning hoặc tool call hoàn chỉnh đầu tiên, hoặc tới lúc stream kết thúc nếu không có đầu ra. Số này có thể gồm retry và backoff. `Tools` cộng thời gian mỗi lần gọi tool qua dispatcher, nên các lần gọi song song có thể chồng lấn. Các mốc chưa tới có giá trị `null`. Request của bước xác minh và các lệnh generate phụ nằm ngoài phần đo stream. Chỉ số first output chung vẫn đo lúc harness nhận JSONL từ từng agent.
- Với `http-items`, một lượt chẩn đoán ghi nhận public test đạt nhưng quyền gửi HTTP bị từ chối, đủ để giải thích vì sao agent có thể báo `incomplete` khi grader vẫn đạt. Fixture hiện có `bun scripts/check.ts` trong allowlist. Helper tự mở và đóng loopback server, kiểm tra cả status lẫn JSON. Hai lượt ghi nhận sau khi thêm helper đều đạt Strict Pass và báo `completed`. Xem mục 9 trong [báo cáo ngày 2026-12-03](agent-compare-report-2026-12-03.md).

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
