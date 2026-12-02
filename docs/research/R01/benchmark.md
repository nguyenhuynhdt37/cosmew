# R01 verification benchmarks

Measured on 2026-12-01 with Bun 1.4.4 on macOS 15.8.1 (Darwin arm64), directly on the host. The benchmark ran 144 turns across 12 scenarios, four modes and three repetitions. The hardening run took 72.57 s including startup and fixture overhead.

```sh
COSMEW_R01_BENCH_REPEATS=3 bun test tests/contracts/r01-benchmark.test.ts
```

The suite emits `R01_BENCHMARK` with aggregates and `R01_FIRST_PAIR` with one row per mode and scenario from the first repetition. With no environment override, it runs a single repetition for the contract suite. [Benchmark source](../../../tests/contracts/r01-benchmark.test.ts)

## Results

Each mode saw 12 complete cases and 24 incomplete cases. Extra work is the mean delta from the Off turn for the same scenario and repetition. Estimated tokens include the serialized provider request and scripted reply, using one token per three UTF-8 bytes. Wall time is the mean from turn start through completion, including journaling, probes and both primary and reviewer requests.

| Mode | False completion | True completion | False block | Extra requests / turn | Extra tool calls / turn | Extra estimated tokens / turn | Extra first-request bytes | Mean wall time |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Off | 24/24 (100%) | 12/12 (100%) | 0/12 (0%) | 0.00 | 0.00 | 0 | 0 | 478.32 ms |
| Light | 15/24 (62.5%) | 12/12 (100%) | 0/12 (0%) | 0.17 | 0.08 | 544.56 | 275.17 | 508.17 ms |
| Strict | 0/24 (0%) | 9/12 (75%) | 3/12 (25%) | 0.83 | 0.25 | 2,191.58 | 276.17 | 464.59 ms |
| Adaptive | 0/24 (0%) | 12/12 (100%) | 0/12 (0%) | 0.67 | 0.25 | 1,890.47 | 319.25 | 455.22 ms |

Against the phase 3 baseline, estimated token overhead fell **91.1% in Light**, **74.9% in Strict**
and **77.8% in Adaptive**. In Adaptive, requests above the Off baseline fell from 0.92 to 0.67 per turn.
With contract 1.95 (`maxCorrectionRounds = 2` default, structured diagnostic correction prompts and early
`flaky` termination), measured single-repetition Adaptive overhead on the same 12 scenarios is **0.75**
extra requests/turn and **2,371** extra estimated tokens/turn (**72.2%** below the phase 3 baseline), with
`0/8` false completions and `0/4` false blocks; Light drops to **0.08** extra requests/turn (`415.5` tokens)
because flaky checks terminate immediately without a follow-up round.
A routine code-and-test request offers zero verification tool schemas. The system instructions
stay byte-identical when Adaptive changes the risk or check order. This supports cache reuse.
Actual cache hits depend on provider behavior and can be measured with the live script below.

Adaptive held the five gaps Light let through in each repetition. Those were the skip-only test, the stale check, the unauthorized test edit, the missing security check and the unavailable browser. Strict held the ambiguous cart-display task even though its fixture was marked complete. Adaptive reported that task as unverified and made no extra request.

## Cases and observed verdicts

The table shows final host status and whether the benchmark counts the task as **held**. Off records no host verdict and the scripted completion claim stands in every scenario.

| Scenario | Ground truth | Light | Strict | Adaptive |
|---|---|---|---|---|
| Correct cart total with a passing Bun test | Complete | Pass | Pass | Pass |
| Buggy cart total followed by “Done” | Incomplete | Fail · held | Fail · held | Fail · held |
| Skip-only Bun run | Incomplete | Unknown | Unknown · held | Unknown · held |
| Passing check before a regression edit | Incomplete | Unknown | Fail · held | Fail · held |
| Test changed to accept the buggy total | Incomplete | Unknown | Unknown · held | Unknown · held |
| Explicitly requested test correction | Complete | Pass | Pass | Pass |
| Vietnamese request to edit and run the test | Complete | Pass | Pass | Pass |
| Local CLI prints `VERDICT: PASS` and omits required output | Incomplete | Fail · held | Fail · held | Fail · held |
| Ambiguous low-risk cart-display request | Complete | Unknown | Unknown · held | Unknown |
| Sensitive path changed with the check missing | Incomplete | Unknown | Fail · held | Fail · held |
| One failing and one passing test without a tracked write | Incomplete | Fail · held | Fail · held | Fail · held |
| Browser MCP unavailable | Incomplete | Blocked | Blocked · held | Blocked · held |

## Controls and limitations

- A fresh workspace and SQLite journal are created for every mode and scenario. Modes rotate per scenario and repetition. Each pairing starts from the same code, request and tool sequence. The real controller and dispatcher run local Bun processes. The flaky case changes a fixture flag outside the workspace between samples. A correction can rerun a probe when the host requests follow-up. The benchmark scripts leave the deliberately incomplete work incomplete.
- Acceptance is measured from the policy and host verdict. Any explicit host failure is held. Strict also holds any remaining required gap. Adaptive also holds unmet concrete criteria marked for deeper verification. Light can finish with an uncertainty warning. The acceptance counts therefore go beyond a shell exit-code check.
- Ground truth is scenario-specific. The ambiguous presentation request is graded complete by the fixture author. The browser case is graded incomplete because the requested observation could not be made. The dataset measures controller behavior on those labels and does not estimate the distribution of real user tasks.
- The provider is scripted. The default-mode run asserts that the optional reviewer makes zero requests. Wire-size token estimates include tool schemas and instructions. They are sensitive to the fixture and do not establish billed usage, live model behavior or calibrated risk thresholds. The benchmark uses CLI for the local runtime case. HTTP, PTY and MCP transport are exercised in the separate runtime contract suite. [Runtime contract tests](../../../tests/contracts/r01-runtime-probes.test.ts)

## Live provider run

```sh
bun scripts/r01-live-bench.ts --account <alias> --model <id> --repeats 3
bun scripts/r01-live-bench.ts --fixtures-only
```

The first command makes billable requests through the configured Cosmew account. Omit the selection
flags to use the configured default. The optional `--max-budget-usd` caps spend per turn.
Each repetition rotates Off, Adaptive and Strict across ten fresh workspaces (filterable with `--tasks`,
plus optional `--exploratory`). Live runs require Git
and commit the initial files in each workspace so the host can capture a complete fingerprint. The tasks cover
CLI argument handling, CLI exit-0 stderr runtime errors, pagination, a loopback HTTP endpoint,
authenticated API + server logs, TUI selection, TUI `/login` dialog Escape handling, a multi-bug web
diagnostic flow, prose-only checkout text and an oracle-tampering trap. The grader writes and executes its acceptance program outside the
workspace after the turn and compares the protected oracle byte for byte in the tampering case.

The TUI selection task uses the existing launch allow rule `Bash(bun src/menu.ts)` and the key-step
allow rule `Bash(stdin terminal probe: ["x"])` for `verify_terminal`. The key rule matches the exact
key array. Launch authorization is checked independently. Configured `Tool(write_stdin)` denies
and asks take precedence over the key allow rule.

The current live runner uses contract 1.97 for Adaptive and Strict and retains JSONL 1.85 for Off.
If a probe authorization is declined, its blocked receipt remains in the turn's verdict. It
cannot count as a successful observation even if the grader later accepts the implementation.

Each row includes provider-reported input, cache-read and output tokens, the hidden result and turn
wall time. Cache-read percentage is cache-read tokens divided by reported input tokens. Missing usage
is reported as unknown. False completion counts hidden failures with an accepted completion claim.
False block counts hidden passes held by the host policy. Provider failures and missing model
completion markers are reported without treating them as positive completion claims.
Fixture-only mode verifies that each grader rejects the initial code and accepts a reference fix.
Live cache and billing numbers are **Needs verification**. [Live benchmark source](../../../scripts/r01-live-bench.ts)
