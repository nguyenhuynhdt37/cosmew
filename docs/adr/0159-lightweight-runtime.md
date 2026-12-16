# ADR 0159 — Lightweight runtime

Accepted 2026-12-03. Covers P04 findings F18–F23 and part of F15 in
[P01_TOKEN_RUNTIME_AUDIT.md](../audits/P01_TOKEN_RUNTIME_AUDIT.md). Builds on
`beb385e8`. The changes use the default-on `runtime` optimization flag.
`COSMEW_OPT_MODE=off` or `COSMEW_OPT_RUNTIME=off` selects the legacy paths,
subject to the existing precedence for explicit flags. IPC version, schema
version and public contract version stay the same.

## Decisions

- **F18.** The host reuses expensive snapshot metadata for up to 500 ms on
  repeated publications in the same session. Handshake, RPC mutations, idle
  state changes, memory and lesson updates, and stream completion refresh it.
  Time-based refresh occurs on the next publication. The existing per-peer
  delta baseline still owns change detection and explicit field clears.
  Initial snapshot construction reads the workspace before loading the
  active session or its cached metadata so a workspace failure retains its
  typed error and retry guidance.
  The session list uses one SQL projection for summary rows. CLI verification
  badges use the original validated journal projection only for conversations
  with verification events. A bounded badge cache uses session revision,
  event sequence, local invalidation and SQLite's external change version.
  A cold verification-bearing session still requires journal recovery.
  Checkpoint listings project the existing metadata in SQLite and keep
  preimages and transcripts off the JS read path.
- **F19.** Backend startup overlaps TUI import and compilation. The renderer
  waits for connection and launch selections to succeed before taking the
  terminal. An early OSC 11 probe overlaps TUI preparation and holds stdin for
  at most 16 ms plus a timer tick. The renderer starts with the existing theme
  fallback if the early answer is absent and can apply an answer through its
  own OSC parser afterward. Interactive launch defers the test renderer import.
- **F20.** Remote transcript and tool-result stream views carry attachment
  MIME/name labels with an empty data field. The backend retains full model
  attachments and the persisted session data. Remote snapshots keep pending
  permission requests and the latest 50 settled entries. SQLite's session and
  recovery read caches hold at most one media-bearing conversation at a time
  across both caches. Older media reload from SQLite on access. The Unix
  socket rejects an oversized outgoing message before writing bytes. Call and
  stream failures surface as errors, and an oversized initial snapshot fails
  startup explicitly. A delta that remains oversized after projection closes
  its peer to avoid publishing an incomplete state.
- **F21.** Checkpoint writes reuse the checked serialization. Records with
  provider replay still serialize a separate plaintext projection for secret
  checks. A checkpoint write and its retention updates commit together.
  File preimages are still committed before returning to the filesystem
  mutation. WAL, `synchronous=FULL`, the 250 ms/32,768-unit streaming journal
  buffer, and the immediate execution-intent, audit, approval and completion
  commit boundaries follow [ADR 0030](0030-durable-conversation-recovery.md)
  and [ADR 0129](0129-solid-opentui-split-process.md). Further streaming
  fsync coalescing would change the documented loss window.
- **F22.** The CLI publishes and saves at most the latest running shell
  progress snapshot per task in a 100 ms batch. Start and terminal states
  persist synchronously before completion delivery, and shutdown drains
  outstanding progress. Unexpected process termination can lose the latest
  pending display update. The execution result and command polling still use
  the native output buffers. PNG analysis, regex workers, and native per-chunk
  decoding are outside P04's writable paths.
- **F23 and F15.** A hub admits up to four simultaneous MCP discoveries across
  connect and reconnect. POSIX stdio uses an owned process group with normal
  shutdown, escalation and exit-hook cleanup. Windows retains the SDK
  transport. LSP admits up to three concurrent server slots per workspace
  manager, evicts idle servers for queued roots, and closes the watcher when
  no authorized open document remains. Fragmented LSP frames reuse a bounded
  receive buffer. Verification calls queued together before Git sampling
  begins share that scan. Each call retains its own oracle reads and
  cancellation. Every later verification boundary gets a fresh scan.
  Ripgrep, the grep worker, runtime process polling and dev-server teardown
  are outside P04's writable paths.

## Sandbox evidence

- Forty-session projection issued 41 versus 1 SQLite queries. In the IPC
  fixture, 20 rapid turn notifications issued 40 historical session-list
  getter calls with the flag off and zero within the warm cache interval.
- A replay-free capture serialized 3 versus 1 times. A listing with a 1 MB
  transcript parsed less than 1 KiB of JS metadata with the flag on. The
  SQLite read cache rehydrated evicted media with original bytes.
- Two 17 MiB base64 strings yielded a 35,663,961-byte legacy hello. The
  optimized hello stayed under 32 KiB while preserving attachment labels.
- PassThrough OSC fixture times were 510 to 1 ms with an answer and 653 to
  18 ms when silent. This measures only the initial probe's wall time.
- Thirty background updates produced 30 versus 1 progress publications
  and writes. The completion fixture verified the saved final tail from
  inside delivery.
- The LSP fixture held three active slots, cancelled queued work, and started
  the fourth root after one idle process was shut down. A 32 KB reply across
  1,035 fragments used 1,035 versus zero receive-side `Buffer.concat` calls.
  Ten MCP reconnects reached 10 versus 4 concurrent discoveries. A real
  spawned POSIX MCP descendant stopped emitting heartbeats after close.
  Two concurrent Git captures spawned 6 versus 3 processes, and a later
  capture observed a filesystem mutation.

Needs verification on the host with `bun scripts/measure-tui-startup.ts` and
`bun .superpowers/profile/bench.ts cosmew` before and after. Also measure
long-running RSS, real terminal OSC handling, APFS sync cost,
LSP/MCP process trees and R01 capture frequencies. The POSIX test covers
descendants within the owned process group. Windows and descendants that
create a new session have separate lifecycle limits. No model-provider
or TUI startup speed claim follows from the sandbox fixtures.

## 2026-12-04 — Headless startup

Terminal status reports a known sandbox result or displays a checking state.
It starts the asynchronous native self-test and publishes settlement through
the existing state-change notification. Shutdown cancels and drains pending
probes. Tool discovery can list a runtime whose probe is pending. The dispatcher
still checks sandbox availability before approving and revalidating a sandboxed
launch, and the native launcher checks again before spawning. With sandboxing
disabled, native shell commands use the existing permission flow without a
sandbox health check. LSP invocation and service launch still require a verified
sandbox.

Status and runtime construction leave the skills catalog unloaded. The first
catalog consumer discovers the same project, user, plugin, and system entries.
Seatbelt gets the catalog-derived read exceptions when it first builds a command
profile. A hardened Git ignore batch in a non-repository skips redundant
per-path subprocesses. The per-path fallback still handles a bad candidate
inside a repository.

The CLI entry routes exec and the simple version forms directly. HTML conversion
loads Turndown only when web fetch needs Markdown or text from HTML. MCP loads
its HTTP and stdio transports on first connection.

Warm medians from ten subprocess runs on macOS with Bun 1.4.4, a temporary
workspace and home, cached account verification, and an in-process fake
provider reached through the normal exec adapter:

| Measurement                                     |   Before |    After |
| ----------------------------------------------- | -------: | -------: |
| `bun apps/cli/src/index.ts --version` wall time | 220.6 ms |  23.7 ms |
| Exec `cliParsedMs`                              | 212.4 ms | 188.6 ms |
| Verification finished to MCP start              | 205.9 ms |   0.6 ms |
| Turn submitted to first provider request        | 286.2 ms | 117.1 ms |
| Process start to first provider request         | 722.4 ms | 334.7 ms |

The CPU trace from `sendMessage` to `ModelPort.stream` showed repeated failed
Seatbelt probes in tool discovery and repeated Git calls from agent discovery.
After the change, skills and agent discovery together spent about 50 ms in two
Git batches in the sampled run. The adapter then spent about 38 ms compiling
tool schemas before sending the request. Settings reads and descriptor building
were smaller in this fixture. The fixture ran under process sandbox restrictions,
so these timings reflect failed native probes. Host Seatbelt acceptance and
PTY/socket coverage still require a host run.

Skills and agent discovery now pass only project roots that exist to the Git
ignore batch. A workspace without `.cosmew`, `.agents` or `.claude` skill,
command or agent directories spawns no `git check-ignore` process. A project root
created after the check is skipped until the next reload, never scanned unchecked.
The sampled catalog load had spent 30–41 ms in that process.

Live host check on the same day: `cosmew exec` against the ChatGPT API with
`gpt-6.2-sol`, an isolated home with a fresh verification receipt, and
`COSMEW_EXEC_TIMINGS=1`. Process start to first provider request went from about
690 ms to 433–575 ms. Verification finished to MCP start went from about 290 ms
to 0–1 ms. Turn submitted to first request stayed at 210–334 ms before the
catalog change. After it, four warm runs measured 130–134 ms from turn submitted
to first request and 368–481 ms from process start to first request. One cold
run that had to probe the account took 8.6 s for verification, so the probe's
latency still varies widely with the provider. Provider time still dominates
the turn.
