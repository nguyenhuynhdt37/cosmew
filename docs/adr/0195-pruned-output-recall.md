# ADR 0195 - Deterministic recall of pruned tool output

Date 2026-12-13. Status implemented in core. Extends ADR 0156 (cache-aware pruning) and ADR 0157 (read
elision). Flag `COSMEW_OPT_PRUNE_RECALL` (`pruneRecall`, default on, covered by `COSMEW_OPT_MODE`).

## Problem and how real it is

Pruning turns context A, B, C into A, B', C, where B' says only `[pruned earlier read output (~N tokens);
call tool_output ...]`. The marker names the tool and the archive id but nothing about the content. If newer
evidence D depends on B (a stack trace at `src/b.ts:42`, a grep hit, the user naming a function that B
declared), the model has to notice the dependency itself, spend a round on `tool_output`, and pick a useful
`query`/`line`.

What the existing code already covers, and what it does not:

- Safe against silent corruption: a cut needs a live archive id, the journal keeps the full result, and `edit`
  matches `old_string` against the real file, so a blind edit fails loudly rather than corrupting. Command
  checks and user requirements are re-injected by the continuation ledger. Edit receipts are never pruned.
- Not covered: nothing re-surfaces the content of a pruned read, search or command result when newer
  evidence points at it. The ledger tracks requirements and command checks only. `write` of a whole file
  after its read was pruned is the one place where a model can act on a file it can no longer see.

So the failure is real but narrow: it costs rounds and quality when the model does not react to the marker,
and it is rarely silent. It is not a correctness hole in the permission or edit model.

## Alternatives considered

| Option | Verdict |
| --- | --- |
| Richer marker (path, symbols, line count) | Cheap, but it edits the pruned message, so it changes the prefix at the pruning point and grows every marker. Still leaves the model to act. Kept as possible follow-up. |
| Injecting a hint only ("B was pruned, page it") | Safest, but it repeats the failure mode: the model still has to spend a round. |
| Restoring the full pruned output | Undoes the saving and re-writes the cache. Rejected. |
| LLM-based relevance or reranking | Adds latency, cost and nondeterminism for a signal that is mostly lexical. Rejected. |
| Embeddings or a persisted index | New dependency and storage with no clear gain over exact path and symbol matches. Rejected. |
| Blocking a `write` whose read was pruned | Changes tool semantics and belongs to the permission engine. Out of scope. |
| **Deterministic index plus a bounded excerpt appended at the tail** | Chosen. |

## Decision

`packages/core/src/context/prune-recall.ts` indexes each pruned original in memory (the text the model
already saw): the call's path, numbered lines, declared symbols. Each request it reads the recent tail (the
newest user message and the two protected tool rounds) for path references (strong when they carry a line
number, are in the user message or are the model's own tool input), and identifiers.

An entry is restored when its score reaches 2: a strong path hit (3), a specific declared symbol (2, 3 for
two), or for command and search output a shared path plus a specific symbol. Bare generic words, a path only
mentioned in output without a line, and a basename shared by two pruned reads never trigger. The excerpt is
the lines around the referenced line or declaration (at most 48 lines per excerpt, three excerpts and
2.5% of the window per frame, 6% per turn), or a declaration outline for a bare strong path.

Integration is `TurnProjector.appendPruneRecall`, after the continuation ledger and lessons:

- The frame is one user-role notice appended to the END of the request and anchored with
  `ctx.anchorNotice`, the mechanism the ledger frame already uses. Every earlier message stays byte-identical,
  so provider prefix caches are not invalidated, and later rounds replay the notice at the same position.
- It is skipped when tools are withdrawn, during overflow recovery, and whenever it would push the estimate
  past 95% of the compaction threshold. It is committed (counted and marked done) only after it fits.
- Each pruned original is restored at most once per turn. A tail `read` of the same path or a `tool_output`
  call with the same id counts as already satisfied.

## Security and staleness

- No new access: only entries whose projection holds a host-issued archive id that `outputArchiveAvailable`
  confirmed in the same preparation (the gate that allowed the cut) are eligible. Revoked permissions,
  expired archives and withdrawn `tool_output` offers drop the projection, and so the recall.
- The excerpt is a subset of text that already sat in this conversation after redaction. It is plain
  data under a header that says it is historical, not a request or grant. Retrieval of more still goes
  through `tool_output` and its current policy and redaction.
- Staleness: if a later file-changing call (`edit`, `write`, `apply_patch`, `multiedit`, `lsp_rename`) names the
  same path, the excerpt is not restored. The frame says the file changed and to re-read. Changes made by
  shell commands cannot be seen, so every excerpt says it was captured at the original call.

## Cost

Added tokens only when a dependency is detected (about 380 tokens per frame in the fixtures, hard cap above).
No model call, no extra tool round, no I/O. Planning 256 pruned entries took about 17 ms in the fixture. The
request grows by one tail message, which is new content anyway, so cache hit rate on the earlier prefix is
unchanged. The notice persists for the turn and counts toward later compaction thresholds.

## Evidence and limits

`tests/contracts/prune-recall-ab.test.ts` is a deterministic A/B on 11 scenarios (4 positive, 1 stale, 6
negative). The baseline never has the dependent lines in the request (0/4 by construction, since the marker
carries none), the treatment has them (4/4), with 0 false frames among 6 negatives and a byte-identical prefix.
`tests/contracts/prune-recall-integration.test.ts` runs a real `Conversation` with SQLite and checks that
the notice is the only difference at the pruned round, stays anchored later, and that flag off reproduces the
previous requests exactly.

Needs verification: whether live models act better with the excerpt than with the marker alone, billed
tokens and latency on long sessions, and precision on languages whose declaration syntax is outside the
regex set (the symbol index is lexical, not `@cosmew/code-intel`; core may not depend on it). Wiring the
code-intel outline through an injected port is a possible follow-up.
