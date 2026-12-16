import {describe, expect, test} from 'bun:test';
import type {Message} from '@cosmew/contracts';
import {
  findUniqueToolResultIndex,
  matchesAnchorStep,
  resolveCoveredCount,
} from '../../packages/core/src/agent/projector/mid-turn-commit';
import {TurnTrailingNotices} from '../../packages/core/src/agent/projector/post-append-notices';
import {TokenBudgetAccountant} from '../../packages/core/src/agent/projector/token-accounting';
import type {PendingMidTurnCompaction, TurnProjectorContext} from '../../packages/core/src/agent/projector/types';
import {RECALL_NOTICE_HEADER} from '../../packages/core/src/context/prune-recall';

describe('TurnProjector collaborator invariants', () => {
  test('TokenBudgetAccountant clamps output reserve and calibrates round > 0 estimates', () => {
    const accountant = new TokenBudgetAccountant(16_000);
    accountant.initializeLimits(100_000, 8_000);
    expect(accountant.maxOutputTokenLimit).toBe(8_000);
    expect(accountant.modelWindowSize).toBe(100_000);
    expect(accountant.usableWindow).toBe(92_000);

    // Round 0 always returns raw estimate.
    expect(accountant.calibratedMeasure(20_000, 0)).toBe(20_000);

    // Calibrated growth when provider reports lower input than prepared estimate (ratio >= 0.4).
    accountant.notePreparedEstimate(20_000);
    accountant.noteMeasuredUsage(12_000, 1_000, 4_000);
    expect(accountant.hasObservedCacheRead).toBe(true);
    // rawRatio = 12_000 / 20_000 = 0.6; delta = 25_000 - 20_000 = 5_000; measured = 13_000 -> 13_000 + 3_000 = 16_000
    expect(accountant.calibratedMeasure(25_000, 1)).toBe(16_000);

    // Resetting prefix after pruning/compaction discards stale measured bounds.
    accountant.resetMeasuredPrefix();
    expect(accountant.calibratedMeasure(9_000, 2)).toBe(9_000);
  });

  test('resolveCoveredCount realigns mid-turn anchor when ephemeral skill message is absent from journal', () => {
    const priorUser: Message = {role: 'user', content: 'old question'};
    const priorAssistant: Message = {role: 'assistant', content: 'old answer'};
    const currentUser: Message = {role: 'user', content: 'fix bug'};
    const ephemeralSkill: Message = {role: 'user', content: '[skill body]'};
    const callAssistant: Message = {
      role: 'assistant',
      content: '',
      toolCalls: [{id: 'call-1', name: 'read', input: {path: 'a.ts'}}],
    };
    const toolResult: Message = {role: 'tool', toolCallId: 'call-1', toolName: 'read', content: '1\tconst x = 1;'};
    const finalAnswer: Message = {role: 'assistant', content: 'done'};

    const consumedSnapshot: Message[] = [ephemeralSkill, callAssistant, toolResult];
    const pending: PendingMidTurnCompaction = {
      strategy: 'model',
      handoff: 'summary',
      retainedUserRequests: [],
      anchorStep: toolResult,
      consumedSteps: consumedSnapshot.length,
      consumedSnapshot,
      priorNormalizedCount: 2,
    };

    // Journal reconstruction omits `ephemeralSkill`, shifting `toolResult` left by 1.
    const normalizedAll: Message[] = [priorUser, priorAssistant, currentUser, callAssistant, toolResult, finalAnswer];
    expect(matchesAnchorStep(toolResult, toolResult)).toBe(true);
    expect(findUniqueToolResultIndex(normalizedAll, 3, normalizedAll.length - 1, 'call-1')).toBe(4);
    expect(resolveCoveredCount(normalizedAll, pending, 0, [], currentUser)).toBe(5);

    // Duplicate toolCallId refuses ambiguous realignment.
    const ambiguous: Message[] = [...normalizedAll.slice(0, 5), toolResult, finalAnswer];
    expect(findUniqueToolResultIndex(ambiguous, 3, ambiguous.length - 1, 'call-1')).toBeUndefined();
  });

  test('TurnTrailingNotices.appendPruneRecall respects ceiling and keeps cached prefix immutable', () => {
    const accountant = new TokenBudgetAccountant();
    accountant.initializeLimits(200_000, 4_000);
    const anchored: Message[] = [];
    const stubCtx = {
      anchorNotice: (msg: Message) => {
        anchored.push(msg);
      },
    } as unknown as TurnProjectorContext;
    const trailing = new TurnTrailingNotices(stubCtx, accountant);

    const originalRead: Message = {
      role: 'tool',
      toolCallId: 'call-read-1',
      toolName: 'read',
      content:
        '1\texport function computeOrderTotal(items: number[]) {\n2\t  return items.reduce((a, b) => a + b, 0);\n3\t}',
    };
    const history: Message[] = [
      {role: 'user', content: 'check src/billing.ts'},
      {role: 'assistant', content: '', toolCalls: [{id: 'call-read-1', name: 'read', input: {path: 'src/billing.ts'}}]},
      {role: 'tool', toolCallId: 'call-read-1', toolName: 'read', content: '[pruned earlier read output]'},
      {role: 'assistant', content: '', toolCalls: [{id: 'call-grep-2', name: 'grep', input: {pattern: 'tax'}}]},
      {role: 'tool', toolCallId: 'call-grep-2', toolName: 'grep', content: 'src/tax.ts:1: export const TAX = 0.1;'},
      {
        role: 'assistant',
        content: '',
        toolCalls: [{id: 'call-grep-3', name: 'grep', input: {pattern: 'computeOrderTotal'}}],
      },
      {
        role: 'tool',
        toolCallId: 'call-grep-3',
        toolName: 'grep',
        content: 'src/checkout.ts:12: computeOrderTotal(items)',
      },
      {role: 'user', content: 'Look at computeOrderTotal in src/billing.ts:1'},
    ];
    const entries = [{index: 2, message: originalRead, archiveId: '11111111-1111-1111-1111-111111111111'}];

    // When projected size hits ceiling, recall is skipped and does NOT consume once-only budget.
    const runtimeNoticesBlocked = new Set<number>();
    const blocked = trailing.appendPruneRecall({
      entries,
      history,
      historySize: {bytes: 400, media: 0},
      estimate: 100,
      headerTokens: 50,
      runtimeNotices: runtimeNoticesBlocked,
      ceiling: 100,
      measureEstimate: raw => raw,
    });
    expect(blocked.history).toBe(history);
    expect(anchored).toHaveLength(0);
    expect(runtimeNoticesBlocked.size).toBe(0);

    // When ceiling has room, notice is appended strictly at the end while earlier entries stay identical.
    const runtimeNoticesOk = new Set<number>();
    const allowed = trailing.appendPruneRecall({
      entries,
      history,
      historySize: {bytes: 400, media: 0},
      estimate: 100,
      headerTokens: 50,
      runtimeNotices: runtimeNoticesOk,
      ceiling: 50_000,
      measureEstimate: raw => raw,
    });
    expect(allowed.history).toHaveLength(history.length + 1);
    for (let i = 0; i < history.length; i++) expect(allowed.history[i]).toBe(history[i]);
    expect(allowed.history.at(-1)!.content).toContain(RECALL_NOTICE_HEADER);
    expect(allowed.history.at(-1)!.content).toContain('computeOrderTotal');
    expect(runtimeNoticesOk.has(history.length)).toBe(true);
    expect(anchored).toHaveLength(1);

    // Once committed, the same pruned original is never recalled a second time.
    const secondPass = trailing.appendPruneRecall({
      entries,
      history,
      historySize: {bytes: 400, media: 0},
      estimate: 100,
      headerTokens: 50,
      runtimeNotices: new Set<number>(),
      ceiling: 50_000,
      measureEstimate: raw => raw,
    });
    expect(secondPass.history).toBe(history);
  });
});
